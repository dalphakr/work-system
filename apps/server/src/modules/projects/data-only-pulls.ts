import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  applyAndIdentifyOriginalInserts,
  OriginalInsertError,
} from "@work-system/db/apply-original-inserts";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import { members, workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullHistory,
  dataPullRdbApply,
  dataPullResolutions,
  dataPullReviews,
  dataPullStateActivity,
  dataPullUploads,
} from "@work-system/db/schema/data-pulls";
import {
  issueCompletionMerges,
  projectPulls,
} from "@work-system/db/schema/projects";
import { observeSchemaCreate } from "@work-system/db/schema-create";
import {
  observeSchemaEdit,
  SchemaContentsError,
  SchemaOwnerError,
} from "@work-system/db/schema-edit";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import type { Baselines } from "@work-system/db/table-column-add";
import {
  type applyOriginalNarrow,
  expandVersionRuns,
} from "@work-system/db/table-column-drop";
import type { OverlaySchemaResolution } from "@work-system/db/table-create-preview";
import type { conversationCommands } from "@work-system/protocol/conversations";
import {
  dataChange,
  type dataOnlyReviewInput,
  dataPullCommands,
} from "@work-system/protocol/data-pulls";
import { countDataRows } from "@work-system/protocol/data-row-count";
import {
  foldRowChange,
  isRowChange,
  lifetime,
  orderRowChanges,
  RowChainConflict,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import type {
  attachFiles,
  createMixed,
} from "@work-system/protocol/mixed-pull";
import {
  schemaAtRenameEnd,
  traceSchemaRenames,
} from "@work-system/protocol/schema-edit";
import {
  columnDependencyKey,
  columnDependencyOrder,
  recordedColumnAdd,
} from "@work-system/protocol/table-column-add";
import { validTableTargetSequence } from "@work-system/protocol/table-rename";
import { and, desc, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import { z } from "zod";
import { context } from "../../context.ts";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import {
  membership,
  requireThread,
  visiblePost,
} from "../conversations/access.ts";
import { authenticatedCloudAgent } from "../conversations/cloud-agent-access.ts";
import {
  notifyPullActivities,
  notifyPullDataUpdated,
  notifyReview,
} from "../conversations/pull-notifications.ts";
import { postThread } from "../conversations/threads.ts";
import {
  applyWitnessedChange,
  createCascadeApplyContext,
} from "../structured-data/apply-row.ts";
import { applyStructureChange } from "../structured-data/apply-structure.ts";
import { readableBuiltin } from "../structured-data/builtin-access.ts";
import { observeStructure } from "../structured-data/catalog-cache.ts";
import {
  emitAppliedTables,
  registerDataChangeAudience,
} from "../structured-data/data-change-events.ts";
import {
  applyEntityChange,
  emitEntityChange,
  entitySchema,
  isEntityChange,
} from "../structured-data/entities.ts";
import {
  applyMetricChange,
  emitUpdatedMetricViews,
  inspectMetricChanges,
  isMetricViewChange,
  validateMetricProposal,
} from "../structured-data/metric-views.ts";
import {
  invalidProductReference,
  unavailableProductReferences,
} from "../structured-data/product-row-write.ts";
import type { QueryRuntime } from "../structured-data/query.ts";
import { withRecordedAgentNames } from "../structured-data/recording-agents.ts";
import { verifyIssueRecording } from "../structured-data/recording-moves.ts";
import { validateExternalProposals } from "../structured-data/reviewed-external-inserts.ts";
import type { RowOverlay } from "../structured-data/row-edits.ts";
import {
  checkColumnChanges,
  isStackableChange,
} from "../structured-data/table-column-add.ts";
import {
  checkRetention,
  inspect as inspectSchema,
} from "../structured-data/table-column-drop.ts";
import { inspectTableComments } from "../structured-data/table-comment.ts";
import { checkTableRetention } from "../structured-data/table-drop.ts";
import { requireProject } from "./access.ts";
import {
  inspectPullTable,
  inspectPullTableCreates,
  rebasePullRow,
} from "./data-pull-conflicts.ts";
import { selectInsertTarget } from "./data-pull-insert-target.ts";
import {
  changeDataReviewRequest,
  consumeDataReviewRequest,
  readDataReviewRequests,
} from "./data-pull-review-requests.ts";
import { dataReviewState } from "./data-pull-review-state.ts";
import {
  checkTableTargets,
  createdRowReferences,
  effectiveRetainedDrops,
  existingPullTarget,
  indexPullTarget,
  isColumnAdd,
  isColumnAlteration,
  isColumnDrop,
  isColumnNarrow,
  isColumnRename,
  isColumnRestore,
  isIndexCreate,
  isIndexDrop,
  isNarrowRestore,
  isNewSchema,
  isNewTable,
  isRename,
  isSchemaEdit,
  isSchemaRename,
  isTableComment,
  isTableDrop,
  isTableIndex,
  isTableRename,
  isTableRestore,
  isViewChange,
  matchesCreatedTable,
  type PullChange,
  parseNewTable,
  supportedChange,
} from "./data-pull-table-create.ts";
import {
  readUpdateActivity,
  uploadTargets,
} from "./data-pull-update-activity.ts";
import { ended, issueContext } from "./issues.ts";
import { startMerges } from "./merge-policy.ts";
import { requirePublicationAvailable } from "./private-pull.ts";
import { noPullChanges } from "./pull-create-error.ts";
import {
  externalChangeSupported,
  externalPullAccess,
  externalPullSchemas,
  externalReviewMemberships,
  rdbIds,
  requireExternalTargets,
} from "./pull-rdb-access.ts";
import { applyPullDatabases } from "./pull-rdb-apply.ts";
import { updateIssueFromPullState } from "./pulls.ts";
import {
  prepareDataReviewComments,
  readDataReviewComments,
} from "./review-data-comments.ts";

type CreateInput = z.output<typeof conversationCommands.createThread.input>;
type Pull = typeof dataOnlyPulls.$inferSelect;
const invalid = (message: string) => new CommandError("invalid_input", message);
const missing = () =>
  new CommandError("not_found", "Pull request not found.", 404);
const changed = () =>
  new CommandError(
    "pull_request_changed",
    "The pull request has changed.",
    409,
  );
async function linkedFilePull(ctx: CommandContext, id: string) {
  const [row] = await ctx.db
    .select({ id: projectPulls.threadId })
    .from(projectPulls)
    .where(eq(projectPulls.threadId, id));
  return row;
}
async function advanceLinkedDataVersion(
  ctx: CommandContext,
  id: string,
  version: number,
) {
  const [linked] = await ctx.db
    .update(projectPulls)
    .set({ dataVersion: version })
    .where(eq(projectPulls.threadId, id))
    .returning({ id: projectPulls.threadId });
  // A partial Issue completion confirmed the previous version; a new approval
  // and Apply data changes are required once the remaining data is edited.
  if (linked)
    await ctx.db
      .delete(issueCompletionMerges)
      .where(eq(issueCompletionMerges.pullId, id));
}
export async function openDataPull(ctx: CommandContext, issueId: string) {
  const [row] = await ctx.db
    .select({ id: dataOnlyPulls.threadId })
    .from(dataOnlyPulls)
    .where(
      and(
        eq(dataOnlyPulls.issueId, issueId),
        inArray(dataOnlyPulls.state, ["open", "draft"]),
      ),
    )
    .limit(1);
  return row;
}

// The Issue is locked by the caller. A promoted PR retains its data row.
export async function standaloneIssuePulls(
  ctx: CommandContext,
  issueIds: string[],
  activeOnly = true,
) {
  if (!issueIds.length) return [];
  return ctx.db
    .select({
      threadId: dataOnlyPulls.threadId,
      issueId: dataOnlyPulls.issueId,
      state: dataOnlyPulls.state,
      title: dataOnlyPulls.title,
      version: dataOnlyPulls.version,
    })
    .from(dataOnlyPulls)
    .innerJoin(threads, eq(threads.id, dataOnlyPulls.threadId))
    .leftJoin(projectPulls, eq(projectPulls.threadId, dataOnlyPulls.threadId))
    .where(
      and(
        inArray(dataOnlyPulls.issueId, issueIds),
        eq(threads.parentThreadId, dataOnlyPulls.issueId),
        eq(threads.type, "pr"),
        visiblePost(ctx.actor.memberId),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        isNull(projectPulls.threadId),
        notExists(
          ctx.db
            .select({ id: projectPulls.threadId })
            .from(projectPulls)
            .where(
              and(
                eq(projectPulls.issueId, dataOnlyPulls.issueId),
                inArray(projectPulls.state, ["draft", "open", "files_merged"]),
              ),
            ),
        ),
        activeOnly
          ? inArray(dataOnlyPulls.state, ["open", "draft"])
          : undefined,
      ),
    );
}

export async function standaloneIssuePull(
  ctx: CommandContext,
  issueId: string,
) {
  const [row] = await standaloneIssuePulls(ctx, [issueId]);
  return row;
}

export async function readableOpenDataPull(
  ctx: CommandContext,
  issue: Pick<typeof threads.$inferSelect, "id" | "channelId" | "deletedAt">,
) {
  if (
    issue.deletedAt ||
    !(await readableBuiltin(ctx, ctx.actor.workspaceId, false))
  )
    return null;
  const [row] = await ctx.db
    .select({
      threadId: dataOnlyPulls.threadId,
      state: dataOnlyPulls.state,
      dataVersion: dataOnlyPulls.version,
    })
    .from(dataOnlyPulls)
    .innerJoin(threads, eq(threads.id, dataOnlyPulls.threadId))
    .where(
      and(
        eq(dataOnlyPulls.issueId, issue.id),
        eq(threads.parentThreadId, issue.id),
        eq(threads.channelId, issue.channelId),
        eq(threads.type, "pr"),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
        inArray(dataOnlyPulls.state, ["draft", "open"]),
      ),
    )
    .limit(1);
  if (!row || (row.state !== "draft" && row.state !== "open")) return null;
  return { ...row, state: row.state };
}

export async function dataPull(
  ctx: CommandContext,
  id: string,
  write: boolean,
) {
  const thread = await requireThread(ctx, id);
  if (thread.type !== "pr" || !thread.parentThreadId || thread.deletedAt)
    throw missing();
  const issue = await issueContext(
    ctx,
    thread.parentThreadId,
    write ? "data-only" : false,
  );
  if (!issue.row) throw missing();
  if (write && (await linkedFilePull(ctx, id)))
    await requireProject(ctx, issue.project.id, true);
  const q = ctx.db
    .select()
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, id));
  const [pull] = await (write ? q.for("no key update") : q);
  if (
    !pull ||
    pull.issueId !== thread.parentThreadId ||
    issue.thread.channelId !== thread.channelId ||
    issue.thread.deletedAt
  )
    throw missing();
  return { pull, thread, issue };
}

type DataPull = typeof dataOnlyPulls.$inferSelect;
type DataReview = z.output<typeof dataOnlyReviewInput>;

// A new decision counts only for the data version it was written for, and
// a closed or merged pull request takes comments only.
function checkNewDataReview(pull: DataPull, review: DataReview) {
  if (
    pull.version !== review.data_version ||
    (pull.state !== "open" &&
      !(
        review.verdict === "comment" &&
        (pull.state === "closed" || pull.state === "merged")
      ))
  )
    throw changed();
}

async function recordDataReview(
  ctx: CommandContext,
  pull: DataPull,
  threadId: string,
  review: DataReview,
  cloudAgentId: string | undefined,
) {
  const access = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
  await ctx.db.insert(dataPullReviews).values({
    externalMemberships: await externalReviewMemberships(ctx, pull.changes),
    rdbMemberAtSubmission: !!access?.summary.my_role,
    threadId,
    pullId: pull.threadId,
    version: review.data_version,
    verdict: review.verdict,
  });
  if (!cloudAgentId) await consumeDataReviewRequest(ctx, pull.threadId);
}

/**
 * Counts a published private review of a data-only pull request (03 RV, 08 DR).
 * thread.publish makes the review thread public and notifies afterwards.
 */
export async function submitPrivateDataReview(
  ctx: CommandContext,
  input: {
    pullId: string;
    threadId: string;
    review: DataReview;
    dataCommentIds: string[];
  },
) {
  if (isAgentActor(ctx.actor))
    throw new CommandError(
      "forbidden",
      "This operation requires a member session.",
      403,
    );
  const { pull, thread } = await dataPull(ctx, input.pullId, true);
  if (
    thread.authorId === ctx.actor.memberId &&
    input.review.verdict !== "comment"
  )
    throw new CommandError(
      "own_pull_request",
      "You cannot approve or request changes on your own pull request.",
      403,
    );
  const [existing] = await ctx.db
    .select({ id: dataPullReviews.threadId })
    .from(dataPullReviews)
    .where(eq(dataPullReviews.threadId, input.threadId));
  if (existing) throw changed();
  checkNewDataReview(pull, input.review);
  const dataComments = await prepareDataReviewComments(
    ctx,
    {
      pullId: input.pullId,
      expectedDataVersion: input.review.data_version,
      dataComments: input.review.data_comments,
    },
    "data-only",
  );
  await recordDataReview(ctx, pull, input.threadId, input.review, undefined);
  // The private component posts become the comment threads (08 DR-09).
  await dataComments.save(
    input.threadId,
    false,
    [input.threadId],
    input.dataCommentIds,
  );
  await ctx.emit(
    "projects.pull.updated",
    { threadId: pull.threadId },
    { type: "thread", id: pull.threadId },
  );
}

function fingerprint(input: unknown) {
  const canonical = JSON.stringify(input, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );
  return createHash("sha256").update(canonical).digest("hex");
}

