import { channels, threads } from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import { dataBranchCommands } from "@work-system/protocol/data-branches";
import { issueIdentifier } from "@work-system/protocol/projects";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { CommandError, type Registry } from "../../registry.ts";
import { visiblePost } from "../conversations/access.ts";
import { branchChanges } from "../structured-data/branch-changes.ts";
import { readableBuiltin } from "../structured-data/builtin-access.ts";
import { readableOpenDataPull } from "./data-only-pulls.ts";
import { isNewTable } from "./data-pull-table-create.ts";
import { issueContext } from "./issues.ts";
import { externalPullAccess, rdbIds } from "./pull-rdb-access.ts";

// The app adds the device's branches to these issues for the branch list (08 DV-10).
export function registerDataBranches(registry: Registry) {
  registry.register(
    dataBranchCommands.verifyCreatedTables,
    async (input, ctx) => {
      if (
        input.memberId !== ctx.actor.memberId ||
        input.rdb !== ctx.actor.workspaceId
      )
        throw new CommandError(
          "forbidden",
          "The desktop registration changed.",
          403,
        );
      const changes = await branchChanges(
        { ...input, local_changes: [] },
        ctx,
        undefined,
        "write",
      );
      const published = new Map(
        changes.filter(isNewTable).map((c) => [c.id, c]),
      );
      for (const ref of input.tables) {
        const definition = published.get(ref.id);
        if (
          !definition ||
          definition.version !== ref.version ||
          definition.targetId !== ref.targetId ||
          definition.schemaName !== ref.schema ||
          definition.tableName !== ref.table
        )
          throw new CommandError(
            "conflict",
            "The Issue table has changed.",
            409,
          );
      }
      return { verified: true as const };
    },
  );
  registry.register(dataBranchCommands.list, async (_input, ctx) => {
    const pulls = await ctx.db
      .select({
        issueId: dataOnlyPulls.issueId,
        pullId: dataOnlyPulls.threadId,
        changes: dataOnlyPulls.changes,
      })
      .from(dataOnlyPulls)
      .innerJoin(threads, eq(threads.id, dataOnlyPulls.threadId))
      .innerJoin(channels, eq(channels.id, threads.channelId))
      .where(
        and(
          eq(channels.workspaceId, ctx.actor.workspaceId),
          eq(threads.type, "pr"),
          eq(threads.isPrivate, false),
          isNull(threads.deletedAt),
          visiblePost(ctx.actor.memberId),
          inArray(dataOnlyPulls.state, ["draft", "open"]),
          sql`jsonb_array_length(${dataOnlyPulls.changes}) > 0`,
        ),
      )
      .orderBy(desc(threads.createdAt));
    const builtin = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
    const readable = new Map<string, boolean>();
    const canRead = async (rdbId: string) => {
      if (rdbId === ctx.actor.workspaceId) return !!builtin;
      if (!readable.has(rdbId)) {
        const access = await externalPullAccess(ctx, rdbId);
        readable.set(rdbId, !!access && access.status !== "archived");
      }
      return readable.get(rdbId) === true;
    };
    const issues = [];
    for (const pull of pulls) {
      const databases = await Promise.all(rdbIds(pull.changes).map(canRead));
      if (!databases.some(Boolean)) continue;
      let issue: Awaited<ReturnType<typeof issueContext>>;
      try {
        issue = await issueContext(ctx, pull.issueId);
      } catch (error) {
        if (error instanceof CommandError && [403, 404].includes(error.status))
          continue;
        throw error;
      }
      if (!issue.row) continue;
      const open = await readableOpenDataPull(ctx, issue.thread);
      if (open?.threadId !== pull.pullId) continue;
      issues.push({
        threadId: issue.row.threadId,
        identifier: issueIdentifier(issue.project.identifier, issue.row.number),
        title: issue.row.title,
        pullRequestId: pull.pullId,
      });
    }
    return { issues };
  });
}
