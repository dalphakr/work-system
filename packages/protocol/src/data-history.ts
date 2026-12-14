import { z } from "zod";
import { cloudAgentAuthor } from "./cloud-agent-author.ts";
import { defineCommand } from "./command.ts";
import { dataChange } from "./data-pulls.ts";

const cursor = z.strictObject({
  createdAt: z.iso.datetime({ offset: true }),
  id: z.uuid(),
});
export const dataHistoryEntry = z.object({
  id: z.uuid(),
  rdbId: z.uuid(),
  actor: z.object({
    id: z.string(),
    name: z.string(),
    avatarSrc: z.string().optional(),
    // A member applied it by allowing this cloud Agent's request (P-269). The
    // name is the Agent's alias. Earlier servers omit the field.
    cloudAgent: cloudAgentAuthor.extend({ connectedBy: z.string() }).optional(),
    // The member who allowed the Agent's request, shown on the entry.
    allowedBy: z.object({ id: z.string(), name: z.string() }).optional(),
  }),
  createdAt: cursor.shape.createdAt,
  source: z.enum(["apply", "pull_request"]),
  pullRequest: z.object({ id: z.string(), title: z.string() }).nullable(),
  changes: z.array(dataChange),
  // The recording Agent's name by change ID (08 DA-06).
  recordedAgentNames: z.record(z.uuid(), z.string().min(1)).optional(),
});
const historyWithRevertStatus = dataHistoryEntry.extend({
  revertBlockedReason: z.string().min(1).optional(),
  revertBlockedByUnkeptData: z.literal(true).optional(),
});

export const dataHistoryCommands = {
  get: defineCommand({
    name: "dataHistory.get",
    description: "Read one complete applied change in a readable database",
    input: z.strictObject({ rdb: z.string().min(1), id: z.uuid() }),
    output: historyWithRevertStatus,
    agentReadable: true,
  }),
  list: defineCommand({
    name: "dataHistory.list",
    description:
      "List applied database changes, newest first, optionally for a schema or table",
    input: z.strictObject({
      rdb: z.string().min(1),
      schema: z.string().min(1).optional(),
      table: z.string().min(1).optional(),
      cursor: cursor.nullish(),
      includeRevertStatus: z.literal(true).optional(),
    }),
    output: z.object({
      items: z.array(historyWithRevertStatus),
      nextCursor: cursor.nullable(),
    }),
    agentReadable: true,
  }),
};
