import { z } from "zod";
import { PluginRuntimeError } from "./error.ts";
import {
  type Bundle,
  type Catalog,
  checkEntrypoints,
  emptyCsp,
  entrypoints,
  invalid,
  resourceCsp,
  tool,
} from "./package.ts";
import {
  launchSandbox,
  type Sandboxed,
  type SandboxOptions,
} from "./sandbox.ts";

const object = z.record(z.string(), z.unknown());
type Json = z.infer<typeof object>;
const progressToken = z.union([z.string(), z.number()]);
const progress = z.object({ progressToken });
const unavailable = () =>
  new PluginRuntimeError(
    "plugin_unavailable",
    "The isolated plugin server could not complete this request.",
  );
const timeout = () =>
  new PluginRuntimeError(
    "plugin_timeout",
    "The plugin did not respond in time.",
  );
export type RuntimeOptions = {
  root: string;
  env?: Record<string, string>;
} & SandboxOptions;
/**
 * Answers a request the plugin server sends to the host. Returning undefined
 * reports the method as unavailable; a thrown error is returned to the server.
 */
export type HostRequestHandler = (
  method: string,
  params: Json,
) => Promise<Json> | undefined;
// A member's input during a tool call (07 PB-09). Nobody can answer it without a call to show it on.
const elicitation = "elicitation/create";
const nobodyToAsk = { action: "cancel" };
export abstract class PluginClient {
  mentionSearchTool: string | null = null;
  readServerCapabilities(value: unknown) {
    const declaration = z
      .object({
        extensions: z.object({
          "openai/mentions": z.object({ searchTool: tool.shape.name }),
        }),
      })
      .safeParse(value);
    this.mentionSearchTool = declaration.success
      ? declaration.data.extensions["openai/mentions"].searchTool
      : null;
  }
  /**
   * `onRequest` answers the requests the plugin server sends while this call
   * runs, such as a member's input (07 PB-09).
   */
  abstract rpc(
    method: string,
    params: Json,
    ms?: number,
    onRequest?: HostRequestHandler,
  ): Promise<Json>;
  async resource(uri: string, caller?: Json) {
    return this.rpc("resources/read", {
      uri,
      ...(caller ? { _meta: { "work-system/caller": caller } } : {}),
    });
  }
  async ui(uri: string, caller?: Json) {
    const result = await this.resource(uri, caller);
    const r = z
      .object({
        contents: z.array(
          z.object({
            uri: z.string(),
            mimeType: z.string(),
            text: z.string().optional(),
            blob: z.string().optional(),
            _meta: object.optional(),
          }),
        ),
      })
      .parse(result)
      .contents.find((v) => v.uri === uri);
    if (
      !r ||
      !/^text\/html(?:\s*;\s*profile\s*=\s*"?mcp-app"?|\+skybridge)$/i.test(
        r.mimeType,
      )
    )
      invalid("Entrypoint must reference an MCP Apps HTML resource.");
    const text =
      r.text ??
      (r.blob === undefined
        ? undefined
        : Buffer.from(r.blob, "base64").toString("utf8"));
    if (text === undefined) invalid("Missing UI resource contents.");
    return {
      resource: { uri, mimeType: r.mimeType, text },
      csp: resourceCsp(r._meta),
    };
  }
  async listTools() {
    const tools: z.infer<typeof tool>[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = z
        .object({ tools: z.array(tool), nextCursor: z.string().optional() })
        .parse(await this.rpc("tools/list", cursor ? { cursor } : {}));
      tools.push(...page.tools);
      cursor = page.nextCursor;
      if (tools.length > 10000 || (cursor && seen.has(cursor)))
        invalid("Invalid tool catalog.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    if (new Set(tools.map((t) => t.name)).size !== tools.length)
      invalid("Duplicate MCP tool name.");
    return tools;
  }
  async catalog(
    bundle: Pick<Catalog, "metadata" | "skills">,
  ): Promise<Catalog> {
    const tools = await this.listTools();
    const entries = entrypoints(tools);
    const globalStatus = checkEntrypoints(bundle.metadata, entries);
    const csp = emptyCsp();
    for (const uri of new Set(entries.map((e) => e.resourceUri))) {
      const resource = await this.ui(uri);
      for (const key of [
        "connectDomains",
        "resourceDomains",
        "frameDomains",
      ] as const)
        csp[key] = [...new Set([...csp[key], ...resource.csp[key]])];
    }
    return {
      metadata: { ...bundle.metadata, entrypoints: entries, csp, globalStatus },
      skills: bundle.skills,
      tools,
    };
  }
}
export class PluginProcess extends PluginClient {
  private next = 1;
  private pending = new Map<
    number,
    {
      resolve: (r: Json) => void;
      reject: (e: Error) => void;
      token: z.infer<typeof progressToken>;
      // Starts the idle limit again (PX-05).
      restart: () => void;
      pause: () => void;
      onRequest?: HostRequestHandler;
    }
  >();
  // Requests the plugin server is waiting on, such as a member's input (PB-09).
  private hostRequests = 0;
  private buffered = Buffer.alloc(0);
  private closed = false;
  private closing?: Promise<void>;
  private readonly box: Sandboxed;
  private readonly crash: () => void;
  private readonly onRequest?: HostRequestHandler;
  private constructor(
    box: Sandboxed,
    crash: () => void,
    onRequest?: HostRequestHandler,
  ) {
    super();
    this.box = box;
    this.crash = crash;
    this.onRequest = onRequest;
    const { proc } = box;
    proc.stderr.resume();
    proc.stdin.on("error", () => this.failed());
    proc.once("error", () => this.failed());
    proc.once("exit", () => this.failed());
    proc.stdout.on("data", (chunk: Buffer) => {
      if (this.closed) return;
      if (this.buffered.length + chunk.length > 16 * 1024 * 1024) {
        this.failed();
        return;
      }
      this.buffered = Buffer.concat([this.buffered, chunk]);
      let end = this.buffered.indexOf(10);
      while (end >= 0) {
        const line = this.buffered.subarray(0, end);
        this.buffered = this.buffered.subarray(end + 1);
        try {
          const msg = object.parse(JSON.parse(line.toString()));
          if (msg.jsonrpc !== "2.0") throw unavailable();
          if (typeof msg.method === "string" && msg.id !== undefined) {
            this.answer(
              msg.id,
              msg.method,
              object.optional().parse(msg.params),
            );
          } else if (msg.method === "notifications/progress") {
            const notice = progress.safeParse(msg.params);
            if (notice.success)
              for (const call of this.pending.values())
                if (call.token === notice.data.progressToken) call.restart();
          } else if (typeof msg.id === "number") {
            const pending = this.pending.get(msg.id);
            if (pending) {
              if (msg.error) pending.reject(unavailable());
              else pending.resolve(object.parse(msg.result));
              this.pending.delete(msg.id);
            }
          }
        } catch {
          this.failed();
          return;
        }
        end = this.buffered.indexOf(10);
      }
    });
  }
  private failed() {
    if (this.closed) return;
    this.crash();
    void this.close();
  }
  private answer(id: unknown, wireMethod: string, params: Json = {}) {
    // The OpenAI form extension uses the same caller, schema and answer lifecycle.
    const method =
      wireMethod === "openai/elicitation/create" ? elicitation : wireMethod;
    const reply = (message: Json) => {
      try {
        this.write({ id, ...message });
      } catch {
        // The process closed while the host was answering.
      }
    };
    // A request carries no call ID over stdio, so it goes to the call that
    // takes requests only while that call is the one running.
    const callers = [...this.pending.values()].filter((c) => c.onRequest);
    const handled =
      (callers.length === 1
        ? callers[0]?.onRequest?.(method, params)
        : undefined) ??
      this.onRequest?.(method, params) ??
      (method === elicitation ? Promise.resolve(nobodyToAsk) : undefined);
    if (!handled) {
      reply({ error: { code: -32601, message: "Method unavailable" } });
      return;
    }
    // Time spent waiting on the host does not count toward a call's limit.
    this.hostRequests++;
    for (const call of this.pending.values()) call.pause();
    const done = () => {
      this.hostRequests--;
      for (const call of this.pending.values()) call.restart();
    };
    handled.then(
      (result) => {
        done();
        reply({ result });
      },
      (error: unknown) => {
        done();
        reply({
          error: {
            code: -32000,
            message:
              error instanceof Error ? error.message : "The host refused.",
          },
        });
      },
    );
  }
  private write(message: Json) {
    if (this.closed || !this.box.proc.stdin.writable) throw unavailable();
    this.box.proc.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`,
    );
  }
  /**
   * Sends a request and cuts it only after `ms` pass with neither a response
   * nor a progress notification for it. There is no limit on the whole call
   * (07 PX-05, PD-70).
   */
  async rpc(
    method: string,
    params: Json,
    ms = 60000,
    onRequest?: HostRequestHandler,
  ) {
    const id = this.next++;
    const meta = object.safeParse(params._meta).data ?? {};
    const given = progressToken.safeParse(meta.progressToken);
    const token = given.success ? given.data : `work-system-${id}`;
    const request =
      method === "initialize"
        ? params
        : { ...params, _meta: { ...meta, progressToken: token } };
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<Json>((resolve, reject) => {
        const pause = () => clearTimeout(timer);
        const restart = () => {
          clearTimeout(timer);
          if (this.hostRequests > 0) return;
          timer = setTimeout(() => {
            reject(timeout());
            this.failed();
          }, ms);
        };
        this.pending.set(id, {
          resolve,
          reject,
          token,
          restart,
          pause,
          onRequest,
        });
        restart();
        this.write({ method, params: request, id });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }
  static async open(
    bundle: Bundle,
    {
      root,
      pluginId = null,
      env = {},
      onCrash = () => {},
      blockLocalNetwork,
      onRequest,
    }: RuntimeOptions & {
      pluginId?: string | null;
      onCrash?: () => void;
      onRequest?: HostRequestHandler;
    },
  ) {
    const process = new PluginProcess(
      await launchSandbox(bundle, root, pluginId, env, { blockLocalNetwork }),
      onCrash,
      onRequest,
    );
    try {
      const hello = await process.rpc(
        "initialize",
        {
          protocolVersion: "2025-11-25",
          // Tool calls can ask the member for input (07 PB-09).
          capabilities: {
            elicitation: { form: {} },
            extensions: { "openai/elicitation": { form: {} } },
          },
          clientInfo: { name: "work-system", version: "0.1" },
        },
        30000,
      );
      z.object({
        protocolVersion: z.enum([
          "2024-11-05",
          "2025-03-26",
          "2025-06-18",
          "2025-11-25",
        ]),
        serverInfo: z.object({ name: z.string(), version: z.string() }),
      }).parse(hello);
      process.readServerCapabilities(hello.capabilities);
      process.write({ method: "notifications/initialized" });
      return process;
    } catch (e) {
      await process.close();
      throw e;
    }
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(unavailable());
    this.pending.clear();
    const child = this.box.proc;
    this.closing = (async () => {
      if (child.exitCode === null && child.signalCode === null && child.pid) {
        await new Promise<void>((done) => {
          child.once("close", () => done());
          child.kill("SIGKILL");
        });
      }
      await this.box.dispose();
    })();
    return this.closing;
  }
}
export async function inspectRuntime(
  bundle: Bundle,
  { root, env, blockLocalNetwork }: RuntimeOptions,
) {
  if (!bundle.server) {
    checkEntrypoints(bundle.metadata, bundle.metadata.entrypoints);
    return { metadata: bundle.metadata, skills: bundle.skills, tools: [] };
  }
  const child = await PluginProcess.open(bundle, {
    root,
    env,
    blockLocalNetwork,
  });
  try {
    return await child.catalog(bundle);
  } finally {
    await child.close();
  }
}
