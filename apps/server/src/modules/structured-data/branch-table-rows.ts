import { createHash, randomUUID } from "node:crypto";
import { fixedQuery } from "@work-system/db/fixed-row-source";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import {
  quote,
  type ReplayRow,
  type ReplaySnapshot,
  relation,
  UnsupportedRowPreview,
  withCreatedRowReplay,
  withRowReplay,
} from "@work-system/db/row-preview";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import type {
  BranchRowsInput,
  OriginalRowsInput,
} from "@work-system/protocol/rdb-structure";
import { sql } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { branchChanges } from "./branch-changes.ts";
import { branchRowReplay } from "./branch-row-replay.ts";
import {
  type Address,
  branchReplaySets,
  onBranchColumns,
  ownTable,
  prepareBranchReplay,
  resolveBranchTarget,
} from "./branch-table-projection.ts";
import { verifyBranchAddBackfills } from "./column-backfill.ts";
import { stagedTableRows } from "./created-table-rows.ts";
import { outgoingBranchState } from "./incoming-branch-rows.ts";
import type { QueryRuntime } from "./query.ts";
import { rowEditSource } from "./row-edit-source.ts";
import type { RowOverlay } from "./row-edits.ts";
import {
  attachProductReferenceColumns,
  attachRowReferences,
} from "./row-references.ts";
import { columnError } from "./table-column-add.ts";
import { attachCommentCounts } from "./table-comments.ts";
import { type EntityRowMatch, page, readTableRows } from "./table-rows.ts";

type Cells = Record<string, string | null>;
type Mark = {
  lifetime: string;
  added: boolean;
  deleted: boolean;
  tid: string;
  before: Map<string, string | null>;
};
const digest = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("base64url");

// Track successful steps only. Physical tuple IDs are local to this disposable table.
// A fresh insert at a vacated key has its own lifetime, even with identical values.
export function displayChanges() {
  const marks = new Map<string, Mark>();
  function applied(step: ReplayRow, tid: string) {
    const mark = marks.get(step.lifetime) ?? {
      lifetime: step.lifetime,
      added: step.op === "insert",
      deleted: false,
      tid,
      before: new Map<string, string | null>(),
    };
    if (!mark.added)
      for (const [name, cell] of Object.entries(step.match)) {
        if (!mark.before.has(name)) mark.before.set(name, cell.text);
      }
    mark.tid = tid;
    mark.deleted = step.op === "delete";
    if (mark.added && mark.deleted) marks.delete(step.lifetime);
    else marks.set(step.lifetime, mark);
  }
  return { marks, applied };
}

