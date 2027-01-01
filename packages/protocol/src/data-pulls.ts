import { z } from "zod";
import { defineCommand } from "./command.ts";
import { recordingProof } from "./recording-proof.ts";
import {
  reviewDataComments,
  reviewedChange,
  savedDataComment,
} from "./review-data-comments.ts";
import { insertRowKey, oldRowKey, sqlCell, updatedRowKey } from "./row-key.ts";

const id = z.string().min(1);
const count = z.number().int().nonnegative();
const version = z.number().int().positive();
const values = z.record(z.string(), z.json());
const key = values.refine(
  (columns) => Object.keys(columns).length > 0,
  "A row needs its primary key.",
);
const targetKind = z.enum(["table", "schema", "entity", "metric_view"]);

// A device keeps its own change IDs and versions until this exact upload is acknowledged.
export const createdTableRef = z.strictObject({
  id: z.uuid(),
  version,
  targetId: z.uuidv7(),
});
// 08 DE-09. A row change written by an SQL UPDATE or DELETE without WHERE, or
// by TRUNCATE. The Apply changes Dialog lists these rows on their own line.
export const wholeTableWrites = z
  .array(z.enum(["update", "delete"]))
  .min(1)
  .optional();

const stamp = z.object({
  id: z.uuid(),
  version,
  seq: count,
  rdbId: id,
  targetId: z.uuidv7(),
  recordedBy: id,
  recordedAgent: id.nullable(),
  recordedAt: z.iso.datetime({ offset: true }),
});
const row = stamp.extend({
  targetKind: z.literal("table"),
  schemaName: id,
  tableName: id,
  relationOid: z.int().positive().optional(),
  createdTable: createdTableRef.optional(),
  structureReadAt: z.iso.datetime({ offset: true }).optional(),
  primaryKey: key,
  cascadeGroups: z.array(z.uuid()).min(1).optional(),
  wholeTable: wholeTableWrites,
});
const definition = stamp.extend({
  name: id,
  before: values.nullable(),
  after: values.nullable(),
});
const keptRow = z
  .object({
    schemaName: id,
    tableName: id,
    primaryKey: values.nullable(),
    values,
  })
  .strict();