// Check the device bytes before normalizing table IDs, sequencing or folding.
function verifyUploadRecordings(
  ctx: CommandContext,
  issueId: string,
  changes: z.output<typeof dataChange>[],
  proofs?: Record<string, string>,
) {
  const unused = new Set(Object.keys(proofs ?? {}));
  for (const change of changes) {
    if (change.op === "metric_view") validateMetricProposal(change, ctx);
    verifyIssueRecording(ctx, issueId, change, proofs?.[change.id]);
    unused.delete(change.id);
  }
  if (unused.size)
    throw new CommandError(
      "forbidden",
      "A proof does not belong to a selected row change.",
      403,
    );
}

async function requireDataMember(ctx: CommandContext) {
  const reader = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
  if (!reader) throw missing();
  if (!reader.summary.my_role)
    throw new CommandError("forbidden", "Join the database first.", 403);
  return reader.summary;
}

function validateDeviceChanges(
  ctx: CommandContext,
  changes: z.output<typeof dataChange>[],
) {
  const effective = effectiveRetainedDrops(changes);
  if (countDataRows(effective) > 10000)
    throw new CommandError(
      "too_many_changes",
      "Data changes are limited to 10,000 rows per branch.",
    );
  if (
    changes.some(
      (c) =>
        (c.op !== "insert" &&
          !isEntityChange(c) &&
          !isMetricViewChange(c) &&
          !isNewSchema(c) &&
          !isSchemaEdit(c) &&
          !isNewTable(c) &&
          !isTableComment(c) &&
          !isColumnNarrow(c) &&
          !isNarrowRestore(c) &&
          !isTableIndex(c) &&
          !isTableDrop(c) &&
          !isTableRestore(c) &&
          !isColumnDrop(c) &&
          !isColumnRestore(c) &&
          !isColumnAdd(c) &&
          !isColumnAlteration(c) &&
          !isRename(c) &&
          !isViewChange(c) &&
          !(
            (c.op === "update" || c.op === "delete") &&
            c.rowKey &&
            c.originalRowId
          )) ||
        (c.rdbId !== ctx.actor.workspaceId && !externalChangeSupported(c)) ||
        c.recordedBy !== ctx.actor.memberId,
    ) ||
    new Set(changes.map((c) => c.id)).size !== changes.length
  )
    throw invalid("Choose distinct row changes recorded by this member.");
  if (
    changes.some(
      (c) =>
        c.op === "structure" ||
        c.op === "entity" ||
        c.op === "metric_view" ||
        (c.op === "insert" && c.createdTable),
    )
  )
    checkTableTargets(changes.filter(supportedChange));

  return effective;
}

export async function prepareMixedData(
  ctx: CommandContext,
  input: Pick<
    z.output<typeof createMixed.input>,
    "id" | "issueId" | "requestId" | "dataChanges" | "recordingProofs"
  >,
  replayOnly = false,
) {
  if (isAgentActor(ctx.actor))
    throw new CommandError("forbidden", "A member session is required.", 403);
  if (input.dataChanges.some((c) => c.rdbId === ctx.actor.workspaceId))
    await requireDataMember(ctx);
  await requireExternalTargets(ctx, input.dataChanges, false);
  const effective = validateDeviceChanges(ctx, input.dataChanges);
  verifyUploadRecordings(
    ctx,
    input.issueId,
    input.dataChanges,
    input.recordingProofs,
  );
  const { recordingProofs: _proofs, ...content } = input;
  const hash = fingerprint(content);
  const [prior] = await ctx.db
    .select()
    .from(dataPullUploads)
    .where(eq(dataPullUploads.requestId, input.requestId));
  if (prior) {
    if (
      prior.pullId !== input.id ||
      prior.hash !== hash ||
      prior.memberId !== ctx.actor.memberId
    )
      throw changed();
    return { hash, existing: true, save: async () => {} };
  }
  if (replayOnly) throw changed();
  await validateExternalProposals(ctx, input.dataChanges);
  if (
    (
      await unavailableProductReferences(
        ctx,
        createdRowReferences(effective.filter(supportedChange)),
      )
    ).size
  )
    throw invalidProductReference();
  return {
    hash,
    existing: false,
    save: async (title: string, state: "draft" | "open") => {
      await ctx.db.insert(dataOnlyPulls).values({
        threadId: input.id,
        issueId: input.issueId,
        title,
        state,
        version: 1,
        changes: effective,
        requestHash: hash,
      });
      await ctx.db.insert(dataPullUploads).values({
        pullId: input.id,
        requestId: input.requestId,
        memberId: ctx.actor.memberId,
        hash,
        version: 1,
        accepted: input.dataChanges.map(({ id, version }) => ({
          id,
          version,
        })),
        targets: [],
      });
    },
  };
}
export async function readAppliedDataSummary(ctx: CommandContext, id: string) {
  const { pull } = await dataPull(ctx, id, false);
  const reader = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
  return groupedSummary(ctx, pull, reader?.summary.display_name);
}
export async function recordDataPullActivity(
  ctx: CommandContext,
  pullId: string,
  kind: (typeof dataPullStateActivity.$inferInsert)["kind"],
  byIssueStatus = false,
) {
  const row = {
    id: randomUUID(),
    pullId,
    kind,
    actorId: ctx.actor.memberId,
    byIssueStatus,
  };
  await ctx.db.insert(dataPullStateActivity).values(row);
  await notifyPullActivities(ctx, pullId, [
    { ...row, details: { byIssueStatus } },
  ]);
}

export async function postDataPullThread(
  ctx: CommandContext,
  input: CreateInput,
) {
  const { id, parentThreadId, pull_request: creation, review } = input;
  if (
    !id ||
    !parentThreadId ||
    input.visibility !== "public" ||
    !!creation === !!review ||
    input.file ||
    input.fileAnchor ||
    input.sendToChannel
  )
    throw invalid(
      "Choose a public Issue or pull request and provide the post ID.",
    );
  // A cloud Agent may review with its own credential; its review is shown but
  // never counts toward merging (P-260). Opening one stays with members.
  const cloudAgentId = await authenticatedCloudAgent(ctx);
  if (isAgentActor(ctx.actor) && (!cloudAgentId || !review))
    throw new CommandError(
      "forbidden",
      "This operation requires a member session.",
      403,
    );
  if (review) {
    const { pull, thread } = await dataPull(ctx, parentThreadId, true);
    if (await linkedFilePull(ctx, parentThreadId))
      throw invalid("Submit the review with its Git head and data version.");
    // The connector owns its Agent's pull request; the Agent owns only its own.
    const ownPull = cloudAgentId
      ? thread.authorCloudAgentId === cloudAgentId
      : thread.authorId === ctx.actor.memberId;
    if (ownPull && review.verdict !== "comment")
      throw new CommandError(
        "own_pull_request",
        "You cannot approve or request changes on your own pull request.",
        403,
      );
    const [existing] = await ctx.db
      .select()
      .from(dataPullReviews)
      .where(eq(dataPullReviews.threadId, id));
    if (
      existing &&
      (existing.pullId !== parentThreadId ||
        existing.verdict !== review.verdict ||
        existing.version !== review.data_version)
    )
      throw changed();
    if (!existing) checkNewDataReview(pull, review);
    if (!existing) {
      const [occupied] = await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.id, id));
      if (occupied)
        throw new CommandError("conflict", "Message ID is unavailable.", 409);
    }
    const dataComments = await prepareDataReviewComments(
      ctx,
      {
        pullId: parentThreadId,
        expectedDataVersion: review.data_version,
        dataComments: review.data_comments,
      },
      "data-only",
    );
    const row = await postThread(ctx, input, "data-only");
    if (!existing) {
      await recordDataReview(ctx, pull, id, review, cloudAgentId);
    }
    // A retried submission must carry the same comments it saved first.
    await dataComments.save(id, !!existing);
    if (!existing) {
      await notifyReview(ctx, id, review.verdict);
      await ctx.emit(
        "projects.pull.updated",
        { threadId: parentThreadId },
        { type: "thread", id: parentThreadId },
      );
    }
    return row;
  }
  if (!creation || !z.uuidv7().safeParse(id).success)
    throw invalid("Choose a UUIDv7 upload ID.");
  const {
    project,
    row: issue,
    thread,
  } = await issueContext(ctx, parentThreadId, "data-only");
  if (!issue) throw missing();
  if (
    thread.isPrivate ||
    thread.deletedAt ||
    (input.channelId && input.channelId !== thread.channelId)
  )
    throw invalid("Choose a public Issue.");
  const changes = creation.data_changes;
  if (!changes.length) throw noPullChanges();
  if (changes.some((c) => c.rdbId === ctx.actor.workspaceId))
    await requireDataMember(ctx);
  await requireExternalTargets(ctx, changes, false);
  const effective = validateDeviceChanges(ctx, changes);
  const { recordingProofs, ...recordedCreation } = creation;
  verifyUploadRecordings(ctx, parentThreadId, changes, recordingProofs);
  const requestHash = fingerprint({
    body: input.body,
    creation: recordedCreation,
    parentThreadId,
  });
  const [existing] = await ctx.db
    .select()
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, id));
  if (existing && existing.requestHash !== requestHash) throw changed();
  if (!existing) {
    await requirePublicationAvailable(ctx, parentThreadId);
    await requirePublicationAvailable(ctx, parentThreadId);
    await validateExternalProposals(ctx, changes);
    if (
      (
        await unavailableProductReferences(
          ctx,
          createdRowReferences(changes.filter(supportedChange)),
        )
      ).size
    )
      throw invalidProductReference();
    if (thread.path.length) {
      const [privateParent] = await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(inArray(threads.id, thread.path), eq(threads.isPrivate, true)),
        )
        .limit(1);
      if (privateParent)
        throw new CommandError(
          "issue_private",
          "Publish the parent thread first.",
          409,
        );
    }
    if (ended(issue.status))
      throw new CommandError("issue_not_open", "Choose an open issue.", 409);
    const [other] = await ctx.db
      .select({ id: projectPulls.threadId })
      .from(projectPulls)
      .where(
        and(
          eq(projectPulls.issueId, parentThreadId),
          inArray(projectPulls.state, ["open", "draft"]),
        ),
      )
      .limit(1);
    if (other || (await openDataPull(ctx, parentThreadId)))
      throw new CommandError(
        "open_pull_request_exists",
        "This issue already has an open pull request.",
        409,
      );
    const [collision] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, id));
    if (collision)
      throw new CommandError("conflict", "Message ID is unavailable.", 409);
  }
  const row = await postThread(ctx, { ...input, type: "pr" }, "data-only");
  if (row.type !== "pr")
    throw new CommandError("conflict", "Message ID is unavailable.", 409);
  if (!existing) {
    await ctx.db.insert(dataOnlyPulls).values({
      threadId: id,
      issueId: parentThreadId,
      title: creation.title ?? issue.title,
      state: creation.draft ? "draft" : "open",
      version: 1,
      changes: effective,
      requestHash,
    });
    // A lost create reply may be retried after another member appended to the PR.
    await ctx.db.insert(dataPullUploads).values({
      requestId: id,
      pullId: id,
      memberId: ctx.actor.memberId,
      hash: requestHash,
      version: 1,
      accepted: changes.map(({ id, version }) => ({ id, version })),
      targets: [],
    });
    await recordDataPullActivity(
      ctx,
      id,
      creation.draft ? "draft_opened" : "opened",
    );
    await updateIssueFromPullState(
      ctx,
      parentThreadId,
      creation.draft ? "draft" : "open",
      id,
    );
    await ctx.emit(
      "projects.issue.updated",
      { projectId: project.id, threadId: parentThreadId },
      { type: "thread", id: parentThreadId },
    );
  }
  return row;
}

export async function previewDataPullChange(
  ctx: CommandContext,
  id: string,
  action: "draft" | "ready" | "close" | "reopen",
  mode: "preview" | "replay",
) {
  const [exists] = await ctx.db
    .select({ id: dataOnlyPulls.threadId })
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, id));
  if (!exists) return null;
  if (await linkedFilePull(ctx, id)) return null;
  const { pull, issue } = await dataPull(ctx, id, false);
  const target = {
    projectId: issue.project.id,
    pullId: id,
    issueId: pull.issueId,
    dataVersion: pull.version,
  };
  if (mode === "replay")
    return {
      requiresApproval: true,
      group: "issues_prs" as const,
      effect: target,
    };
  if (pull.state === "merged")
    throw new CommandError(
      "already_merged",
      "A merged pull request cannot be changed.",
      409,
    );
  if (pull.state === "closed" && action !== "reopen" && action !== "close")
    throw new CommandError(
      "invalid_input",
      "Reopen the pull request first.",
      409,
    );
  let next = pull.state;
  if (action === "close") next = "closed";
  if (action === "ready") next = "open";
  if (action === "draft") next = "draft";
  if (action === "reopen" && pull.state === "closed") {
    if (!issue.row || ended(issue.row.status))
      throw new CommandError("issue_not_open", "Reopen the issue first.", 409);
    const [remote] = await ctx.db
      .select({ id: projectPulls.threadId })
      .from(projectPulls)
      .where(
        and(
          eq(projectPulls.issueId, pull.issueId),
          inArray(projectPulls.state, ["draft", "open"]),
        ),
      )
      .limit(1);
    if (remote || (await openDataPull(ctx, pull.issueId)))
      throw new CommandError(
        "open_pull_request_exists",
        "This issue already has an open pull request.",
        409,
      );
    next = pull.resumeDraft ? "draft" : "open";
  }
  return {
    requiresApproval: true,
    group: "issues_prs" as const,
    effect: {
      ...target,
      before: { pullState: pull.state, issueStatus: issue.row?.status ?? null },
      after: { pullState: next },
    },
  };
}

