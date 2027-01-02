import type { Database } from "@work-system/db";
import { cloudAgentRuntimeCommands as r } from "@work-system/protocol/cloud-agents";
import { z } from "zod";
import { commandFailure } from "../../commands.js";
import { CommandError, type Registry } from "../../registry.ts";
import type { RequestState } from "../account/auth.ts";
import {
  EventsError,
  eventDefinitions,
  subscribe,
  unsubscribe,
} from "./events.ts";
import { cloudAgentOrigin } from "./index.ts";
import { oauthAgent, oauthScope, resourceMetadataPath } from "./oauth.ts";
import { runCloudAgentCommand } from "./runtime.ts";

// The read-only MCP a cloud Agent's service connects to with an OAuth token
// (04 9-17, P-271). It is stateless Streamable HTTP with JSON responses: each
// POST carries its token, and no session ID is issued. It offers the pending
// mentions, the discussion of one, and the mention.requested event. Replies
// stay with the Agent's CLI.
const protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];

const tools = [
  {
    name: "list_pending_mentions",
    command: r.listMentions.name,
    title: "List pending mentions",
    description:
      "List pending mentions and thread follow-ups, oldest first. Each has a requestId.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "read_discussion",
    command: r.getMentionContext.name,
    title: "Read a mention's discussion",
    description:
      "Read a mention or follow-up by requestId. Check the discussion before deciding whether to act.",
    inputSchema: {
      type: "object",
      properties: { requestId: { type: "string", format: "uuid" } },
      required: ["requestId"],
      additionalProperties: false,
    },
  },
] as const;

// A JSON-RPC request. Notifications have no id and get no answer.
const rpcRequest = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
});
type Outcome =
  | { result: unknown }
  | { error: { code: number; message: string; data?: { reason: string } } };

const rpcError = (code: number, message: string): Outcome => ({
  error: { code, message },
});

function unauthorized(origin: string, invalid: boolean) {
  const challenge = [
    `Bearer resource_metadata="${origin}${resourceMetadataPath}"`,
    `scope="${oauthScope}"`,
    ...(invalid ? ['error="invalid_token"'] : []),
  ].join(", ");
  return Response.json(
    { error: invalid ? "invalid_token" : "unauthorized" },
    { status: 401, headers: { "www-authenticate": challenge } },
  );
}

function instructions(alias: string) {
  return [
    `You are the cloud agent @${alias} in a Work System workspace. Members mention you to ask for help in a discussion.`,
    "Subscribe to mention.requested for direct mentions and new replies in those threads. Check list_pending_mentions for missed events. Read each request with read_discussion and skip completed ones.",
    "A followUp is a notification. Decide from context whether anyone needs you. Stay quiet in exchanges between other people. This server only reads. Use the Work System CLI to reply, react or take a requested action. Run work-system done {requestId} after a reaction or if no reply is needed. Leave failed actions pending.",
  ].join("\n");
}

export async function cloudAgentMcpResponse(
  request: Request,
  state: RequestState,
  db: Database,
  registry: Registry,
) {
  const origin = cloudAgentOrigin();
  if (!origin)
    return Response.json(
      { error: { code: "not_found", message: "Endpoint not found." } },
      { status: 404 },
    );
  const token = state.headers
    .get("authorization")
    ?.match(/^Bearer ([A-Za-z0-9_-]+)$/i)?.[1];
  if (!token) return unauthorized(origin, false);
  const signedIn = await db.transaction((tx) => oauthAgent(tx, token));
  if (!signedIn) return unauthorized(origin, true);
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { allow: "POST" } });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
      { status: 400 },
    );
  }
  const messages = Array.isArray(body) ? body : [body];

  async function callTool(params: Record<string, unknown>): Promise<Outcome> {
    const tool = tools.find((entry) => entry.name === params.name);
    if (!tool) return rpcError(-32602, "Unknown tool.");
    try {
      const value = await db.transaction(async (tx) => {
        const agent = await oauthAgent(tx, token ?? "");
        if (!agent)
          throw new CommandError(
            "unauthorized",
            "This agent was disconnected.",
            401,
          );
        return runCloudAgentCommand(
          db,
          tx,
          registry,
          state,
          agent,
          tool.command,
          params.arguments ?? {},
          [],
        );
      });
      const structured =
        tool.command === r.listMentions.name
          ? { mentions: r.listMentions.output.parse(value).mentions }
          : r.getMentionContext.output.parse(value);
      return {
        result: {
          content: [{ type: "text", text: JSON.stringify(structured) }],
          structuredContent: structured,
        },
      };
    } catch (error) {
      const failure = commandFailure(error);
      return {
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: { code: failure.code, message: failure.message },
              }),
            },
          ],
        },
      };
    }
  }

  async function handle(method: string, params: Record<string, unknown>) {
    if (method === "initialize") {
      const asked = String(params.protocolVersion ?? "");
      return {
        result: {
          protocolVersion: protocolVersions.includes(asked)
            ? asked
            : protocolVersions[0],
          capabilities: { tools: {}, events: {} },
          serverInfo: {
            name: "work_system",
            title: "Work System",
            version: "0.1",
          },
          instructions: instructions(signedIn?.agent.alias ?? ""),
        },
      };
    }
    if (method === "ping") return { result: {} };
    if (method === "tools/list")
      return {
        result: {
          tools: tools.map(({ command: _, ...tool }) => ({
            ...tool,
            annotations: {
              readOnlyHint: true,
              destructiveHint: false,
              idempotentHint: true,
              openWorldHint: false,
            },
          })),
        },
      };
    if (method === "tools/call") return callTool(params);
    if (method === "events/list")
      return { result: { events: eventDefinitions } };
    if (method === "events/subscribe" || method === "events/unsubscribe") {
      const agent = signedIn?.agent;
      if (!agent) return rpcError(-32001, "Unauthorized.");
      try {
        return {
          result:
            method === "events/subscribe"
              ? await subscribe(db, state.secret, agent, params)
              : await unsubscribe(db, agent, params),
        };
      } catch (error) {
        if (!(error instanceof EventsError)) throw error;
        return {
          error: {
            code: error.code,
            message: error.message,
            ...(error.reason && { data: { reason: error.reason } }),
          },
        };
      }
    }
    return rpcError(-32601, "Method not found.");
  }

  const answers = [];
  for (const message of messages) {
    const parsed = rpcRequest.safeParse(message);
    if (!parsed.success) continue;
    const { id, method, params } = parsed.data;
    answers.push({ jsonrpc: "2.0", id, ...(await handle(method, params)) });
  }
  if (!answers.length) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(body) ? answers : answers[0], {
    headers: { "cache-control": "no-store" },
  });
}
