import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { parse } from "smol-toml";
import { z } from "zod";
import { modelContent, providerSchema } from "../pi-work-system-tools.ts";
import type { PiToolContext } from "./context.ts";

const strings = z.record(z.string(), z.string());
// One [mcp_servers.NAME] table of Codex's config.toml, with Codex's defaults.
const serverConfig = z.looseObject({
  command: z.string().optional(),
  args: z.array(z.string()).default([]),
  env: strings.default({}),
  env_vars: z.array(z.string()).default([]),
  cwd: z.string().optional(),
  url: z.string().optional(),
  bearer_token_env_var: z.string().optional(),
  http_headers: strings.default({}),
  env_http_headers: strings.default({}),
  enabled: z.boolean().default(true),
  enabled_tools: z.array(z.string()).optional(),
  disabled_tools: z.array(z.string()).default([]),
  startup_timeout_sec: z.number().positive().default(10),
  tool_timeout_sec: z.number().positive().default(60),
  tools: z
    .record(z.string(), z.looseObject({ approval_mode: z.string().optional() }))
    .default({}),
});
type ServerConfig = z.infer<typeof serverConfig>;
const codexConfig = z.looseObject({
  mcp_servers: z.record(z.string(), z.unknown()).default({}),
});
// Model providers accept function names of letters, digits, _ and -.
const invalidNameCharacters = /[^\w-]/g;
const maxToolName = 64;

type Connected = {
  name: string;
  config: ServerConfig;
  client: Client;
  tools: Awaited<ReturnType<Client["listTools"]>>["tools"];
};

/** The tool name the model sees, Codex's mcp__{server}__{tool} within the provider's limit. */
function qualifiedName(server: string, tool: string) {
  const name = `mcp__${server}__${tool}`.replace(invalidNameCharacters, "_");
  if (name.length <= maxToolName) return name;
  const hash = createHash("sha1").update(name).digest("hex").slice(0, 8);
  return `${name.slice(0, maxToolName - hash.length - 1)}_${hash}`;
}

/** The values a configuration passes to a server, which no message may show. */
function secretValues(config: ServerConfig) {
  const fromEnvironment = [
    ...config.env_vars,
    ...Object.values(config.env_http_headers),
    ...(config.bearer_token_env_var ? [config.bearer_token_env_var] : []),
  ].map((name) => process.env[name]);
  const values = [
    ...Object.values(config.env),
    ...Object.values(config.http_headers),
    ...fromEnvironment,
  ].filter((value): value is string => !!value);
  return [
    ...new Set(
      values.flatMap((value) => {
        const token = /^Bearer\s+(.+)$/i.exec(value)?.[1];
        return token ? [value, token] : [value];
      }),
    ),
  ].sort((a, b) => b.length - a.length);
}

function redactText(text: string, secrets: string[]) {
  for (const secret of secrets) text = text.replaceAll(secret, "[redacted]");
  return text;
}

// MCP content, structured results and recorded arguments are JSON values.
function redact(value: unknown, secrets: string[]): unknown {
  if (!secrets.length) return value;
  if (typeof value === "string") return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        redactText(key, secrets),
        redact(item, secrets),
      ]),
    );
  return value;
}

function failureMessage(config: ServerConfig, error: unknown) {
  // A refused HTTP request carries the status; its body is often a whole HTML page.
  const http = z
    .object({ code: z.number().int().min(400).max(599) })
    .safeParse(error);
  if (http.success) return `The server answered HTTP ${http.data.code}.`;
  let message = error instanceof Error ? error.message : String(error);
  message = redactText(message, secretValues(config));
  message = message.replace(/\s+/g, " ").trim();
  return message.length > 200 ? `${message.slice(0, 199)}…` : message;
}

function transport(config: ServerConfig) {
  if (config.url) {
    const headers: Record<string, string> = { ...config.http_headers };
    for (const [header, variable] of Object.entries(config.env_http_headers)) {
      const value = process.env[variable];
      if (value) headers[header] = value;
    }
    if (config.bearer_token_env_var) {
      const token = process.env[config.bearer_token_env_var];
      if (!token)
        throw new Error(
          `The environment variable ${config.bearer_token_env_var} is not set.`,
        );
      headers.Authorization = `Bearer ${token}`;
    }
    return new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: { headers },
    });
  }
  if (!config.command)
    throw new Error("The server needs either a command or a url.");
  const passed = Object.fromEntries(
    config.env_vars.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
  // Codex starts a server with a minimal environment and the variables its configuration names.
  return new StdioClientTransport({
    command: config.command,
    args: config.args,
    env: { ...getDefaultEnvironment(), ...passed, ...config.env },
    ...(config.cwd && { cwd: config.cwd }),
    stderr: "ignore",
  });
}