export async function updateDataPullTitle(
  ctx: CommandContext,
  id: string,
  title: string,
) {
  const [exists] = await ctx.db
    .select({ id: dataOnlyPulls.threadId })
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, id));
  if (!exists) return null;
  const { pull, issue } = await dataPull(ctx, id, true);
  if (await linkedFilePull(ctx, id)) return null;
  if (
    isAgentActor(ctx.actor) &&
    (ctx.authenticatedMentionAgent ||
      ctx.approvedAction?.command !== "pullRequest.update")
  )
    throw new CommandError(
      "forbidden",
      "Data pull requests require approval.",
      403,
    );
  if (pull.title !== title) {
    await ctx.db
      .update(dataOnlyPulls)
      .set({ title })
      .where(eq(dataOnlyPulls.threadId, id));
    await ctx.emit(
      "projects.pull.updated",
      { threadId: id },
      { type: "thread", id },
    );
  }
  return {
    threadId: id,
    hasGithub: false as const,
    issueId: pull.issueId,
    title,
    state: pull.state,
    projectId: issue.project.id,
    dataVersion: pull.version,
  };
}

export async function previewDataPullTitle(
  ctx: CommandContext,
  id: string,
  title: string,
  mode: "preview" | "replay",
) {
  const [exists] = await ctx.db
    .select({ id: dataOnlyPulls.threadId })
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, id));
  if (!exists) return null;
  if (await linkedFilePull(ctx, id)) return null;
  const { pull, issue } = await dataPull(ctx, id, false);
  const target = {
    projectId: issue.project.id,
    pullRequestId: id,
    issueId: pull.issueId,
    dataVersion: pull.version,
  };
  if (mode === "replay")
    return {
      requiresApproval: true,
      group: "issues_prs" as const,
      effect: target,
    };
  return {
    requiresApproval: true,
    group: "issues_prs" as const,
    effect: {
      ...target,
      before: { title: pull.title },
      after: { title },
    },
  };
}

export async function changeDataPull(
  ctx: CommandContext,
  id: string,
  action: "draft" | "ready" | "close" | "reopen",
  fromIssue = false,
) {
  const [exists] = await ctx.db
    .select({ id: dataOnlyPulls.threadId })
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, id));
  if (!exists) return;
  const { pull, issue } = await dataPull(ctx, id, true);
  // Promotion can commit while a data-only state change waits on the Issue.
  // Route the action using the file link visible after acquiring that lock.
  if (await linkedFilePull(ctx, id)) return null;
  if (
    isAgentActor(ctx.actor) &&
    (ctx.authenticatedMentionAgent ||
      ctx.approvedAction?.command !==
        (fromIssue ? "projects.issue.update" : "projects.pull.change"))
  )
    throw new CommandError(
      "forbidden",
      "Data pull requests require a member session.",
      403,
    );
  if (pull.state === "merged")
    throw new CommandError(
      "already_merged",
      "A merged pull request cannot be changed.",
      409,
    );
  if (pull.state === "closed" && action !== "reopen" && action !== "close")
    throw new CommandError(
      "invalid_input",
      "Reopen the pull request first.",
      409,
    );
  let state = pull.state;
  if (action === "close") state = "closed";
  if (action === "ready") state = "open";
  if (action === "draft") state = "draft";
  if (action === "reopen" && pull.state === "closed") {
    await requirePublicationAvailable(ctx, pull.issueId);
    if (!issue.row || ended(issue.row.status))
      throw new CommandError("issue_not_open", "Reopen the issue first.", 409);
    const [remote] = await ctx.db
      .select({ id: projectPulls.threadId })
      .from(projectPulls)
      .where(
        and(
          eq(projectPulls.issueId, pull.issueId),
          inArray(projectPulls.state, ["draft", "open"]),
        ),
      )
      .limit(1);
    if (remote || (await openDataPull(ctx, pull.issueId)))
      throw new CommandError(
        "open_pull_request_exists",
        "This issue already has an open pull request.",
        409,
      );
    state = pull.resumeDraft ? "draft" : "open";
  }
  if (state !== pull.state) {
    await ctx.db
      .update(dataOnlyPulls)
      .set({
        state,
        stateChangedAt: new Date().toISOString(),
        resumeDraft:
          state === "closed" ? pull.state === "draft" : state === "draft",
      })
      .where(eq(dataOnlyPulls.threadId, id));
    await recordDataPullActivity(
      ctx,
      id,
      action === "close" ? "closed" : action === "reopen" ? "reopened" : action,
      fromIssue,
    );
    if (!fromIssue)
      await updateIssueFromPullState(ctx, pull.issueId, state, id);
    await ctx.emit(
      "projects.pull.updated",
      { threadId: id },
      { type: "thread", id },
    );
    await ctx.emit(
      "projects.issue.updated",
      { threadId: pull.issueId, projectId: issue.project.id },
      { type: "thread", id: pull.issueId },
    );
  }
  return {
    threadId: id,
    hasGithub: false as const,
    issueId: pull.issueId,
    title: pull.title,
    state,
    projectId: issue.project.id,
    dataVersion: pull.version,
  };
}

async function applyBuiltinBatch(
  ctx: CommandContext,
  pull: Pull,
  changes: PullChange[],
  runtime: QueryRuntime,
  signal: AbortSignal,
  sqlAvailable: () => Promise<boolean>,
  applyId: string,
  beforeHistory?: () => Promise<void>,
) {
  if (
    changes.some(isNewSchema) ||
    changes.some(isSchemaEdit) ||
    changes.some((c) => isNewTable(c) && c.after?.createdSchema)
  )
    checkTableTargets(changes);
  if (
    (await unavailableProductReferences(ctx, createdRowReferences(changes)))
      .size
  )
    throw invalidProductReference();
  signal.throwIfAborted();
  const applied: PullChange[] = [];
  const narrowed = new Map<
    string,
    Awaited<ReturnType<typeof applyOriginalNarrow>>
  >();
  let structureApplied = false;
  const trackedTableDrops = new Set<string>();
  const restoredOids = new Map<string, number>();
  const columnBaselines: Baselines = new Map();
  const created = new Map<
    string,
    {
      change: Extract<
        PullChange,
        { op: "structure"; targetKind: "table"; before: null }
      >;
      oid: number;
    }
  >();
  const createdOids = new Set<number>();
  const insertWitnesses: Awaited<
    ReturnType<typeof applyAndIdentifyOriginalInserts>
  > = [];
  const scope = {
    workspaceId: ctx.actor.workspaceId,
    rdbId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
  };
  try {
    // Preserve the approved operation order and batch consecutive inserts.
    let inserts: Extract<RowChange, { op: "insert" }>[] = [];
    const flush = async () => {
      if (!inserts.length) return;
      signal.throwIfAborted();
      insertWitnesses.push(
        ...(await applyAndIdentifyOriginalInserts(ctx.db, {
          ...scope,
          changes: inserts,
          createdOids,
        })),
      );
      applied.push(...inserts);
      inserts = [];
    };
    const cascade = createCascadeApplyContext(changes);
    for (const [index, change] of changes.entries()) {
      cascade.advance(index);
      if (change.op === "insert") {
        const { createdTable, ...row } = change;
        if (!createdTable) {
          if (change.relationOid) {
            const b = columnBaselines.get(change.relationOid);
            if (b) delete b.rowVersions;
          }
          inserts.push(change);
        } else {
          const target = created.get(createdTable.id);
          if (
            !target ||
            !matchesCreatedTable(change, target.change) ||
            change.seq <= target.change.seq
          )
            throw new OriginalInsertError("conflict");
          inserts.push({ ...row, relationOid: target.oid });
        }
        continue;
      }
      await flush();
      signal.throwIfAborted();
      if (change.op === "structure") {
        const result = await applyStructureChange(
          ctx,
          scope,
          change,
          changes,
          columnBaselines,
          new Map(insertWitnesses.map((w) => [w.id, w.originalRowId])),
        );
        if (result.narrowed) narrowed.set(change.id, result.narrowed);
        if (result.trackedTableDrop) trackedTableDrops.add(change.id);
        if (result.restoredOid !== undefined)
          restoredOids.set(change.id, result.restoredOid);
        if (result.createdOid !== undefined && isNewTable(change)) {
          created.set(change.id, { change, oid: result.createdOid });
          createdOids.add(result.createdOid);
        }
        applied.push(change);
        structureApplied = true;
        continue;
      }
      if (change.op === "metric_view") {
        const conflict = await applyMetricChange(
          ctx.db,
          ctx,
          change,
          runtime,
          signal,
        );
        if (conflict) throw new CommandError("not_mergeable", conflict, 409);
        applied.push(change);
        continue;
      }
      if (change.op === "entity") {
        await applyEntityChange(ctx, change);
        applied.push(change);
        continue;
      }
      if (change.relationOid) {
        const b = columnBaselines.get(change.relationOid);
        if (b) delete b.rowVersions;
      }
      const result = await applyWitnessedChange(
        ctx.db,
        scope,
        change,
        cascade.ctx,
      );
      if (result === "applied") applied.push(change);
    }
    await flush();
    cascade.assertDrained();
  } catch (error) {
    if (error instanceof OriginalInsertError) {
      if (error.code === "conflict")
        throw new CommandError(
          "not_mergeable",
          "Conflicts with original data",
          409,
        );
      throw new CommandError(
        error.code,
        error.code === "forbidden"
          ? "Join the database first."
          : "Database roles are not ready.",
        error.code === "forbidden" ? 403 : 503,
      );
    }
    if (error instanceof OrdinaryDdlGuardError)
      throw new CommandError(
        error.reason === "busy" ? "busy" : "rdb_unavailable",
        "The database cannot apply this change now.",
        503,
      );
    throw error;
  }
  signal.throwIfAborted();
  if (beforeHistory) await beforeHistory();
  signal.throwIfAborted();
  await ctx.db.insert(dataPullHistory).values({
    id: applyId,
    pullId: pull.threadId,
    rdbId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
    version: pull.version,
    changes: applied.map((c) => {
      if (trackedTableDrops.has(c.id) && isTableDrop(c))
        return {
          ...c,
          before: { ...c.before, verifiedRowTracking: true },
        };
      const observed = narrowed.get(c.id);
      if (observed && isColumnNarrow(c)) {
        const latest = columnBaselines.get(c.before.relationOid)?.rowVersions;
        const appliedVersions =
          c.keptValues.kind === "rows" &&
          latest &&
          latest.rowCount === c.keptValues.rows.length
            ? expandVersionRuns(latest.current)
            : observed.appliedVersions;
        return { ...c, after: { ...observed, appliedVersions } };
      }
      return observed ? { ...c, after: observed } : c;
    }),
    insertWitnesses: insertWitnesses.length ? insertWitnesses : null,
    cloudAgentId: ctx.onBehalfOfCloudAgent?.id,
    agentAlias: ctx.onBehalfOfCloudAgent?.alias,
  });
  await emitUpdatedMetricViews(ctx, applied);
  for (const c of applied.filter(isEntityChange))
    await emitEntityChange(ctx, c);
  if (structureApplied) {
    const snapshot = await observeStructure(
      ctx,
      ctx.actor.workspaceId,
      sqlAvailable,
      true,
    );
    if (!snapshot.changed)
      await ctx.emit(
        "rdb.schemaChanged",
        { rdbId: ctx.actor.workspaceId },
        { type: "rdb", id: ctx.actor.workspaceId },
      );
  }
  const finalSchema = (schemaName: string) =>
    schemaAtRenameEnd(applied, ctx.actor.workspaceId, schemaName);
  await emitAppliedTables(ctx, [
    ...applied.filter(isRowChange).map((c) => ({
      ...c,
      schemaName: finalSchema(c.schemaName),
    })),
    ...applied.filter(isRename).map((c) => ({
      ...c,
      schemaName: finalSchema(c.schemaName),
      relationOid: c.before.relationOid,
      tableName:
        c.before.columnNumber === undefined ? c.after.name : c.tableName,
    })),
    ...applied
      .filter(
        (c) =>
          isTableComment(c) ||
          isColumnAdd(c) ||
          isColumnAlteration(c) ||
          isColumnNarrow(c) ||
          isNarrowRestore(c) ||
          isTableIndex(c) ||
          isTableDrop(c) ||
          isTableRestore(c) ||
          isColumnDrop(c) ||
          isColumnRestore(c),
      )
      .map((c) => ({
        ...c,
        schemaName: finalSchema(c.schemaName),
        relationOid: restoredOids.get(c.id) ?? c.before.relationOid,
      })),
  ]);
}

