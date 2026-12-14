import { fixedRowSource } from "@work-system/db/fixed-row-source";
import { threads } from "@work-system/db/schema/conversations";
import {
  dataApplyRequests,
  dataOnlyPulls,
  dataPullRdbApply,
  dataPullUploads,
} from "@work-system/db/schema/data-pulls";
import { threadPullDirectory } from "@work-system/db/schema/issue-pull-directory";
import { projectPulls } from "@work-system/db/schema/projects";
import { dataChange } from "@work-system/protocol/data-pulls";
import {
  dropsSchema,
  editsSchema,
  parsedSchemaRename,
  type ResolvedBranchSchema,
} from "@work-system/protocol/schema-edit";
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { visiblePost } from "../conversations/access.ts";
import { issueContext } from "../projects/issues.ts";
import { readableBuiltin } from "./builtin-access.ts";
import { externalDetail, externalMembershipTarget } from "./external-rdb.ts";
import type { QueryRuntime } from "./query.ts";

type BranchInput = {
  rdb: string;
  schema?: string;
  branch: string;
  local_changes: unknown[];
  publishedPull?: { id: string; version: number };
};
export async function branchChanges(
  input: BranchInput,
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  intent: "read" | "write" | "move",
  databaseNotFound = "Database not found.",
  // external: the caller calculates on an external RDB too (08 DX-05, P-311).
  options?: { allowSchemaRename?: boolean; external?: boolean },
) {
  const rdb = ctx.actor.workspaceId;
  if (options?.external && input.rdb !== "workspace" && input.rdb !== rdb)
    return (await externalBranch(ctx, input, runtime, intent, options)).changes;
  if (input.rdb !== "workspace" && input.rdb !== rdb)
    throw new CommandError("not_found", databaseNotFound, 404);
  const access = await readableBuiltin(ctx, rdb, false);
  if (!access || (runtime && runtime.workspaceId !== rdb))
    throw new CommandError("not_found", databaseNotFound, 404);
  if (
    !access.summary.my_role &&
    (intent !== "read" || input.local_changes.length)
  )
    throw new CommandError("forbidden", "Join the database to edit it.", 403);
  if (input.branch === "original") {
    if (intent !== "read" && access.summary.require_review)
      throw new CommandError(
        "review_required",
        "Use an Issue branch to make this change.",
        409,
      );
  }
  const changes = await collectBranchChanges(input, ctx, intent, rdb);
  checkSchemaEdits(input, changes, rdb, intent, options);
  return changes;
}

// A dropped schema (and, for operations that don't replay schema renames,
// a renamed schema) blocks further writes on this branch.
function checkSchemaEdits(
  input: BranchInput,
  changes: readonly z.infer<typeof dataChange>[],
  rdb: string,
  intent: "read" | "write" | "move",
  options?: { allowSchemaRename?: boolean },
) {
  if (
    intent === "write" &&
    input.schema !== undefined &&
    (options?.allowSchemaRename
      ? dropsSchema(changes, rdb, input.schema)
      : editsSchema(changes, rdb, input.schema))
  )
    throw new CommandError(
      "conflict",
      "This branch renames or deletes the schema.",
      409,
    );
}

/**
 * The branch of an external RDB with the same access rules as the built-in
 * one: reading the original needs access only, edits and device changes need
 * participation, and a direct original edit needs Require review off.
 * Whether the connection may write is checked on the table itself.
 */
export async function externalBranch(
  ctx: CommandContext,
  input: BranchInput,
  runtime: QueryRuntime | undefined,
  intent: "read" | "write" | "move",
  options?: { allowSchemaRename?: boolean },
) {
  if (
    ctx.pluginSqlView ||
    (runtime && runtime.workspaceId !== ctx.actor.workspaceId)
  )
    throw new CommandError("not_found", "Database not found.", 404);
  const db = await externalMembershipTarget(ctx, input.rdb, false);
  if (!db.role && (intent !== "read" || input.local_changes.length))
    throw new CommandError("forbidden", "Join the database to edit it.", 403);
  const { require_review: requireReview } = await externalDetail(ctx, db.id);
  if (input.branch === "original" && intent !== "read" && requireReview)
    throw new CommandError(
      "review_required",
      "Use an Issue branch to make this change.",
      409,
    );
  const changes = await collectBranchChanges(input, ctx, intent, db.id);
  checkSchemaEdits(input, changes, db.id, intent, options);
  return { rdb: db.id, requireReview, changes };
}

