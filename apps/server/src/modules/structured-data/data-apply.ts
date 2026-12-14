import { createHash, randomUUID } from "node:crypto";
import {
  applyAndIdentifyOriginalInsert,
  applyAndIdentifyOriginalInserts,
  OriginalInsertError,
} from "@work-system/db/apply-original-inserts";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import {
  dataApplyRequests,
  dataPullHistory,
} from "@work-system/db/schema/data-pulls";
import type { Baselines } from "@work-system/db/table-column-add";
import { expandVersionRuns } from "@work-system/db/table-column-drop";
import { applyChangeSummary } from "@work-system/protocol/apply-change-summary";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import {
  type applyBackfillPreview,
  type applyStructurePreview,
  attestRecordedChange,
  dataApply,
  getApplyConflict,
  getApplyReceipt,
} from "@work-system/protocol/data-apply";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { schemaAtRenameEnd } from "@work-system/protocol/schema-edit";
import { recordedTableIndex } from "@work-system/protocol/table-index";
import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { requireActiveDelegatedRun } from "../agent-runs/actions.ts";
import {
  checkTableTargets,
  isColumnAdd,
  isColumnAlteration,
  isColumnDrop,
  isColumnNarrow,
  isNewSchema,
  isNewTable,
  isRename,
  isSchemaEdit,
  isTableComment,
  isTableDrop,
  isTableIndex,
  isViewChange,
  matchesCreatedTable,
  type Proposal,
  supportedChange,
} from "../projects/data-pull-table-create.ts";
import {
  applyWitnessedChange,
  createCascadeApplyContext,
} from "./apply-row.ts";
import {
  type AppliedStructure,
  applyStructureChange,
} from "./apply-structure.ts";
import {
  projectPullTableChanges,
  resolveCatalogRelationByOid,
} from "./branch-table-projection.ts";
import { builtinReader, readableBuiltin } from "./builtin-access.ts";
import { observeStructure } from "./catalog-cache.ts";
import { emitAppliedTables } from "./data-change-events.ts";
import {
  applyEntityChange,
  emitEntityChange,
  isEntityChange,
} from "./entities.ts";
import {
  externalDetail,
  externalHistoryReader,
  externalMembershipTarget,
} from "./external-rdb.ts";
import { applyExternalOriginalStructure } from "./external-structure-apply.ts";
import {
  applyMetricChange,
  emitUpdatedMetricViews,
  ownedMetricChange,
} from "./metric-views.ts";
import type { QueryRuntime } from "./query.ts";
import { rememberRecordingAgent } from "./recording-agents.ts";
import {
  initialRecordingProof,
  registerRecordingMoves,
  requireRecordingIssue,
  verifyRecording,
  verifyTablePreview,
} from "./recording-moves.ts";
import { describeRowConflict } from "./row-conflict.ts";

type Input = z.infer<typeof dataApply.input>;
type Result = z.infer<typeof dataApply.output>;
async function participant(ctx: CommandContext, rdb: string) {
  const { workspaceId } = ctx.actor;
  if (rdb === "workspace" || rdb === workspaceId) {
    const database = await readableBuiltin(ctx, workspaceId, false);
    if (!database)
      throw new CommandError("not_found", "Database not found.", 404);
    if (!database.summary.my_role)
      throw new CommandError("forbidden", "Join the database first.", 403);
    return database.summary;
  }
  const target = await externalMembershipTarget(ctx, rdb, false);
  const detail = await externalDetail(ctx, target.id);
  if (!detail.my_role)
    throw new CommandError("forbidden", "Join the database first.", 403);
  return detail;
}

async function access(ctx: CommandContext, rdb: string) {
  const summary = await participant(ctx, rdb);
  if (summary.require_review)
    throw new CommandError(
      "review_required",
      "Use an Issue branch to make this change.",
      409,
    );
  return summary;
}

type Change = Input["dataChanges"][number];