export async function mergeReviewedData(
  ctx: CommandContext,
  {
    pullRequestId,
    expectedDataVersion,
  }: z.output<typeof dataPullCommands.merge.input>,
  runtime: QueryRuntime | undefined,
  sqlAvailable: () => Promise<boolean>,
  mixed?: { headSha: string; beforeHistory: () => Promise<void> },
  fromIssue = false,
) {
  const allowedMergeCommands = new Set([
    "pullRequest.merge",
    "projects.pull.merge",
    "pullRequest.applyData",
    "projects.issue.update",
  ]);
  if (
    isAgentActor(ctx.actor) &&
    (ctx.authenticatedMentionAgent ||
      !ctx.approvedAction ||
      !allowedMergeCommands.has(ctx.approvedAction.command))
  )
    throw new CommandError(
      "forbidden",
      "Data pull requests require a member session.",
      403,
    );
  if (!runtime || runtime.workspaceId !== ctx.actor.workspaceId)
    throw new CommandError(
      "rdb_unavailable",
      "Data pull request merging is unavailable.",
      503,
    );
  return runtime.run(randomUUID(), async (signal) => {
    await ctx.db
      .select({ id: members.id })
      .from(members)
      .where(eq(members.id, ctx.actor.memberId))
      .for("share");
    const { pull, thread, issue } = await dataPull(ctx, pullRequestId, true);
    if (pull.version !== expectedDataVersion) throw changed();
    const [github] = await ctx.db
      .select({
        projectId: projectPulls.projectId,
        issueId: projectPulls.issueId,
        headSha: projectPulls.headSha,
        dataVersion: projectPulls.dataVersion,
      })
      .from(projectPulls)
      .where(eq(projectPulls.threadId, pullRequestId));
    if (mixed) {
      if (
        !github ||
        github.issueId !== pull.issueId ||
        github.projectId !== issue.project.id ||
        github.headSha !== mixed.headSha ||
        github.dataVersion !== expectedDataVersion
      )
        throw changed();
      await requireProject(ctx, issue.project.id, true);
    } else if (github) {
      throw new CommandError(
        "not_mergeable",
        "Use the linked GitHub pull request to apply its data.",
        409,
      );
    }
    if (fromIssue)
      await startMerges(ctx, pull.issueId, [pullRequestId], thread.channelId);
    const split = rdbIds(pull.changes).some(
      (id) => id !== ctx.actor.workspaceId,
    );
    if (split)
      await requireExternalTargets(
        ctx,
        z.array(dataChange).parse(pull.changes),
        true,
      );
    else
      await ctx.db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, ctx.actor.workspaceId))
        .for("no key update");
    const access = rdbIds(pull.changes).includes(ctx.actor.workspaceId)
      ? await requireDataMember(ctx)
      : null;
    const [receipt] = await ctx.db
      .select()
      .from(dataPullHistory)
      .where(eq(dataPullHistory.pullId, pullRequestId))
      .orderBy(
        desc(sql`${dataPullHistory.rdbId}=${ctx.actor.workspaceId}::uuid`),
        dataPullHistory.rdbId,
      );
    if (
      pull.state === "merged" &&
      receipt &&
      (split || receipt.version === pull.version)
    )
      return {
        pullRequestId,
        dataVersion: pull.version,
        applyId: receipt.id,
        state: "merged" as const,
      };
    if (pull.state !== "open")
      throw new CommandError(
        "not_mergeable",
        "The pull request is not open for review.",
        409,
      );
    const { state: policy } = await dataReviewState(
      ctx,
      pull,
      thread,
      issue.project,
      issue.channel,
      access,
      true,
    );
    if (!policy.mergeAllowed)
      throw new CommandError(
        "not_mergeable",
        policy.mergeBlockReason === "changes_requested"
          ? "Changes requested."
          : "Review required.",
        409,
      );
    const changes = columnDependencyOrder(
      z
        .array(dataChange)
        .parse(pull.changes)
        .map((c): PullChange => {
          if (supportedChange(c)) return c;
          throw invalid("Unsupported data change.");
        })
        .sort((a, b) => a.seq - b.seq),
    );
    const applyId = split
      ? await applyPullDatabases(
          ctx,
          pullRequestId,
          pull.version,
          changes,
          signal,
          (db, batch, id) =>
            applyBuiltinBatch(
              {
                ...context(db, ctx.actor),
                onBehalfOfCloudAgent: ctx.onBehalfOfCloudAgent,
              },
              pull,
              batch,
              runtime,
              signal,
              sqlAvailable,
              id,
              mixed?.beforeHistory,
            ),
          mixed?.beforeHistory,
        )
      : randomUUID();
    if (!split)
      await applyBuiltinBatch(
        ctx,
        pull,
        changes,
        runtime,
        signal,
        sqlAvailable,
        applyId,
        mixed?.beforeHistory,
      );
    await ctx.db
      .update(dataOnlyPulls)
      .set({ state: "merged", stateChangedAt: new Date().toISOString() })
      .where(eq(dataOnlyPulls.threadId, pullRequestId));
    if (!mixed) {
      await recordDataPullActivity(ctx, pullRequestId, "merged", fromIssue);
      if (!fromIssue)
        await updateIssueFromPullState(
          ctx,
          pull.issueId,
          "merged",
          pullRequestId,
        );
    }
    if (!mixed) {
      await ctx.emit(
        "projects.pull.updated",
        { threadId: pullRequestId },
        { type: "thread", id: pullRequestId },
      );
      await ctx.emit(
        "projects.issue.updated",
        { threadId: pull.issueId, projectId: issue.project.id },
        { type: "thread", id: pull.issueId },
      );
    }
    return {
      pullRequestId,
      dataVersion: pull.version,
      applyId,
      state: "merged" as const,
    };
  });
}

export type MixedMergeBlock = (
  ctx: CommandContext,
  id: string,
  version: number,
  forCompletion?: boolean,
) => Promise<string | null>;

async function addDeviceChanges(
  input: z.output<typeof dataPullCommands.add.input>,
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  attachmentHash?: string,
) {
  const { actor } = ctx;
  if (isAgentActor(actor) && (ctx.authenticatedMentionAgent || !actor.runId))
    throw new CommandError(
      "forbidden",
      "Data uploads require a member session.",
      403,
    );
  if (!runtime || runtime.workspaceId !== actor.workspaceId)
    throw new CommandError(
      "rdb_unavailable",
      "Data uploads are unavailable.",
      503,
    );
  return runtime.run(randomUUID(), async (signal) => {
    const { pull } = await dataPull(ctx, input.pullRequestId, true);
    if (input.dataChanges.some((c) => c.rdbId === actor.workspaceId))
      await requireDataMember(ctx);
    await requireExternalTargets(ctx, input.dataChanges, false);
    if (
      (input.issueId && input.issueId !== pull.issueId) ||
      (input.expectedMemberId && input.expectedMemberId !== actor.memberId) ||
      (input.expectedWorkspaceId &&
        input.expectedWorkspaceId !== actor.workspaceId)
    )
      throw changed();
    const { recordingProofs, ...recordedInput } = input;
    verifyUploadRecordings(
      ctx,
      pull.issueId,
      input.dataChanges,
      recordingProofs,
    );
    const hash = attachmentHash ?? fingerprint(recordedInput);
    const [saved] = await ctx.db
      .select()
      .from(dataPullUploads)
      .where(eq(dataPullUploads.requestId, input.requestId));
    if (saved) {
      if (
        saved.hash !== hash ||
        saved.pullId !== pull.threadId ||
        saved.memberId !== actor.memberId
      )
        throw changed();
      return dataPullCommands.add.output.parse({
        requestId: saved.requestId,
        dataVersion: saved.version,
        accepted: saved.accepted,
      });
    }
    if (
      !["draft", "open"].includes(pull.state) ||
      (input.expectedDataVersion !== undefined &&
        input.expectedDataVersion !== pull.version)
    )
      throw changed();
    const appliedTargets = await ctx.db
      .select({
        rdbId: dataPullRdbApply.rdbId,
        state: dataPullRdbApply.state,
        witness: dataPullRdbApply.witness,
      })
      .from(dataPullRdbApply)
      .where(eq(dataPullRdbApply.pullId, pull.threadId));
    if (
      appliedTargets.some(
        (r) =>
          (r.state === "applied" || r.witness !== null) &&
          input.dataChanges.some((c) => c.rdbId === r.rdbId),
      )
    )
      throw changed();
    await validateExternalProposals(ctx, input.dataChanges);
    const previous = z.array(dataChange).parse(pull.changes);
    const byLife = new Map<string, RowChange>(),
      byId = new Map<string, PullChange>(),
      targets = new Map<string, string>(),
      additions = new Map<string, number>();
    const rememberAddition = (c: PullChange) => {
      if (c.op !== "structure") return;
      const parsed = recordedColumnAdd.safeParse(c);
      if (!parsed.success) return;
      additions.set(
        columnDependencyKey(
          c,
          parsed.data.after.relationOid,
          parsed.data.after.column.name,
        ),
        c.seq,
      );
    };
    let seq = 0;
    for (const c of previous) {
      if (!supportedChange(c)) throw invalid("Unsupported data change.");
      byId.set(c.id, c);
      indexPullTarget(targets, c);
      rememberAddition(c);
      const id = isRowChange(c) && lifetime(c);
      if (id) byLife.set(id, c);
      seq = Math.max(seq, c.seq);
    }
    const ordered = [...input.dataChanges].sort((a, b) => a.seq - b.seq);
    if (new Set(ordered.map((c) => c.id)).size !== ordered.length)
      throw invalid("Choose distinct changes.");
    for (const c of ordered) {
      if (
        !supportedChange(c) ||
        ((c.op === "update" || c.op === "delete") &&
          c.createdTable !== undefined) ||
        (c.rdbId !== actor.workspaceId && !externalChangeSupported(c)) ||
        c.recordedBy !== actor.memberId ||
        byId.has(c.id)
      )
        throw changed();
      if (c.op === "structure" || c.op === "entity" || c.op === "metric_view") {
        // A different device can assign its own target ID to the same table.
        const targetId = existingPullTarget(targets, c) ?? c.targetId;
        indexPullTarget(targets, { ...c, targetId });
        const stored = { ...c, targetId, seq: ++seq };
        byId.set(c.id, stored);
        rememberAddition(stored);
        continue;
      }
      const id = lifetime(c);
      if (!id) throw changed();
      const next = {
        ...c,
        seq: ++seq,
        targetId: existingPullTarget(targets, c) ?? c.targetId,
      };
      indexPullTarget(targets, next);
      const first = byLife.get(id);
      if (first) {
        let folded: ReturnType<typeof foldRowChange>;
        try {
          folded = foldRowChange(first, next);
        } catch (e) {
          if (e instanceof RowChainConflict) throw changed();
          throw e;
        }
        byId.delete(first.id);
        byLife.delete(id);
        if (folded) {
          const merged = folded;
          const oid = merged.relationOid;
          const foldedColumns =
            merged.op === "delete" ? merged.before : merged.after;
          const usesLaterAddition =
            oid !== undefined &&
            Object.keys(foldedColumns).some(
              (name) =>
                (additions.get(columnDependencyKey(merged, oid, name)) ?? 0) >
                first.seq,
            );
          // The surviving logical change describes the latest device revision.
          folded = {
            ...merged,
            ...(usesLaterAddition && { seq: next.seq }),
            recordedBy: next.recordedBy,
            recordedAgent: next.recordedAgent,
            recordedAt: next.recordedAt,
          };
          byId.set(folded.id, folded);
          byLife.set(id, folded);
        }
      } else {
        if (next.op !== "insert" && !next.originalRowId) throw changed();
        byId.set(next.id, next);
        byLife.set(id, next);
      }
    }
    if (
      [...byId.values()].some(
        (c) =>
          c.op === "structure" ||
          c.op === "entity" ||
          c.op === "metric_view" ||
          (c.op === "insert" && c.createdTable),
      )
    )
      checkTableTargets([...byId.values()]);
    else if (!validTableTargetSequence([...byId.values()])) throw changed();
    if (
      (
        await unavailableProductReferences(
          ctx,
          createdRowReferences([...byId.values()], ordered),
        )
      ).size
    )
      throw invalidProductReference();

    if (
      byId.size > 10000 ||
      countDataRows(effectiveRetainedDrops([...byId.values()])) > 10000
    )
      throw new CommandError(
        "too_many_changes",
        "Data changes are limited to 10,000 rows per branch.",
      );
    const version = pull.version + 1,
      accepted = input.dataChanges.map(({ id, version }) => ({
        id,
        version,
      }));
    let changes: PullChange[];
    try {
      changes = orderRowChanges(effectiveRetainedDrops([...byId.values()]));
    } catch (e) {
      if (e instanceof RowChainConflict) throw changed();
      throw e;
    }
    signal.throwIfAborted();
    await advanceLinkedDataVersion(ctx, pull.threadId, version);
    await ctx.db
      .update(dataOnlyPulls)
      .set({
        version,
        changes,
      })
      .where(eq(dataOnlyPulls.threadId, pull.threadId));
    const uploadedTargets = uploadTargets(ordered.filter(supportedChange));
    await ctx.db.insert(dataPullUploads).values({
      requestId: input.requestId,
      pullId: pull.threadId,
      memberId: actor.memberId,
      hash,
      version,
      accepted,
      targets: uploadedTargets,
    });
    if (!attachmentHash)
      await notifyPullDataUpdated(
        ctx,
        pull.threadId,
        input.requestId,
        uploadedTargets,
        ordered,
      );
    await ctx.emit(
      "projects.pull.updated",
      { threadId: pull.threadId },
      { type: "thread", id: pull.threadId },
    );
    return { requestId: input.requestId, dataVersion: version, accepted };
  });
}

