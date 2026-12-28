import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { Database } from "@work-system/db";
import {
  actionCallId,
  agentToolName,
  confirmReason,
  mayTakeTwoSteps,
  toolApprovalMeta,
  toolCommandMeta,
} from "@work-system/protocol/agent-runs";
import {
  trackContextMeta,
  tracksContext,
} from "@work-system/protocol/tracked-tools";
import { z } from "zod";
import { agentCommands } from "./agent-commands.ts";
import { agentTool } from "./agent-tool-notes.ts";
import { commandFailure, execute } from "./commands.js";
import { principal, type RequestState } from "./modules/account/auth.js";
import { CommandError, type Registry } from "./registry.js";

const strippedAgentFields: Record<string, readonly string[]> = {
  "rdb.update": ["connection"],
  "rdb.reconnect": ["connection"],
  "aiModel.create": ["apiKey", "grant", "loginId"],
  "aiModel.connect": ["apiKey"],
  "aiModel.update": ["apiKey", "grant"],
};

export async function mcpResponse(
  request: Request,
  state: RequestState,
  db: Database,
  registry: Registry,
) {
  await db.transaction((tx) => principal(tx, state, true));
  const server = new Server(
    { name: "work_system", version: "0.1" },
    { capabilities: { tools: {} } },
  );
  const entries = Array.from(agentCommands, ([command, access]) => {
    const definition = registry.commands.get(command)?.definition;
    if (!definition) throw new Error(`Unknown Agent command: ${command}`);
    return {
      name: agentToolName(command),
      definition,
      access,
    };
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: entries.map(({ name, definition, access }) => {
      const schema = z.toJSONSchema(definition.input, {
        io: "input",
        unrepresentable: "any",
      });
      if (access === "approval") {
        schema.properties = {
          ...schema.properties,
          callId: z.toJSONSchema(actionCallId),
        };
        const stripped = strippedAgentFields[definition.name];
        if (stripped) {
          for (const field of stripped) delete schema.properties[field];
          if (schema.required)
            schema.required = schema.required.filter(
              (field) => !stripped.includes(field),
            );
        }
        schema.required = [...(schema.required ?? []), "callId"];
      }
      // 04 9-15: the second call of a two-step action repeats the input with
      // the token from the first call and the owner's request it follows.
      if (mayTakeTwoSteps(definition.name)) {
        schema.properties = {
          ...schema.properties,
          confirm_token: {
            type: "string",
            description:
              "The confirm_token from the first call's confirmation_required error.",
          },
          reason: {
            ...z.toJSONSchema(confirmReason),
            description: "Which of the owner's requests this action follows.",
          },
        };
      }
      return {
        name,
        ...agentTool(definition.name, definition.description),
        inputSchema: { ...schema, type: "object" },
        _meta: {
          [toolCommandMeta]: definition.name,
          ...(tracksContext(definition.name) && {
            [trackContextMeta]: true,
          }),
          ...(access === "approval" && { [toolApprovalMeta]: "preview" }),
        },
      };
    }),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const tool = entries.find(
      (entry) =>
        entry.name === params.name ||
        entry.definition.name.replaceAll(".", "_") === params.name,
    );
    try {
      if (!tool) throw new CommandError("not_found", "Tool not found.", 404);
      if (
        tracksContext(tool.definition.name) &&
        Object.hasOwn(params.arguments ?? {}, "runId")
      )
        throw new CommandError("invalid_input", "Do not supply a run ID.");
      const value = await execute(
        db,
        registry,
        tool.definition.name,
        params.arguments ?? {},
        state,
        true,
      );
      return { content: [{ type: "text", text: JSON.stringify(value) }] };
    } catch (error) {
      const e = commandFailure(error);
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: {
                code: e.code,
                message: e.message,
                ...(e.httpDetails?.statement_index && {
                  sqlstate: e.httpDetails.sqlstate,
                  statement_index: e.httpDetails.statement_index,
                  line: e.httpDetails.line,
                  position: e.httpDetails.position,
                }),
                ...(e.httpDetails?.reason && { reason: e.httpDetails.reason }),
                ...(e.httpDetails?.confirm_token && {
                  confirm_token: e.httpDetails.confirm_token,
                  effect: e.httpDetails.effect,
                }),
                ...(e.httpDetails?.memberIds && {
                  memberIds: e.httpDetails.memberIds,
                }),
                ...(e.httpDetails?.inputIssues && {
                  issues: e.httpDetails.inputIssues,
                }),
                ...(e.httpDetails?.validationErrors && {
                  validationErrors: e.httpDetails.validationErrors,
                }),
              },
            }),
          },
        ],
      };
    }
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
