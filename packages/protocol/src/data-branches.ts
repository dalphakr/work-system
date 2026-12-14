import { z } from "zod";
import { defineCommand } from "./command.ts";
import { createdTableRef } from "./data-pulls.ts";

const id = z.string().min(1).max(160);

/** An issue whose open pull request has data changes (08 DV-10). */
export const dataBranchIssue = z.strictObject({
  threadId: id,
  identifier: z.string(),
  title: z.string(),
  pullRequestId: id,
});

export const dataBranchCommands = {
  verifyCreatedTables: defineCommand({
    name: "dataBranch.verifyCreatedTables",
    description:
      "Confirm published table definitions before recording local rows",
    input: z.strictObject({
      rdb: z.uuid(),
      branch: z.uuid(),
      memberId: z.uuid(),
      tables: z
        .array(
          createdTableRef.extend({ schema: z.string(), table: z.string() }),
        )
        .min(1)
        .max(10000),
    }),
    output: z.strictObject({ verified: z.literal(true) }),
  }),
  list: defineCommand({
    name: "dataBranch.list",
    description:
      "List the visible issues with an open pull request that has data changes",
    input: z.strictObject({}),
    output: z.strictObject({ issues: z.array(dataBranchIssue) }),
    agentReadable: true,
  }),
};