export async function prepareFileAttachment(
  ctx: CommandContext,
  input: z.output<typeof attachFiles.input>,
  runtime: QueryRuntime | undefined,
) {
  if (isAgentActor(ctx.actor))
    throw new CommandError("forbidden", "A member session is required.", 403);
  const { pull, issue } = await dataPull(ctx, input.pullId, true);
  if (pull.issueId !== input.issueId) throw missing();
  const thread = await requireThread(ctx, input.pullId, "write");
  if (thread.isPrivate || thread.parentThreadId !== pull.issueId)
    throw missing();
  await requireProject(ctx, issue.project.id, true);
  const { recordingProofs, ...content } = input;
  const hash = fingerprint({ attachFiles: content });
  const [saved] = await ctx.db
    .select()
    .from(dataPullUploads)
    .where(eq(dataPullUploads.requestId, input.requestId));
  const [linked] = await ctx.db
    .select({ number: projectPulls.number })
    .from(projectPulls)
    .where(eq(projectPulls.threadId, input.pullId));
  if (saved) {
    if (
      !linked ||
      saved.hash !== hash ||
      saved.pullId !== pull.threadId ||
      saved.memberId !== ctx.actor.memberId
    )
      throw changed();
    if (input.dataChanges) {
      if (input.dataChanges.some((c) => c.rdbId === ctx.actor.workspaceId))
        await requireDataMember(ctx);
      await requireExternalTargets(ctx, input.dataChanges, false);
      verifyUploadRecordings(
        ctx,
        input.issueId,
        input.dataChanges,
        recordingProofs,
      );
    }
    return {
      replay: {
        pullId: pull.threadId,
        headSha: input.headSha,
        number: linked.number,
        dataVersion: saved.version,
        ...(input.dataChanges && {
          dataUpload: dataPullCommands.add.output.parse({
            requestId: saved.requestId,
            dataVersion: saved.version,
            accepted: saved.accepted,
          }),
        }),
      },
    };
  }
  if (
    linked ||
    pull.version !== input.expectedDataVersion ||
    !["open", "draft"].includes(pull.state)
  )
    throw changed();
  // Stage every selected change before contacting GitHub. Both the receipt and
  // the new head become visible only at the command transaction's commit.
  const dataUpload = input.dataChanges
    ? await addDeviceChanges(
        {
          pullRequestId: pull.threadId,
          issueId: pull.issueId,
          requestId: input.requestId,
          expectedDataVersion: pull.version,
          dataChanges: input.dataChanges,
          recordingProofs,
        },
        ctx,
        runtime,
        hash,
      )
    : undefined;
  if (!dataUpload)
    await ctx.db.insert(dataPullUploads).values({
      pullId: pull.threadId,
      memberId: ctx.actor.memberId,
      hash,
      version: pull.version,
      requestId: input.requestId,
      accepted: [],
      targets: [],
    });
  return {
    thread,
    pull,
    hash,
    dataUpload,
    dataVersion: dataUpload?.dataVersion ?? pull.version,
  };
}

