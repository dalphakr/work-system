import { createHash } from "node:crypto";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import {
  findStagedReferences,
  type ReplayRow,
  type ReplaySnapshot,
  UnsupportedRowPreview,
  withCreatedRowReplay,
  withRowReplay,
} from "@work-system/db/row-preview";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import { canPreserveColumnWitnesses } from "@work-system/db/table-column-add";
import {
  checkApprovedTableCreates,
  type NewTable,
} from "@work-system/db/table-create-preview";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import type {
  dataChange,
  pullRowConflict,
} from "@work-system/protocol/data-pulls";
import {
  isRowChange,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-edits";
import { columnDependencyOrder } from "@work-system/protocol/table-column-add";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { branchRowReplay } from "../structured-data/branch-row-replay.ts";
import {
  changeRelationOid,
  type OwnTableProjection,
  onBranchColumns,
  prepareBranchReplay,
  projectPullTableChanges,
  resolveCatalogRelationByOid,
  sourceCellsToBranch,
  underSource,
} from "../structured-data/branch-table-projection.ts";
import { verifyBranchAddBackfills } from "../structured-data/column-backfill.ts";
import { stagedTableRows } from "../structured-data/created-table-rows.ts";
import {
  incomingBranchState,
  outgoingBranchState,
} from "../structured-data/incoming-branch-rows.ts";
import {
  productReferenceValues,
  unavailableProductReferences,
} from "../structured-data/product-row-write.ts";
import type { QueryRuntime } from "../structured-data/query.ts";
import { describeRowConflict } from "../structured-data/row-conflict.ts";
import type { RowOverlay } from "../structured-data/row-edits.ts";
import { isColumnAdd } from "./data-pull-table-create.ts";

type Conflict = z.infer<typeof pullRowConflict>;
type Detail = Omit<Conflict, "changeId" | "stamp">;
const rowCells = z.record(z.string(), sqlCell);
export function rebasePullRow(
  row: RowChange,
  columns: Conflict["columns"],
): RowChange {
  if (row.op === "insert" || !columns.length)
    throw new CommandError(
      "invalid_input",
      "This choice requires a witnessed row conflict.",
    );
  return {
    ...row,
    before: {
      ...row.before,
      ...Object.fromEntries(columns.map((c) => [c.name, c.current])),
    },
  };
}

// The same witnessed row may already have been edited in the published prefix.
function matchesTrial(
  step: ReplayRow,
  before: Exclude<RowChange, { op: "insert" }>["before"],
) {
  return Object.entries(step.match).every(
    ([name, cell]) =>
      Object.hasOwn(before, name) &&
      canonicalJson(before[name]) === canonicalJson(cell),
  );
}

// Inspect the published operations in replay order, including predecessors outside the diff page.
// A PR resolution changes its recorded version only. All trial DML runs on the scratch cluster.
export async function inspectPullTable(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  pull: { threadId: string; version: number },
  rows: RowChange[],
  wanted?: Set<string>,
  approved?: readonly z.infer<typeof dataChange>[],
) {
  const first = rows[0];
  if (!first || wanted?.size === 0) return [];
  const table = { schema: first.schemaName, table: first.tableName };
  const scope = {
    workspaceId: ctx.actor.workspaceId,
    rdbId: first.rdbId,
    memberId: ctx.actor.memberId,
  };
  const viewer = {
    db: ctx.db,
    actor: ctx.actor,
    sessionId: currentRequest().sessionId,
  };
  const unknown: Detail = { kind: "unclassified", choices: [], columns: [] };
  const unverified: Detail = {
    kind: "identity_unverified",
    choices: ["keep_original"],
    columns: [],
  };
  const stampConflicts = (detailFor: (row: RowChange) => Detail): Conflict[] =>
    rows
      .filter((row) => !wanted || wanted.has(row.id))
      .map((row) => {
        const detail = detailFor(row);
        return {
          ...detail,
          changeId: row.id,
          stamp: createHash("sha256")
            .update(
              canonicalJson([
                pull.threadId,
                pull.version,
                row.id,
                row.version,
                detail,
              ]),
            )
            .digest("hex"),
        };
      });
  const staged =
    approved && first.op === "insert" && first.createdTable
      ? stagedTableRows(
          {
            ...table,
            branch: pull.threadId,
            createdTable: first.createdTable,
          },
          approved,
          ctx,
        )
      : undefined;
  let source = table;
  const relationOid = first.relationOid;
  let own: OwnTableProjection | undefined;
  let projectedRows: RowChange[] = rows;
  const rowOverrides = new Map(rows.map((r) => [r.id, r]));
  const allForProjection = approved
    ? approved.map((c) => rowOverrides.get(c.id) ?? c)
    : rows;
  const ordered = columnDependencyOrder(
    [...allForProjection].sort((a, b) => a.seq - b.seq),
  );
  if (!staged) {
    if (
      !relationOid ||
      rows.some((r) => r.rdbId !== first.rdbId || r.relationOid !== relationOid)
    )
      return stampConflicts((row) =>
        row.op === "insert" ? unknown : unverified,
      );
    const catalog = await resolveCatalogRelationByOid(
      ctx,
      first.rdbId,
      relationOid,
    );
    if (!catalog || catalog.kind !== "r")
      return stampConflicts((row) =>
        row.op === "insert" ? unknown : unverified,
      );
    source = catalog.source;
    try {
      const projected = projectPullTableChanges(
        allForProjection,
        first.rdbId,
        first.targetId,
        source,
        relationOid,
        catalog.schemaOid,
      );
      own = projected.own;
      projectedRows = projected.rows;
    } catch (error) {
      if (
        error instanceof CommandError &&
        (error.code === "conflict" || error.code === "invalid_input")
      )
        return stampConflicts(() => unknown);
      throw error;
    }
  }
  const positionById = new Map(ordered.map((c, i) => [c.id, i]));
  const tableAdds = staged
    ? []
    : ordered.filter(isColumnAdd).filter((c) => own?.addIds.has(c.id));
  const allAddedNames = new Set(tableAdds.map((c) => c.after.column.name));
  const preservableAddedAt = new Map<string, number>();
  const unpreservableAddPositions: number[] = [];
  for (const add of tableAdds) {
    const pos = positionById.get(add.id) ?? -1;
    if (canPreserveColumnWitnesses(source, add.after.column))
      preservableAddedAt.set(add.after.column.name, pos);
    else unpreservableAddPositions.push(pos);
  }
  const orderConflicts = new Set<string>();
  let maxRowPos = -1;
  for (const row of projectedRows) {
    const rowPos = positionById.get(row.id);
    if (rowPos === undefined) continue;
    maxRowPos = Math.max(maxRowPos, rowPos);
    if (
      (row.op === "update" || row.op === "delete") &&
      row.originalRowId &&
      unpreservableAddPositions.some((pos) => pos < rowPos)
    ) {
      orderConflicts.add(row.id);
      continue;
    }
    const cols = Object.keys(row.op === "delete" ? row.before : row.after);
    if (
      cols.some((name) => {
        if (!allAddedNames.has(name)) return false;
        const addedPos = preservableAddedAt.get(name);
        return addedPos === undefined || addedPos > rowPos;
      })
    )
      orderConflicts.add(row.id);
  }
  const replayableRows = projectedRows.filter(
    (row) => !orderConflicts.has(row.id),
  );
  const writtenColumns = new Set(
    replayableRows.flatMap((r) =>
      Object.keys(r.op === "delete" ? r.before : r.after),
    ),
  );
  const additions = tableAdds.filter((c) => {
    if (!canPreserveColumnWitnesses(source, c.after.column)) return false;
    const pos = positionById.get(c.id) ?? -1;
    return (
      writtenColumns.has(c.after.column.name) ||
      (maxRowPos >= 0 && pos < maxRowPos)
    );
  });
  const addedNames = new Set(additions.map((c) => c.after.column.name));
  const defaultedNames = new Set(
    additions
      .filter((c) => c.after.column.defaultValue)
      .map((c) => c.after.column.name),
  );
  const normalizedById = new Map(projectedRows.map((row) => [row.id, row]));
  async function describe(row: RowChange): Promise<Detail> {
    const normalized = normalizedById.get(row.id);
    if (!normalized) return row.op === "insert" ? unknown : unverified;
    const observation = await describeRowConflict(
      ctx.db,
      scope,
      normalized,
      true,
      addedNames.size ? addedNames : undefined,
      own?.dropped.size ? own.dropped : undefined,
    );
    const branchNames = own?.rowBranchNames.get(row.id);
    return {
      kind: observation.kind,
      choices: observation.choices.map((c) =>
        c === "keep_mine" ? "keep_pull_request" : c,
      ),
      columns: observation.columns.map(({ mine, name, ...c }) => ({
        ...c,
        name: branchNames?.get(name) ?? name,
        pullRequest: mine,
      })),
    };
  }
  try {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const plan = staged
      ? { steps: staged.steps, conflicts: [], branchStates: () => [] }
      : await branchRowReplay(
          ctx,
          { ...source, relationOid },
          replayableRows,
          wanted,
          addedNames,
          own?.dropped,
          defaultedNames,
        );
    const trials = new Map(
      plan.steps.filter((step) => step.trial).map((step) => [step.id, step]),
    );
    const failed = new Map<string, Detail>();
    for (const row of rows) {
      if (!staged && !normalizedById.has(row.id))
        failed.set(row.id, row.op === "insert" ? unknown : unverified);
    }
    for (const id of orderConflicts) failed.set(id, unknown);
    if (staged) {
      const invalid = await unavailableProductReferences(
        ctx,
        staged.steps.flatMap((step) =>
          productReferenceValues(
            staged.referenceColumns,
            step.id,
            (column) => step.values[column]?.text,
          ),
        ),
      );
      for (const id of invalid)
        failed.set(id, { ...unknown, kind: "constraint" });
    }
    for (const id of plan.conflicts) {
      const row = byId.get(id);
      let detail = row && wanted?.has(id) ? await describe(row) : unknown;
      if (row && detail.choices.includes("keep_pull_request")) {
        const step = trials.get(id);
        const updated = rebasePullRow(row, detail.columns);
        const originals = own?.rowOriginals.get(row.id);
        const updatedNorm = own
          ? underSource(updated, source, (n) => originals?.get(n) ?? n)
          : updated;
        if (
          !step ||
          updatedNorm.op === "insert" ||
          !matchesTrial(step, updatedNorm.before)
        )
          detail = unknown;
      }
      failed.set(id, detail);
    }
    const filteredSteps = plan.steps.filter(
      (step) =>
        !step.trial ||
        failed.get(step.id)?.choices.includes("keep_pull_request"),
    );
    const steps =
      !staged && own
        ? onBranchColumns(filteredSteps, own.dropped, own.finals)
        : filteredSteps;
    if (steps.length) {
      let verifiedBackfills:
        | Awaited<ReturnType<typeof verifyBranchAddBackfills>>
        | undefined;
      let backfillFailed = false;
      if (!staged && additions.length) {
        try {
          verifiedBackfills = await verifyBranchAddBackfills(
            ctx,
            source,
            additions,
            plan.branchStates,
            "check",
          );
        } catch (error) {
          if (
            (error instanceof OriginalInsertError &&
              error.code === "conflict") ||
            error instanceof SqlPolicyError
          ) {
            backfillFailed = true;
            for (const step of steps) {
              if (!failed.has(step.id)) failed.set(step.id, unknown);
            }
          } else {
            throw error;
          }
        }
      }
      if (!backfillFailed) {
        const incomingByStep = new Map<
          string,
          Awaited<ReturnType<typeof incomingBranchState>>
        >();
        let fullIncomingState:
          | Awaited<ReturnType<typeof incomingBranchState>>
          | undefined;
        const sortedApproved = [...(approved ?? [])].sort(
          (a, b) => a.seq - b.seq,
        );
        const outgoingBranchRows = staged
          ? undefined
          : await outgoingBranchState(
              ctx,
              { ...source, relationOid },
              sortedApproved,
              { runtime, overlay },
            );
        if (!staged && steps.some((step) => step.op !== "insert")) {
          const cache = new Map<
            string,
            Awaited<ReturnType<typeof incomingBranchState>>
          >();
          for (const step of steps) {
            if (step.op === "insert") continue;
            const row = byId.get(step.id);
            if (!row) continue;
            const prior = sortedApproved.filter(
              (c) =>
                c.seq < row.seq &&
                (c.op === "structure" ||
                  (isRowChange(c) &&
                    (c.createdTable !== undefined ||
                      changeRelationOid(c) !== relationOid))),
            );
            const key = prior.map((c) => `${c.id}:${c.version}`).join(",");
            let state = cache.get(key);
            if (!state) {
              state = await incomingBranchState(
                ctx,
                { ...source, relationOid },
                prior,
              );
              cache.set(key, state);
            }
            incomingByStep.set(step.id, state);
          }
          if (steps.some((step) => step.op === "update")) {
            fullIncomingState = await incomingBranchState(
              ctx,
              { ...source, relationOid },
              sortedApproved,
            );
          }
        }
        await runtime.pool.withProductViewer(
          viewer,
          "member",
          async (conn) => {
            const consume = async (snap: ReplaySnapshot) => {
              const replayedFailed = new Set(snap.replayConflicts);
              for (const id of snap.replayConflicts) {
                // Preserve a staged row's unavailable product reference. For an
                // existing row, the trial decides whether its proposed edit fits.
                if (staged && failed.has(id)) continue;
                const failure = snap.constraintFailures.get(id),
                  row = byId.get(id),
                  normRow = normalizedById.get(id);
                const keyColumns = normRow?.rowKey
                  ? normRow.rowKey.columns.map(
                      (col) => own?.finals.get(col.name) ?? col.name,
                    )
                  : row?.rowKey?.columns.map((col) => col.name);
                const collision =
                  failure?.code === "23505" &&
                  (row?.op === "insert" ||
                    (row?.op === "update" &&
                      keyColumns &&
                      snap.keys.some(
                        (k) =>
                          k.name === failure.constraint &&
                          k.columns.length === keyColumns.length &&
                          k.columns.every((name, i) => name === keyColumns[i]),
                      )));
                failed.set(
                  id,
                  collision
                    ? {
                        kind:
                          row?.op === "insert"
                            ? "insert_collision"
                            : "key_occupied",
                        choices: ["keep_original"],
                        columns: [],
                      }
                    : {
                        kind: failure ? "constraint" : "unclassified",
                        choices: [],
                        columns: [],
                      },
                );
              }
              if (!staged && incomingByStep.size) {
                for (const step of steps) {
                  if (step.op === "insert" || replayedFailed.has(step.id))
                    continue;
                  const row = byId.get(step.id);
                  const normRow = normalizedById.get(step.id);
                  const state = incomingByStep.get(step.id);
                  if (!row || row.op === "insert" || !state) continue;
                  if (!snap.incoming.length && !state.stagedIncoming.length)
                    continue;
                  const srcRow =
                    normRow && normRow.op !== "insert" ? normRow : row;
                  const parsedBefore = rowCells.safeParse(srcRow.before);
                  const parsedAfter =
                    srcRow.op === "update"
                      ? rowCells.safeParse(srcRow.after)
                      : undefined;
                  if (
                    !parsedBefore.success ||
                    (parsedAfter && !parsedAfter.success)
                  )
                    continue;
                  const branchBefore =
                    own && normRow
                      ? sourceCellsToBranch(
                          parsedBefore.data,
                          own.dropped,
                          own.finals,
                        )
                      : parsedBefore.data;
                  const branchAfter =
                    parsedAfter && own && normRow
                      ? sourceCellsToBranch(
                          parsedAfter.data,
                          own.dropped,
                          own.finals,
                        )
                      : parsedAfter?.data;
                  const old = new Map<string, string | null>(
                    Object.entries(branchBefore).map(([n, cell]) => [
                      n,
                      cell.text,
                    ]),
                  );
                  for (const [n, cell] of Object.entries(step.match))
                    old.set(n, cell.text);
                  const afterCells = branchAfter;
                  const keyChanged = (keyColumns: readonly string[]) =>
                    row.op === "delete" ||
                    keyColumns.some(
                      (n) =>
                        afterCells !== undefined &&
                        Object.hasOwn(afterCells, n) &&
                        (old.get(n) ?? null) !== (afterCells[n]?.text ?? null),
                    );
                  const affected = snap.incoming.filter((fk) =>
                    keyChanged(fk.keyColumns),
                  );
                  let hasRef = false;
                  if (row.op === "delete") {
                    hasRef =
                      (affected.length > 0 &&
                        (
                          await snap.referencesTo(
                            affected,
                            old,
                            state.branchRows,
                          )
                        ).length > 0) ||
                      (
                        await findStagedReferences(
                          snap.scratch,
                          snap.columns,
                          state.stagedIncoming,
                          old,
                          keyChanged,
                          signal,
                        )
                      ).length > 0;
                  } else {
                    const nonCascading = affected.filter((fk) =>
                      ["a", "r"].includes(fk.onUpdate),
                    );
                    const cascading = affected.filter(
                      (fk) => !["a", "r"].includes(fk.onUpdate),
                    );
                    hasRef =
                      (nonCascading.length > 0 &&
                        (
                          await snap.referencesTo(
                            nonCascading,
                            old,
                            state.branchRows,
                          )
                        ).length > 0) ||
                      (cascading.length > 0 &&
                        (
                          await snap.referencesTo(
                            cascading,
                            old,
                            fullIncomingState?.branchRows ?? state.branchRows,
                          )
                        ).length > 0) ||
                      (
                        await findStagedReferences(
                          snap.scratch,
                          snap.columns,
                          state.stagedIncoming,
                          old,
                          keyChanged,
                          signal,
                        )
                      ).length > 0;
                  }
                  if (hasRef)
                    failed.set(step.id, {
                      kind: "constraint",
                      choices: [],
                      columns: [],
                    });
                }
              }
            };
            if (staged)
              await withCreatedRowReplay(
                conn,
                overlay,
                table,
                {},
                steps,
                staged.setup,
                consume,
              );
            else
              await withRowReplay(
                conn,
                overlay,
                source,
                {},
                steps,
                consume,
                undefined,
                own
                  ? prepareBranchReplay(conn, own, steps, signal, {
                      enforceReferences: true,
                      adds: additions,
                      backfills: verifiedBackfills,
                      rowChanges: replayableRows,
                      wrapColumnError: false,
                      outgoingBranchRows,
                    })
                  : outgoingBranchRows?.length
                    ? { outgoingBranchRows }
                    : undefined,
              );
          },
          { signal },
        );
      }
    }
    const result: Conflict[] = [];
    for (const row of rows) {
      let detail = failed.get(row.id);
      if (!detail || (wanted && !wanted.has(row.id))) continue;
      if (wanted && detail.kind === "key_occupied" && !trials.has(row.id)) {
        // Earlier published steps can occupy a key that is still free in the original.
        const observed = await describe(row);
        if (
          observed.kind === "identity_unverified" ||
          observed.kind === "key_occupied"
        )
          detail = observed;
      }
      const stamp = createHash("sha256")
        .update(
          canonicalJson([
            pull.threadId,
            pull.version,
            row.id,
            row.version,
            detail,
          ]),
        )
        .digest("hex");
      result.push({ changeId: row.id, stamp, ...detail });
    }
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (
      (approved &&
        first.op === "insert" &&
        first.createdTable &&
        error instanceof CommandError &&
        error.code === "conflict") ||
      ((additions.length ||
        own?.moved ||
        own?.reshaped ||
        own?.alterations.length) &&
        ((error instanceof OriginalInsertError && error.code === "conflict") ||
          error instanceof SqlPolicyError ||
          (error instanceof Error &&
            "code" in error &&
            typeof error.code === "string" &&
            /^(22|23|42)/.test(error.code))))
    ) {
      return stampConflicts(() => unknown);
    }
    if (error instanceof OrdinaryDdlGuardError)
      throw new CommandError(
        error.reason === "busy" ? "busy" : "rdb_unavailable",
        error.message,
        503,
      );
    if (error instanceof OriginalInsertError)
      throw new CommandError(
        error.code,
        error.message,
        error.code === "forbidden"
          ? 403
          : error.code === "sql_setup_required"
            ? 503
            : 409,
      );
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "sql_setup_required"
    )
      throw new CommandError("sql_setup_required", error.message, 503);
    if (
      error instanceof UnsupportedRowPreview ||
      error instanceof SqlPolicyError
    )
      throw new CommandError("invalid_input", error.message);
    throw error;
  }
}

// Validate approved new table definitions in approval order on the overlay PG.
// The original DB connection stays read-only and never advances sequences.
export async function inspectPullTableCreates(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  entries: readonly { id: string; table: NewTable }[],
): Promise<Set<string>> {
  if (!entries.length) return new Set();
  const viewer = {
    db: ctx.db,
    actor: ctx.actor,
    sessionId: currentRequest().sessionId,
  };
  try {
    const conflicts = await runtime.pool.withProductViewer(
      viewer,
      "member",
      (conn) => checkApprovedTableCreates(conn, overlay, entries),
      { signal },
    );
    signal.throwIfAborted();
    return new Set(conflicts);
  } catch (error) {
    if (error instanceof OrdinaryDdlGuardError)
      throw new CommandError(
        error.reason === "busy" ? "busy" : "rdb_unavailable",
        error.message,
        503,
      );
    if (error instanceof OriginalInsertError)
      throw new CommandError(
        error.code,
        error.message,
        error.code === "forbidden"
          ? 403
          : error.code === "sql_setup_required"
            ? 503
            : 409,
      );
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "sql_setup_required"
    )
      throw new CommandError("sql_setup_required", error.message, 503);
    throw error;
  }
}