export async function readBranchTableRows(
  input: Omit<BranchRowsInput, "includeEditSource"> & {
    includeEditSource?: true;
    entityMatch?: EntityRowMatch;
  },
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  const original: OriginalRowsInput & { entityMatch?: EntityRowMatch } = {
    ...input,
    branch: "original",
    local_changes: [],
  };
  const changes = await branchChanges(input, ctx, runtime, "read");
  const scope = digest([
    ctx.actor.workspaceId,
    ctx.actor.memberId,
    input.branch,
    input.schema,
    input.table,
    input.sort,
    input.filters,
    ...(input.entityMatch ? [input.entityLink, input.entityMatch] : []),
    ctx.pluginSqlView?.frames,
    changes,
  ]);
  const { workspaceId } = ctx.actor;
  const staged = stagedTableRows(input, changes, ctx);
  if (staged && ctx.pluginSqlView)
    throw new CommandError("not_found", "Table not found.", 404);
  async function confirmAccess() {
    const current = await branchChanges(input, ctx, runtime, "read");
    if (digest(current) !== digest(changes))
      throw new CommandError(
        "conflict",
        "The Issue changes have changed.",
        409,
      );
  }
  if (!staged && !changes.length) {
    const result = await readTableRows(original, ctx, runtime, {
      scope,
      hasRowChanges: false,
      editInput: input,
      effective: changes,
    });
    await confirmAccess();
    return { ...result, conflicts: [] };
  }
  const target = staged
    ? undefined
    : await resolveBranchTarget(ctx, changes, workspaceId, {
        schema: input.schema,
        table: input.table,
      });
  const own =
    staged || !target
      ? undefined
      : ownTable(
          changes,
          workspaceId,
          { schema: input.schema, table: input.table },
          target,
        );
  const adds = own?.adds ?? [];
  const alterations = own?.alterations ?? [];
  const rows = own?.rows ?? [];
  const source = own?.source ?? { schema: input.schema, table: input.table };
  const renamesOrDrops = !!own && (own.moved || own.reshaped);
  // Row edits are calculated against the original column types.
  const retyped = !!own?.retyped;
  if (
    !staged &&
    !rows.length &&
    !adds.length &&
    !alterations.length &&
    !renamesOrDrops &&
    !own?.structureSteps.length
  ) {
    const result = await readTableRows(original, ctx, runtime, {
      scope,
      hasRowChanges: changes.some(isRowChange),
      editInput: input,
      effective: changes,
    });
    await confirmAccess();
    return { ...result, conflicts: [] };
  }
  if (!staged && target?.kind !== "r")
    throw new CommandError("not_found", "Table not found.", 404);
  if (!runtime || !overlay)
    throw new CommandError(
      "rdb_unavailable",
      "The isolated row reader is unavailable.",
      503,
    );
  const viewer = {
    db: ctx.db,
    actor: ctx.actor,
    sessionId: currentRequest().sessionId,
  };
  const { marks, applied } = displayChanges();
  try {
    if (staged) {
      const scratchTarget = {
        schema: staged.physicalSchema,
        table: input.table,
      };
      const stagedEditBlocked =
        staged.schemaRenamed && !ctx.pluginSqlView
          ? ("schema_rename_pending" as const)
          : undefined;
      const result = await runtime.run(randomUUID(), (signal) =>
        runtime.pool.withProductViewer(
          viewer,
          "member",
          (conn) =>
            withCreatedRowReplay(
              conn,
              overlay,
              scratchTarget,
              {},
              staged.steps,
              staged.setup,
              async (snapshot) => ({
                ...(await readDisplayPage(
                  snapshot,
                  original,
                  marks,
                  digest([staged.ref, scope]),
                  signal,
                  undefined,
                  scratchTarget,
                )),
                createdTable: staged.ref,
                ...(stagedEditBlocked && {
                  branch_row_editing: stagedEditBlocked,
                }),
                conflicts: snapshot.replayConflicts,
              }),
              applied,
            ),
          { signal },
        ),
      );
      await confirmAccess();
      return attachProductReferenceColumns(
        ctx,
        staged.referenceColumns,
        result,
        viewer.sessionId,
      );
    }
    if (!target || !own)
      throw new CommandError("not_found", "Table not found.", 404);
    const editRequested = input.includeEditSource && !ctx.pluginSqlView;
    const branchRowEditing = !editRequested
      ? undefined
      : own.schemaRenamed
        ? ("schema_rename_pending" as const)
        : retyped
          ? ("existing_rows_pending" as const)
          : undefined;
    const stamp =
      editRequested && !branchRowEditing
        ? rowEditSource(ctx, input, target.oid, changes)
        : undefined;
    const includeRelationOid = editRequested && !own.schemaRenamed;
    const sets = branchReplaySets(own);
    const result = await runtime.run(randomUUID(), async (signal) => {
      const checked = await branchRowReplay(
        ctx,
        { ...source, relationOid: target.oid },
        rows,
        undefined,
        sets.added,
        sets.dropped,
        sets.defaulted,
      );
      const { conflicts } = checked;
      const verifiedBackfills = await verifyBranchAddBackfills(
        ctx,
        own.source,
        own.adds,
        checked.branchStates,
        "preview",
      ).catch((error: unknown) => {
        throw columnError(error);
      });
      const steps = onBranchColumns(checked.steps, own.dropped, own.finals);
      const moveMarks = (moves: ReadonlyMap<string, string>) => {
        for (const mark of marks.values()) {
          const next = moves.get(mark.tid);
          if (next) mark.tid = next;
        }
      };
      const outgoingBranchRows = await outgoingBranchState(
        ctx,
        { ...source, relationOid: target.oid },
        changes,
        { runtime, overlay },
      );
      return runtime.pool.withProductViewer(
        viewer,
        ctx.pluginSqlView ?? "member",
        (conn) =>
          withRowReplay(
            conn,
            overlay,
            source,
            {},
            steps,
            async (snapshot) => {
              if (Number(snapshot.oid) !== target.oid)
                throw new CommandError(
                  "conflict",
                  "The table has changed.",
                  409,
                );
              const display = await readDisplayPage(
                snapshot,
                original,
                marks,
                digest([target.oid, scope]),
                signal,
                stamp,
                source,
              );
              const skipped = new Set([
                ...conflicts,
                ...snapshot.replayConflicts,
              ]);
              return {
                ...display,
                ...(includeRelationOid && { relationOid: target.oid }),
                ...(branchRowEditing && {
                  branch_row_editing: branchRowEditing,
                }),
                conflicts: [
                  ...new Set(
                    rows.filter((c) => skipped.has(c.id)).map((c) => c.id),
                  ),
                ],
              };
            },
            applied,
            prepareBranchReplay(conn, own, steps, signal, {
              captureTupleVersions: !!stamp,
              backfills: verifiedBackfills,
              onTupleMove: moveMarks,
              rowChanges: rows,
              outgoingBranchRows,
            }),
          ),
        { signal },
      );
    });
    await confirmAccess();
    // 08 DC-08: row anchors always address the original primary key columns.
    if (own?.finals.size) {
      const originalByBranch = new Map(
        [...own.finals].map(([from, to]) => [to, from]),
      );
      for (const row of result.rows) {
        if (!row.row_anchor) continue;
        row.row_anchor = {
          ...row.row_anchor,
          columns: row.row_anchor.columns.map((column) => ({
            ...column,
            name: originalByBranch.get(column.name) ?? column.name,
          })),
        };
      }
    }
    const counted = await attachCommentCounts(
      ctx,
      { ...input, ...source },
      result,
    );
    return attachRowReferences(ctx, target.oid, counted, viewer.sessionId, {
      finals: own?.finals,
      dropped: own?.dropped,
    });
  } catch (e) {
    if (e instanceof UnsupportedRowPreview || e instanceof SqlPolicyError)
      throw new CommandError("invalid_input", e.message);
    if (e instanceof OrdinaryDdlGuardError)
      throw new CommandError(
        e.reason === "busy" ? "conflict" : "rdb_unavailable",
        e.message,
        e.reason === "busy" ? 409 : 503,
      );
    if (e instanceof Error && "code" in e && typeof e.code === "string") {
      if (/^22/.test(e.code) || e.code === "42883")
        throw new CommandError(
          "invalid_input",
          "The comparison or sort is not valid for this column type.",
        );
      if (e.code === "sql_setup_required")
        throw new CommandError("sql_setup_required", e.message, 503);
    }
    throw e;
  }
}