export function registerDataPullSummary(
  registry: Registry,
  activeRuntime?: () => QueryRuntime | undefined,
  overlay?: RowOverlay,
  sqlAvailable: () => Promise<boolean> = async () => false,
) {
  registerDataChangeAudience(registry);
  registry.register(
    dataPullCommands.reviewRoster,
    async ({ pullRequestId, includeThreadActivity }, ctx) => {
      const { pull, thread, issue } = await dataPull(ctx, pullRequestId, false);
      if (thread.isPrivate || (await linkedFilePull(ctx, pullRequestId)))
        throw missing();
      const canManage =
        pull.state === "open" &&
        !!issue.project.role &&
        !issue.project.archived &&
        !issue.channel.archived &&
        !isAgentActor(ctx.actor) &&
        !!(await membership(ctx.db, ctx.actor.memberId, issue.channel.id));
      const reader = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
      const { validApproverIds } = await dataReviewState(
        ctx,
        pull,
        thread,
        issue.project,
        issue.channel,
        reader?.summary ?? null,
        true,
      );
      const roster = await readDataReviewRequests(
        ctx,
        pullRequestId,
        issue.project.id,
        thread.authorId,
        canManage,
      );
      const activity = includeThreadActivity
        ? await ctx.db
            .select()
            .from(dataPullStateActivity)
            .where(eq(dataPullStateActivity.pullId, pullRequestId))
            .orderBy(dataPullStateActivity.createdAt, dataPullStateActivity.id)
        : undefined;
      const submittedReviews = includeThreadActivity
        ? await ctx.db
            .select({
              threadId: dataPullReviews.threadId,
              verdict: dataPullReviews.verdict,
              dataVersion: dataPullReviews.version,
            })
            .from(dataPullReviews)
            .innerJoin(threads, eq(threads.id, dataPullReviews.threadId))
            .where(
              and(
                eq(dataPullReviews.pullId, pullRequestId),
                eq(threads.parentThreadId, pullRequestId),
                eq(threads.isPrivate, false),
                isNull(threads.dataReviewRdbId),
                isNull(threads.deletedAt),
                visiblePost(ctx.actor.memberId),
              ),
            )
        : undefined;
      return {
        ...roster,
        ...(submittedReviews && { submittedReviews }),
        ...(activity && {
          stateActivity: activity.map(
            ({ id, kind, actorId, byIssueStatus, createdAt }) => ({
              id,
              kind,
              actorId,
              byIssueStatus,
              createdAt,
            }),
          ),
        }),
        validApproverIds: [...validApproverIds],
      };
    },
  );
  registry.register(
    dataPullCommands.reviewComments,
    async ({ pullRequestId, includeDataContext }, ctx) => {
      const { thread } = await dataPull(ctx, pullRequestId, false);
      if (thread.isPrivate || (await linkedFilePull(ctx, pullRequestId)))
        throw missing();
      const reviews = await ctx.db
        .select({ id: dataPullReviews.threadId })
        .from(dataPullReviews)
        .innerJoin(threads, eq(threads.id, dataPullReviews.threadId))
        .where(
          and(
            eq(dataPullReviews.pullId, pullRequestId),
            isNull(threads.deletedAt),
            visiblePost(ctx.actor.memberId),
          ),
        );
      return readDataReviewComments(
        ctx,
        pullRequestId,
        reviews.map((review) => review.id),
        includeDataContext,
      );
    },
  );
  registry.register(dataPullCommands.requestReview, async (input, ctx) => {
    if (isAgentActor(ctx.actor))
      throw new CommandError(
        "forbidden",
        "This operation requires a member session.",
        403,
      );
    const { pull, thread, issue } = await dataPull(
      ctx,
      input.pullRequestId,
      true,
    );
    if (thread.isPrivate || (await linkedFilePull(ctx, input.pullRequestId)))
      throw missing();
    if (pull.state !== "open") throw changed();
    if (input.memberId === thread.authorId)
      throw invalid("Choose a reviewer other than the author.");
    if (
      issue.channel.archived ||
      !(await membership(ctx.db, ctx.actor.memberId, issue.channel.id))
    )
      throw new CommandError(
        "forbidden",
        "You can't request a review in this channel.",
        403,
      );
    return changeDataReviewRequest(ctx, issue.project.id, input);
  });
  registry.register(dataPullCommands.receipts, async (i, ctx) => {
    if (isAgentActor(ctx.actor))
      throw new CommandError(
        "forbidden",
        "Data uploads require a member session.",
        403,
      );
    const { pull } = await dataPull(ctx, i.pullRequestId, false);
    const changes = z.array(dataChange).parse(pull.changes);
    if (changes.some((c) => c.rdbId === ctx.actor.workspaceId))
      await requireDataMember(ctx);
    await requireExternalTargets(ctx, changes, false);
    if (pull.issueId !== i.issueId) throw missing();
    const receipts = await ctx.db
      .select({
        requestId: dataPullUploads.requestId,
        dataVersion: dataPullUploads.version,
        accepted: dataPullUploads.accepted,
      })
      .from(dataPullUploads)
      .where(
        and(
          eq(dataPullUploads.pullId, pull.threadId),
          eq(dataPullUploads.memberId, ctx.actor.memberId),
          inArray(dataPullUploads.requestId, i.requestIds),
        ),
      );
    return dataPullCommands.receipts.output.parse({ receipts });
  });
  registry.onAgentAction(
    dataPullCommands.merge.name,
    async (raw, ctx, mode) => {
      const { pullRequestId, expectedDataVersion } =
        dataPullCommands.merge.input.parse(raw);
      const { pull, thread, issue } = await dataPull(ctx, pullRequestId, false);
      if (await linkedFilePull(ctx, pullRequestId))
        throw new CommandError(
          "not_mergeable",
          "Use the linked GitHub pull request to apply its data.",
          409,
        );
      const target = {
        projectId: issue.project.id,
        pullRequestId,
        issueId: pull.issueId,
        title: pull.title,
        dataVersion: expectedDataVersion,
      };
      if (mode === "replay")
        return { requiresApproval: true, group: "issues_prs", effect: target };
      if (pull.version !== expectedDataVersion) throw changed();
      if (pull.state !== "open")
        throw new CommandError(
          "not_mergeable",
          "The pull request is not open for review.",
          409,
        );
      const access = rdbIds(pull.changes).includes(ctx.actor.workspaceId)
        ? await requireDataMember(ctx)
        : null;
      const runtime = activeRuntime?.();
      const policy = await dataReviewState(
        ctx,
        pull,
        thread,
        issue.project,
        issue.channel,
        access,
        !!runtime?.accepting && runtime.workspaceId === ctx.actor.workspaceId,
      );
      if (!policy.state.mergeAllowed)
        throw new CommandError(
          "not_mergeable",
          policy.state.mergeBlockReason === "changes_requested"
            ? "Changes requested."
            : "Review required.",
          409,
        );
      return {
        requiresApproval: true,
        group: "issues_prs",
        effect: {
          ...target,
          before: {
            pullState: pull.state,
            issueStatus: issue.row?.status ?? null,
          },
          after: { pullState: "merged", issueStatus: "completed" },
        },
      };
    },
  );
  registry.onAgentAction(dataPullCommands.add.name, async (raw, ctx, mode) => {
    const input = dataPullCommands.add.input.parse(raw);
    const { pull, thread, issue } = await dataPull(
      ctx,
      input.pullRequestId,
      false,
    );
    if (input.dataChanges.some((c) => c.rdbId === ctx.actor.workspaceId))
      await requireDataMember(ctx);
    await requireExternalTargets(ctx, input.dataChanges, false);
    if (
      (input.issueId && input.issueId !== pull.issueId) ||
      (input.expectedMemberId &&
        input.expectedMemberId !== ctx.actor.memberId) ||
      (input.expectedWorkspaceId &&
        input.expectedWorkspaceId !== ctx.actor.workspaceId)
    )
      throw changed();
    const isPublic = !thread.isPrivate;
    const target = {
      projectId: issue.project.id,
      pullRequestId: input.pullRequestId,
      issueId: pull.issueId,
      requestId: input.requestId,
      changeCount: input.dataChanges.length,
    };
    if (mode === "replay")
      return {
        requiresApproval: isPublic,
        group: "issues_prs",
        effect: target,
      };
    if (
      !["draft", "open"].includes(pull.state) ||
      (input.expectedDataVersion !== undefined &&
        input.expectedDataVersion !== pull.version)
    )
      throw changed();
    return {
      requiresApproval: isPublic,
      group: "issues_prs",
      effect: {
        ...target,
        dataVersion: pull.version,
      },
    };
  });
  registry.onAgentAction(dataPullCommands.check.name, async (raw, ctx) => {
    const { pullRequestId } = dataPullCommands.check.input.parse(raw);
    const { pull, thread, issue } = await dataPull(ctx, pullRequestId, false);
    return {
      requiresApproval: !thread.isPrivate,
      group: "issues_prs",
      effect: {
        projectId: issue.project.id,
        pullRequestId,
        issueId: pull.issueId,
        dataVersion: pull.version,
      },
    };
  });
  registry.onAgentAction(
    dataPullCommands.resolve.name,
    async (raw, ctx, mode) => {
      const input = dataPullCommands.resolve.input.parse(raw);
      const { pull, thread, issue } = await dataPull(
        ctx,
        input.pullRequestId,
        false,
      );
      await requireProject(ctx, issue.project.id, "data-only");
      await requireDataMember(ctx);
      const isPublic = !thread.isPrivate;
      const target = {
        projectId: issue.project.id,
        pullRequestId: input.pullRequestId,
        issueId: pull.issueId,
        changeId: input.changeId,
        choice: input.choice,
        expectedDataVersion: input.expectedDataVersion,
      };
      if (mode === "replay")
        return {
          requiresApproval: isPublic,
          group: "issues_prs",
          effect: target,
        };
      if (
        pull.version !== input.expectedDataVersion ||
        !["open", "draft"].includes(pull.state)
      )
        throw changed();
      return {
        requiresApproval: isPublic,
        group: "issues_prs",
        effect: target,
      };
    },
  );
  registry.register(dataPullCommands.add, (input, ctx) =>
    addDeviceChanges(input, ctx, activeRuntime?.()),
  );
  registry.register(dataPullCommands.merge, (input, ctx) =>
    mergeReviewedData(ctx, input, activeRuntime?.(), sqlAvailable),
  );
  function inspect<T>(
    ctx: CommandContext,
    work: (
      runtime: QueryRuntime,
      overlay: RowOverlay,
      signal: AbortSignal,
    ) => Promise<T>,
  ) {
    const runtime = activeRuntime?.();
    if (!runtime || !overlay || runtime.workspaceId !== ctx.actor.workspaceId)
      throw new CommandError(
        "rdb_unavailable",
        "Row conflict inspection is unavailable.",
        503,
      );
    if (
      ctx.pluginSqlView ||
      ctx.authenticatedMentionAgent ||
      (isAgentActor(ctx.actor) && !ctx.actor.runId)
    )
      throw new CommandError(
        "forbidden",
        "Row conflict inspection requires a member session.",
        403,
      );
    return runtime.run(randomUUID(), (signal) =>
      work(runtime, overlay, signal),
    );
  }
  async function checkedSummary(
    ctx: CommandContext,
    pull: Pull,
    name: string,
    runtime: QueryRuntime,
    overlay: RowOverlay,
    signal: AbortSignal,
  ) {
    const result = summary(pull, name);
    if (!["draft", "open"].includes(pull.state)) return result;
    const all = z.array(dataChange).parse(pull.changes);
    let blocked = false;
    for (const database of result.databases) {
      if (database.access !== "visible") continue;
      const tableChanges = all
        .filter((c) => c.rdbId === database.rdbId)
        .sort((a, b) => a.seq - b.seq);
      const creates = tableChanges.filter(isNewTable);
      const createEntries: {
        id: string;
        table: ReturnType<typeof parseNewTable>;
      }[] = [];
      const preCreateConflicts = new Set<string>();
      {
        const activeSchemas = new Map<
          string,
          { physical: string; oid: number }
        >();
        const renamedAway = new Set<string>();
        const droppedSchemas = new Set<string>();
        const droppedTables = new Set<string>();
        const occupiedNames = new Set<string>();
        const physOf = (schema: string) =>
          activeSchemas.get(schema)?.physical ?? schema;
        for (const c of tableChanges) {
          if (isSchemaEdit(c)) {
            if (c.after === null) {
              const existing = activeSchemas.get(c.schemaName);
              if (existing) activeSchemas.delete(c.schemaName);
              droppedSchemas.add(c.schemaName);
            } else {
              const existing = activeSchemas.get(c.schemaName);
              if (existing) {
                activeSchemas.delete(c.schemaName);
                activeSchemas.set(c.after.name, existing);
              } else {
                activeSchemas.set(c.after.name, {
                  physical: c.schemaName,
                  oid: c.before.oid,
                });
              }
              renamedAway.delete(c.after.name);
              renamedAway.add(c.schemaName);
            }
            continue;
          }
          if (isNewTable(c)) {
            if (
              renamedAway.has(c.schemaName) ||
              droppedSchemas.has(c.schemaName)
            ) {
              preCreateConflicts.add(c.id);
              continue;
            }
            const activeCopy = new Map(activeSchemas);
            const awayCopy = new Set(renamedAway);
            const droppedCopy = new Set(droppedSchemas);
            const overlayResolve = (
              schema: string,
            ): OverlaySchemaResolution => {
              if (droppedCopy.has(schema))
                throw new SqlPolicyError(
                  "This branch renames or deletes the schema.",
                );
              if (awayCopy.has(schema))
                throw new SqlPolicyError("This schema no longer exists.");
              const active = activeCopy.get(schema);
              return active
                ? { physical: active.physical, expectedOid: active.oid }
                : { physical: schema };
            };
            createEntries.push({
              id: c.id,
              table: {
                ...parseNewTable(c),
                overlayResolve,
                overlayDroppedTables: new Set(droppedTables),
                overlayOccupiedNames: new Set(occupiedNames),
              },
            });
            continue;
          }
          if (isTableDrop(c)) {
            droppedTables.add(
              JSON.stringify([physOf(c.schemaName), c.tableName]),
            );
          } else if (isTableRename(c)) {
            occupiedNames.add(
              JSON.stringify([physOf(c.schemaName), c.after.name]),
            );
          } else if (isIndexCreate(c)) {
            occupiedNames.add(
              JSON.stringify([physOf(c.schemaName), c.after.index.name]),
            );
          } else if (isIndexDrop(c)) {
            occupiedNames.delete(
              JSON.stringify([physOf(c.schemaName), c.before.index.name]),
            );
          }
        }
      }
      const structureConflicts = new Set([
        ...preCreateConflicts,
        ...(await inspectPullTableCreates(
          ctx,
          runtime,
          overlay,
          signal,
          createEntries,
        )),
      ]);
      const schemaRenames = tableChanges.filter(isSchemaRename);
      const stackedOids = new Set(
        tableChanges
          .filter(
            (c) =>
              isColumnAdd(c) ||
              isColumnAlteration(c) ||
              isTableIndex(c) ||
              isColumnDrop(c) ||
              isColumnNarrow(c),
          )
          .map((c) => c.before.relationOid),
      );
      const edits = tableChanges
        .filter((c) => isTableComment(c) || isRename(c))
        .filter(
          (c) =>
            !(
              (isColumnRename(c) || isTableComment(c)) &&
              stackedOids.has(c.before.relationOid)
            ),
        )
        .sort((a, b) => a.seq - b.seq);
      const editIds = new Set(edits.map((c) => c.id));
      const editConflicts = await inspectTableComments(
        ctx,
        runtime,
        signal,
        edits,
        schemaRenames,
        stackedOids,
      );
      const addConflicts = stackedOids.size
        ? await checkColumnChanges(
            ctx,
            runtime,
            overlay,
            signal,
            tableChanges,
            all,
          )
        : new Set<string>();
      const checkedSchemaRenames = new Map<
        string,
        { physical: string; oid: number; chain: Set<string> }
      >();
      const checkedSchemaRenamedAway = new Map<string, number>();
      const checkedSchemaDrops = new Set<string>();
      const checkedSchemaCreates = new Set<string>();
      for (const change of tableChanges) {
        if (isNewSchema(change))
          try {
            if (
              checkedSchemaCreates.has(change.schemaName) ||
              checkedSchemaRenames.has(change.schemaName) ||
              checkedSchemaDrops.has(change.schemaName)
            ) {
              addConflicts.add(change.id);
              continue;
            }
            await inspectSchema(ctx, runtime, signal, (c) =>
              observeSchemaCreate(c, change.schemaName),
            );
            checkedSchemaCreates.add(change.schemaName);
          } catch (e) {
            if (e instanceof OriginalInsertError && e.code === "conflict")
              addConflicts.add(change.id);
            else throw e;
          }
        if (isSchemaEdit(change))
          try {
            if (change.after === null) {
              const existing = checkedSchemaRenames.get(change.schemaName);
              const physical = existing?.physical ?? change.schemaName;
              if (
                checkedSchemaDrops.has(change.schemaName) ||
                checkedSchemaRenamedAway.has(change.schemaName) ||
                (existing && existing.oid !== change.before.oid)
              ) {
                addConflicts.add(change.id);
                continue;
              }
              // The original still holds the tables this PR drops first.
              const current = await inspectSchema(ctx, runtime, signal, (c) =>
                observeSchemaEdit(c, physical),
              );
              const droppedTables = new Set(
                tableChanges.flatMap((c) =>
                  isTableDrop(c) &&
                  c.schemaName === change.schemaName &&
                  c.seq < change.seq
                    ? [c.tableName]
                    : [],
                ),
              );
              if (
                current.before.oid !== change.before.oid ||
                current.other ||
                current.tables.some((t) => !droppedTables.has(t))
              )
                addConflicts.add(change.id);
              else if (existing) {
                checkedSchemaRenames.delete(change.schemaName);
                for (const name of existing.chain) {
                  checkedSchemaDrops.add(name);
                  checkedSchemaRenamedAway.delete(name);
                }
              } else {
                checkedSchemaDrops.add(change.schemaName);
              }
            } else {
              const existing = checkedSchemaRenames.get(change.schemaName);
              const physical = existing?.physical ?? change.schemaName;
              const dest = change.after.name;
              const awayAtDest = checkedSchemaRenamedAway.get(dest);
              if (
                checkedSchemaDrops.has(change.schemaName) ||
                checkedSchemaDrops.has(dest) ||
                checkedSchemaCreates.has(dest) ||
                checkedSchemaRenames.has(dest) ||
                (awayAtDest !== undefined && awayAtDest !== existing?.oid) ||
                (existing && existing.oid !== change.before.oid) ||
                change.after.oid !== change.before.oid
              ) {
                addConflicts.add(change.id);
                continue;
              }
              const ignoredOccupiedNames = existing?.chain.has(dest)
                ? new Set([dest])
                : undefined;
              const current = await inspectSchema(ctx, runtime, signal, (c) =>
                observeSchemaEdit(c, physical, dest, { ignoredOccupiedNames }),
              );
              if (current.before.oid !== change.before.oid) {
                addConflicts.add(change.id);
                continue;
              }
              if (existing) {
                checkedSchemaRenames.delete(change.schemaName);
                existing.chain.add(dest);
                checkedSchemaRenames.set(dest, existing);
              } else {
                checkedSchemaRenames.set(dest, {
                  physical,
                  oid: change.before.oid,
                  chain: new Set([change.schemaName, dest]),
                });
              }
              checkedSchemaRenamedAway.delete(dest);
              checkedSchemaRenamedAway.set(
                change.schemaName,
                change.before.oid,
              );
            }
          } catch (e) {
            if (
              (e instanceof OriginalInsertError && e.code === "conflict") ||
              e instanceof SchemaOwnerError ||
              e instanceof SchemaContentsError
            )
              addConflicts.add(change.id);
            else throw e;
          }
        if (isTableDrop(change) || isTableRestore(change)) {
          if (
            isTableDrop(change) &&
            (checkedSchemaRenamedAway.has(change.schemaName) ||
              checkedSchemaDrops.has(change.schemaName))
          ) {
            addConflicts.add(change.id);
          } else {
            const existing = isTableDrop(change)
              ? checkedSchemaRenames.get(change.schemaName)
              : undefined;
            if (
              !(await checkTableRetention(
                ctx,
                runtime,
                signal,
                change,
                10000 - countDataRows(all.filter((c) => c.id !== change.id)),
                existing
                  ? {
                      physicalSchema: existing.physical,
                      expectedSchemaOid: existing.oid,
                    }
                  : undefined,
              ))
            )
              addConflicts.add(change.id);
          }
        }
        if (
          (isColumnRestore(change) || isNarrowRestore(change)) &&
          !(await checkRetention(
            ctx,
            runtime,
            signal,
            change,
            10000 - countDataRows(all.filter((c) => c.id !== change.id)),
          ))
        )
          addConflicts.add(change.id);
      }
      const orderedChanges = columnDependencyOrder(
        [...tableChanges].sort((a, b) => a.seq - b.seq),
      );
      const restoreOids = new Set<number>();
      const anyPriorStructureOids = new Set<number>();
      for (const change of orderedChanges) {
        if (isColumnRestore(change) || isNarrowRestore(change)) {
          const oid = change.before.relationOid;
          if (anyPriorStructureOids.has(oid)) addConflicts.add(change.id);
          restoreOids.add(oid);
          anyPriorStructureOids.add(oid);
        } else if (
          isColumnAdd(change) ||
          isColumnAlteration(change) ||
          isTableIndex(change) ||
          isColumnNarrow(change) ||
          isColumnDrop(change) ||
          isRename(change) ||
          isTableComment(change)
        ) {
          const oid = change.before.relationOid;
          if (restoreOids.has(oid)) {
            if (editIds.has(change.id)) editConflicts.add(change.id);
            else addConflicts.add(change.id);
          }
          anyPriorStructureOids.add(oid);
        }
      }
      const metrics = tableChanges
        .filter(isMetricViewChange)
        .sort((a, b) => a.seq - b.seq);
      for (const id of await inspectMetricChanges(ctx, metrics))
        addConflicts.add(id);
      for (const target of database.targets) {
        const rows =
          target.targetKind !== "table" || !target.schemaName
            ? []
            : rowsForTarget(all, database.rdbId, target.targetId);
        const tableConflicts = creates.filter(
          (c) => c.targetId === target.targetId && structureConflicts.has(c.id),
        ).length;
        target.conflictCount =
          edits.filter(
            (c) => c.targetId === target.targetId && editConflicts.has(c.id),
          ).length +
          all.filter(
            (c) => c.targetId === target.targetId && addConflicts.has(c.id),
          ).length +
          tableConflicts +
          (tableConflicts
            ? 0
            : (
                await inspectPullTable(
                  ctx,
                  runtime,
                  overlay,
                  signal,
                  pull,
                  rows,
                  undefined,
                  all,
                )
              ).length);
        if (target.conflictCount) blocked = true;
      }
    }
    return {
      ...result,
      ...(blocked && { mergeBlock: { code: "conflicts" as const } }),
    };
  }
  registry.register(dataPullCommands.check, async ({ pullRequestId }, ctx) => {
    // The original checkData input has no opt-in for new review reason enums.
    const checked = await readSummary(pullRequestId, true, true, ctx);
    return {
      dataVersion: checked.dataVersion,
      databases: checked.databases,
      ...("mergeBlock" in checked && { mergeBlock: checked.mergeBlock }),
    };
  });
  type Displayed = z.output<typeof dataPullCommands.resolve.input>;
  async function lockedConflict(
    ctx: CommandContext,
    input: Pick<
      Displayed,
      "pullRequestId" | "changeId" | "stamp" | "expectedDataVersion"
    >,
    runtime: QueryRuntime,
    overlay: RowOverlay,
    signal: AbortSignal,
  ) {
    await ctx.db
      .select({ id: members.id })
      .from(members)
      .where(eq(members.id, ctx.actor.memberId))
      .for("share");
    const { pull, issue } = await dataPull(ctx, input.pullRequestId, true);
    await ctx.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, ctx.actor.workspaceId))
      .for("no key update");
    await requireProject(ctx, issue.project.id, "data-only");
    const access = await requireDataMember(ctx);
    if (
      pull.version !== input.expectedDataVersion ||
      !["open", "draft"].includes(pull.state)
    )
      throw changed();
    const changes = z.array(dataChange).parse(pull.changes);
    const row = changes.find((c) => c.id === input.changeId);
    if (!row || !isRowChange(row) || row.rdbId !== access.id) throw changed();
    const table = rowsForTarget(changes, access.id, row.targetId);
    const [current] = await inspectPullTable(
      ctx,
      runtime,
      overlay,
      signal,
      pull,
      table,
      new Set([row.id]),
      changes,
    );
    if (!current || current.stamp !== input.stamp) throw changed();
    return { pull, row, changes, current, table, access };
  }
  async function trialConversion(
    ctx: CommandContext,
    runtime: QueryRuntime,
    overlay: RowOverlay,
    signal: AbortSignal,
    locked: Awaited<ReturnType<typeof lockedConflict>>,
    selectedKey: z.output<
      typeof dataPullCommands.prepareInsertTarget.input
    >["selectedKey"],
    expected?: Displayed["insertTarget"],
  ) {
    const { pull, row, current, table } = locked;
    if (current.kind !== "insert_collision" || row.op !== "insert")
      throw invalid("Choose a conflicting inserted row.");
    const selection = await selectInsertTarget(
      ctx,
      {
        pullRequestId: pull.threadId,
        changeId: row.id,
        stamp: current.stamp,
        expectedDataVersion: pull.version,
        selectedKey,
      },
      row,
      expected,
    );
    const trial = table.map((c) => (c.id === row.id ? selection.update : c));
    const conflicts = await inspectPullTable(
      ctx,
      runtime,
      overlay,
      signal,
      pull,
      trial,
      undefined,
      locked.changes,
    );
    return {
      ...selection,
      canKeepPullRequest: !conflicts.some((c) => c.changeId === row.id),
    };
  }
  registry.register(dataPullCommands.prepareInsertTarget, async (input, ctx) =>
    inspect(ctx, async (runtime, overlay, signal) => {
      const locked = await lockedConflict(ctx, input, runtime, overlay, signal);
      const { insertTarget, canKeepPullRequest } = await trialConversion(
        ctx,
        runtime,
        overlay,
        signal,
        locked,
        input.selectedKey,
      );
      return { insertTarget, canKeepPullRequest };
    }),
  );
  registry.register(dataPullCommands.resolve, async (input, ctx) =>
    inspect(ctx, async (runtime, overlay, signal) => {
      const locked = await lockedConflict(ctx, input, runtime, overlay, signal);
      const { changes, pull, row, current, access } = locked;
      let replacement: RowChange | undefined;
      if (input.insertTarget) {
        if (input.choice !== "keep_pull_request")
          throw invalid("Confirm the selected row to keep the pull request.");
        const trial = await trialConversion(
          ctx,
          runtime,
          overlay,
          signal,
          locked,
          input.insertTarget.selectedKey,
          input.insertTarget,
        );
        if (!trial.canKeepPullRequest)
          throw new CommandError(
            "conflict",
            "The selected update still conflicts with the original data.",
            409,
          );
        replacement = trial.update;
      } else {
        if (!current.choices.includes(input.choice))
          throw invalid("Choose an available conflict resolution.");
        if (input.choice === "keep_pull_request")
          replacement = rebasePullRow(row, current.columns);
      }
      const next = changes.flatMap((c) =>
        c.id !== row.id ? [c] : replacement ? [replacement] : [],
      );
      const version = pull.version + 1;
      await advanceLinkedDataVersion(ctx, pull.threadId, version);
      await ctx.db
        .update(dataOnlyPulls)
        .set({ changes: next, version })
        .where(eq(dataOnlyPulls.threadId, pull.threadId));
      await ctx.db.insert(dataPullResolutions).values({
        pullId: pull.threadId,
        version,
        actorId: ctx.actor.memberId,
        rdbId: access.id,
        schemaName: row.schemaName,
        tableName: row.tableName,
      });
      const result = await checkedSummary(
        ctx,
        { ...pull, changes: next, version },
        access.display_name,
        runtime,
        overlay,
        signal,
      );
      await ctx.emit(
        "projects.pull.updated",
        { threadId: pull.threadId },
        { type: "thread", id: pull.threadId },
      );
      signal.throwIfAborted();
      return result;
    }),
  );
  registry.register(
    dataPullCommands.diff,
    withRecordedAgentNames(
      async (
        {
          pullRequestId,
          rdb,
          schema,
          table,
          entity,
          metric_view,
          cursor,
          includeConflicts,
          includeTableCreates,
          includeCreatedTableRefs,
          includeTableEdits,
          includeColumnEdits,
          includeColumnAlterations,
          includeColumnTypeChanges,
          includeSchemaCreates,
          includeSchemaEdits,
          includeTableIndexes,
          includeTableDrops,
          includeColumnDrops,
          includeRetainedTypeChanges,
          includeColumnAdds,
          includeRenames,
          includeEntityDeletes,
          includeViews,
        }: z.output<typeof dataPullCommands.diff.input>,
        ctx: CommandContext,
      ) => {
        const { pull } = await dataPull(ctx, pullRequestId, false);
        if (metric_view !== undefined) {
          const targetRdb = rdb === "workspace" ? ctx.actor.workspaceId : rdb;
          if (targetRdb === ctx.actor.workspaceId) {
            if (!(await readableBuiltin(ctx, ctx.actor.workspaceId, false)))
              throw missing();
          } else if (
            !rdbIds(pull.changes).includes(targetRdb) ||
            !(await externalPullAccess(ctx, targetRdb))
          )
            throw missing();
          const matches = z
            .array(dataChange)
            .parse(pull.changes)
            .filter(
              (c) =>
                c.op === "metric_view" &&
                c.rdbId === targetRdb &&
                c.name === metric_view,
            )
            .sort((a, b) => a.seq - b.seq);
          return {
            dataVersion: pull.version,
            changes: matches.slice(cursor, cursor + 100),
            nextCursor: cursor + 100 < matches.length ? cursor + 100 : null,
          };
        }
        if (!schema) throw missing();
        // The table's changes of one RDB, following renames (08 DR-07).
        const tableChanges = (
          all: z.output<typeof dataChange>[],
          rdbId: string,
        ) => {
          const schemaTrace = traceSchemaRenames(
            [...all].sort((a, b) => a.seq - b.seq),
            rdbId,
          );
          const schemaNames =
            schemaTrace.currentToState.get(schema)?.chainNames ??
            schemaTrace.renamedAway.get(schema)?.chainNames ??
            schemaTrace.droppedChains.get(schema)?.chainNames ??
            new Set([schema]);
          const matchedRenames =
            table !== undefined && includeRenames
              ? all
                  .filter(isRename)
                  .filter(
                    (c) =>
                      c.rdbId === rdbId &&
                      schemaNames.has(c.schemaName) &&
                      (c.tableName === table ||
                        (c.before.columnNumber === undefined &&
                          c.after.name === table)),
                  )
              : [];
          const renameOids = new Set(
            matchedRenames
              .filter((c) => c.before.columnNumber === undefined)
              .map((c) => c.before.relationOid),
          );
          const matchedTargets = new Set(
            table !== undefined
              ? all
                  .filter(
                    (c) =>
                      c.rdbId === rdbId &&
                      "schemaName" in c &&
                      schemaNames.has(c.schemaName) &&
                      (("tableName" in c && c.tableName === table) ||
                        (includeRenames &&
                          isRename(c) &&
                          c.before.columnNumber === undefined &&
                          c.after.name === table)),
                  )
                  .map((c) => c.targetId)
              : [],
          );
          const target = all
            .filter(
              (c): c is PullChange =>
                (isRowChange(c) ||
                  (includeSchemaCreates === true && isNewSchema(c)) ||
                  (includeSchemaEdits === true && isSchemaEdit(c)) ||
                  (includeTableCreates === true && isNewTable(c)) ||
                  (includeRenames === true && isRename(c)) ||
                  (isColumnAlteration(c) &&
                    (c.before.column.type === c.after.column.type
                      ? includeColumnAlterations === true
                      : includeColumnTypeChanges === true)) ||
                  (includeRetainedTypeChanges === true &&
                    (isColumnNarrow(c) || isNarrowRestore(c))) ||
                  (includeTableIndexes === true && isTableIndex(c)) ||
                  (includeTableDrops === true &&
                    ((isTableDrop(c) &&
                      (!c.before.definition.indexes ||
                        includeTableIndexes === true)) ||
                      (isTableRestore(c) &&
                        (!c.after.indexes || includeTableIndexes === true)))) ||
                  (includeColumnDrops === true &&
                    (isColumnDrop(c) || isColumnRestore(c))) ||
                  (includeColumnAdds === true && isColumnAdd(c)) ||
                  (includeViews === true && isViewChange(c)) ||
                  (isTableComment(c) &&
                    (c.before.column
                      ? includeColumnEdits === true
                      : includeTableEdits === true))) &&
                c.rdbId === rdbId &&
                schemaNames.has(c.schemaName) &&
                (table === undefined
                  ? c.tableName === undefined
                  : c.tableName === table ||
                    matchedTargets.has(c.targetId) ||
                    (isStackableChange(c) &&
                      renameOids.has(c.before.relationOid))),
            )
            .sort((a, b) => a.seq - b.seq);
          return target;
        };
        if (rdb !== "workspace" && rdb !== ctx.actor.workspaceId) {
          const access = await externalPullAccess(ctx, rdb);
          if (
            !rdbIds(pull.changes).includes(rdb) ||
            !access ||
            !externalPullSchemas(
              access.included_schemas,
              z.array(dataChange).parse(pull.changes),
              rdb,
            ).has(schema)
          )
            throw missing();
          const external = z.array(dataChange).parse(pull.changes);
          const rows = (
            entity !== undefined
              ? external
                  .filter(isEntityChange)
                  .filter(
                    (c) =>
                      c.rdbId === rdb &&
                      c.name === entity &&
                      (c.after !== null || includeEntityDeletes === true) &&
                      entitySchema(c) === schema,
                  )
              : tableChanges(external, rdb)
          ).sort((a, b) => a.seq - b.seq);
          return {
            dataVersion: pull.version,
            changes: rows.slice(cursor, cursor + 100),
            nextCursor: rows.length > cursor + 100 ? cursor + 100 : null,
          };
        }
        if (!(await readableBuiltin(ctx, ctx.actor.workspaceId, false)))
          throw missing();
        const all = z.array(dataChange).parse(pull.changes);
        if (entity !== undefined) {
          const matches = all
            .filter(isEntityChange)
            .filter(
              (c) =>
                c.rdbId === ctx.actor.workspaceId &&
                c.name === entity &&
                (c.after !== null || includeEntityDeletes === true) &&
                entitySchema(c) === schema,
            )
            .sort((a, b) => a.seq - b.seq);
          return {
            dataVersion: pull.version,
            changes: matches.slice(cursor, cursor + 100),
            nextCursor: cursor + 100 < matches.length ? cursor + 100 : null,
          };
        }
        const target = tableChanges(all, ctx.actor.workspaceId);
        const page = target.slice(cursor, cursor + 100);
        const result = {
          dataVersion: pull.version,
          changes: includeCreatedTableRefs
            ? page
            : page.map((change) => {
                if (change.op !== "insert" || !change.createdTable)
                  return change;
                const { createdTable: _ref, ...legacy } = change;
                return legacy;
              }),
          nextCursor: cursor + 100 < target.length ? cursor + 100 : null,
        };
        if (!includeConflicts) return result;
        return inspect(ctx, async (runtime, overlay, signal) => {
          const conflicts: Awaited<ReturnType<typeof inspectPullTable>> = [];
          if (["draft", "open"].includes(pull.state)) {
            const targetIds = [
              ...new Set(page.filter(isRowChange).map((c) => c.targetId)),
            ];
            for (const targetId of targetIds) {
              const targetRows = rowsForTarget(
                all,
                ctx.actor.workspaceId,
                targetId,
              );
              const wanted = new Set(
                page
                  .filter((c) => isRowChange(c) && c.targetId === targetId)
                  .map((c) => c.id),
              );
              conflicts.push(
                ...(await inspectPullTable(
                  ctx,
                  runtime,
                  overlay,
                  signal,
                  pull,
                  targetRows,
                  wanted,
                  all,
                )),
              );
            }
          }
          const current = await readPullSnapshot(ctx, pullRequestId, pull);
          if (!current.reader) throw missing();
          if (current.pull.state === "merged")
            return { ...result, conflicts: [] };
          return {
            ...result,
            conflicts:
              current.reader.summary.my_role &&
              current.issue.project.role &&
              !current.issue.project.archived
                ? conflicts
                : conflicts.map((c) => ({ ...c, choices: [] })),
          };
        });
      },
    ),
  );
  // The viewer can acquire its DDL fence just after Apply commits. The same
  // version is then final, and replaying it against itself can report conflicts.
  async function readPullSnapshot(
    ctx: CommandContext,
    id: string,
    previous?: Pull,
  ) {
    const current = await dataPull(ctx, id, false);
    if (previous) {
      const applied =
        previous.state === "open" && current.pull.state === "merged";
      if (
        current.pull.version !== previous.version ||
        (current.pull.state !== previous.state && !applied)
      )
        throw changed();
    }
    const reader = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
    return { ...current, reader };
  }
  async function readSummary(
    pullRequestId: string,
    includeReviewState: boolean,
    includeConflicts: boolean,
    ctx: CommandContext,
    forCompletion = false,
  ): Promise<z.output<typeof dataPullCommands.get.output>> {
    let snapshot = await readPullSnapshot(ctx, pullRequestId);
    let result = await groupedSummary(
      ctx,
      snapshot.pull,
      snapshot.reader?.summary.display_name,
    );
    const multi = rdbIds(snapshot.pull.changes).some(
      (id) => id !== ctx.actor.workspaceId,
    );
    let hasConflicts = false;
    let checksUnavailable = false;
    if (
      includeConflicts &&
      snapshot.reader &&
      ["open", "draft"].includes(snapshot.pull.state) &&
      (!multi ||
        result.databases.some(
          (d) =>
            d.access === "visible" &&
            d.rdbId === ctx.actor.workspaceId &&
            d.state === "pending",
        ))
    ) {
      const { pull, reader } = snapshot;
      let checked: ReturnType<typeof summary> | undefined;
      try {
        checked = await inspect(ctx, (runtime, overlay, signal) =>
          checkedSummary(
            ctx,
            multi
              ? {
                  ...pull,
                  changes: z
                    .array(dataChange)
                    .parse(pull.changes)
                    .filter((c) => c.rdbId === ctx.actor.workspaceId),
                }
              : pull,
            reader.summary.display_name,
            runtime,
            overlay,
            signal,
          ),
        );
      } catch (error) {
        if (
          includeReviewState &&
          error instanceof CommandError &&
          error.code === "sql_setup_required"
        )
          checksUnavailable = true;
        else throw error;
      }
      snapshot = await readPullSnapshot(ctx, pullRequestId, pull);
      if (!snapshot.reader) return summary(pull, undefined);
      if (snapshot.pull.state === "merged") {
        result = await groupedSummary(
          ctx,
          snapshot.pull,
          snapshot.reader.summary.display_name,
        );
        checksUnavailable = false;
      } else if (checked) {
        hasConflicts = checked.databases.some(
          (db) =>
            db.access === "visible" &&
            db.targets.some((t) => t.conflictCount > 0),
        );
        if (!multi) result = checked;
        else {
          const builtin = checked.databases.find((d) => d.access === "visible");
          if (builtin)
            result.databases = result.databases.map((d) =>
              d.access === "visible" && d.rdbId === ctx.actor.workspaceId
                ? { ...d, targets: builtin.targets }
                : d,
            );
        }
      }
    }
    const { pull, thread, issue, reader } = snapshot;
    if (includeConflicts && ["open", "draft"].includes(pull.state) && multi) {
      const allChanges = z.array(dataChange).parse(pull.changes);
      for (const database of result.databases) {
        if (
          database.access !== "visible" ||
          database.rdbId === ctx.actor.workspaceId ||
          database.state !== "pending"
        )
          continue;
        const metrics = allChanges
          .filter(isMetricViewChange)
          .filter((c) => c.rdbId === database.rdbId)
          .sort((a, b) => a.seq - b.seq);
        if (!metrics.length) continue;
        const conflicts = await inspectMetricChanges(
          ctx,
          metrics,
          database.rdbId,
        );
        if (!conflicts.size) continue;
        for (const target of database.targets) {
          if (target.targetKind !== "metric_view") continue;
          target.conflictCount += metrics.filter(
            (c) => c.targetId === target.targetId && conflicts.has(c.id),
          ).length;
          if (target.conflictCount) hasConflicts = true;
        }
      }
      if (hasConflicts)
        result = { ...result, mergeBlock: { code: "conflicts" as const } };
    }
    if (!includeReviewState) return result;
    const runtime = activeRuntime?.();
    const { state: reviewState } = await dataReviewState(
      ctx,
      pull,
      thread,
      issue.project,
      issue.channel,
      reader?.summary ?? null,
      !!runtime?.accepting && runtime.workspaceId === ctx.actor.workspaceId,
      forCompletion,
    );
    if (hasConflicts && reviewState.mergeAllowed) {
      reviewState.mergeAllowed = false;
      reviewState.mergeBlockReason = "conflicts";
    }
    if (checksUnavailable) {
      if (reviewState.mergeAllowed) {
        reviewState.mergeAllowed = false;
        reviewState.mergeBlockReason = "unavailable";
      }
      return { ...result, reviewState };
    }
    if (reviewState.mergeAllowed) {
      const parsed = z.array(dataChange).parse(pull.changes);
      const hasUnsupportedStructure = parsed.some(
        (c) => c.op === "structure" && !supportedChange(c),
      );
      const hasStructure = parsed.some((c) => c.op === "structure");
      if (
        hasUnsupportedStructure ||
        (hasStructure && !(await sqlAvailable()))
      ) {
        reviewState.mergeAllowed = false;
        reviewState.mergeBlockReason = "unavailable";
        return { ...result, reviewState };
      }
    }
    const reason = reviewState.mergeBlockReason;
    let missingMembership: string | undefined;
    if (reason === "membership_required") {
      for (const db of result.databases) {
        if (db.access !== "visible") continue;
        const access =
          db.rdbId === ctx.actor.workspaceId
            ? reader?.summary
            : await externalPullAccess(ctx, db.rdbId);
        if (access && !access.my_role) {
          missingMembership = db.rdbId;
          break;
        }
      }
    }
    const mergeBlock = hasConflicts
      ? { code: "conflicts" as const }
      : reason === "membership_required"
        ? {
            code: reason,
            ...(missingMembership && { rdbId: missingMembership }),
          }
        : reason === "stale_approval" || reason === "review_required"
          ? { code: reason }
          : null;
    return { ...result, reviewState, mergeBlock };
  }
  registry.register(
    dataPullCommands.get,
    async (
      {
        pullRequestId,
        includeReviewState,
        includeConflicts,
        resolutionActivity,
        updateActivity,
      },
      ctx,
    ) => {
      // DR-22: an identity insert can hold the exclusive DDL fence until
      // Apply commits. Only repeat this read, after inspect released its
      // viewer and runtime slot. Reauthorize and read the current version,
      // history and approvals from scratch on each attempt.
      const waits = [25, 75, 150, 250, 500];
      let result: Awaited<ReturnType<typeof readSummary>>;
      for (;;) {
        try {
          result = await readSummary(
            pullRequestId,
            !!includeReviewState,
            !!includeConflicts,
            ctx,
          );
          break;
        } catch (error) {
          const wait = waits.shift();
          if (
            !includeConflicts ||
            wait === undefined ||
            !(error instanceof CommandError) ||
            error.status !== 503 ||
            error.code !== "busy"
          )
            throw error;
          await delay(wait);
        }
      }
      if (!resolutionActivity && !updateActivity) return result;
      const updates = updateActivity
        ? await readUpdateActivity(ctx, pullRequestId, updateActivity)
        : undefined;
      const entries = resolutionActivity
        ? await ctx.db.execute<{
            version: number;
            actorId: string;
            createdAt: string;
            count: number;
            rdbId: string;
            schemaName: string;
            tableName: string;
          }>(sql`
            with resolutions as (
              select *, version - row_number() over (
                partition by actor_id, rdb_id, schema_name, table_name order by version
              ) as consecutive
              from ${dataPullResolutions} where pull_id = ${pullRequestId}
            )
            select max(version) as version, actor_id as "actorId",
                   max(created_at)::text as "createdAt", count(*)::int as count,
                   rdb_id as "rdbId", schema_name as "schemaName", table_name as "tableName"
            from resolutions
            group by actor_id, rdb_id, schema_name, table_name, consecutive
            ${resolutionActivity.beforeVersion === undefined ? sql`` : sql`having max(version) < ${resolutionActivity.beforeVersion}`}
            order by version desc limit 51
          `)
        : [];
      const current = await dataPull(ctx, pullRequestId, false);
      if (current.pull.version !== result.dataVersion) throw changed();
      const reader = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
      const readers = new Map<string, Set<string>>();
      for (const id of rdbIds(current.pull.changes)) {
        if (id === ctx.actor.workspaceId) continue;
        const access = await externalPullAccess(ctx, id);
        if (access && access.status !== "archived")
          readers.set(
            id,
            externalPullSchemas(
              access.included_schemas,
              z.array(dataChange).parse(current.pull.changes),
              id,
            ),
          );
      }
      const canRead = (id: string, schema?: string) =>
        id === ctx.actor.workspaceId
          ? !!reader
          : schema
            ? readers.get(id)?.has(schema) === true
            : readers.has(id);
      const visible = result.databases.filter(
        (d) =>
          d.access === "visible" &&
          canRead(d.rdbId) &&
          d.targets.every((t) => canRead(d.rdbId, t.schemaName)),
      );
      const visibleResult: typeof result = {
        ...result,
        databases:
          visible.length === result.databases.length
            ? visible
            : [...visible, { access: "restricted" }],
      };
      if (updates) visibleResult.updateActivity = updates(canRead);
      if (!resolutionActivity) return visibleResult;
      const page = entries.slice(0, 50);
      return {
        ...visibleResult,
        resolutionActivity: {
          entries: page.map((entry) => ({
            dataVersion: entry.version,
            actorId: entry.actorId,
            createdAt: entry.createdAt,
            message: `Resolved ${entry.count} ${entry.count === 1 ? "conflict" : "conflicts"} in ${canRead(entry.rdbId, entry.schemaName) ? `${entry.schemaName}.${entry.tableName}` : "a database you can't access"}`,
          })),
          nextBeforeVersion:
            entries.length > 50 ? (page.at(-1)?.version ?? null) : null,
        },
      };
    },
  );
  const mixedMergeBlock: MixedMergeBlock = async (
    ctx,
    id,
    version,
    forCompletion,
  ) => {
    const result = await readSummary(id, true, true, ctx, forCompletion);
    if (result.dataVersion !== version) throw changed();
    if (forCompletion && result.mergeBlock?.code === "conflicts")
      return "Conflicts with original data";
    if (result.reviewState?.mergeAllowed) return null;
    switch (result.reviewState?.mergeBlockReason) {
      case "conflicts":
        return "Conflicts with original data";
      case "stale_approval":
        return forCompletion
          ? "Review required"
          : "Data changed after the last approval";
      case "review_required":
        return "Review required";
      case "changes_requested":
        return "Changes requested in review";
      case "membership_required": {
        const denied =
          result.mergeBlock?.code === "membership_required"
            ? result.mergeBlock.rdbId
            : undefined;
        const visible = result.databases.find(
          (d) => d.access === "visible" && d.rdbId === denied,
        );
        return visible?.access === "visible"
          ? `Only members of ${visible.displayName} can merge its data changes`
          : "Only members of the database can merge its data changes";
      }
      default:
        return "Data changes cannot be applied.";
    }
  };
  return mixedMergeBlock;
}

