import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  agentToolName,
  delegatedActionName,
  toolApprovalMeta,
  toolCommandMeta,
} from "@work-system/protocol/agent-runs";
import { trackContextMeta } from "@work-system/protocol/tracked-tools";
import { z } from "zod";
import type { Mcp, RpcId } from "./codex.ts";
import { LocalError } from "./http.ts";
import {
  type Command,
  type IssueActions,
  workspaceUnreachable,
} from "./issue-actions.ts";
import { disconnected } from "./plugins/device-cache.ts";
import { attachmentUploadName } from "./run-attachment-upload.ts";

const previewNames = new Set([
  "agent_run_preview_action",
  "agentRun_previewAction",
  "plugin_callRunTool",
  "pluginToolResult_create",
]);
const id = z.union([z.string(), z.int()]);
const attachmentTools = new Set([
  agentToolName("attachment.get"),
  "attachment_get",
]);
const toolReply = z.looseObject({
  result: z.looseObject({
    isError: z.boolean().optional(),
    content: z.array(z.looseObject({ type: z.string() })),
  }),
});
const message = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: id.optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const list = z.looseObject({
  result: z.looseObject({
    tools: z.array(
      z.looseObject({
        name: z.string(),
        inputSchema: z.looseObject({
          properties: z.record(z.string(), z.unknown()).optional(),
          required: z.array(z.string()).optional(),
        }),
        annotations: z
          .looseObject({ readOnlyHint: z.unknown().optional() })
          .optional(),
        _meta: z.record(z.string(), z.unknown()).optional(),
      }),
    ),
  }),
});
// The server marks each tool whose calls it previews and may hold for the member's approval.
function approvalCommand(meta: Record<string, unknown> | undefined) {
  if (meta?.[toolApprovalMeta] !== "preview") return;
  return delegatedActionName.safeParse(meta[toolCommandMeta]).data;
}
function toolsForHarness(
  body: unknown,
  actions: IssueActions,
  approvalTools: Map<string, Command>,
  readTools: Map<string, "run" | "server">,
  firstPage: boolean,
  branchReads: ReturnType<IssueActions["branchReadTools"]>,
  onTracked?: (names: readonly string[]) => void,
) {
  const parsed = list.safeParse(body);
  if (!parsed.success) return body;
  const result = parsed.data;
  // The runtime offers attachment_upload by path in place of the server's
  // chunked upload (04 9-11).
  result.result.tools = result.result.tools.filter(
    (t) =>
      !previewNames.has(t.name) &&
      t.name !== attachmentUploadName &&
      t._meta?.[toolCommandMeta] !== "attachment.upload",
  );
  const protectedNames = new Set<string>();
  for (const t of result.result.tools) {
    // The server also answers a tool by its command name with dots turned to
    // underscores, so that name takes the same path.
    const names = [t.name];
    const commandName = t._meta?.[toolCommandMeta];
    if (typeof commandName === "string")
      names.push(commandName.replaceAll(".", "_"));
    if (t.annotations?.readOnlyHint === true) {
      // Never downgrade a previously marked reader on a later catalog page.
      const tracked = t._meta?.[trackContextMeta] === true;
      if (tracked) for (const name of names) protectedNames.add(name);
      for (const name of names)
        if (tracked || !readTools.has(name))
          readTools.set(name, tracked ? "run" : "server");
    }
    // The runtime answers data branch reads with this device's changes
    // (04 9-12), so the Agent doesn't pass them.
    const branchRead = branchReads.find((read) => read.name === t.name);
    if (branchRead && t.annotations?.readOnlyHint === true) {
      t.inputSchema = branchRead.inputSchema;
      t.description = branchRead.description;
    }
    const command = approvalCommand(t._meta);
    if (command) {
      for (const name of names) approvalTools.set(name, command);
      if (t.inputSchema.properties) {
        delete t.inputSchema.properties.callId;
        if (
          command === "data.apply" ||
          command === "pullRequest.addDataChanges"
        )
          delete t.inputSchema.properties.recordingProofs;
      }
      if (t.inputSchema.required)
        t.inputSchema.required = t.inputSchema.required.filter(
          (k) => k !== "callId",
        );
    }
  }
  if (protectedNames.size) onTracked?.([...protectedNames]);
  if (firstPage) {
    for (const tool of actions.pluginTools()) {
      result.result.tools.push({ ...tool, inputSchema: tool.inputSchema });
    }
    result.result.tools.push(
      ...actions.locationTools(),
      ...actions.cacheTools(),
      ...actions.localCommandTools(),
      ...(actions.dataTools?.() ?? []),
    );
  }
  return result;
}
function json(res: ServerResponse, status: number, value: unknown) {
  res
    .writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    })
    .end(JSON.stringify(value));
}
// A refused tool call reaches the harness as an MCP tool error.
function toolError(error: LocalError) {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({
          error: {
            ...error.details,
            code: error.code,
            message: error.message,
            ...(error.reason && { reason: error.reason }),
            ...error.confirmation,
          },
        }),
      },
    ],
  };
}