function ownedRow(
  c: Change,
  ctx: CommandContext,
  branch = "original",
  rdbId = ctx.actor.workspaceId,
) {
  // A new table's row moved to Original applies after that table in the same
  // request (08 DV-14). The apply loop refuses it otherwise.
  if (
    !isRowChange(c) ||
    (!c.relationOid && !(c.op === "insert" && c.createdTable)) ||
    (c.op !== "insert" &&
      (!c.rowKey ||
        !(c.originalRowId || (branch !== "original" && c.insertChangeId))))
  )
    throw new CommandError(
      "invalid_input",
      "Choose supported original row changes.",
    );
  if (c.rdbId !== rdbId || c.recordedBy !== ctx.actor.memberId)
    throw new CommandError(
      "forbidden",
      "Choose this member's recorded changes.",
      403,
    );
  if (c.schemaName === "work_system")
    throw new CommandError("read_only", "Product views are read-only.", 403);
  return c;
}

function ownedEntity(change: Change, ctx: CommandContext) {
  if (
    change.rdbId !== ctx.actor.workspaceId ||
    change.recordedBy !== ctx.actor.memberId
  )
    throw new CommandError(
      "forbidden",
      "Choose this member's recorded Entity change.",
      403,
    );
  if (!isEntityChange(change))
    throw new CommandError(
      "invalid_input",
      "Choose a changed Entity definition.",
    );
  return change;
}

function ownedRecording(
  change: Change,
  ctx: CommandContext,
  branch: string,
  expectedRdbId?: string,
) {
  if (change.op === "metric_view")
    return ownedMetricChange(change, ctx, expectedRdbId);
  if (change.op === "entity") return ownedEntity(change, ctx);
  return ownedRow(change, ctx, branch, expectedRdbId);
}

// 08 DE-14: Original applies the structure changes a member records there:
// new schemas and tables, schema edits and every DE-07 table edit. Restores
// come from a reverted History entry and still need a pull request.
function ownedStructure(change: Change, ctx: CommandContext, rdbId: string) {
  if (
    !isNewSchema(change) &&
    !isSchemaEdit(change) &&
    !isNewTable(change) &&
    !isTableDrop(change) &&
    !isColumnAdd(change) &&
    !isColumnAlteration(change) &&
    !isColumnNarrow(change) &&
    !isColumnDrop(change) &&
    !isRename(change) &&
    !isTableComment(change) &&
    !isTableIndex(change) &&
    !isViewChange(change)
  )
    throw new CommandError(
      "invalid_input",
      "Choose supported original changes.",
    );
  if (change.rdbId !== rdbId || change.recordedBy !== ctx.actor.memberId)
    throw new CommandError(
      "forbidden",
      "Choose this member's recorded changes.",
      403,
    );
  return change;
}

function structureKind(
  change: Extract<Change, { op: "structure" }>,
): z.output<typeof applyStructurePreview>["kind"] {
  if (change.before === null) return "create";
  if (change.after === null) return "drop";
  if (isViewChange(change))
    return change.before.name === change.after.name &&
      change.before.schema === change.after.schema
      ? "replace"
      : "rename";
  if (isNewSchema(change) || isSchemaEdit(change) || isRename(change))
    return "rename";
  if (isColumnAdd(change)) return "addColumn";
  if (isColumnNarrow(change)) return "narrowColumn";
  if (isColumnDrop(change)) return "dropColumn";
  if (isColumnAlteration(change)) return "alterColumn";
  if (isTableComment(change)) return "comment";
  return recordedTableIndex.parse(change).after.index
    ? "indexCreate"
    : "indexDrop";
}

// A moved recording keeps its kind. Row changes also check their branch shape.
// 08 DV-14: structure changes move to any branch, Original included. Original
// still applies only the kinds ownedStructure accepts.
function movableRecording(change: Change, ctx: CommandContext, branch: string) {
  if (change.op === "structure" && supportedChange(change)) {
    if (
      change.rdbId !== ctx.actor.workspaceId ||
      change.recordedBy !== ctx.actor.memberId
    )
      throw new CommandError(
        "forbidden",
        "Choose this member's recorded changes.",
        403,
      );
    return change;
  }
  return ownedRecording(change, ctx, branch);
}