export const keptValues = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("rows"), rows: z.array(keptRow).max(10000) })
    .strict(),
  z.object({ kind: z.literal("not_kept"), rowCount: count }).strict(),
]);
export const dataChange = z
  .discriminatedUnion("op", [
    row
      .extend({
        op: z.literal("insert"),
        primaryKey: key.optional(),
        rowKey: insertRowKey.optional(),
        after: values,
      })
      .strict()
      .refine(
        (change) =>
          !change.createdTable ||
          (change.relationOid === undefined &&
            change.targetId === change.createdTable.targetId),
        "Choose the new table's recorded target.",
      ),
    row
      .extend({
        op: z.literal("update"),
        originalRowId: z.uuid().optional(),
        insertChangeId: z.uuid().optional(),
        rowKey: updatedRowKey.optional(),
        primaryKey: key.optional(),
        before: values,
        after: values,
        newPrimaryKey: key.optional(),
      })
      .strict(),
    row
      .extend({
        op: z.literal("delete"),
        originalRowId: z.uuid().optional(),
        insertChangeId: z.uuid().optional(),
        rowKey: oldRowKey.optional(),
        primaryKey: key.optional(),
        before: values,
      })
      .strict(),
    definition
      .extend({
        op: z.literal("structure"),
        targetKind: z.enum(["table", "schema"]),
        schemaName: id,
        tableName: id.optional(),
        structureReadAt: z.iso.datetime({ offset: true }).optional(),
        keptValues: keptValues.optional(),
      })
      .strict(),
    definition
      .extend({ op: z.literal("entity"), targetKind: z.literal("entity") })
      .strict(),
    definition
      .extend({
        op: z.literal("metric_view"),
        targetKind: z.literal("metric_view"),
      })
      .strict(),
  ])
  .superRefine((change, ctx) => {
    if (change.op === "update" || change.op === "delete") {
      if (
        change.originalRowId ||
        change.insertChangeId ||
        change.rowKey ||
        change.createdTable
      ) {
        const typed = z.record(z.string(), sqlCell);
        const before = typed.safeParse(change.before);
        const after =
          change.op === "update" ? typed.safeParse(change.after) : undefined;
        const staged = change.createdTable;
        const boundTarget = staged
          ? change.relationOid === undefined &&
            change.targetId === staged.targetId &&
            Boolean(change.insertChangeId) &&
            !change.originalRowId
          : change.relationOid !== undefined;
        if (
          Boolean(change.originalRowId) === Boolean(change.insertChangeId) ||
          !boundTarget ||
          !change.rowKey ||
          !before.success ||
          (after &&
            (!after.success ||
              !Object.keys(after.data).length ||
              Object.keys(after.data).some(
                (n) => !Object.hasOwn(change.before, n),
              ))) ||
          !change.rowKey.columns.every(
            (col, i) =>
              Object.hasOwn(change.before, col.name) &&
              before.data[col.name]?.type === col.type &&
              before.data[col.name]?.text === change.rowKey?.oldValues[i]?.text,
          )
        )
          ctx.addIssue({
            code: "custom",
            message:
              "Provide the witnessed row, ordered key and typed previous values.",
          });
      } else if (!change.primaryKey)
        ctx.addIssue({
          code: "custom",
          message: "A legacy change requires its primary key.",
        });
    }
    if (
      change.op === "update" &&
      !change.originalRowId &&
      !change.insertChangeId
    ) {
      const fields = Object.keys(change.before);
      if (
        !fields.length ||
        fields.length !== Object.keys(change.after).length ||
        fields.some((k) => !Object.hasOwn(change.after, k))
      )
        ctx.addIssue({
          code: "custom",
          message: "Provide the old and new values of each changed column.",
        });
    }
    if (
      change.op === "structure" &&
      (change.targetKind === "table") !== (change.tableName !== undefined)
    )
      ctx.addIssue({
        code: "custom",
        message: "Set the table name for table structure changes.",
      });
  });

// Public data-only creation is bound to the post ID. Data targets without an
// upload belong to the separate private-draft publication flow.
const uploadRecordingProofs = z.record(z.uuid(), recordingProof).optional();
export const dataOnlyPullInput = z.strictObject({
  draft: z.boolean(),
  title: z.string().min(1).optional(),
  data_changes: z.array(dataChange).max(10000),
  recordingProofs: uploadRecordingProofs,
});
export const dataOnlyReviewInput = z.strictObject({
  verdict: z.enum(["approve", "comment", "request_changes"]),
  data_version: version,
  /** Row and cell comments on the data Diff that go with the review (08 DR-09). */
  data_comments: reviewDataComments.optional(),
});

const upload = z
  .object({ requestId: z.uuidv7(), dataChanges: z.array(dataChange).min(1) })
  .strict();
const pull = z.object({ pullRequestId: id }).strict();
const acknowledged = z.object({ id: z.uuid(), version }).strict();
export const dataUploadReceipt = z.strictObject({
  requestId: z.uuidv7(),
  dataVersion: version,
  accepted: z.array(acknowledged),
});
export const privateDataSelection = z
  .object({ dataTargets: z.array(z.uuidv7()) })
  .strict();
export const publishDataUpload = upload;
export const rdbApplyState = z.enum([
  "pending",
  "conflicts",
  "applying",
  "applied",
  "failed",
]);
const target = z
  .object({
    targetId: z.uuidv7(),
    targetKind,
    name: id,
    changeCount: count,
    rowCounts: z
      .object({ added: count, modified: count, deleted: count })
      .strict(),
    schemaName: id.optional(),
    structureChanged: z.boolean(),
    conflictCount: count,
  })
  .strict();
const visible = z
  .object({
    access: z.literal("visible"),
    rdbId: id,
    displayName: id,
    state: rdbApplyState,
    applyId: z.uuid().nullable(),
    targets: z.array(target),
  })
  .strict();
