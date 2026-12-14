import { z } from "zod";
import { cloudAgentService } from "./cloud-agents.ts";
import { defineCommand } from "./command.ts";

// The consent page of the OAuth authorization server for a cloud Agent's
// read-only MCP (04 9-17, P-271). The member signs in and allows one of their
// own connected cloud Agents. The request handle comes from the page address.
const request = z.string().min(32).max(128);

export const cloudAgentAuthorizationCommands = {
  get: defineCommand({
    name: "cloudAgentAuthorization.get",
    description:
      "Read an OAuth authorization request and the cloud Agents the member can allow it for",
    input: z.strictObject({ request }),
    output: z.object({
      client: z.object({ name: z.string(), host: z.string() }),
      workspaceName: z.string(),
      expiresAt: z.string(),
      // Connected Agents the signed-in member added. Others can't be chosen.
      agents: z.array(
        z.object({
          id: z.uuid(),
          alias: z.string(),
          service: cloudAgentService,
        }),
      ),
    }),
  }),
  allow: defineCommand({
    name: "cloudAgentAuthorization.allow",
    description:
      "Allow an OAuth authorization request for one of the member's cloud Agents",
    input: z.strictObject({ request, agentId: z.uuid() }),
    output: z.object({ redirectTo: z.string() }),
  }),
  deny: defineCommand({
    name: "cloudAgentAuthorization.deny",
    description: "Decline an OAuth authorization request",
    input: z.strictObject({ request }),
    output: z.object({ redirectTo: z.string() }),
  }),
};