async function groupedSummary(
  ctx: CommandContext,
  pull: Pull,
  name?: string,
): Promise<z.output<typeof dataPullCommands.get.output>> {
  const all = z.array(dataChange).parse(pull.changes);
  const ids = rdbIds(all);
  if (ids.every((id) => id === ctx.actor.workspaceId)) {
    const [history] =
      pull.state === "merged" && name
        ? await ctx.db
            .select({ id: dataPullHistory.id })
            .from(dataPullHistory)
            .where(eq(dataPullHistory.pullId, pull.threadId))
        : [];
    return summary(pull, name, history?.id);
  }
  const progress = await ctx.db
    .select()
    .from(dataPullRdbApply)
    .where(eq(dataPullRdbApply.pullId, pull.threadId));
  const databases: z.output<typeof dataPullCommands.get.output>["databases"] =
    [];
  let hidden = false;
  for (const id of ids) {
    const access =
      id === ctx.actor.workspaceId ? null : await externalPullAccess(ctx, id);
    const label = id === ctx.actor.workspaceId ? name : access?.display_name;
    const batch = all.filter((c) => c.rdbId === id);
    const shown = access
      ? externalPullSchemas(access.included_schemas, batch, id)
      : new Set<string>();
    const visible = batch.filter(
      (c) =>
        id === ctx.actor.workspaceId ||
        (access !== null && isMetricViewChange(c)) ||
        ("schemaName" in c && shown.has(c.schemaName)),
    );
    if (!label || visible.length < batch.length) hidden = true;
    if (!label || !visible.length) continue;
    const group = summary({ ...pull, changes: visible }, label).databases[0];
    if (group?.access !== "visible") continue;
    const receipt = progress.find((r) => r.rdbId === id);
    databases.push({
      ...group,
      state: receipt?.state ?? "pending",
      applyId: receipt?.id ?? null,
    });
  }
  if (hidden) databases.push({ access: "restricted" });
  return { dataVersion: pull.version, databases };
}