// No database ID, counts, names, values or links are carried by the inaccessible row.
const unavailable = z.object({ access: z.literal("restricted") }).strict();
const reviewState = z.strictObject({
  state: z.enum(["open", "draft", "closed", "merged"]),
  latestReviews: z.array(
    z.strictObject({
      threadId: id,
      memberId: id,
      dataVersion: version,
      verdict: dataOnlyReviewInput.shape.verdict,
    }),
  ),
  approval: z.enum(["none", "current", "stale"]),
  changesRequested: z.boolean(),
  canReview: z.array(dataOnlyReviewInput.shape.verdict),
  mergeAllowed: z.boolean(),
  mergeBlockReason: z
    .enum([
      "not_open",
      "conflicts",
      "project_write_required",
      "membership_required",
      "changes_requested",
      "review_required",
      "stale_approval",
      "unavailable",
    ])
    .nullable(),
  /**
   * Databases that require review where the viewer's own approval doesn't
   * count because the viewer isn't a member (08 DR-12, P-308). A database the
   * viewer can't read is only flagged, without its ID.
   */
  uncountedApproval: z
    .strictObject({ rdbIds: z.array(id), restricted: z.boolean() })
    .optional(),
  /**
   * Databases that require review and still lack a current approval from a
   * member other than the author (08 DR-12). A database the viewer can't
   * read is only flagged, without its ID.
   */
  awaitingApproval: z
    .strictObject({ rdbIds: z.array(id), restricted: z.boolean() })
    .optional(),
});
export type DataPullReviewState = z.infer<typeof reviewState>;
const updateActivityCursor = z.strictObject({
  dataVersion: version,
  targetIndex: count,
});
const updateActivityEntry = updateActivityCursor.extend({
  actorId: id,
  createdAt: z.string(),
  message: id,
});
const updateActivityPage = z.strictObject({
  entries: z.array(updateActivityEntry),
  nextCursor: updateActivityCursor.nullable(),
  focusedEntry: updateActivityEntry.optional(),
});
export const dataPullSummary = z
  .object({
    dataVersion: count,
    reviewState: reviewState.optional(),
    updateActivity: updateActivityPage.optional(),
    resolutionActivity: z
      .strictObject({
        entries: z.array(
          z.strictObject({
            dataVersion: version,
            actorId: id,
            createdAt: z.string(),
            message: id,
          }),
        ),
        nextBeforeVersion: version.nullable(),
      })
      .optional(),
    mergeBlock: z
      .discriminatedUnion("code", [
        z.object({ code: z.literal("conflicts") }).strict(),
        z.object({ code: z.literal("review_required") }).strict(),
        z.object({ code: z.literal("stale_approval") }).strict(),
        z
          .object({
            code: z.literal("membership_required"),
            rdbId: id.optional(),
          })
          .strict(),
      ])
      .nullable()
      .optional(),
    databases: z
      .array(z.discriminatedUnion("access", [visible, unavailable]))
      .refine(
        (items) =>
          items.filter((item) => item.access === "restricted").length <= 1,
        "Combine inaccessible databases in one row.",
      ),
  })
  .strict()
  .refine((summary) => {
    const block = summary.mergeBlock;
    return (
      block?.code !== "membership_required" ||
      !block.rdbId ||
      summary.databases.some(
        (database) =>
          database.access === "visible" && database.rdbId === block.rdbId,
      )
    );
  }, "Only identify a database visible to this viewer.");
export const dataConflictChoice = z.enum([
  "keep_original",
  "keep_pull_request",
]);

export const pullRowConflict = z.strictObject({
  changeId: z.uuid(),
  kind: z.enum([
    "update_update",
    "delete_update",
    "identity_unverified",
    "key_occupied",
    "insert_collision",
    "constraint",
    "unclassified",
  ]),
  columns: z.array(
    z.strictObject({
      name: id,
      current: sqlCell,
      recorded: sqlCell,
      pullRequest: sqlCell.nullable(),
    }),
  ),
  choices: z.array(dataConflictChoice),
  stamp: z.string().regex(/^[a-f0-9]{64}$/),
});