// Preserve the upstream MCP handshake, tool metadata and normal streaming responses.
// Approval callbacks and installed tools belong to the originating desktop run.
export async function openRunMcp(
  upstream: Mcp | undefined,
  actions: IssueActions,
  onTracked?: (names: readonly string[]) => void,
) {
  const token = randomBytes(32).toString("base64url"),
    expected = Buffer.from(`Bearer ${token}`);
  const life = new AbortController();
  const approvalTools = new Map<string, Command>();
  const readTools = new Map<string, "run" | "server">();
  const branchReads = upstream ? actions.branchReadTools() : [];
  // 04 8-16: add where this device saved the attachment to the server's
  // answer, and the image itself when the attachment is one.
  async function withSavedAttachment(body: unknown, callId: RpcId) {
    const reply = toolReply.safeParse(body);
    const first = reply.data?.result.content[0];
    if (!reply.success || reply.data.result.isError || first?.type !== "text")
      return body;
    let meta: unknown;
    try {
      meta = JSON.parse(z.string().parse(first.text));
    } catch {
      return body;
    }
    try {
      const saved = await actions.openAttachment(callId, meta);
      if (!saved) return body;
      reply.data.result.content = [
        {
          type: "text",
          text: JSON.stringify({
            ...z.record(z.string(), z.unknown()).parse(meta),
            path: saved.path,
          }),
        },
        ...(saved.image ? [{ type: "image", ...saved.image }] : []),
      ];
      return reply.data;
    } catch (error) {
      return {
        ...reply.data,
        result: toolError(
          error instanceof LocalError
            ? error
            : new LocalError(
                "unavailable",
                "The attachment couldn't be saved on this device.",
                503,
              ),
        ),
      };
    }
  }
  async function serve(req: IncomingMessage, res: ServerResponse) {
    const auth = Buffer.from(req.headers.authorization ?? "");
    if (
      req.headers.host !== `127.0.0.1:${req.socket.localPort}` ||
      req.headers.origin !== undefined ||
      req.url !== "/mcp" ||
      auth.length !== expected.length ||
      !timingSafeEqual(auth, expected)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (!["GET", "POST", "DELETE"].includes(req.method ?? "")) {
      res.writeHead(405).end();
      return;
    }
    let body: string | undefined, msg: z.infer<typeof message> | undefined;
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        length += chunk.length;
        if (length > 2 ** 21) {
          req.resume();
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks).toString();
      const raw: unknown = JSON.parse(body);
      msg = message.safeParse(raw).data;
      const reply = z
        .object({
          jsonrpc: z.literal("2.0"),
          id,
          result: z.unknown().optional(),
          error: z.unknown().optional(),
        })
        .safeParse(raw);
      if (
        !msg &&
        !(
          reply.success &&
          (reply.data.result !== undefined || reply.data.error !== undefined)
        )
      ) {
        json(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid MCP request." },
        });
        return;
      }
      if (msg?.method === "notifications/cancelled") {
        const original = id.safeParse(msg.params?.requestId);
        if (original.success) actions.cancel(original.data);
      }
      const name = msg?.params?.name;
      const plugin =
        msg?.method === "tools/call" &&
        typeof name === "string" &&
        (actions.isDevName(name) ||
          actions.pluginTools(!upstream).some((t) => t.name === name));
      const localData =
        msg?.method === "tools/call" &&
        typeof name === "string" &&
        (branchReads.some((read) => read.name === name) ||
          actions.dataTools?.(!upstream).some((tool) => tool.name === name));
      if (
        msg?.method === "tools/call" &&
        typeof name === "string" &&
        (approvalTools.has(name) ||
          plugin ||
          actions.isLocationTool(name) ||
          (upstream && actions.isCacheTool(name)) ||
          actions.isLocalCommandTool(name) ||
          localData ||
          previewNames.has(name))
      ) {
        if (msg.id === undefined) {
          res.writeHead(400).end();
          return;
        }
        let result: {
          isError?: boolean;
          content: unknown[];
        };
        try {
          const command = approvalTools.get(name);
          if (plugin) {
            result = await actions.callPlugin(
              msg.id,
              name,
              msg.params?.arguments ?? {},
            );
          } else if (actions.isLocationTool(name)) {
            result = {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(await actions.callLocation(msg.id)),
                },
              ],
            };
          } else if (actions.isCacheTool(name)) {
            const value = await actions.callCache(
              msg.id,
              name,
              msg.params?.arguments ?? {},
            );
            result = {
              content: [{ type: "text", text: JSON.stringify(value) }],
            };
          } else if (actions.isLocalCommandTool(name)) {
            const value = await actions.callLocalCommand(
              msg.id,
              name,
              msg.params?.arguments ?? {},
            );
            result = {
              content: [{ type: "text", text: JSON.stringify(value) }],
            };
          } else if (localData) {
            const value = await actions.callData(
              msg.id,
              name,
              msg.params?.arguments ?? {},
            );
            result = {
              content: [{ type: "text", text: JSON.stringify(value) }],
            };
          } else if (command) {
            const value = await actions.call(
              msg.id,
              command,
              msg.params?.arguments ?? {},
            );
            result = {
              content: [{ type: "text", text: JSON.stringify(value) }],
            };
          } else
            throw new LocalError(
              "forbidden",
              "The runtime previews this action.",
              403,
            );
        } catch (e) {
          result = toolError(
            disconnected(e) && !(e instanceof LocalError)
              ? workspaceUnreachable()
              : e instanceof LocalError
                ? e
                : new LocalError(
                    "action_unavailable",
                    "This action is unavailable.",
                    503,
                  ),
          );
        }
        json(res, 200, { jsonrpc: "2.0", id: msg.id, result });
        return;
      }
    }
    const offline = () => {
      if (!msg || req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      if (msg.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      let result: unknown;
      if (msg.method === "initialize") {
        const version = msg.params?.protocolVersion;
        result = {
          protocolVersion:
            typeof version === "string" &&
            ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(
              version,
            )
              ? version
              : "2025-11-25",
          serverInfo: { name: "work_system", version: "0.1" },
          capabilities: { tools: {} },
        };
      } else if (msg.method === "tools/list")
        result = {
          tools: [
            ...actions.pluginTools(true),
            ...actions.locationTools(),
            ...actions.localCommandTools(),
            ...(actions.dataTools?.(true) ?? []),
          ],
        };
      else if (msg.method === "ping") result = {};
      else if (msg.method === "tools/call")
        result = toolError(workspaceUnreachable());
      else {
        json(res, 200, {
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32601,
            message: "This operation requires a workspace connection.",
          },
        });
        return;
      }
      json(res, 200, { jsonrpc: "2.0", id: msg.id, result });
    };
    if (!upstream) {
      offline();
      return;
    }
    const headers = new Headers({
      Accept: req.headers.accept ?? "application/json, text/event-stream",
    });
    for (const k of [
      "content-type",
      "mcp-protocol-version",
      "mcp-session-id",
      "last-event-id",
    ]) {
      const v = req.headers[k];
      if (typeof v === "string") headers.set(k, v);
    }
    const cancel = new AbortController();
    res.once("close", () => cancel.abort());
    const localHandshake = () =>
      (actions.pluginTools(true).length > 0 ||
        actions.locationTools().length > 0 ||
        actions.localCommandTools().length > 0 ||
        (actions.dataTools?.(true).length ?? 0) > 0) &&
      ["initialize", "tools/list", "ping"].includes(msg?.method ?? "");
    const toolName = msg?.params?.name;
    // Only a live delegation can identify the run whose future history
    // depends on this read. Older catalogs may not yet mark excerpt reads.
    const args = msg?.params?.arguments;
    const readScope =
      typeof toolName === "string" ? readTools.get(toolName) : undefined;
    const excerpt =
      (toolName === agentToolName("context.getThread") ||
        toolName === "context_getThread") &&
      args !== null &&
      typeof args === "object" &&
      Object.hasOwn(args, "excerpt");
    const call = msg?.method === "tools/call";
    if (call && msg?.id === undefined) {
      res.writeHead(400).end();
      return;
    }
    const tracked = call && (excerpt || readScope === "run");
    const useRunToken = call && (tracked || readScope !== "server");
    const forward = async (token: string) => {
      headers.set("Authorization", `Bearer ${token}`);
      const sent = await fetch(upstream.url, {
        method: req.method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.any([life.signal, cancel.signal]),
      });
      if (sent.status !== 401) return sent;
      await sent.body?.cancel();
      throw new LocalError(
        "unauthorized",
        useRunToken
          ? "The run's credential was refused."
          : "The server's credential was refused.",
        401,
      );
    };
    let response: Response;
    try {
      // A post that names a file the Agent uploaded while offline sends the
      // file under its ID first (04 9-11, 13-17).
      const postBody = z
        .object({ body: z.string() })
        .safeParse(msg?.params?.arguments).data?.body;
      if (tracked && Object.hasOwn(args ?? {}, "runId"))
        throw new LocalError("invalid_input", "Do not supply a run ID.", 400);
      if (useRunToken && !tracked && postBody)
        await actions.uploadNamedAttachments(postBody);
      // A command the Agent calls runs as this run, so what it writes keeps
      // the run's Agent name (04 1-6). The tool list, handshake, ping and
      // ordinary reads keep the server credential so the harness sees the
      // same tools and reads work while the run registers.
      response = useRunToken
        ? await actions.withRunToken(forward)
        : await actions.withServerToken(upstream.token, forward);
    } catch (error) {
      if (
        !useRunToken &&
        (!(error instanceof LocalError) ||
          [502, 503, 504].includes(error.status)) &&
        !life.signal.aborted &&
        !cancel.signal.aborted &&
        localHandshake()
      ) {
        offline();
        return;
      }
      if (
        msg?.method === "tools/call" &&
        !(error instanceof LocalError) &&
        disconnected(error) &&
        !cancel.signal.aborted &&
        !life.signal.aborted
      ) {
        offline();
        return;
      }
      if (!(error instanceof LocalError)) throw error;
      if (msg?.method === "tools/call" && msg.id !== undefined) {
        json(res, 200, {
          jsonrpc: "2.0",
          id: msg.id,
          result: toolError(error),
        });
        return;
      }
      if (msg?.id !== undefined) {
        json(res, 200, {
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32000,
            message: error.message,
            data: { code: error.code },
          },
        });
        return;
      }
      json(res, error.status, {
        error: { code: error.code, message: error.message },
      });
      return;
    }
    if (
      [502, 503, 504].includes(response.status) &&
      (localHandshake() || msg?.method === "tools/call")
    ) {
      await response.body?.cancel();
      offline();
      return;
    }
    if (
      msg?.method === "tools/call" &&
      msg.id !== undefined &&
      typeof toolName === "string" &&
      attachmentTools.has(toolName) &&
      response.ok &&
      response.headers.get("content-type")?.includes("application/json")
    ) {
      json(res, 200, await withSavedAttachment(await response.json(), msg.id));
      return;
    }
    if (
      msg?.method === "tools/list" &&
      response.ok &&
      response.headers.get("content-type")?.includes("application/json")
    ) {
      json(
        res,
        200,
        toolsForHarness(
          await response.json(),
          actions,
          approvalTools,
          readTools,
          !msg.params?.cursor,
          branchReads,
          onTracked,
        ),
      );
      return;
    }
    for (const k of [
      "content-type",
      "mcp-session-id",
      "mcp-protocol-version",
      "allow",
    ]) {
      const v = response.headers.get(k);
      if (v) res.setHeader(k, v);
    }
    res.writeHead(response.status);
    const reader = response.body?.getReader();
    if (reader)
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          if (!res.write(part.value))
            await once(res, "drain", { signal: cancel.signal });
        }
      } finally {
        reader.releaseLock();
      }
    res.end();
  }
  const server = createServer(
    (req, res) =>
      void serve(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
      }),
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing MCP listener.");
  return {
    mcp: { url: `http://127.0.0.1:${address.port}/mcp`, token },
    close() {
      actions.close();
      life.abort();
      server.close();
      server.closeAllConnections();
    },
  };
}