async function connect(
  name: string,
  config: ServerConfig,
  signal: AbortSignal,
): Promise<Connected> {
  const client = new Client({ name: "work-system", version: "0.1.0" });
  const options = { signal, timeout: config.startup_timeout_sec * 1000 };
  try {
    await client.connect(transport(config), options);
    const tools: Connected["tools"] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, options);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return { name, config, client, tools };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

function offered(server: Connected) {
  const { enabled_tools: enabled, disabled_tools: disabled } = server.config;
  return server.tools.filter(
    (tool) =>
      (!enabled || enabled.includes(tool.name)) &&
      !disabled.includes(tool.name),
  );
}

/**
 * The MCP servers the user set up for Codex on this device, in
 * $CODEX_HOME/config.toml, for one Work System harness run (04 1-13). Each
 * tool is named mcp__{server}__{tool} as in Codex. A server that fails to start
 * leaves one warning in the work log and the run continues without it.
 */
export async function userMcpServers(o: {
  /** Names the harness already defines for this run. */
  reserved: string[];
  signal: AbortSignal;
}): Promise<{
  tools: (ctx: PiToolContext) => AgentTool[];
  close: () => Promise<void>;
}> {
  const file = join(
    process.env.CODEX_HOME || join(homedir(), ".codex"),
    "config.toml",
  );
  const warnings: string[] = [];
  let servers: Record<string, unknown> = {};
  try {
    servers = codexConfig.parse(
      parse(await readFile(file, "utf8")),
    ).mcp_servers;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      warnings.push(
        "Couldn’t read the MCP servers in the Codex config.toml, so this run continues without them.",
      );
  }
  const attempts = Object.entries(servers).flatMap(([name, raw]) => {
    const config = serverConfig.safeParse(raw);
    if (!config.success) {
      warnings.push(
        `MCP server "${name}" has an invalid configuration, so this run continues without it.`,
      );
      return [];
    }
    if (!config.data.enabled) return [];
    return [
      connect(name, config.data, o.signal).catch((error: unknown) => {
        warnings.push(
          `MCP server "${name}" didn’t start, so this run continues without it. ${failureMessage(config.data, error)}`,
        );
        return undefined;
      }),
    ];
  });
  const connected = (await Promise.all(attempts)).filter(
    (server) => server !== undefined,
  );
  const close = async () => {
    await Promise.all(connected.map((s) => s.client.close().catch(() => {})));
  };
  if (o.signal.aborted) {
    await close();
    o.signal.throwIfAborted();
  }
  const taken = new Set(o.reserved);
  const entries = connected.flatMap((server) =>
    offered(server).flatMap((tool) => {
      const name = qualifiedName(server.name, tool.name);
      if (taken.has(name)) return [];
      taken.add(name);
      return [{ server, tool, name }];
    }),
  );
  const tools = (ctx: PiToolContext) => {
    for (const message of warnings) ctx.record.notify("warning", { message });
    const allowed = ctx.planMode
      ? entries.filter(({ tool }) => tool.annotations?.readOnlyHint === true)
      : entries;
    return allowed.map(
      ({ server, tool, name }): AgentTool => ({
        name,
        label: tool.title ?? tool.annotations?.title ?? tool.name,
        description: tool.description ?? tool.name,
        parameters: Type.Unsafe<Record<string, unknown>>(
          providerSchema(tool.inputSchema),
        ),
        execute: async (callId, args, signal) => {
          const secrets = secretValues(server.config);
          const item = {
            id: callId,
            type: "mcpToolCall",
            server: server.name,
            tool: tool.name,
            arguments: redact(args, secrets),
          };
          const stop = AbortSignal.any([
            ctx.signal,
            ...(signal ? [signal] : []),
          ]);
          const mode = server.config.tools[tool.name]?.approval_mode;
          // Codex asks before a tool that may change something, unless the
          // configuration approves it or the run has full access (04 5-3).
          const ask =
            ctx.permission === "ask" &&
            mode !== "approve" &&
            (mode === "prompt" || tool.annotations?.readOnlyHint !== true);
          if (ask) {
            const { decision } = await ctx.approve({
              method: "mcpServer/elicitation/request",
              serverName: server.name,
              mode: "form",
              message: `Allow the ${server.name} MCP server to run tool "${tool.name}"?`,
              requestedSchema: { type: "object", properties: {} },
              _meta: { codex_approval_kind: "mcp_tool_call" },
            });
            if (decision !== "accept" && decision !== "acceptForSession")
              throw new Error("The user declined this tool call.");
          }
          const started = Date.now();
          ctx.record.started({
            ...item,
            status: "inProgress",
            result: null,
            error: null,
          });
          const finish = (fields: Record<string, unknown>) =>
            ctx.record.completed({
              ...item,
              ...fields,
              durationMs: Date.now() - started,
            });
          let answer: Awaited<ReturnType<Client["callTool"]>>;
          try {
            answer = await server.client.callTool(
              {
                name: tool.name,
                arguments: z.record(z.string(), z.unknown()).parse(args),
              },
              undefined,
              {
                signal: stop,
                timeout: server.config.tool_timeout_sec * 1000,
              },
            );
          } catch (error) {
            const message = failureMessage(server.config, error);
            finish({ status: "failed", result: null, error: { message } });
            throw new Error(message);
          }
          const content = z
            .array(z.looseObject({ type: z.string() }))
            .catch([])
            .parse(redact(answer.content, secrets));
          const text = content
            .flatMap((c) =>
              c.type === "text" && typeof c.text === "string" ? [c.text] : [],
            )
            .join("\n");
          finish(
            answer.isError
              ? { status: "failed", result: null, error: { message: text } }
              : {
                  status: "completed",
                  result: {
                    content,
                    structuredContent: redact(
                      answer.structuredContent ?? null,
                      secrets,
                    ),
                  },
                  error: null,
                },
          );
          if (answer.isError) throw new Error(text || "The tool call failed.");
          return { content: modelContent(content), details: undefined };
        },
      }),
    );
  };
  return { tools, close };
}