function rowsForTarget(
  changes: z.infer<typeof dataChange>[],
  rdb: string,
  targetId: string,
) {
  return changes
    .filter(isRowChange)
    .filter((c) => c.rdbId === rdb && c.targetId === targetId)
    .sort((a, b) => a.seq - b.seq);
}

function summary(pull: Pull, name: string | undefined, applied?: string) {
  if (!name)
    return {
      dataVersion: pull.version,
      databases: [{ access: "restricted" as const }],
    };
  const changes = z.array(dataChange).parse(pull.changes);
  if (!changes.length) return { dataVersion: pull.version, databases: [] };
  const targets = new Map<
    string,
    {
      targetId: string;
      targetKind: PullChange["targetKind"];
      name: string;
      schemaName?: string;
      changeCount: number;
      rowCounts: { added: number; modified: number; deleted: number };
      structureChanged: boolean;
      conflictCount: number;
    }
  >();
  for (const c of changes) {
    if (!supportedChange(c)) throw invalid("Unsupported data change.");
    let target = targets.get(c.targetId);
    if (!target) {
      target = {
        targetId: c.targetId,
        targetKind: c.targetKind,
        name:
          c.op === "entity" || c.op === "metric_view"
            ? c.name
            : (c.tableName ?? c.schemaName),
        schemaName:
          c.op === "entity"
            ? entitySchema(c)
            : c.op === "metric_view"
              ? undefined
              : c.schemaName,
        changeCount: 0,
        rowCounts: { added: 0, modified: 0, deleted: 0 },
        structureChanged: false,
        conflictCount: 0,
      };
      targets.set(c.targetId, target);
    }
    target.changeCount++;
    if (c.op === "structure" || c.op === "entity" || c.op === "metric_view")
      target.structureChanged = true;
    else
      target.rowCounts[
        c.op === "insert" ? "added" : c.op === "update" ? "modified" : "deleted"
      ]++;
  }
  return {
    dataVersion: pull.version,
    databases: [
      {
        access: "visible" as const,
        rdbId: changes[0]?.rdbId ?? "",
        displayName: name,
        state: applied ? ("applied" as const) : ("pending" as const),
        applyId: applied ?? null,
        targets: [...targets.values()],
      },
    ],
  };
}