/**
 * Collect changes belonging to `resolved`'s schema in effective branch order,
 * advancing the active schema name along `resolved`'s rename chain.
 */
export function changesInSchemaChain(
  changes: readonly z.infer<typeof dataChange>[],
  rdb: string,
  resolved: ResolvedBranchSchema,
) {
  let active = resolved.physical;
  const expectedOid = resolved.status === "renamed" ? resolved.oid : undefined;
  const matched: z.infer<typeof dataChange>[] = [];
  for (const c of changes) {
    if (c.rdbId !== rdb) continue;
    const ren = parsedSchemaRename(c);
    if (ren) {
      if (
        ren.schemaName === active &&
        (expectedOid === undefined || ren.before.oid === expectedOid)
      ) {
        matched.push(c);
        active = ren.after.name;
      }
      continue;
    }
    if ("schemaName" in c && c.schemaName === active) matched.push(c);
  }
  return matched;
}

// Callers must establish read/write access to this canonical RDB first.
export async function collectBranchChanges(
  input: BranchInput,
  ctx: CommandContext,
  intent: "read" | "write" | "move",
  rdb: string,
) {
  const accepted = new Map<string, number>();
  let publishedChanges: z.infer<typeof dataChange>[] = [];
  if (input.branch !== "original") {
    const issue = await issueContext(ctx, input.branch);
    if (!issue.row || (intent !== "read" && issue.thread.deletedAt))
      throw new CommandError("not_found", "Issue not found.", 404);
    let scopedPull: ReturnType<typeof inArray> | undefined;
    if (ctx.pluginSqlView) {
      const source = async (table: string) =>
        fixedRowSource(
          ctx.db,
          ctx.actor,
          currentRequest().sessionId,
          { schema: "work_system", table },
          ctx.pluginSqlView,
        );
      const issues = await source("issues");
      if (
        !(
          await issues.query(
            sql`select 1 from work_system.issues where id=${input.branch}`,
          )
        ).length
      )
        throw new CommandError("not_found", "Issue not found.", 404);
      await source("pull_requests");
      scopedPull = inArray(
        threads.id,
        ctx.db.select({ id: threadPullDirectory.id }).from(threadPullDirectory),
      );
    }
    const [pull, other] = await ctx.db
      .select({
        parent: threads.parentThreadId,
        channel: threads.channelId,
        dataIssue: dataOnlyPulls.issueId,
        dataState: dataOnlyPulls.state,
        version: dataOnlyPulls.version,
        fileId: projectPulls.threadId,
        fileIssue: projectPulls.issueId,
        fileProject: projectPulls.projectId,
        fileVersion: projectPulls.dataVersion,
        fileState: projectPulls.state,
        changes: dataOnlyPulls.changes,
        applied: sql<boolean>`exists(select from ${dataPullRdbApply} where ${dataPullRdbApply.pullId}=${dataOnlyPulls.threadId}
          and ${dataPullRdbApply.rdbId}=${rdb} and ${dataPullRdbApply.state}='applied')`,
        // The published version and the ACKs subtracted from the device must
        // come from the same snapshot, including during a concurrent upload.
        uploads: input.local_changes.length
          ? sql<unknown>`(
          select coalesce(jsonb_agg(${dataPullUploads.accepted}), '[]'::jsonb)
          from ${dataPullUploads}
          where ${dataPullUploads.pullId}=${dataOnlyPulls.threadId}
            and ${dataPullUploads.memberId}=${ctx.actor.memberId}
        )`
          : sql<unknown>`'[]'::jsonb`,
      })
      .from(threads)
      .leftJoin(dataOnlyPulls, eq(dataOnlyPulls.threadId, threads.id))
      .leftJoin(projectPulls, eq(projectPulls.threadId, threads.id))
      .where(
        and(
          or(
            and(
              eq(dataOnlyPulls.issueId, issue.row.threadId),
              inArray(dataOnlyPulls.state, ["open", "draft"]),
            ),
            and(
              eq(projectPulls.issueId, issue.row.threadId),
              gt(projectPulls.dataVersion, 0),
              inArray(projectPulls.state, ["open", "draft", "files_merged"]),
            ),
          ),
          isNull(threads.deletedAt),
          visiblePost(ctx.actor.memberId),
          scopedPull,
          input.publishedPull && eq(threads.id, input.publishedPull.id),
        ),
      )
      .limit(2);
    if (pull) {
      if (
        other ||
        (input.publishedPull && pull.version !== input.publishedPull.version) ||
        pull.parent !== issue.row.threadId ||
        pull.channel !== issue.thread.channelId ||
        pull.dataIssue !== issue.row.threadId ||
        (pull.fileId &&
          (pull.fileProject !== issue.project.id ||
            pull.fileIssue !== pull.dataIssue ||
            pull.fileVersion !== pull.version ||
            pull.dataState !==
              (pull.fileState === "files_merged" ? "open" : pull.fileState)))
      )
        throw new CommandError(
          "invalid_input",
          "This preview cannot replay the Issue's data changes yet.",
        );
      publishedChanges = z
        .array(dataChange)
        .parse(pull.changes)
        .filter((c) => c.rdbId === rdb);
      if (input.local_changes.length) {
        for (const c of publishedChanges)
          if (c.recordedBy === ctx.actor.memberId)
            accepted.set(c.id, Math.max(c.version, accepted.get(c.id) ?? 0));
        const uploads = z
          .array(z.array(z.object({ id: z.uuid(), version: z.int() })))
          .parse(pull.uploads);
        for (const receipt of uploads)
          for (const c of receipt)
            accepted.set(c.id, Math.max(c.version, accepted.get(c.id) ?? 0));
      }
      if (pull.applied) publishedChanges = [];
    }
  }
  if (intent === "write" && input.schema === "work_system")
    throw new CommandError("read_only", "Product views are read-only.", 403);
  const localSchema = z.array(dataChange);
  const local = (
    intent === "move" ? localSchema : localSchema.max(10000)
  ).parse(input.local_changes);
  if (local.some((c) => c.rdbId !== rdb || c.recordedBy !== ctx.actor.memberId))
    throw new CommandError(
      "invalid_input",
      "Choose this member's local changes.",
    );
  if (input.branch === "original" && local.length) {
    // A committed apply can precede the device ACK. Match the exact device
    // revision; a later edit of the same change must still be replayed.
    const wanted = local.map(({ id, version }) => ({ id, version }));
    const receipts = await ctx.db.execute<{ id: string; version: string }>(sql`
      select distinct wanted.id, wanted.version::text as version
      from ${dataApplyRequests}
      cross join lateral pg_catalog.jsonb_to_recordset(${dataApplyRequests.result}->'accepted')
        as ack(id text, version bigint)
      join pg_catalog.jsonb_to_recordset(${JSON.stringify(wanted)}::jsonb)
        as wanted(id text, version bigint) using (id, version)
      where ${dataApplyRequests.rdbId} = ${rdb}
        and ${dataApplyRequests.memberId} = ${ctx.actor.memberId}
        and ${dataApplyRequests.result}->>'state' = 'applied'`);
    const acknowledged = new Set(receipts.map((c) => `${c.id}/${c.version}`));
    return local
      .filter((c) => !acknowledged.has(`${c.id}/${c.version}`))
      .sort((a, b) => a.seq - b.seq);
  }
  return [
    ...publishedChanges.sort((a, b) => a.seq - b.seq),
    ...local
      .filter((c) => (accepted.get(c.id) ?? 0) < c.version)
      .sort((a, b) => a.seq - b.seq),
  ];
}