// A local Agent's edit carries the proof of its delegated run.
function ownedChange(
  change: Change,
  ctx: CommandContext,
  proof?: string,
  expectedRdbId?: string,
) {
  const owned =
    change.op === "structure"
      ? ownedStructure(change, ctx, expectedRdbId ?? ctx.actor.workspaceId)
      : ownedRecording(change, ctx, "original", expectedRdbId);
  verifyRecording(ctx, owned, proof);
  return owned;
}

function selected(input: Input, ctx: CommandContext, rdbId: string) {
  const external = rdbId !== ctx.actor.workspaceId;
  const ids = new Set<string>();
  const seq = new Set<number>();
  const targets = new Map<string, string>();
  // With structure changes, table targets follow renames; checkTableTargets
  // checks their sequence below.
  const structural = input.dataChanges.some((c) => c.op === "structure");
  const changes = input.dataChanges
    .map((change) => {
      if (
        external &&
        change.op !== "metric_view" &&
        change.op !== "structure" &&
        !(isRowChange(change) && !change.createdTable)
      )
        throw new CommandError(
          "invalid_input",
          "Choose supported external original changes.",
        );
      const c = ownedChange(
        change,
        ctx,
        input.recordingProofs?.[change.id],
        rdbId,
      );
      const relation =
        c.op === "metric_view" || c.op === "entity"
          ? JSON.stringify([c.op, c.name])
          : c.op === "structure"
            ? JSON.stringify([c.op, c.schemaName, c.tableName ?? null])
            : JSON.stringify([c.relationOid, c.schemaName, c.tableName]);
      if (
        ids.has(c.id) ||
        seq.has(c.seq) ||
        (!(
          structural &&
          (c.targetKind === "table" || c.targetKind === "schema")
        ) &&
          targets.has(c.targetId) &&
          targets.get(c.targetId) !== relation)
      )
        throw new CommandError(
          "invalid_input",
          "Choose distinct changes with consistent targets and sequence.",
        );
      ids.add(c.id);
      seq.add(c.seq);
      targets.set(c.targetId, relation);
      return c;
    })
    .sort((a, b) => a.seq - b.seq);
  if (structural) checkTableTargets(changes);
  return changes;
}

function applyRequestHash(rdbId: string, dataChanges: Input["dataChanges"]) {
  return createHash("sha256")
    .update(canonicalJson({ rdbId, dataChanges }))
    .digest("hex");
}

class ChangeConflict extends Error {
  constructor(
    readonly changeId: string,
    reason: string,
  ) {
    super(reason);
  }
}

