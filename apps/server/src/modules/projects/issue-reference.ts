import { projectIssues, projects } from "@work-system/db/schema/projects";
import type { issueCommands } from "@work-system/protocol/projects";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { missing } from "../conversations/access.ts";

export async function issueThreadId(
  ctx: CommandContext,
  input: z.output<typeof issueCommands.get.input>,
) {
  if (input.threadId) return input.threadId;
  const match = /^([A-Z][A-Z0-9]{1,9})-(\d+)$/.exec(
    input.identifier?.trim().toUpperCase() ?? "",
  );
  const prefix = match?.[1];
  const number = Number(match?.[2]);
  if (!prefix || !Number.isInteger(number) || number < 1 || number > 2147483647)
    return missing();
  const [issue] = await ctx.db
    .select({ threadId: projectIssues.threadId })
    .from(projectIssues)
    .innerJoin(projects, eq(projects.id, projectIssues.projectId))
    .where(
      and(
        eq(projects.workspaceId, ctx.actor.workspaceId),
        eq(projects.identifier, prefix),
        eq(projectIssues.number, number),
      ),
    );
  // Both callers check the resolved thread with their usual access rules.
  return issue?.threadId ?? missing();
}