const displayedConflict = pull.extend({
  changeId: z.uuid(),
  expectedDataVersion: version,
  stamp: pullRowConflict.shape.stamp,
});
const insertTarget = z.strictObject({
  selectedKey: oldRowKey,
  originalRowId: z.uuid(),
  before: z.record(z.string(), sqlCell),
  confirmation: z.string().regex(/^[0-9a-f]{64}$/),
});

export const dataPullCommands = {
  diff: defineCommand({
    name: "dataDiff.get",
    description:
      "Inspect the recorded row additions in a readable pull request",
    input: z
      .strictObject({
        pullRequestId: id,
        rdb: id,
        schema: id.optional(),
        table: id.optional(),
        entity: id.optional(),
        metric_view: id.optional(),
        includeSchemaCreates: z.literal(true).optional(),
        includeSchemaEdits: z.literal(true).optional(),
        cursor: count.default(0),
        includeTableCreates: z.literal(true).optional(),
        includeCreatedTableRefs: z.literal(true).optional(),
        includeTableEdits: z.literal(true).optional(),
        includeRenames: z.literal(true).optional(),
        includeRetainedTypeChanges: z.literal(true).optional(),
        includeTableIndexes: z.literal(true).optional(),
        includeTableDrops: z.literal(true).optional(),
        includeColumnDrops: z.literal(true).optional(),
        includeColumnTypeChanges: z.literal(true).optional(),
        includeColumnAlterations: z.literal(true).optional(),
        includeColumnAdds: z.literal(true).optional(),
        includeColumnEdits: z.literal(true).optional(),
        includeConflicts: z.literal(true).optional(),
        // EN-10: old strict clients read every Entity change as a definition.
        includeEntityDeletes: z.literal(true).optional(),
        // 08 DE-09: view definition changes on a table target.
        includeViews: z.literal(true).optional(),
      })
      .refine(
        (i) =>
          i.metric_view !== undefined
            ? !i.schema &&
              !i.table &&
              !i.entity &&
              !i.includeSchemaCreates &&
              !i.includeSchemaEdits
            : !!i.schema &&
              (i.entity
                ? !i.table && !i.includeSchemaCreates && !i.includeSchemaEdits
                : !!i.table ||
                  i.includeSchemaCreates === true ||
                  i.includeSchemaEdits === true),
        "Choose a single data target.",
      ),
    output: z.strictObject({
      dataVersion: version,
      changes: z.array(dataChange),
      nextCursor: count.nullable(),
      conflicts: z.array(pullRowConflict).optional(),
      // The recording Agent's name by change ID (08 DA-06).
      recordedAgentNames: z.record(z.uuid(), z.string().min(1)).optional(),
    }),
    agentReadable: true,
  }),
  reviewRoster: defineCommand({
    name: "pullRequest.getDataReviewRoster",
    description:
      "Read reviewers and review request activity on a data-only pull request",
    input: pull.extend({ includeThreadActivity: z.literal(true).optional() }),
    output: z.strictObject({
      canManage: z.boolean(),
      validApproverIds: z.array(id),
      candidates: z.array(id),
      pending: z.array(z.strictObject({ memberId: id, requestId: z.uuid() })),
      submittedReviews: z
        .array(
          z.strictObject({
            threadId: id,
            verdict: z.enum(["approve", "comment", "request_changes"]),
            dataVersion: z.number().int().positive(),
          }),
        )
        .optional(),
      stateActivity: z
        .array(
          z.strictObject({
            id,
            kind: z.enum([
              "opened",
              "draft_opened",
              "draft",
              "ready",
              "closed",
              "reopened",
              "merged",
            ]),
            actorId: id,
            byIssueStatus: z.boolean(),
            createdAt: z.string(),
          }),
        )
        .optional(),
      activities: z.array(
        z.strictObject({
          id,
          memberId: id,
          actorId: id,
          kind: z.enum(["review-requested", "review-request-removed"]),
          createdAt: z.string(),
        }),
      ),
    }),
  }),
  reviewComments: defineCommand({
    name: "pullRequest.getDataReviewComments",
    description:
      "Read the row and cell comments that reviews left on a data-only pull request",
    input: pull.extend({ includeDataContext: z.literal(true).optional() }),
    output: z.strictObject({
      dataComments: z.array(
        savedDataComment.extend({
          reviewId: id,
          outdated: z.boolean(),
          currentChange: reviewedChange.optional(),
        }),
      ),
      hiddenDataComments: z.array(
        z.strictObject({ reviewId: id, count: z.int().positive() }),
      ),
    }),
  }),
  requestReview: defineCommand({
    name: "pullRequest.requestDataReview",
    description: "Request or remove a review on a data-only pull request",
    input: pull.extend({
      memberId: id,
      requestId: z.uuid(),
      remove: z.boolean().default(false),
    }),
    output: z.strictObject({ ok: z.literal(true) }),
  }),
  merge: defineCommand({
    name: "pullRequest.merge",
    description: "Merge the reviewed version of a data-only pull request",
    input: pull.extend({ expectedDataVersion: version }),
    output: z.strictObject({
      pullRequestId: id,
      dataVersion: version,
      state: z.literal("merged"),
      applyId: z.uuid(),
    }),
  }),
  receipts: defineCommand({
    name: "pullRequest.getDataUploadReceipts",
    description: "Recover the current member's confirmed device uploads",
    input: pull.extend({
      issueId: z.uuid(),
      requestIds: z.array(z.uuidv7()).min(1).max(10000),
    }),
    output: z.strictObject({ receipts: z.array(dataUploadReceipt) }),
  }),
  add: defineCommand({
    name: "pullRequest.addDataChanges",
    description: "Upload device changes to a readable pull request",
    input: upload.extend({
      ...pull.shape,
      recordingProofs: uploadRecordingProofs,
      expectedDataVersion: version.optional(),
      issueId: z.uuid().optional(),
      expectedMemberId: id.optional(),
      expectedWorkspaceId: z.uuid().optional(),
    }),
    output: z
      .object({
        requestId: z.uuidv7(),
        dataVersion: version,
        accepted: z.array(acknowledged),
      })
      .strict(),
  }),
  get: defineCommand({
    name: "pullRequest.getDataChanges",
    description: "Read data change summaries within current database access",
    input: pull.extend({
      includeReviewState: z.literal(true).optional(),
      includeConflicts: z.literal(true).optional(),
      updateActivity: z
        .strictObject({
          cursor: updateActivityCursor.optional(),
          limit: z.number().int().min(1).max(100).optional(),
          focus: z.uuid().optional(),
        })
        .optional(),
      resolutionActivity: z
        .strictObject({ beforeVersion: version.optional() })
        .optional(),
    }),
    output: dataPullSummary,
    agentReadable: true,
  }),
  check: defineCommand({
    name: "pullRequest.checkData",
    description: "Recheck pull request changes against the original data",
    input: pull,
    output: dataPullSummary,
  }),
  prepareInsertTarget: defineCommand({
    name: "pullRequest.prepareInsertConflictTarget",
    description:
      "Confirm the selected original row for a conflicting PR insertion",
    input: displayedConflict.extend({ selectedKey: oldRowKey }),
    output: z.strictObject({ insertTarget, canKeepPullRequest: z.boolean() }),
  }),
  resolve: defineCommand({
    name: "pullRequest.resolveDataConflict",
    description: "Resolve a conflict using a permitted choice",
    input: displayedConflict.extend({
      choice: dataConflictChoice,
      insertTarget: insertTarget.optional(),
    }),
    output: dataPullSummary,
  }),
  apply: defineCommand({
    name: "pullRequest.applyData",
    description: "Apply remaining database changes after a file merge",
    input: pull.extend({
      requestId: z.uuidv7(),
      expectedDataVersion: version,
      headSha: z.string().optional(),
    }),
    output: dataPullSummary
      .safeExtend({
        state: z.enum(["files_merged", "merged"]),
      })
      .refine(
        (result) =>
          result.state !== "merged" ||
          result.databases.every(
            (database) =>
              database.access === "restricted" || database.state === "applied",
          ),
        "The pull request cannot be merged while a database is awaiting application.",
      ),
  }),
};