async function apply(
  ctx: CommandContext,
  input: Input,
  signal: AbortSignal,
  runtime: QueryRuntime | undefined,
  sqlAvailable: () => Promise<boolean>,
): Promise<Result> {
  const { workspaceId, memberId } = ctx.actor;
  const resolved = await access(ctx, input.rdb);
  const rdbId = resolved.id;
  const builtin = rdbId === workspaceId;
  // Match PR merge and membership changes. Re-read access after obtaining the locks.
  await ctx.db
    .select({ id: members.id })
    .from(members)
    .where(eq(members.id, memberId))
    .for("share");
  if (builtin) {
    await ctx.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for("no key update");
    await ctx.db
      .select({ id: builtinRdbSettings.workspaceId })
      .from(builtinRdbSettings)
      .where(eq(builtinRdbSettings.workspaceId, workspaceId))
      .for("share");
  } else {
    await externalMembershipTarget(ctx, rdbId, true);
  }
  await access(ctx, rdbId);
  const changes = selected(input, ctx, rdbId);
  const requestHash = applyRequestHash(rdbId, input.dataChanges);
  const { requestId } = input;
  if (!builtin && changes.some((c) => c.op === "structure" || isRowChange(c))) {
    // Metric Views of the request are checked against the new structure and
    // apply together with it, like the built-in RDB.
    return applyExternalOriginalStructure(
      ctx,
      { rdbId, requestId, requestHash, changes },
      signal,
    );
  }
  const [saved] = await ctx.db
    .select()
    .from(dataApplyRequests)
    .where(eq(dataApplyRequests.requestId, requestId));
  if (saved) {
    if (
      saved.memberId !== memberId ||
      saved.rdbId !== rdbId ||
      saved.requestHash !== requestHash
    )
      throw new CommandError(
        "conflict",
        "This request ID already identifies a different apply request.",
        409,
      );
    return dataApply.output.parse(saved.result);
  }
  let result: Result;
  const scope = { workspaceId, rdbId, memberId };
  try {
    const inserted = new Map<string, string>();
    const trackedDrops = new Set<string>();
    const narrowed = new Map<string, AppliedStructure["narrowed"]>();
    const columnBaselines: Baselines = new Map();
    const created = new Map<string, { change: Proposal; oid: number }>();
    const createdOids = new Set<number>();
    const applied = await ctx.db.transaction(async (tx) => {
      const rows: (typeof changes)[number][] = [];
      const cascade = createCascadeApplyContext(changes);
      for (const [index, change] of changes.entries()) {
        signal.throwIfAborted();
        cascade.advance(index);
        try {
          if (change.op === "structure") {
            const result = await applyStructureChange(
              { ...ctx, db: tx },
              scope,
              change,
              changes,
              columnBaselines,
              inserted,
            );
            if (result.trackedTableDrop) trackedDrops.add(change.id);
            if (result.narrowed) narrowed.set(change.id, result.narrowed);
            if (result.createdOid !== undefined && isNewTable(change)) {
              created.set(change.id, { change, oid: result.createdOid });
              createdOids.add(result.createdOid);
            }
          } else if (change.op === "metric_view") {
            const conflict = await applyMetricChange(
              tx,
              ctx,
              change,
              runtime,
              signal,
            );
            if (conflict) throw new ChangeConflict(change.id, conflict);
          } else if (change.op === "entity") {
            try {
              await applyEntityChange({ ...ctx, db: tx }, change);
            } catch (error) {
              if (
                error instanceof CommandError &&
                error.code === "not_mergeable"
              )
                throw new ChangeConflict(change.id, error.message);
              throw error;
            }
          } else if (change.op === "insert" && change.createdTable) {
            // Same rule as the pull request merge: the row follows its new
            // table in this request and gains row tracking with it (P-272).
            const { createdTable, ...row } = change;
            const target = created.get(createdTable.id);
            if (
              !target ||
              !matchesCreatedTable(change, target.change) ||
              change.seq <= target.change.seq
            )
              throw new ChangeConflict(change.id, "The new table changed.");
            const placed = { ...row, relationOid: target.oid };
            const [witness] = await applyAndIdentifyOriginalInserts(tx, {
              ...scope,
              changes: [placed],
              createdOids,
            });
            if (witness) inserted.set(change.id, witness.originalRowId);
            rows.push(placed);
            continue;
          } else if (change.op === "insert") {
            if (change.relationOid) {
              const b = columnBaselines.get(change.relationOid);
              if (b) delete b.rowVersions;
            }
            const witness = await applyAndIdentifyOriginalInsert(
              tx,
              scope,
              change,
            );
            if (witness) inserted.set(change.id, witness);
          } else {
            if (change.relationOid) {
              const b = columnBaselines.get(change.relationOid);
              if (b) delete b.rowVersions;
            }
            if (
              (await applyWitnessedChange(tx, scope, change, cascade.ctx)) !==
              "applied"
            )
              continue;
          }
          rows.push(change);
        } catch (error) {
          if (error instanceof OriginalInsertError && error.code === "conflict")
            throw new ChangeConflict(change.id, error.message);
          throw error;
        }
      }
      cascade.assertDrained();
      return rows;
    });
    const [by] = await ctx.db
      .select({
        name: user.name,
        image: user.image,
        createdAt: sql<string>`to_char(statement_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(user)
      .where(eq(user.id, memberId));
    if (!by) throw new CommandError("forbidden", "Member not found.", 403);
    result = {
      state: "applied",
      requestId,
      accepted: changes.map(({ id, version }) => ({
        id,
        version,
        ...(inserted.has(id) && { originalRowId: inserted.get(id) }),
      })),
      history: {
        id: randomUUID(),
        rdbId,
        actor: {
          id: memberId,
          name: by.name,
          ...(by.image && { avatarSrc: by.image }),
        },
        createdAt: by.createdAt,
        source: "apply",
        pullRequest: null,
        changes: applied.map((c) => {
          if (trackedDrops.has(c.id) && isTableDrop(c))
            return { ...c, before: { ...c.before, verifiedRowTracking: true } };
          const observed = narrowed.get(c.id);
          if (observed && isColumnNarrow(c)) {
            const latest = columnBaselines.get(
              c.before.relationOid,
            )?.rowVersions;
            const appliedVersions =
              c.keptValues.kind === "rows" &&
              latest &&
              latest.rowCount === c.keptValues.rows.length
                ? expandVersionRuns(latest.current)
                : observed.appliedVersions;
            return { ...c, after: { ...observed, appliedVersions } };
          }
          return c;
        }),
      },
    };
  } catch (error) {
    if (error instanceof OrdinaryDdlGuardError)
      throw new CommandError(
        error.reason === "busy" ? "busy" : "rdb_unavailable",
        "The database cannot apply this change now.",
        503,
      );
    if (error instanceof OriginalInsertError)
      throw new CommandError(
        error.code,
        error.message,
        error.code === "forbidden" ? 403 : 503,
      );
    if (!(error instanceof ChangeConflict)) throw error;
    result = {
      state: "conflicts",
      requestId,
      conflicts: [{ id: error.changeId, reason: error.message }],
    };
  }
  signal.throwIfAborted();
  await ctx.db
    .insert(dataApplyRequests)
    .values({ requestId, rdbId, memberId, requestHash, result });
  if (result.state === "applied") {
    const h = result.history;
    await ctx.db.insert(dataPullHistory).values({
      id: h.id,
      applyRequestId: requestId,
      rdbId,
      memberId,
      version: 1,
      changes: h.changes,
      createdAt: h.createdAt,
    });
    const finalSchema = (schemaName: string) =>
      schemaAtRenameEnd(h.changes, rdbId, schemaName);
    await emitAppliedTables(ctx, [
      ...h.changes.filter(isRowChange).map((c) => ({
        ...c,
        schemaName: finalSchema(c.schemaName),
      })),
      ...h.changes.filter(isRename).map((c) => ({
        ...c,
        schemaName: finalSchema(c.schemaName),
        relationOid: c.before.relationOid,
        tableName:
          c.before.columnNumber === undefined ? c.after.name : c.tableName,
      })),
      ...h.changes
        .filter(
          (c) =>
            isTableComment(c) ||
            isColumnAdd(c) ||
            isColumnAlteration(c) ||
            isColumnNarrow(c) ||
            isTableIndex(c) ||
            isTableDrop(c) ||
            isColumnDrop(c),
        )
        .map((c) => ({
          ...c,
          schemaName: finalSchema(c.schemaName),
          relationOid: c.before.relationOid,
        })),
    ]);
    for (const c of h.changes.filter(isEntityChange))
      await emitEntityChange(ctx, c);
    await emitUpdatedMetricViews(ctx, h.changes);
    if (h.changes.some((c) => c.op === "structure")) {
      const snapshot = await observeStructure(ctx, rdbId, sqlAvailable, true);
      if (!snapshot.changed)
        await ctx.emit(
          "rdb.schemaChanged",
          { rdbId },
          { type: "rdb", id: rdbId },
        );
    }
  }
  signal.throwIfAborted();
  return result;
}

export function registerDataApply(
  registry: Registry,
  current: (() => QueryRuntime | undefined) | undefined,
  sqlAvailable: () => Promise<boolean> = async () => false,
) {
  registerRecordingMoves(registry, movableRecording, participant);
  registry.register(getApplyConflict, async (input, ctx) => {
    const { memberId, workspaceId: rdbId } = ctx.actor;
    await participant(ctx, input.rdb);
    // Recheck under lock: even a public RDB requires current membership to
    // inspect an apply receipt. Hold it through the restricted source read.
    const [member] = await ctx.db
      .select({ role: members.role })
      .from(members)
      .where(
        and(
          eq(members.id, memberId),
          eq(members.workspaceId, rdbId),
          eq(members.active, true),
        ),
      )
      .for("share");
    if (!member)
      throw new CommandError("not_found", "Database not found.", 404);
    if (member.role !== "owner") {
      const [joined] = await ctx.db
        .select({ id: builtinRdbMembers.memberId })
        .from(builtinRdbMembers)
        .where(eq(builtinRdbMembers.memberId, memberId))
        .for("share");
      if (!joined)
        throw new CommandError("forbidden", "Join the database first.", 403);
    }
    const [receipt] = await ctx.db
      .select({
        hash: dataApplyRequests.requestHash,
        result: dataApplyRequests.result,
      })
      .from(dataApplyRequests)
      .where(
        and(
          eq(dataApplyRequests.requestId, input.requestId),
          eq(dataApplyRequests.memberId, memberId),
          eq(dataApplyRequests.rdbId, rdbId),
        ),
      );
    const notFound = () =>
      new CommandError("not_found", "Apply conflict not found.", 404);
    const change = input.dataChanges.find((c) => c.id === input.changeId);
    if (
      !receipt ||
      !change ||
      !isRowChange(change) ||
      receipt.hash !== applyRequestHash(rdbId, input.dataChanges)
    )
      throw notFound();
    const result = dataApply.output.parse(receipt.result);
    if (
      result.state !== "conflicts" ||
      !result.conflicts.some((c) => c.id === change.id)
    )
      throw notFound();
    const runtime = current?.();
    if (!runtime || runtime.workspaceId !== rdbId)
      throw new CommandError(
        "rdb_unavailable",
        "Original data is unavailable.",
        503,
      );
    try {
      return await runtime.run(randomUUID(), async (signal) => {
        signal.throwIfAborted();
        const prior = input.dataChanges.filter((c) => c.seq <= change.seq);
        let inspected: typeof change = change;
        let addedNames = new Set(
          prior
            .filter(isColumnAdd)
            .filter(
              (c) =>
                c.rdbId === rdbId &&
                c.schemaName === change.schemaName &&
                c.tableName === change.tableName &&
                c.before.relationOid === change.relationOid &&
                c.seq < change.seq,
            )
            .map((c) => c.after.column.name),
        );
        let droppedColumns: ReadonlySet<string> | undefined;
        let branchNames: ReadonlyMap<string, string> | undefined;
        if (
          change.relationOid &&
          prior.some(
            (c) =>
              (isRename(c) || isColumnDrop(c)) &&
              c.rdbId === rdbId &&
              c.before.relationOid === change.relationOid &&
              c.seq < change.seq,
          )
        ) {
          const catalog = await resolveCatalogRelationByOid(
            ctx,
            rdbId,
            change.relationOid,
          );
          if (catalog && catalog.kind === "r") {
            try {
              const projected = projectPullTableChanges(
                prior,
                rdbId,
                change.targetId,
                catalog.source,
                catalog.oid,
                catalog.schemaOid,
              );
              const normalized = projected.rows.find((r) => r.id === change.id);
              if (normalized) {
                inspected = normalized;
                addedNames = new Set(
                  projected.own.rawAdds.map((c) => c.after.column.name),
                );
                if (projected.own.dropped.size)
                  droppedColumns = projected.own.dropped;
                branchNames = projected.own.rowBranchNames.get(change.id);
              }
            } catch {
              // Fall back to direct conflict description if projection fails.
            }
          }
        }
        const rawDetail = await describeRowConflict(
          ctx.db,
          { workspaceId: rdbId, rdbId, memberId },
          inspected,
          input.includeKeyConflict === true,
          addedNames.size ? addedNames : undefined,
          droppedColumns,
        );
        const detail = branchNames?.size
          ? {
              ...rawDetail,
              columns: rawDetail.columns.map((col) => ({
                ...col,
                name: branchNames.get(col.name) ?? col.name,
              })),
            }
          : rawDetail;
        signal.throwIfAborted();
        const stamp = createHash("sha256")
          .update(
            canonicalJson([input.requestId, receipt.hash, change.id, detail]),
          )
          .digest("hex");
        return { ...detail, id: change.id, version: change.version, stamp };
      });
    } catch (error) {
      if (error instanceof OrdinaryDdlGuardError)
        throw new CommandError(
          error.reason === "busy" ? "busy" : "rdb_unavailable",
          "Original data cannot be inspected now.",
          503,
        );
      if (error instanceof OriginalInsertError)
        throw new CommandError(
          error.code,
          error.message,
          error.code === "forbidden" ? 403 : 503,
        );
      throw error;
    }
  });
  registry.register(getApplyReceipt, async (input, ctx) => {
    const { workspaceId, memberId } = ctx.actor;
    const builtin = input.rdb === "workspace" || input.rdb === workspaceId;
    let rdbId = workspaceId;
    let receiptResult: unknown = null;
    if (builtin) {
      // Read membership and the committed receipt in one snapshot. An in-flight
      // apply has no visible receipt. This lookup never resubmits the change.
      const reader = builtinReader(ctx, rdbId, false).as("reader");
      const [row] = await ctx.db
        .select({
          workspaceRole: reader.workspaceRole,
          member: reader.explicitMember,
          result: dataApplyRequests.result,
        })
        .from(reader)
        .leftJoin(
          dataApplyRequests,
          and(
            eq(dataApplyRequests.requestId, input.requestId),
            eq(dataApplyRequests.memberId, memberId),
            eq(dataApplyRequests.rdbId, rdbId),
            eq(
              dataApplyRequests.requestHash,
              applyRequestHash(rdbId, input.dataChanges),
            ),
          ),
        );
      if (!row) throw new CommandError("not_found", "Database not found.", 404);
      if (row.workspaceRole !== "owner" && row.member === null)
        throw new CommandError("forbidden", "Join the database first.", 403);
      receiptResult = row.result;
    } else {
      const target = await externalMembershipTarget(ctx, input.rdb, false);
      rdbId = target.id;
      const reader = externalHistoryReader(ctx, rdbId).as("reader");
      const [row] = await ctx.db
        .select({
          ownerId: reader.rdb.ownerId,
          admin: reader.admin,
          result: dataApplyRequests.result,
        })
        .from(reader)
        .leftJoin(
          dataApplyRequests,
          and(
            eq(dataApplyRequests.requestId, input.requestId),
            eq(dataApplyRequests.memberId, memberId),
            eq(dataApplyRequests.rdbId, rdbId),
            eq(
              dataApplyRequests.requestHash,
              applyRequestHash(rdbId, input.dataChanges),
            ),
          ),
        );
      if (!row) throw new CommandError("not_found", "Database not found.", 404);
      if (row.ownerId !== memberId && row.admin === null)
        throw new CommandError("forbidden", "Join the database first.", 403);
      receiptResult = row.result;
    }
    if (receiptResult === null) return { receipt: null };
    for (const change of input.dataChanges)
      ownedChange(change, ctx, input.recordingProofs?.[change.id], rdbId);
    return { receipt: dataApply.output.parse(receiptResult) };
  });
  registry.register(
    attestRecordedChange,
    async ({ change, branch = "original", calculationProof }, ctx) => {
      const { runId, agentId } = await requireActiveDelegatedRun(ctx);
      const database =
        branch === "original"
          ? await access(ctx, change.rdbId)
          : await participant(ctx, change.rdbId);
      if (branch !== "original") await requireRecordingIssue(ctx, branch);
      if (
        database.id !== ctx.actor.workspaceId &&
        (isRowChange(change) || change.op === "structure")
      ) {
        if (isRowChange(change) && (change.createdTable || !change.relationOid))
          throw new CommandError(
            "invalid_input",
            "Choose an existing external table.",
          );
        if (!database.can_write)
          throw new CommandError(
            "read_only",
            "This database is read-only.",
            403,
          );
      }
      const recording =
        change.op === "structure" ||
        change.op === "entity" ||
        change.op === "metric_view" ||
        calculationProof !== undefined
          ? verifyTablePreview(ctx, runId, branch, change, calculationProof)
          : ownedRow(change, ctx, branch, database.id);
      if (recording.recordedAgent !== agentId)
        throw new CommandError(
          "forbidden",
          "The recording Agent must match its delegated run.",
          403,
        );
      await rememberRecordingAgent(ctx, runId, agentId);
      return { proof: initialRecordingProof(ctx, runId, recording, branch) };
    },
  );
  registry.onAgentAction(dataApply.name, async (raw, ctx) => {
    const input = dataApply.input.parse(raw);
    const db = await access(ctx, input.rdb);
    const changes = selected(input, ctx, db.id);
    const tables = new Map<
      string,
      {
        schema: string;
        table: string;
        insert: number;
        update: number;
        delete: number;
        sample: unknown[];
      }
    >();
    const metricViews: {
      name: string;
      operation: "add" | "edit" | "delete";
    }[] = [];
    const entities: { name: string; operation: "add" | "edit" | "delete" }[] =
      [];
    const structure: z.output<typeof applyStructurePreview>[] = [];
    const backfills: z.output<typeof applyBackfillPreview>[] = [];
    for (const c of changes) {
      if (c.op === "entity") {
        entities.push({
          name: c.name,
          operation:
            c.after === null ? "delete" : c.before === null ? "add" : "edit",
        });
        continue;
      }
      if (c.op === "metric_view") {
        metricViews.push({
          name: c.name,
          operation:
            c.after === null ? "delete" : c.before === null ? "add" : "edit",
        });
        continue;
      }
      if (c.op === "structure") {
        const { targetKind, schemaName, tableName, before } = c;
        let after = c.after;
        if (isColumnAdd(c)) {
          const { backfill, ...columnAfter } = c.after;
          after = columnAfter;
          if (backfill?.rows.length) {
            backfills.push({
              id: c.id,
              schema: schemaName,
              table: c.tableName,
              column: columnAfter.column.name,
              count: backfill.rows.length,
              sample: backfill.rows.slice(0, 5).map(({ rowKey, value }) => ({
                key: Object.fromEntries(
                  rowKey.columns.flatMap(({ name }, index) => {
                    const key = rowKey.oldValues[index];
                    return key ? [[name, key] as const] : [];
                  }),
                ),
                value,
              })),
            });
          }
        }
        structure.push({
          targetKind,
          schemaName,
          ...(tableName && { tableName }),
          kind: structureKind(c),
          before,
          after,
        });
        continue;
      }
      const key = JSON.stringify([c.schemaName, c.tableName]);
      const table = tables.get(key) ?? {
        schema: c.schemaName,
        table: c.tableName,
        insert: 0,
        update: 0,
        delete: 0,
        sample: [],
      };
      table[c.op]++;
      if (table.sample.length < 5)
        table.sample.push({
          op: c.op,
          before: c.op === "insert" ? null : c.before,
          after: c.op === "delete" ? null : c.after,
        });
      tables.set(key, table);
    }
    const summary = structure.length ? applyChangeSummary(changes) : undefined;
    return {
      requiresApproval: true,
      effect: {
        title: `Apply changes to ${db.display_name}?`,
        rdbId: db.id,
        tables: [...tables.values()],
        ...(summary && { structure, ...summary }),
        ...(backfills.length && { backfills }),
        ...(metricViews.length && { metricViews }),
        ...(entities.length && { entities }),
      },
    };
  });
  registry.register(dataApply, async (input, ctx) => {
    const db = await access(ctx, input.rdb);
    const builtin = db.id === ctx.actor.workspaceId;
    const runtime = current?.();
    if (builtin && (!runtime || runtime.workspaceId !== ctx.actor.workspaceId))
      throw new CommandError(
        "rdb_unavailable",
        "Original writes are unavailable.",
        503,
      );
    return runtime
      ? runtime.run(randomUUID(), (signal) =>
          apply(ctx, input, signal, runtime, sqlAvailable),
        )
      : apply(
          ctx,
          input,
          new AbortController().signal,
          undefined,
          sqlAvailable,
        );
  });
}
