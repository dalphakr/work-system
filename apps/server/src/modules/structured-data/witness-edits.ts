import { createHash, randomBytes, randomUUID } from "node:crypto";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import {
  CascadeLimitError,
  previewCascadingRowChange,
} from "@work-system/db/cascade-preview";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import {
  captureOriginalRow,
  RowTrackingMissing,
} from "@work-system/db/original-row-edits";
import {
  findStagedReferences,
  previewOriginalRow,
  ReferencedRowChange,
  type ReplayRow,
  RowReplayConflict,
  UnsupportedRowPreview,
  withRowReplay,
} from "@work-system/db/row-preview";
import {
  dataApplyRequests,
  dataPullHistory,
} from "@work-system/db/schema/data-pulls";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import {
  type ApprovedColumnAdd,
  replayColumnAdds,
} from "@work-system/db/table-column-add";
import { acceptedApplyChanges } from "@work-system/protocol/data-apply";
import { dataChange } from "@work-system/protocol/data-pulls";
import {
  isRowChange,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import {
  beginRowEdit,
  type calculatedChange,
  type calculatedDelete,
  type calculatedUpdate,
  deleteRow,
  revertHistoryWithTableDrops,
  sqlCell,
  updateRow,
} from "@work-system/protocol/row-edits";
import {
  parsedSchemaRename,
  schemaAtRenameEnd,
} from "@work-system/protocol/schema-edit";
import { recordedColumnAdd } from "@work-system/protocol/table-column-add";
import { externalTableRevertBlock } from "@work-system/protocol/table-drop";
import { recordedTableIndex } from "@work-system/protocol/table-index";
import {
  parsedViewChange,
  reversedViewChange,
} from "@work-system/protocol/view-ddl";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { requireThread } from "../conversations/access.ts";
import {
  isAppliedNarrow,
  isColumnDrop,
  isColumnNarrow,
  isNewTable,
} from "../projects/data-pull-table-create.ts";
import { branchRowReplay } from "./branch-row-replay.ts";
import {
  branchReplaySets,
  branchRowKeyToSource,
  hasStaleTableIndex,
  type OwnTableProjection,
  onBranchColumns,
  ownTable,
  prepareBranchReplay,
  projectSourceTable,
  reshapeOwnColumns,
  resolveBranchTarget,
  resolveCatalogRelationByOid,
  sourceCellsToBranch,
} from "./branch-table-projection.ts";
import { verifyBranchAddBackfills } from "./column-backfill.ts";
import { stagedTableRows } from "./created-table-rows.ts";
import {
  beginExternalRowEdit,
  deleteExternalRow,
  revertExternalRows,
  updateExternalRow,
} from "./external-row-edits.ts";
import {
  calculateExternalColumnRestore,
  calculateExternalTableRestore,
} from "./external-structure-calculate.ts";
import {
  incomingBranchState,
  outgoingBranchState,
  stagedChildTablesForBranch,
  withExtraRemovedKeys,
} from "./incoming-branch-rows.ts";
import {
  createMetricViewReverter,
  metricBranchChanges,
} from "./metric-views.ts";
import {
  invalidProductReference,
  productReferenceValues,
  unavailableProductReferences,
} from "./product-row-write.ts";
import type { QueryRuntime } from "./query.ts";
import { recordingProofs } from "./recording-moves.ts";
import { checkRowLimit } from "./row-change-limit.ts";
import { rowEditSource } from "./row-edit-source.ts";
import type { RowOverlay } from "./row-edits.ts";
import { calculateRestore } from "./table-column-drop.ts";
import { appliedTableDrop, calculateTableRestore } from "./table-drop.ts";

type Selection = z.infer<typeof beginRowEdit.input>;
type Input = z.infer<typeof deleteRow.input>;
type Values = Record<string, string | null>;
function deterministicUuid(namespace: string, value: string): string {
  const hash = createHash("sha256")
    .update(`${namespace}\0${value}`)
    .digest()
    .subarray(0, 16);
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const cells = z.record(z.string(), sqlCell);
const changed = () =>
  new CommandError("conflict", "The original row has changed.", 409);
const existingRowsPending = () =>
  new CommandError(
    "conflict",
    "Existing rows can be edited or deleted after these table changes are applied.",
    409,
  );
const mismatch = (
  a: z.infer<typeof sqlCell> | undefined,
  b: z.infer<typeof sqlCell> | undefined,
) => !a || !b || a.type !== b.type || a.text !== b.text;
// 08 DX-05: a row of a connected external database is calculated on its copy.
const externalRdb = (ctx: CommandContext, i: { rdb: string }) =>
  i.rdb !== "workspace" && i.rdb !== ctx.actor.workspaceId;
function target(i: Selection) {
  return { schema: i.schema, table: i.table, relationOid: i.relationOid };
}
// An editor can outlive its pending INSERT. Its change ID alone is not a
// row identity: only the committing member's stored INSERT receipt can
// connect it to the original row currently observed under the selected key.
async function matchesAppliedInsert(
  ctx: CommandContext,
  i: Input,
  observedId: string | undefined,
) {
  if (i.branch !== "original" || !i.insertChangeId || !observedId) return false;
  const pending = i.local_changes.filter((c) => c.id === i.insertChangeId);
  if (pending.length > 1 || (pending.length && pending[0]?.op !== "insert"))
    return false;
  const insert = {
    id: i.insertChangeId,
    op: "insert",
    schemaName: i.schema,
    tableName: i.table,
    relationOid: i.relationOid,
  };
  const receipts = await ctx.db.execute<{
    row_id: string | null;
    version: string;
  }>(sql`
    select ack."originalRowId" as row_id, ack.version::text as version
    from ${dataApplyRequests}
    cross join lateral pg_catalog.jsonb_to_recordset(${dataApplyRequests.result}->'accepted')
      as ack(id text, version bigint, "originalRowId" text)
    where ${dataApplyRequests.memberId}=${ctx.actor.memberId}
      and ${dataApplyRequests.rdbId}=${ctx.actor.workspaceId}
      and ${dataApplyRequests.result}->>'state'='applied'
      and ${dataApplyRequests.result}->'history'->'changes' @> ${JSON.stringify([insert])}::jsonb
      and ack.id=${i.insertChangeId} limit 2`);
  return (
    receipts.length === 1 &&
    receipts[0]?.row_id === observedId &&
    (!pending[0] || receipts[0].version === String(pending[0].version))
  );
}
function revertConflict(e: unknown) {
  return (
    ((e instanceof OriginalInsertError || e instanceof CommandError) &&
      e.code === "conflict") ||
    e instanceof UnsupportedRowPreview ||
    e instanceof ReferencedRowChange ||
    (e instanceof Error &&
      "code" in e &&
      typeof e.code === "string" &&
      /^(22|23)/.test(e.code))
  );
}

async function historyInsertKey(
  ctx: CommandContext,
  c: Extract<z.infer<typeof dataChange>, { op: "insert" }>,
  witness: string,
): Promise<Input["row_key"] | undefined> {
  if (c.rowKey)
    return {
      kind: c.rowKey.kind,
      columns: c.rowKey.columns,
      oldValues: c.rowKey.newValues,
    };
  if (!c.primaryKey || !c.relationOid) return;
  // Older inserts may carry only a primary-key object. Recover column order
  // from the witnessed constraint, never by finding a row with similar values.
  const columns = await ctx.db.execute<{
    name: string;
    type: string;
  }>(sql`select a.attname as name,t.typname as type
    from work_system_internal.original_row_witness w
    join pg_catalog.pg_constraint k on k.oid=w.constraint_oid and k.conrelid=w.relation_oid and k.contype='p'
    cross join lateral unnest(k.conkey) with ordinality key(attnum,pos)
    join pg_catalog.pg_attribute a on a.attrelid=k.conrelid and a.attnum=key.attnum
    join pg_catalog.pg_type t on t.oid=a.atttypid
    where w.id=${witness} and w.workspace_id=${ctx.actor.workspaceId} and w.relation_oid=${c.relationOid}::oid order by key.pos`);
  const pk = cells.parse(c.primaryKey);
  if (!columns.length || columns.length !== Object.keys(pk).length) return;
  const oldValues = [];
  for (const col of columns) {
    const value = pk[col.name];
    if (!Object.hasOwn(pk, col.name) || !value || value.type !== col.type)
      return;
    oldValues.push(value);
  }
  return { kind: "primary", columns: Array.from(columns), oldValues };
}

type Gate = {
  changes: z.infer<typeof dataChange>[];
  conflicts: string[];
  runtime: QueryRuntime;
  overlay: RowOverlay;
  signal: AbortSignal;
};

type HistoryChange = z.infer<typeof dataChange>;
type Insert = Extract<HistoryChange, { op: "insert" }>;
type ReverseDelete = Extract<
  z.infer<typeof calculatedChange>,
  { op: "delete" }
>;

function sameRow(a: z.infer<typeof cells>, b: z.infer<typeof cells>) {
  const names = Object.keys(a);
  return (
    names.length > 0 &&
    names.length === Object.keys(b).length &&
    names.every((name) => !mismatch(a[name], b[name]))
  );
}

function tableAddsFor(
  ctx: CommandContext,
  changes: z.infer<typeof dataChange>[],
  t: { schema: string; table: string; relationOid?: number },
) {
  const adds: ApprovedColumnAdd[] = [];
  const replayChanges: z.infer<typeof dataChange>[] = [];
  for (const c of changes) {
    if (
      c.op === "structure" &&
      c.rdbId === ctx.actor.workspaceId &&
      c.schemaName === t.schema &&
      c.tableName === t.table
    ) {
      const parsed = recordedColumnAdd.safeParse(c);
      if (parsed.success) {
        if (
          t.relationOid !== undefined &&
          parsed.data.before.relationOid !== t.relationOid
        )
          throw changed();
        adds.push(parsed.data);
        continue;
      }
      const indexEdit = recordedTableIndex.safeParse(c);
      if (indexEdit.success) {
        if (
          t.relationOid !== undefined &&
          indexEdit.data.before.relationOid !== t.relationOid
        )
          throw changed();
        continue;
      }
    }
    replayChanges.push(c);
  }
  return {
    adds,
    replayChanges,
    added: new Set(adds.map((c) => c.after.column.name)),
    defaulted: new Set(
      adds
        .filter((c) => c.after.column.defaultValue)
        .map((c) => c.after.column.name),
    ),
  };
}

async function reverseHistoryInserts(
  ctx: CommandContext,
  g: Gate,
  branch: string,
  history: HistoryChange[],
  witnesses: z.infer<typeof acceptedApplyChanges>,
) {
  const accepted = new Map(witnesses.map((w) => [w.id, w]));
  const tables = new Map<
    string,
    {
      table: { schema: string; table: string; relationOid: number };
      rows: { change: Insert; witness: string }[];
    }
  >();
  for (const c of history) {
    if (
      c.op !== "insert" ||
      !c.relationOid ||
      c.rdbId !== ctx.actor.workspaceId
    )
      continue;
    const proof = accepted.get(c.id);
    if (!proof?.originalRowId || proof.version !== c.version) continue;
    const table = {
      schema: c.schemaName,
      table: c.tableName,
      relationOid: c.relationOid,
    };
    const key = JSON.stringify([table.schema, table.table, table.relationOid]);
    let group = tables.get(key);
    if (!group) {
      group = { table, rows: [] };
      tables.set(key, group);
    }
    group.rows.push({ change: c, witness: proof.originalRowId });
  }

  const deletes = new Map<string, ReverseDelete>();
  const scope = {
    workspaceId: ctx.actor.workspaceId,
    rdbId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
  };
  const orderedGroups = [...tables.values()];
  if (orderedGroups.length > 1) {
    const oids = orderedGroups.map((g) => g.table.relationOid);
    const oidList = sql.join(
      oids.map((oid) => sql`${oid}::oid`),
      sql`, `,
    );
    const edges = await ctx.db.execute<{ child: number; parent: number }>(sql`
      select distinct conrelid::int8::float8 as child, confrelid::int8::float8 as parent
      from pg_catalog.pg_constraint
      where contype='f' and conrelid<>confrelid
        and conrelid in (${oidList}) and confrelid in (${oidList})`);
    if (edges.length) {
      const byOid = new Map(orderedGroups.map((g) => [g.table.relationOid, g]));
      const childrenOf = new Map<number, number[]>();
      for (const e of edges) {
        const list = childrenOf.get(e.parent) ?? [];
        list.push(e.child);
        childrenOf.set(e.parent, list);
      }
      const visited = new Set<number>();
      const sorted: typeof orderedGroups = [];
      const visit = (oid: number) => {
        if (visited.has(oid)) return;
        visited.add(oid);
        for (const child of childrenOf.get(oid) ?? []) visit(child);
        const group = byOid.get(oid);
        if (group) sorted.push(group);
      };
      for (const group of orderedGroups) visit(group.table.relationOid);
      orderedGroups.length = 0;
      orderedGroups.push(...sorted);
    }
  }
  for (const { table, rows } of orderedGroups) {
    let tableAdds: ReturnType<typeof tableAddsFor>;
    try {
      tableAdds = tableAddsFor(ctx, g.changes, table);
    } catch (e) {
      if (revertConflict(e)) continue;
      throw e;
    }
    const replay = await branchRowReplay(
      ctx,
      table,
      tableAdds.replayChanges,
      undefined,
      tableAdds.added.size ? tableAdds.added : undefined,
      undefined,
      tableAdds.defaulted.size ? tableAdds.defaulted : undefined,
    );
    const trials: ReplayRow[] = [];
    const candidates = new Map<
      string,
      Omit<ReverseDelete, "structureReadAt">
    >();
    for (const { change, witness } of rows) {
      try {
        const key = await historyInsertKey(ctx, change, witness);
        if (!key) continue;
        const postimage = cells.parse(change.after);
        // A branch edit may mask a change to the underlying original.
        if (replay.steps.length || replay.conflicts.length) {
          const source = await captureOriginalRow(
            ctx.db,
            scope,
            table,
            key,
            witness,
          );
          if (!sameRow(postimage, source.before)) continue;
        }
        const row = await replay.observe(key, table.relationOid, witness);
        if (row.originalRowId !== witness || !sameRow(postimage, row.before))
          continue;
        // Trial deletes roll back independently to the same branch snapshot.
        trials.push({
          trial: true,
          id: "history:" + change.id,
          lifetime: "original:" + witness,
          op: "delete",
          oid: table.relationOid,
          values: {},
          match: postimage,
        });
        candidates.set(change.id, {
          op: "delete",
          rdbId: scope.rdbId,
          branch,
          schemaName: table.schema,
          tableName: table.table,
          relationOid: table.relationOid,
          originalRowId: witness,
          before: row.before,
          rowKey: key,
        });
      } catch (e) {
        if (!revertConflict(e)) throw e;
      }
    }
    if (!trials.length) continue;
    try {
      const incomingState = await incomingBranchState(ctx, table, g.changes);
      const effectiveBranchRows = withExtraRemovedKeys(
        incomingState.branchRows,
        [...deletes.values()].map((d) => ({
          schema: d.schemaName,
          table: d.tableName,
          key: {
            columns: d.rowKey.columns,
            values: d.rowKey.oldValues.map((v) => v.text),
          },
        })),
      );
      const result = await g.runtime.pool.withProductViewer(
        { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
        "member",
        (conn) =>
          withRowReplay(
            conn,
            g.overlay,
            table,
            {},
            [...replay.steps, ...trials],
            async ({
              scratch,
              columns,
              observed,
              replayConflicts,
              incoming,
              referencesTo,
            }) => {
              const blocked = [...replayConflicts];
              if (incoming.length || incomingState.stagedIncoming.length) {
                const failedSet = new Set(blocked);
                for (const [id, candidate] of candidates) {
                  if (failedSet.has("history:" + id)) continue;
                  const old = new Map(
                    Object.entries(candidate.before).map(([name, cell]) => [
                      name,
                      cell.text,
                    ]),
                  );
                  const hasRef =
                    (await referencesTo(incoming, old)).length > 0 ||
                    (
                      await findStagedReferences(
                        scratch,
                        columns,
                        incomingState.stagedIncoming,
                        old,
                        () => true,
                        g.signal,
                      )
                    ).length > 0;
                  if (hasRef) blocked.push("history:" + id);
                }
              }
              return {
                structureReadAt: observed.toISOString(),
                replayConflicts: blocked,
              };
            },
            undefined,
            {
              branchRows: effectiveBranchRows,
              ...(tableAdds.adds.length
                ? {
                    extendColumns: (scratch) =>
                      replayColumnAdds(
                        conn,
                        scratch,
                        table,
                        tableAdds.adds,
                        true,
                        {
                          enforceReferences: true,
                          replay: [...replay.steps, ...trials],
                        },
                      ),
                  }
                : {}),
            },
          ),
        { signal: g.signal },
      );
      const failed = new Set(result.replayConflicts);
      g.conflicts.push(
        ...replay.conflicts,
        ...result.replayConflicts.filter((id) => !id.startsWith("history:")),
      );
      for (const [id, candidate] of candidates) {
        if (!failed.has("history:" + id))
          deletes.set(id, {
            ...candidate,
            structureReadAt: result.structureReadAt,
          });
      }
    } catch (e) {
      if (!revertConflict(e)) throw e;
    }
  }
  return deletes;
}

function mapError(e: unknown): never {
  // 08 DE-13 5-2: tell agents and MCP callers why, like the table view does.
  if (e instanceof CascadeLimitError)
    throw new CommandError("too_many_changes", e.message);
  if (e instanceof RowTrackingMissing)
    throw new CommandError("conflict", e.message, 409);
  if (e instanceof ReferencedRowChange)
    throw new CommandError("conflict", e.message, 409);
  if (e instanceof OriginalInsertError) {
    if (e.code === "conflict") throw changed();
    throw new CommandError(
      e.code,
      e.message,
      e.code === "forbidden" ? 403 : 503,
    );
  }
  if (e instanceof OrdinaryDdlGuardError)
    throw new CommandError(
      e.reason === "busy" ? "busy" : "rdb_unavailable",
      e.message,
      503,
    );
  if (e instanceof RowReplayConflict) throw changed();
  if (e instanceof SqlPolicyError) throw new CommandError(e.code, e.message);
  if (e instanceof UnsupportedRowPreview)
    throw new CommandError("invalid_input", e.message);
  if (
    e instanceof Error &&
    "code" in e &&
    typeof e.code === "string" &&
    /^(22|23)/.test(e.code)
  )
    throw changed();
  throw e;
}
export function registerWitnessEdits(
  registry: Registry,
  current: () => QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  access: (
    i: {
      rdb: string;
      schema?: string;
      branch: string;
      local_changes: unknown[];
    },
    ctx: CommandContext,
  ) => Promise<z.infer<typeof dataChange>[]>,
  sqlAvailable: () => Promise<boolean>,
) {
  async function gated<T>(
    ctx: CommandContext,
    i: {
      rdb: string;
      schema?: string;
      branch: string;
      local_changes: unknown[];
    },
    work: (g: Gate) => Promise<T>,
  ) {
    const changes = await access(i, ctx);
    const runtime = current();
    if (!runtime || !overlay) {
      if (!(await sqlAvailable()))
        throw new CommandError(
          "sql_setup_required",
          "Database roles are required.",
          503,
        );
      throw new CommandError(
        "rdb_unavailable",
        "The isolated row writer is unavailable.",
        503,
      );
    }
    try {
      return await runtime.run(randomUUID(), (signal) =>
        work({ runtime, overlay, signal, changes, conflicts: [] }),
      );
    } catch (e) {
      mapError(e);
    }
  }

  async function preview(
    g: Gate,
    ctx: CommandContext,
    t: { schema: string; table: string; relationOid?: number },
    values: Values,
    operation: Parameters<typeof previewOriginalRow>[4],
    replay?: Pick<
      Awaited<ReturnType<typeof branchRowReplay>>,
      "steps" | "conflicts"
    > & {
      branchStates?: Awaited<
        ReturnType<typeof branchRowReplay>
      >["branchStates"];
    },
    create?: Parameters<typeof previewOriginalRow>[6],
    own?: OwnTableProjection,
  ) {
    let adds: readonly ApprovedColumnAdd[] | undefined;
    if (!replay) {
      if (create) {
        replay = await branchRowReplay(ctx, t, g.changes);
      } else {
        const tableAdds = tableAddsFor(ctx, g.changes, t);
        adds = tableAdds.adds;
        replay = await branchRowReplay(
          ctx,
          t,
          tableAdds.replayChanges,
          undefined,
          tableAdds.added.size ? tableAdds.added : undefined,
          undefined,
          tableAdds.defaulted.size ? tableAdds.defaulted : undefined,
        );
      }
    }
    const steps = own
      ? onBranchColumns(replay.steps, own.dropped, own.finals)
      : replay.steps;
    const verifiedBackfills = own?.rawAdds.length
      ? await verifyBranchAddBackfills(
          ctx,
          own.source,
          own.rawAdds,
          replay.branchStates ?? (() => []),
          "preview",
        )
      : !own && adds?.length
        ? await verifyBranchAddBackfills(
            ctx,
            t,
            adds,
            replay.branchStates ?? (() => []),
            "preview",
          )
        : undefined;
    const sourceTarget = own
      ? { ...own.source, relationOid: t.relationOid }
      : t;
    const incomingState =
      operation.op === "delete" || operation.op === "update"
        ? await incomingBranchState(
            ctx,
            sourceTarget,
            g.changes,
            Boolean(create),
          )
        : undefined;
    const outgoingRows = create
      ? undefined
      : await outgoingBranchState(ctx, sourceTarget, g.changes, g);
    const result = await g.runtime.pool.withProductViewer(
      { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
      "member",
      (c) =>
        previewOriginalRow(
          c,
          g.overlay,
          own ? own.source : t,
          values,
          operation,
          steps,
          create,
          own
            ? {
                ...prepareBranchReplay(c, own, steps, g.signal, {
                  values,
                  enforceReferences: true,
                  backfills: verifiedBackfills,
                  rowChanges: own.rows,
                  outgoingBranchRows: outgoingRows,
                }),
                ...(incomingState?.branchRows.length
                  ? { branchRows: incomingState.branchRows }
                  : {}),
                ...(incomingState?.stagedIncoming.length
                  ? { stagedIncoming: incomingState.stagedIncoming }
                  : {}),
              }
            : adds?.length ||
                incomingState?.branchRows.length ||
                incomingState?.stagedIncoming.length ||
                outgoingRows?.length
              ? {
                  ...(adds?.length
                    ? {
                        extendColumns: (scratch) =>
                          replayColumnAdds(c, scratch, t, adds, true, {
                            enforceReferences: true,
                            replay: steps,
                            values,
                            backfills: verifiedBackfills,
                            outgoingBranchRows: outgoingRows,
                          }),
                      }
                    : {}),
                  ...(incomingState?.branchRows.length
                    ? { branchRows: incomingState.branchRows }
                    : {}),
                  ...(incomingState?.stagedIncoming.length
                    ? { stagedIncoming: incomingState.stagedIncoming }
                    : {}),
                  ...(outgoingRows?.length
                    ? { outgoingBranchRows: outgoingRows }
                    : {}),
                }
              : undefined,
        ),
      { signal: g.signal },
    );
    for (const id of [...replay.conflicts, ...result.replayConflicts]) {
      if (!g.conflicts.includes(id)) g.conflicts.push(id);
    }
    return result;
  }
  async function resolveOwn(g: Gate, ctx: CommandContext, i: Selection) {
    if (
      !g.changes.some(
        (c) => c.op === "structure" && c.rdbId === ctx.actor.workspaceId,
      )
    )
      return undefined;
    const rel = await resolveBranchTarget(
      ctx,
      g.changes,
      ctx.actor.workspaceId,
      { schema: i.schema, table: i.table },
    );
    if (
      rel.kind !== "r" ||
      rel.oid !== i.relationOid ||
      hasStaleTableIndex(
        g.changes,
        ctx.actor.workspaceId,
        { schema: i.schema, table: i.table },
        rel.oid,
      )
    )
      throw changed();
    return {
      rel,
      own: ownTable(
        g.changes,
        ctx.actor.workspaceId,
        { schema: i.schema, table: i.table },
        rel,
      ),
    };
  }
  function selectStagedRow(g: Gate, ctx: CommandContext, i: Selection) {
    const plan = stagedTableRows(i, g.changes, ctx);
    if (!plan) return undefined;
    const local = new Map(
      i.local_changes.map((change) => [change.id, change.version]),
    );
    const stagedIds = new Set(plan.steps.map((step) => step.id));
    const key = i.row_key;
    const candidates = g.changes.filter((change) => {
      if (
        change.op !== "insert" ||
        !stagedIds.has(change.id) ||
        change.recordedBy !== ctx.actor.memberId ||
        local.get(change.id) !== change.version ||
        !change.rowKey ||
        change.rowKey.kind !== key.kind ||
        change.rowKey.columns.length !== key.columns.length
      )
        return false;
      const { columns, newValues } = change.rowKey;
      return columns.every(
        ({ name, type }, index) =>
          key.columns[index]?.name === name &&
          key.columns[index]?.type === type &&
          !mismatch(newValues[index], key.oldValues[index]),
      );
    });
    const [row] = candidates;
    if (candidates.length !== 1 || row?.op !== "insert") throw changed();
    return { plan, insertChangeId: row.id, before: cells.parse(row.after) };
  }
  async function previewStaged(
    g: Gate,
    ctx: CommandContext,
    i: Selection,
    staged: NonNullable<ReturnType<typeof selectStagedRow>>,
    op: "observe" | "update" | "delete",
    values: Values = {},
  ) {
    return preview(
      g,
      ctx,
      i,
      values,
      {
        op,
        key: i.row_key,
        lifetime: `insert:${staged.insertChangeId}`,
      },
      { steps: staged.plan.steps, conflicts: [] },
      staged.plan.setup,
    );
  }
  type CalculatedEdit =
    | z.infer<typeof calculatedUpdate>
    | z.infer<typeof calculatedDelete>;
  async function edit(
    g: Gate,
    ctx: CommandContext,
    i: Input,
    values?: Values,
    cascadeGroupSeed?: string,
  ): Promise<CalculatedEdit[]> {
    const staged = selectStagedRow(g, ctx, i);
    if (staged && i.insertChangeId !== staged.insertChangeId) throw changed();
    const original = async () => {
      if (i.relationOid === undefined) throw changed();
      const projected = await resolveOwn(g, ctx, i);
      const own = projected?.own;
      const sets = own ? branchReplaySets(own) : undefined;
      const replay = own
        ? await branchRowReplay(
            ctx,
            { ...own.source, relationOid: i.relationOid },
            own.rows,
            undefined,
            sets?.added,
            sets?.dropped,
            sets?.defaulted,
          )
        : await branchRowReplay(ctx, target(i), g.changes);
      const key = own
        ? branchRowKeyToSource(i.row_key, own.originals)
        : i.row_key;
      const raw = await replay.observe(key, i.relationOid, i.originalRowId);
      if (own?.retyped && !raw.insertChangeId) throw existingRowsPending();
      const result = own
        ? {
            ...raw,
            before: sourceCellsToBranch(raw.before, own.dropped, own.finals),
          }
        : raw;
      if (own?.adds.length) {
        const observed = await preview(
          g,
          ctx,
          i,
          {},
          {
            op: "observe",
            key: i.row_key,
            lifetime: result.originalRowId
              ? "original:" + result.originalRowId
              : "insert:" + result.insertChangeId,
          },
          replay,
          undefined,
          own,
        );
        if (observed.relationOid !== i.relationOid) throw changed();
        const before = { ...result.before };
        for (const col of observed.columns) {
          const cell = {
            type: col.type,
            text: observed.row[col.name] ?? null,
          };
          if (Object.hasOwn(before, col.name)) {
            if (mismatch(before[col.name], cell)) throw changed();
          } else before[col.name] = cell;
        }
        return { replay, own, result: { ...result, before } };
      }
      return { replay, result, own };
    };
    const observation = staged
      ? {
          replay: {
            steps: staged.plan.steps,
            conflicts: [],
            branchStates: undefined,
          },
          result: {
            before: staged.before,
            insertChangeId: staged.insertChangeId,
            originalRowId: undefined,
          },
        }
      : await original();
    const obs = observation.result;
    const touched = values ? Object.keys(values) : Object.keys(obs.before);
    if (
      !touched.length ||
      (!values && touched.length !== Object.keys(i.before).length) ||
      touched.some((n) => mismatch(obs.before[n], i.before[n]))
    )
      throw changed();
    if (
      (obs.originalRowId !== i.originalRowId ||
        obs.insertChangeId !== i.insertChangeId) &&
      !(await matchesAppliedInsert(ctx, i, obs.originalRowId))
    )
      throw changed();
    const rootOp = values ? ("update" as const) : ("delete" as const);
    const rootLifetime = obs.originalRowId
      ? "original:" + obs.originalRowId
      : "insert:" + obs.insertChangeId;
    const createdNames = new Set(
      g.changes
        .filter(isNewTable)
        .map((t) => JSON.stringify([t.schemaName, t.tableName])),
    );
    const addedReferences = createdNames.size
      ? g.changes.flatMap((change) => {
          if (
            change.op !== "structure" ||
            change.rdbId !== ctx.actor.workspaceId
          )
            return [];
          const add = recordedColumnAdd.safeParse(change).data;
          const parent = add?.after.column.references;
          if (
            !add ||
            !parent ||
            !createdNames.has(JSON.stringify([parent.schema, parent.table]))
          )
            return [];
          return [{ parent, oid: add.after.relationOid }];
        })
      : [];
    // The original catalog cannot discover a constraint that exists only on this branch.
    if (
      staged &&
      addedReferences.some(
        ({ parent }) =>
          parent.schema === i.schema &&
          parent.table === i.table &&
          (!values ||
            (Object.hasOwn(values, parent.column) &&
              values[parent.column] !== obs.before[parent.column]?.text)),
      )
    )
      return calculateCascade();
    let r: Awaited<ReturnType<typeof preview>>;
    try {
      r = staged
        ? await previewStaged(g, ctx, i, staged, rootOp, values)
        : await preview(
            g,
            ctx,
            i,
            values ?? {},
            { op: rootOp, key: i.row_key, lifetime: rootLifetime },
            "replay" in observation ? observation.replay : undefined,
            undefined,
            "own" in observation ? observation.own : undefined,
          );
    } catch (err) {
      // A staged self-reference is physically present in the scratch table.
      // PostgreSQL may report the restriction before the branch reference scan.
      const stagedRestriction =
        staged &&
        rootOp === "delete" &&
        (err instanceof ReferencedRowChange ||
          (err instanceof Error && "code" in err && err.code === "23503"));
      if (
        !(err instanceof ReferencedRowChange && err.cascades) &&
        !stagedRestriction
      )
        throw err;
      return calculateCascade();
    }
    async function calculateCascade(): Promise<CalculatedEdit[]> {
      const rootOwn = "own" in observation ? observation.own : undefined;
      const rootSourceTarget = rootOwn
        ? { ...rootOwn.source, relationOid: i.relationOid }
        : target(i);
      const rootSteps = rootOwn
        ? onBranchColumns(
            observation.replay.steps,
            rootOwn.dropped,
            rootOwn.finals,
          )
        : observation.replay.steps;
      const childCache = new Map<
        number,
        {
          current: { schema: string; table: string };
          own: OwnTableProjection;
          sets: ReturnType<typeof branchReplaySets>;
          rep: Awaited<ReturnType<typeof branchRowReplay>>;
        }
      >();
      const loadChildProjection = async (childTarget: {
        schema: string;
        table: string;
        relationOid: number;
      }) => {
        const cached = childCache.get(childTarget.relationOid);
        if (cached) return cached;
        const catalog = await resolveCatalogRelationByOid(
          ctx,
          ctx.actor.workspaceId,
          childTarget.relationOid,
        );
        if (!catalog || catalog.kind !== "r") throw changed();
        const { current, own } = projectSourceTable(
          g.changes,
          ctx.actor.workspaceId,
          { schema: childTarget.schema, table: childTarget.table },
          childTarget.relationOid,
          catalog.schemaOid,
        );
        if (
          hasStaleTableIndex(
            g.changes,
            ctx.actor.workspaceId,
            current,
            childTarget.relationOid,
          )
        )
          throw changed();
        if (own.schemaRenamed)
          throw new CommandError(
            "conflict",
            "This branch renames or deletes the schema.",
            409,
          );
        if (own.retyped) throw existingRowsPending();
        const sets = branchReplaySets(own);
        const rep = await branchRowReplay(
          ctx,
          childTarget,
          own.rows,
          undefined,
          sets.added.size ? sets.added : undefined,
          sets.dropped.size ? sets.dropped : undefined,
          sets.defaulted.size ? sets.defaulted : undefined,
        );
        const entry = { current, own, sets, rep };
        childCache.set(childTarget.relationOid, entry);
        return entry;
      };
      const rootVerifiedBackfills = rootOwn?.rawAdds.length
        ? await verifyBranchAddBackfills(
            ctx,
            rootOwn.source,
            rootOwn.rawAdds,
            observation.replay.branchStates ?? (() => []),
            "preview",
          )
        : undefined;
      const stagedChildren = stagedChildTablesForBranch(
        ctx.actor.workspaceId,
        g.changes,
      );
      const cascade = await g.runtime.pool.withProductViewer(
        { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
        "member",
        (conn) =>
          previewCascadingRowChange(
            conn,
            g.overlay,
            rootSourceTarget,
            values ?? {},
            { op: rootOp, key: i.row_key, lifetime: rootLifetime },
            {
              rootCreatedTable: staged?.plan.ref,
              rootBranchTarget: { schema: i.schema, table: i.table },
              rootSteps,
              rootConflicts: observation.replay.conflicts,
              rootAdds: rootOwn?.rawAdds,
              rootColumnNames: rootOwn?.finals,
              rootDroppedColumns: rootOwn?.dropped,
              rootReshapeColumns: rootOwn?.structureSteps.length
                ? (c, scratch, columns, reshapeCtx) =>
                    reshapeOwnColumns(
                      c,
                      scratch,
                      rootOwn,
                      rootSteps,
                      g.signal,
                      columns,
                      {
                        enforceReferences: true,
                        values: reshapeCtx.values,
                        outgoingBranchRows: reshapeCtx.outgoingBranchRows,
                        skipTargets: reshapeCtx.skipTargets,
                        backfills: rootVerifiedBackfills,
                      },
                    )
                : undefined,
              loadBranchReplay: async (childTarget) => {
                const { current, own, rep } =
                  await loadChildProjection(childTarget);
                const steps = onBranchColumns(
                  rep.steps,
                  own.dropped,
                  own.finals,
                );
                const childBackfills = own.rawAdds.length
                  ? await verifyBranchAddBackfills(
                      ctx,
                      own.source,
                      own.rawAdds,
                      rep.branchStates,
                      "preview",
                    )
                  : undefined;
                return {
                  branchTarget: current,
                  steps,
                  conflicts: rep.conflicts,
                  branchRows: rep.branchRows(),
                  adds: own.rawAdds,
                  columnNames: own.finals,
                  droppedColumns: own.dropped,
                  reshapeColumns: own.structureSteps.length
                    ? (c, scratch, columns, reshapeCtx) =>
                        reshapeOwnColumns(
                          c,
                          scratch,
                          own,
                          steps,
                          g.signal,
                          columns,
                          {
                            enforceReferences: true,
                            values: reshapeCtx.values,
                            outgoingBranchRows: reshapeCtx.outgoingBranchRows,
                            skipTargets: reshapeCtx.skipTargets,
                            backfills: childBackfills,
                          },
                        )
                    : undefined,
                };
              },
              loadOutgoingBranchRows: (childTarget) =>
                outgoingBranchState(ctx, childTarget, g.changes),
              stagedChildren,
              addedReferences: addedReferences.map((edge) => ({
                ...edge,
                child: async () => {
                  const catalog = await resolveCatalogRelationByOid(
                    ctx,
                    ctx.actor.workspaceId,
                    edge.oid,
                  );
                  if (!catalog || catalog.kind !== "r") throw changed();
                  return catalog.source;
                },
              })),
            },
          ),
        { signal: g.signal },
      );
      g.conflicts.push(...cascade.replayConflicts);
      const distinctTables = new Set(
        cascade.rows.map((row) =>
          row.kind === "original"
            ? `orig:${row.relationOid}`
            : `staged:${row.createdTable?.id}`,
        ),
      );
      const cascadeGroupId =
        distinctTables.size > 1
          ? cascadeGroupSeed
            ? deterministicUuid("revert-cascade", cascadeGroupSeed)
            : randomUUID()
          : undefined;
      const calculated: CalculatedEdit[] = [];
      for (const item of cascade.rows) {
        if (item.isRoot) {
          if (
            item.relationOid !== i.relationOid ||
            (staged &&
              Object.keys(item.before).some((col) =>
                mismatch(staged.before[col], item.before[col]),
              ))
          )
            throw changed();
          const rootBase = {
            rdbId: ctx.actor.workspaceId,
            branch: i.branch,
            schemaName: i.schema,
            tableName: i.table,
            ...(staged
              ? { createdTable: staged.plan.ref }
              : { relationOid: item.relationOid }),
            structureReadAt: item.structureReadAt,
            originalRowId: obs.originalRowId,
            insertChangeId: obs.insertChangeId,
            before: obs.before,
            ...(cascadeGroupId && { cascadeGroups: [cascadeGroupId] }),
          };
          if (item.op === "delete") {
            calculated.push({
              ...rootBase,
              op: "delete",
              rowKey: i.row_key,
            });
          } else {
            if (!item.after || !item.rowKey.newValues) throw changed();
            calculated.push({
              ...rootBase,
              op: "update",
              after: item.after,
              rowKey: { ...i.row_key, newValues: item.rowKey.newValues },
            });
          }
          continue;
        }
        if (item.kind === "original") {
          if (item.relationOid === undefined) throw changed();
          let entry = childCache.get(item.relationOid);
          if (!entry) {
            const catalog = await resolveCatalogRelationByOid(
              ctx,
              ctx.actor.workspaceId,
              item.relationOid,
            );
            if (!catalog || catalog.kind !== "r") throw changed();
            entry = await loadChildProjection({
              ...catalog.source,
              relationOid: item.relationOid,
            });
          }
          const { own, sets, rep } = entry;
          const childOldKey = {
            kind: item.rowKey.kind,
            columns: item.rowKey.columns,
            oldValues: item.rowKey.oldValues,
          };
          const sourceKey = branchRowKeyToSource(childOldKey, own.originals);
          const rawObs = await rep.observe(sourceKey, item.relationOid);
          const childBefore = sourceCellsToBranch(
            rawObs.before,
            own.dropped,
            own.finals,
          );
          const addedBranchCols = new Set(
            [...sets.added]
              .filter((n) => !own.dropped.has(n))
              .map((n) => own.finals.get(n) ?? n),
          );
          for (const [col, cell] of Object.entries(item.before)) {
            if (Object.hasOwn(childBefore, col)) {
              if (mismatch(childBefore[col], cell)) throw changed();
            } else if (addedBranchCols.has(col)) {
              childBefore[col] = cell;
            } else {
              throw changed();
            }
          }
          const childBase = {
            rdbId: ctx.actor.workspaceId,
            branch: i.branch,
            schemaName: item.schema,
            tableName: item.table,
            relationOid: item.relationOid,
            structureReadAt: item.structureReadAt,
            originalRowId: rawObs.originalRowId,
            insertChangeId: rawObs.insertChangeId,
            before: childBefore,
            ...(cascadeGroupId && { cascadeGroups: [cascadeGroupId] }),
          };
          if (item.op === "delete") {
            calculated.push({
              ...childBase,
              op: "delete",
              rowKey: childOldKey,
            });
          } else {
            if (!item.after || !item.rowKey.newValues) throw changed();
            calculated.push({
              ...childBase,
              op: "update",
              after: item.after,
              rowKey: { ...childOldKey, newValues: item.rowKey.newValues },
            });
          }
          continue;
        }
        // Staged child table row.
        if (!item.createdTable) throw changed();
        const stagedSelection: Selection = {
          rdb: i.rdb,
          schema: item.schema,
          table: item.table,
          branch: i.branch,
          local_changes: i.local_changes,
          createdTable: item.createdTable,
          row_key: {
            kind: item.rowKey.kind,
            columns: item.rowKey.columns,
            oldValues: item.rowKey.oldValues,
          },
        };
        const stagedChild = selectStagedRow(g, ctx, stagedSelection);
        if (
          !stagedChild ||
          Object.keys(item.before).some((col) =>
            mismatch(stagedChild.before[col], item.before[col]),
          )
        )
          throw changed();
        const stagedBase = {
          rdbId: ctx.actor.workspaceId,
          branch: i.branch,
          schemaName: item.schema,
          tableName: item.table,
          createdTable: item.createdTable,
          structureReadAt: item.structureReadAt,
          originalRowId: undefined,
          insertChangeId: stagedChild.insertChangeId,
          before: stagedChild.before,
          ...(cascadeGroupId && { cascadeGroups: [cascadeGroupId] }),
        };
        if (item.op === "delete") {
          calculated.push({
            ...stagedBase,
            op: "delete",
            rowKey: stagedSelection.row_key,
          });
        } else {
          if (!item.after || !item.rowKey.newValues) throw changed();
          calculated.push({
            ...stagedBase,
            op: "update",
            after: item.after,
            rowKey: {
              ...stagedSelection.row_key,
              newValues: item.rowKey.newValues,
            },
          });
        }
      }
      return calculated;
    }
    if (!staged && r.relationOid !== i.relationOid) throw changed();
    if (
      staged &&
      values &&
      (
        await unavailableProductReferences(
          ctx,
          productReferenceValues(
            staged.plan.referenceColumns,
            staged.insertChangeId,
            (column) =>
              Object.hasOwn(values, column) ? r.row[column] : undefined,
          ),
        )
      ).size
    )
      throw invalidProductReference();
    const base = {
      rdbId: ctx.actor.workspaceId,
      branch: i.branch,
      schemaName: i.schema,
      tableName: i.table,
      ...(staged
        ? { createdTable: staged.plan.ref }
        : { relationOid: r.relationOid }),
      structureReadAt: r.structureReadAt,
      originalRowId: obs.originalRowId,
      insertChangeId: obs.insertChangeId,
      before: obs.before,
    };
    if (!values) return [{ ...base, op: "delete" as const, rowKey: i.row_key }];
    const v = (name: string) => {
      const cell = obs.before[name],
        text = r.row[name];
      if (!cell || text === undefined) throw changed();
      return { type: cell.type, text };
    };
    const newValues = i.row_key.columns.map((c) => v(c.name));
    return [
      {
        ...base,
        op: "update" as const,
        after: Object.fromEntries(touched.map((n) => [n, v(n)])),
        rowKey: { ...i.row_key, newValues },
      },
    ];
  }
  async function observeStaged(
    g: Gate,
    ctx: CommandContext,
    i: Selection,
    staged: NonNullable<ReturnType<typeof selectStagedRow>>,
  ) {
    const row = await previewStaged(g, ctx, i, staged, "observe");
    return {
      originalRowId: undefined,
      insertChangeId: staged.insertChangeId,
      before: Object.fromEntries(
        row.columns.map(({ name, type }) => [
          name,
          { type, text: row.row[name] ?? null },
        ]),
      ),
    };
  }
  registry.register(beginRowEdit, (i, ctx) =>
    externalRdb(ctx, i)
      ? beginExternalRowEdit(ctx, i, current(), overlay)
      : gated(ctx, i, async (g) => {
          const staged = selectStagedRow(g, ctx, i);
          if (staged) {
            if (i.editStamp) throw changed();
            const obs = await observeStaged(g, ctx, i, staged);
            return {
              ...obs,
              ...(g.conflicts.length && { conflicts: g.conflicts }),
            };
          }
          if (i.relationOid === undefined) throw changed();
          const projected = await resolveOwn(g, ctx, i);
          const own = projected?.own;
          const sets = own ? branchReplaySets(own) : undefined;
          const replay = own
            ? await branchRowReplay(
                ctx,
                { ...own.source, relationOid: i.relationOid },
                own.rows,
                undefined,
                sets?.added,
                sets?.dropped,
                sets?.defaulted,
              )
            : await branchRowReplay(ctx, target(i), g.changes);
          const key = own
            ? branchRowKeyToSource(i.row_key, own.originals)
            : i.row_key;
          let identity: string | undefined;
          const raw = await replay.observe(
            key,
            i.relationOid,
            undefined,
            i.editStamp
              ? (value) => {
                  identity = value;
                }
              : undefined,
          );
          if (own?.retyped && !raw.insertChangeId) throw existingRowsPending();
          const obs = own
            ? {
                ...raw,
                before: sourceCellsToBranch(
                  raw.before,
                  own.dropped,
                  own.finals,
                ),
              }
            : raw;
          const observed =
            own?.adds.length ||
            replay.steps.length ||
            replay.conflicts.length ||
            own?.reshaped ||
            own?.moved
              ? await preview(
                  g,
                  ctx,
                  i,
                  {},
                  {
                    op: "observe",
                    key: i.row_key,
                    lifetime: obs.originalRowId
                      ? "original:" + obs.originalRowId
                      : "insert:" + obs.insertChangeId,
                  },
                  replay,
                  undefined,
                  own,
                )
              : undefined;
          const before = { ...obs.before };
          if (observed && own?.adds.length) {
            if (observed.relationOid !== i.relationOid) throw changed();
            for (const col of observed.columns) {
              const cell = {
                type: col.type,
                text: observed.row[col.name] ?? null,
              };
              if (Object.hasOwn(before, col.name)) {
                if (mismatch(before[col.name], cell)) throw changed();
              } else before[col.name] = cell;
            }
          }
          if (i.editStamp) {
            const values = Object.fromEntries(
              Object.entries(before).map(([name, cell]) => [name, cell.text]),
            );
            if (
              !identity ||
              rowEditSource(
                ctx,
                i,
                i.relationOid,
                g.changes,
              )({ rowKey: i.row_key, values }, identity) !== i.editStamp
            )
              throw changed();
          }
          return {
            ...obs,
            before,
            ...(g.conflicts.length && { conflicts: g.conflicts }),
          };
        }),
  );
  registry.register(updateRow, (i, ctx) =>
    externalRdb(ctx, i)
      ? updateExternalRow(ctx, i, current(), overlay)
      : gated(ctx, i, async (g) => {
          const result = updateRow.output.parse({
            changes: await edit(g, ctx, i, i.values),
            ...(g.conflicts.length && { conflicts: g.conflicts }),
          });
          checkRowLimit(g.changes, result.changes);
          return result;
        }),
  );
  registry.register(deleteRow, (i, ctx) =>
    externalRdb(ctx, i)
      ? deleteExternalRow(ctx, i, current(), overlay)
      : gated(ctx, i, async (g) => {
          const result = deleteRow.output.parse({
            changes: await edit(g, ctx, i),
            ...(g.conflicts.length && { conflicts: g.conflicts }),
          });
          checkRowLimit(g.changes, result.changes);
          return result;
        }),
  );
  const calculateRevert = async (
    i: z.output<typeof revertHistoryWithTableDrops.input>,
    ctx: CommandContext,
  ) => {
    const [entry] = await ctx.db
      .select()
      .from(dataPullHistory)
      .where(eq(dataPullHistory.id, i.id));
    if (entry && entry.rdbId !== ctx.actor.workspaceId) {
      const runtime = current();
      const { rdb, changes: branchChangesList } = await metricBranchChanges(
        {
          rdb: entry.rdbId,
          branch: i.branch,
          local_changes: i.local_changes,
        },
        ctx,
        runtime,
        "write",
      );
      if (entry.pullId !== null) await requireThread(ctx, entry.pullId);
      const history = z.array(dataChange).parse(entry.changes).reverse();
      const blocked = externalTableRevertBlock(history);
      if (blocked) throw new CommandError("conflict", blocked, 409);
      const rows = history.filter(isRowChange);
      const reversedRows = rows.length
        ? await revertExternalRows(ctx, { ...i, rdb }, rows, runtime, overlay)
        : { changes: [], conflicts: [] };
      const runRevert = async (signal: AbortSignal) => {
        const revertMetric = await createMetricViewReverter(
          ctx,
          rdb,
          i.branch,
          branchChangesList,
          runtime,
          overlay,
          signal,
        );
        const changes: z.infer<
          typeof revertHistoryWithTableDrops.output
        >["changes"] = [...reversedRows.changes];
        const conflicts: string[] = [...reversedRows.conflicts];
        const forward = [...history].reverse();
        for (const c of history) {
          const deletedTable = i.includeTableDrops
            ? appliedTableDrop(c)
            : undefined;
          if (c.op === "metric_view") {
            const reversed = await revertMetric(c);
            if (reversed) changes.push(reversed);
            else conflicts.push(c.id);
          } else if (
            deletedTable &&
            (!deletedTable.before.definition.indexes || i.includeTableIndexes)
          ) {
            // 08 DH-03: a deleted table returns with its kept rows.
            try {
              changes.push(
                await calculateExternalTableRestore(
                  ctx,
                  { rdb, branch: i.branch, local_changes: i.local_changes },
                  deletedTable,
                  entry.id,
                  schemaAtRenameEnd(
                    forward,
                    deletedTable.rdbId,
                    deletedTable.schemaName,
                  ),
                ),
              );
            } catch (e) {
              if (revertConflict(e)) conflicts.push(c.id);
              else throw e;
            }
          } else if (
            (i.includeColumnDrops && isColumnDrop(c)) ||
            (i.includeRetainedTypeChanges && isColumnNarrow(c))
          ) {
            // 08 DH-03: a deleted or narrowed column returns with the values
            // it kept.
            try {
              const restore = await calculateExternalColumnRestore(
                ctx,
                { rdb, branch: i.branch, local_changes: i.local_changes },
                c,
                entry.id,
              );
              changes.push(restore);
              if (restore.before.skipped.length) conflicts.push(c.id);
            } catch (e) {
              if (revertConflict(e)) conflicts.push(c.id);
              else throw e;
            }
          } else if (!isRowChange(c)) {
            conflicts.push(c.id);
          }
        }
        return { changes, conflicts };
      };
      return runtime
        ? runtime.run(randomUUID(), runRevert)
        : runRevert(new AbortController().signal);
    }
    return gated(ctx, { ...i, rdb: ctx.actor.workspaceId }, async (g) => {
      const h = entry;
      if (!h)
        throw new CommandError("not_found", "History entry not found.", 404);
      if (h.pullId !== null) await requireThread(ctx, h.pullId);
      const rawHistory = z.array(dataChange).parse(h.changes);
      const history = [...rawHistory].reverse();
      if (
        history.some(
          (c) => c.op === "structure" && c.keptValues?.kind === "not_kept",
        )
      )
        throw new CommandError(
          "conflict",
          "This change can't be reverted because the deleted data wasn't kept.",
          409,
        );
      let witnesses = h.insertWitnesses;
      if (h.applyRequestId) {
        const [receipt] = await ctx.db
          .select({
            accepted: sql<unknown>`${dataApplyRequests.result}->'accepted'`,
          })
          .from(dataApplyRequests)
          .where(
            and(
              eq(dataApplyRequests.requestId, h.applyRequestId),
              eq(dataApplyRequests.rdbId, h.rdbId),
              eq(dataApplyRequests.memberId, h.memberId),
              sql`${dataApplyRequests.result}->>'state'='applied' and ${dataApplyRequests.result}->'history'->>'id'=${h.id}`,
            ),
          );
        witnesses = receipt?.accepted;
      }
      const deletes = await reverseHistoryInserts(
        ctx,
        g,
        i.branch,
        history,
        acceptedApplyChanges.parse(witnesses ?? []),
      );
      const revertMetric = history.some((c) => c.op === "metric_view")
        ? await createMetricViewReverter(
            ctx,
            h.rdbId,
            i.branch,
            g.changes,
            g.runtime,
            g.overlay,
            g.signal,
          )
        : undefined;

      // P-284 2b: Order revert steps so FK dependencies resolve cleanly:
      //  1. Structure restores (dropped tables/columns) first.
      //  2. History INSERT reverts (= DELETEs) in child-before-parent order
      //     (already verified against the live DB by reverseHistoryInserts),
      //     so newly-inserted child rows are removed before parent UPDATEs.
      //  3. History DELETE (= INSERT) and UPDATE reverts ordered parent-before-child
      //     across FK edges, preserving reversed history order within each table.
      const nonRowEntries: HistoryChange[] = [];
      const insertById = new Map<string, HistoryChange>();
      const insertOrder: HistoryChange[] = [];
      const rowMutEntries: HistoryChange[] = [];
      for (const c of history) {
        if (c.op === "insert") {
          insertById.set(c.id, c);
          insertOrder.push(c);
        } else if (c.op === "update" || c.op === "delete") {
          rowMutEntries.push(c);
        } else {
          nonRowEntries.push(c);
        }
      }
      const orderedInserts: HistoryChange[] = [];
      const seenInserts = new Set<string>();
      for (const id of deletes.keys()) {
        const entry = insertById.get(id);
        if (entry) {
          orderedInserts.push(entry);
          seenInserts.add(id);
        }
      }
      for (const entry of insertOrder) {
        if (!seenInserts.has(entry.id)) orderedInserts.push(entry);
      }

      const rowMutOids = [
        ...new Set(
          rowMutEntries.flatMap((c) =>
            (c.op === "update" || c.op === "delete") &&
            c.relationOid !== undefined
              ? [c.relationOid]
              : [],
          ),
        ),
      ];
      let orderedRowMuts = rowMutEntries;
      if (rowMutOids.length > 1) {
        const oidList = sql.join(
          rowMutOids.map((oid) => sql`${oid}::oid`),
          sql`, `,
        );
        const fkEdges = await ctx.db.execute<{
          child: number;
          parent: number;
        }>(sql`
          select distinct conrelid::int8::float8 as child, confrelid::int8::float8 as parent
          from pg_catalog.pg_constraint
          where contype='f' and conrelid<>confrelid
            and conrelid in (${oidList}) and confrelid in (${oidList})`);
        if (fkEdges.length) {
          const parentsOf = new Map<number, Set<number>>();
          for (const e of fkEdges) {
            const set = parentsOf.get(e.child) ?? new Set<number>();
            set.add(e.parent);
            parentsOf.set(e.child, set);
          }
          const sortedMuts: HistoryChange[] = [];
          const visited = new Set<number>();
          const visitOid = (oid: number) => {
            if (visited.has(oid)) return;
            visited.add(oid);
            for (const p of parentsOf.get(oid) ?? []) visitOid(p);
            for (const c of rowMutEntries) {
              if (
                (c.op === "update" || c.op === "delete") &&
                c.relationOid === oid
              )
                sortedMuts.push(c);
            }
          };
          for (const c of rowMutEntries) {
            if (
              (c.op === "update" || c.op === "delete") &&
              c.relationOid !== undefined
            ) {
              visitOid(c.relationOid);
            } else {
              sortedMuts.push(c);
            }
          }
          if (sortedMuts.length === rowMutEntries.length) {
            orderedRowMuts = sortedMuts;
          }
        }
      }
      const orderedHistory = [
        ...nonRowEntries,
        ...orderedInserts,
        ...orderedRowMuts,
      ];

      const workingChanges = [...g.changes];
      const workingGate: Gate = { ...g, changes: workingChanges };
      let synthSeq = Math.max(0, ...workingChanges.map((c) => c.seq));
      const synthTargets = new Map<string, string>();
      const synthNow = new Date().toISOString();
      const synthUuidV7 = () => {
        const bytes = randomBytes(16);
        const ms = BigInt(Date.now());
        bytes[0] = Number((ms >> 40n) & 0xffn);
        bytes[1] = Number((ms >> 32n) & 0xffn);
        bytes[2] = Number((ms >> 24n) & 0xffn);
        bytes[3] = Number((ms >> 16n) & 0xffn);
        bytes[4] = Number((ms >> 8n) & 0xffn);
        bytes[5] = Number(ms & 0xffn);
        bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
        bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
        const hex = bytes.toString("hex");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      };
      const pushSynthetic = (calc: z.infer<typeof calculatedChange>) => {
        const key = `${calc.schemaName}.${calc.tableName}.${calc.relationOid ?? 0}`;
        let targetId = synthTargets.get(key);
        if (!targetId) {
          targetId = synthUuidV7();
          synthTargets.set(key, targetId);
        }
        const pkCols =
          calc.op === "insert"
            ? calc.primaryKey
            : calc.rowKey.kind === "primary"
              ? calc.rowKey.columns.map((col) => col.name)
              : [];
        const pkVals = calc.op === "insert" ? calc.after : calc.before;
        const primaryKey = pkCols.length
          ? Object.fromEntries(pkCols.map((n) => [n, pkVals[n]]))
          : undefined;
        workingChanges.push(
          dataChange.parse({
            id: randomUUID(),
            version: 1,
            seq: ++synthSeq,
            rdbId: calc.rdbId,
            targetKind: "table",
            targetId,
            recordedBy: ctx.actor.memberId,
            recordedAgent: null,
            recordedAt: synthNow,
            structureReadAt: calc.structureReadAt,
            relationOid: calc.relationOid,
            schemaName: calc.schemaName,
            tableName: calc.tableName,
            ...(calc.rowKey && { rowKey: calc.rowKey }),
            ...(primaryKey && { primaryKey }),
            ...(calc.cascadeGroups && { cascadeGroups: calc.cascadeGroups }),
            ...(calc.op === "insert"
              ? { op: "insert", after: calc.after }
              : calc.op === "update"
                ? {
                    op: "update",
                    originalRowId: calc.originalRowId,
                    insertChangeId: calc.insertChangeId,
                    before: calc.before,
                    after: calc.after,
                  }
                : {
                    op: "delete",
                    originalRowId: calc.originalRowId,
                    insertChangeId: calc.insertChangeId,
                    before: calc.before,
                  }),
          }),
        );
      };

      // Map original cascadeGroups to deterministic revert group IDs per History
      // entry so cause + child targets stay bundled AND preview/confirm compare equal.
      const revertGroupIds = new Map<string, string>();
      const mappedCascadeGroups = (c: HistoryChange) => {
        if (
          (c.op !== "insert" && c.op !== "update" && c.op !== "delete") ||
          !c.cascadeGroups?.length
        )
          return undefined;
        return c.cascadeGroups.map((gid) => {
          let mapped = revertGroupIds.get(gid);
          if (!mapped) {
            mapped = deterministicUuid(`revert:${h.id}`, gid);
            revertGroupIds.set(gid, mapped);
          }
          return mapped;
        });
      };

      const historyUpdatesByRow = new Map<
        string,
        Extract<HistoryChange, { op: "update" }>
      >();
      for (const c of orderedHistory) {
        if (c.op === "update" && c.relationOid && c.originalRowId) {
          historyUpdatesByRow.set(`${c.relationOid}:${c.originalRowId}`, c);
        }
      }
      const handledByCascade = new Set<string>();

      const changes: z.infer<
          typeof revertHistoryWithTableDrops.output
        >["changes"] = [],
        conflicts: string[] = [];
      const forwardHistory = [...rawHistory].sort((a, b) => a.seq - b.seq);
      const resolveHistorySchema = (schemaName: string) => {
        let current = schemaName;
        let oid: number | undefined;
        for (const step of forwardHistory) {
          if (step.rdbId !== h.rdbId) continue;
          const ren = parsedSchemaRename(step);
          if (ren && ren.schemaName === current) {
            current = ren.after.name;
            oid = ren.after.oid;
          }
        }
        return { schema: current, oid };
      };
      for (const c of orderedHistory) {
        if (handledByCascade.has(c.id)) continue;
        if (c.op === "metric_view" && revertMetric) {
          const reversed = await revertMetric(c);
          if (reversed) changes.push(reversed);
          else conflicts.push(c.id);
          continue;
        }
        // 08 DH-03: a view goes back to its recorded previous definition. A
        // view changed since then conflicts when the reverse change is applied.
        const viewChange = i.includeViews ? parsedViewChange(c) : undefined;
        if (viewChange) {
          const reversed = reversedViewChange(viewChange);
          changes.push({
            op: "structure",
            targetKind: "table",
            rdbId: reversed.rdbId,
            branch: i.branch,
            schemaName: reversed.schemaName,
            tableName: reversed.tableName,
            name: reversed.name,
            structureReadAt: new Date().toISOString(),
            before: reversed.before,
            after: reversed.after,
          });
          continue;
        }
        const deletedTable = i.includeTableDrops
          ? appliedTableDrop(c)
          : undefined;
        if (
          deletedTable &&
          (!deletedTable.before.definition.indexes || i.includeTableIndexes)
        ) {
          try {
            const target = resolveHistorySchema(deletedTable.schemaName);
            changes.push(
              await calculateTableRestore(
                ctx,
                g.runtime,
                g.signal,
                i.branch,
                deletedTable,
                h.id,
                target.schema,
                target.oid,
              ),
            );
          } catch (e) {
            if (revertConflict(e)) conflicts.push(c.id);
            else throw e;
          }
          continue;
        }
        if (
          (i.includeColumnDrops && isColumnDrop(c)) ||
          (i.includeRetainedTypeChanges && isAppliedNarrow(c))
        ) {
          try {
            const targetSchema = schemaAtRenameEnd(
              orderedHistory,
              h.rdbId,
              c.schemaName,
            );
            const restore = await calculateRestore(
              ctx,
              g.runtime,
              g.signal,
              i.branch,
              c,
              h.id,
              targetSchema,
            );
            changes.push(restore);
            if (restore.before.skipped.length) conflicts.push(c.id);
          } catch (e) {
            if (revertConflict(e)) conflicts.push(c.id);
            else throw e;
          }
          continue;
        }
        if (c.op === "insert") {
          const deletion = deletes.get(c.id);
          if (deletion) {
            const groups = mappedCascadeGroups(c);
            const entry = groups
              ? { ...deletion, cascadeGroups: groups }
              : deletion;
            changes.push(entry);
            pushSynthetic(entry);
          } else conflicts.push(c.id);
          continue;
        }
        if (
          (c.op !== "update" && c.op !== "delete") ||
          !c.originalRowId ||
          !c.relationOid ||
          !c.rowKey
        ) {
          conflicts.push(c.id);
          continue;
        }
        const t = {
          schema: c.schemaName,
          table: c.tableName,
          relationOid: c.relationOid,
        };
        const old = cells.parse(c.before);
        const groups = mappedCascadeGroups(c);
        try {
          if (c.op === "update" && "newValues" in c.rowKey) {
            const values: Values = {},
              after = cells.parse(c.after);
            for (const name of Object.keys(after)) {
              const previous = old[name];
              if (!previous) throw changed();
              values[name] = previous.text;
            }
            const produced = await edit(
              workingGate,
              ctx,
              {
                ...i,
                ...t,
                rdb: h.rdbId,
                originalRowId: c.originalRowId,
                row_key: {
                  kind: c.rowKey.kind,
                  columns: c.rowKey.columns,
                  oldValues: c.rowKey.newValues,
                },
                before: { ...old, ...after },
              },
              values,
              `${h.id}:${c.id}`,
            );
            if (produced.length === 1 && produced[0]) {
              const single = produced[0];
              const entry =
                groups && !single.cascadeGroups
                  ? { ...single, cascadeGroups: groups }
                  : single;
              changes.push(entry);
              pushSynthetic(entry);
            } else {
              // Reverting this parent UPDATE cascaded onto child rows.
              // Every cascaded child row MUST belong to this History entry
              // with an unchanged post-image (never mutate post-merge rows).
              const extraReverts: {
                casc: z.infer<typeof calculatedUpdate>;
                hist: Extract<HistoryChange, { op: "update" }>;
                remainingValues: Values;
              }[] = [];
              const matchedHistoryIds: string[] = [];
              for (const item of produced) {
                const isSelf =
                  item.relationOid === c.relationOid &&
                  item.originalRowId === c.originalRowId;
                if (isSelf) continue;
                if (
                  item.op !== "update" ||
                  item.relationOid === undefined ||
                  !item.originalRowId
                )
                  throw changed();
                const histChild = historyUpdatesByRow.get(
                  `${item.relationOid}:${item.originalRowId}`,
                );
                if (!histChild || handledByCascade.has(histChild.id))
                  throw changed();
                const childOld = cells.parse(histChild.before);
                const childAfter = cells.parse(histChild.after);
                const childPost = { ...childOld, ...childAfter };
                // Post-merge check: every column changed by histChild must still
                // hold its recorded post-image, and cascaded revert must match childOld.
                for (const colName of Object.keys(childAfter)) {
                  if (mismatch(item.before[colName], childPost[colName]))
                    throw changed();
                }
                for (const [colName, cell] of Object.entries(item.after)) {
                  if (
                    !Object.hasOwn(childAfter, colName) ||
                    mismatch(cell, childOld[colName])
                  )
                    throw changed();
                }
                matchedHistoryIds.push(histChild.id);
                const remainingValues: Values = {};
                for (const colName of Object.keys(childAfter)) {
                  if (!Object.hasOwn(item.after, colName)) {
                    const prev = childOld[colName];
                    if (!prev) throw changed();
                    remainingValues[colName] = prev.text;
                  }
                }
                if (Object.keys(remainingValues).length) {
                  extraReverts.push({
                    casc: item,
                    hist: histChild,
                    remainingValues,
                  });
                }
              }

              // Combine any extra non-cascaded reverted columns into the cascaded child edit.
              const combinedByRow = new Map<
                string,
                z.infer<typeof calculatedUpdate>
              >();
              for (const item of produced) {
                const entry = groups
                  ? {
                      ...item,
                      cascadeGroups: [
                        ...new Set([...(item.cascadeGroups ?? []), ...groups]),
                      ],
                    }
                  : item;
                pushSynthetic(entry);
                if (
                  entry.op === "update" &&
                  entry.relationOid !== undefined &&
                  entry.originalRowId
                ) {
                  combinedByRow.set(
                    `${entry.relationOid}:${entry.originalRowId}`,
                    entry,
                  );
                }
              }

              for (const { casc, hist, remainingValues } of extraReverts) {
                const postCascadeBefore = { ...casc.before, ...casc.after };
                const extraProduced = await edit(
                  workingGate,
                  ctx,
                  {
                    ...i,
                    rdb: h.rdbId,
                    schema: hist.schemaName,
                    table: hist.tableName,
                    relationOid: hist.relationOid,
                    originalRowId: hist.originalRowId,
                    row_key: {
                      kind: casc.rowKey.kind,
                      columns: casc.rowKey.columns,
                      oldValues: casc.rowKey.newValues,
                    },
                    before: postCascadeBefore,
                  },
                  remainingValues,
                );
                if (
                  extraProduced.length !== 1 ||
                  extraProduced[0]?.op !== "update"
                )
                  throw changed();
                const extra = extraProduced[0];
                pushSynthetic(extra);
                const rowKeyId = `${casc.relationOid}:${casc.originalRowId}`;
                const base = combinedByRow.get(rowKeyId);
                if (!base) throw changed();
                combinedByRow.set(rowKeyId, {
                  ...base,
                  after: { ...base.after, ...extra.after },
                  rowKey: {
                    ...base.rowKey,
                    newValues: extra.rowKey.newValues,
                  },
                });
              }

              for (const id of matchedHistoryIds) handledByCascade.add(id);
              for (const item of produced) {
                const rowKeyId = `${item.relationOid}:${item.originalRowId}`;
                const merged = combinedByRow.get(rowKeyId);
                if (merged) changes.push(merged);
                else changes.push(item);
              }
            }
          } else if (c.op === "delete") {
            const r = await preview(
              workingGate,
              ctx,
              t,
              Object.fromEntries(
                Object.entries(old).map(([k, v]) => [k, v.text]),
              ),
              { op: "restore", key: c.rowKey },
            );
            if (
              r.relationOid !== t.relationOid ||
              r.columns.length !== Object.keys(old).length ||
              r.columns.some((col) =>
                mismatch(old[col.name], {
                  type: col.type,
                  text: r.row[col.name] ?? null,
                }),
              ) ||
              !r.rowKey
            )
              throw changed();
            const restored: z.infer<typeof calculatedChange> = {
              op: "insert",
              rdbId: h.rdbId,
              branch: i.branch,
              schemaName: t.schema,
              tableName: t.table,
              relationOid: t.relationOid,
              structureReadAt: r.structureReadAt,
              after: old,
              primaryKey: r.primaryKey,
              rowKey: r.rowKey,
              ...(groups && { cascadeGroups: groups }),
            };
            changes.push(restored);
            pushSynthetic(restored);
          }
        } catch (e) {
          if (revertConflict(e)) conflicts.push(c.id);
          else throw e;
        }
      }
      checkRowLimit(
        g.changes,
        changes.filter((c) => c.op !== "structure" && c.op !== "metric_view"),
      );
      return {
        changes,
        conflicts: [...new Set([...conflicts, ...workingGate.conflicts])],
      };
    });
  };
  registry.register(
    revertHistoryWithTableDrops,
    recordingProofs(calculateRevert),
  );
}