export async function readDisplayPage(
  { scratch, columns }: ReplaySnapshot,
  original: OriginalRowsInput & { entityMatch?: EntityRowMatch },
  marks: Map<string, Mark>,
  scope: string,
  signal: AbortSignal,
  stamp?: ReturnType<typeof rowEditSource>,
  scratchTable: Address = original,
) {
  const name = relation(scratchTable);
  const [table] =
    await scratch`select c.oid::int8::float8 as oid from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname=${scratchTable.schema} and c.relname=${scratchTable.table}`.signal(
      signal,
    );
  // Deleted rows exist only in the Table presentation. SQL constraints on
  // the live overlay keep their normal semantics during the entire replay.
  const names = new Set(columns.map((c) => c.name));
  let suffix = 0;
  while (names.has("_ws_marker" + suffix)) suffix++;
  const marker = "_ws_marker" + suffix;
  const projection = columns.map((c) => quote(c.name)).join(",");
  const byMarker = new Map<string, Mark>();
  const tombstones: Cells[] = [];
  for (const mark of marks.values()) {
    const id = mark.deleted ? "deleted/" + tombstones.length : mark.tid;
    byMarker.set(id, mark);
    if (mark.deleted && !original.entityMatch)
      tombstones.push({
        ...Object.fromEntries(mark.before),
        [marker]: id,
      });
  }
  // The live table is already materialized. Only deleted rows need
  // separate storage because they no longer satisfy its key constraints.
  await scratch
    .unsafe(
      `create temp table ws_deleted_rows as select ${projection}, ''::text as ${quote(marker)} from ${name} with no data`,
    )
    .signal(signal);
  if (tombstones.length)
    await scratch
      .unsafe(
        "insert into pg_temp.ws_deleted_rows select * from json_populate_recordset(null::pg_temp.ws_deleted_rows,$1::text::json)",
        [JSON.stringify(tombstones)],
      )
      .signal(signal);
  await scratch`set local role ws_sql_reader`.signal(signal);
  return page(
    original,
    fixedQuery(scratch, signal),
    Number(table?.oid),
    scope,
    sql`true`,
    {
      source: sql.raw(
        `(select ${projection},ctid::text as ${quote(marker)} from ${name} union all select * from pg_temp.ws_deleted_rows)`,
      ),
      marker: stamp
        ? sql`concat_ws('|',${sql.identifier(marker)}, (select revision from pg_temp.ws_edit_tuple_versions where tid=r.${sql.identifier(marker)}))`
        : sql.raw("r." + quote(marker)),
      decorate(row, tag) {
        const [tid, revision] = tag.split("|");
        const mark = byMarker.get(tid ?? tag);
        const identity = mark?.lifetime ?? revision;
        if (stamp && identity && row.rowKey && !mark?.deleted)
          row.editStamp = stamp(row, identity);
        if (!mark) return;
        if (mark.added) {
          row.branch_status = "added";
          delete row.row_anchor;
          return;
        }
        if (mark.deleted) {
          row.branch_status = "deleted";
          row.rowKey = null;
          return;
        }
        const before = Object.fromEntries(
          [...mark.before].filter(([n, v]) => row.values[n] !== v),
        );
        if (!Object.keys(before).length) return;
        row.branch_status = "modified";
        row.original_values = before;
        const anchor = row.row_anchor;
        if (anchor)
          anchor.values = anchor.values.map((value, i) => {
            const col = anchor.columns[i];
            return col ? (mark.before.get(col.name) ?? value) : value;
          });
      },
    },
  );
}
