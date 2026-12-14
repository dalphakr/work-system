// 08 DX-05, P-311/P-314: row updates and deletions on an external RDB table,
// calculated on the isolated copy with the branch's earlier row changes.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ExternalSession } from "@work-system/db/external-rdb";
import {
  placeholder,
  quote,
  ReferencedRowChange,
  type ReplaySnapshot,
  relation,
  UnsupportedRowPreview,
} from "@work-system/db/row-preview";
import type { dataChange } from "@work-system/protocol/data-pulls";
import {
  type beginRowEdit,
  calculatedChange,
  deleteRow,
  sqlCell,
  updateRow,
} from "@work-system/protocol/row-edits";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
} from "../../registry.ts";
import { externalBranch } from "./branch-changes.ts";
import { displayChanges } from "./branch-table-rows.ts";
import {
  checkExternalReferences,
  type ExternalIntent,
  type ExternalTable,
  scratchTarget,
  unsupportedExternalTable,
  withExternalReplay,
} from "./external-table-replay.ts";
import type { QueryRuntime } from "./query.ts";
import { checkRowLimit } from "./row-change-limit.ts";
import type { RowOverlay } from "./row-edits.ts";

type Selection = z.infer<typeof beginRowEdit.input>;
type Input = z.infer<typeof deleteRow.input>;
type Cell = z.infer<typeof sqlCell>;
type Cells = Record<string, Cell>;

const changed = () =>
  new CommandError("conflict", "The original row has changed.", 409);
const collision = () =>
  new CommandError(
    "conflict",
    "The proposed row conflicts with an existing row.",
    409,
  );
const mismatch = (a: Cell | undefined, b: Cell | undefined) =>
  !a || !b || a.type !== b.type || a.text !== b.text;
// The isolated copy prints every projected column as text.
const cellText = (value: unknown) => (value == null ? null : String(value));
function cellsOf(
  columns: readonly { name: string; type: string }[],
  row: readonly unknown[],
): Cells {
  return Object.fromEntries(
    columns.map((c, n) => [c.name, { type: c.type, text: cellText(row[n]) }]),
  );
}

/**
 * The ID of an original external row: its table and the values of its first
 * usable key, as read before this branch changed it. A later edit of the same
 * row, even one that changes the key, keeps the ID through the branch replay.
 */
export function externalOriginalRowId(
  rdb: string,
  oid: string,
  key: { primary: boolean; columns: readonly string[] },
  values: readonly (string | null)[],
) {
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        "external-row",
        rdb,
        oid,
        key.primary,
        key.columns,
        values,
      ]),
    )
    .digest()
    .subarray(0, 16);
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

type Observed = {
  originalRowId?: string;
  insertChangeId?: string;
  lifetime: string;
  tid: string;
  before: Cells;
};
type Calculation = {
  rdb: string;
  snapshot: ReplaySnapshot;
  table: ExternalTable;
  session: ExternalSession;
  signal: AbortSignal;
};

function mapError(e: unknown): never {
  if (e instanceof CommandError) throw e;
  if (e instanceof ReferencedRowChange)
    throw new CommandError("conflict", e.message, 409);
  if (e instanceof UnsupportedRowPreview) throw unsupportedExternalTable();
  if (e instanceof Error && "code" in e && e.code === "23505")
    throw collision();
  if (e instanceof Error && "code" in e && /^(22|23)/.test(String(e.code)))
    throw new CommandError(
      "invalid_input",
      "The proposed row could not be reproduced.",
    );
  throw e;
}

type Marks = ReturnType<typeof displayChanges>["marks"];

// The single row of the copy with these key values, if there is one.
async function findRow(
  snapshot: ReplaySnapshot,
  key: readonly { name: string; type: string }[],
  values: readonly (string | null)[],
  signal: AbortSignal,
) {
  const where = key
    .map(
      (c, n) =>
        quote(c.name) + " is not distinct from " + placeholder(c.type, n + 1),
    )
    .join(" and ");
  const rows = await snapshot.scratch
    .unsafe(
      "select " +
        snapshot.projection +
        ",ctid::pg_catalog.text from " +
        relation(scratchTarget) +
        " where " +
        where,
      [...values],
    )
    .values()
    .signal(signal);
  const row = rows[0];
  if (!row) return undefined;
  const tid = row[snapshot.columns.length];
  if (rows.length !== 1 || typeof tid !== "string") throw changed();
  return { tid, before: cellsOf(snapshot.columns, row) };
}

/**
 * The lifetime a replayed row carries, or the ID of an untouched original row.
 * marks come from displayChanges() whose applied callback was passed to the
 * replay that produced tid.
 */
export function externalRowIdentity(
  rdb: string,
  oid: string,
  snapshot: ReplaySnapshot,
  marks: Marks,
  tid: string,
  before: Cells,
): Pick<Observed, "originalRowId" | "insertChangeId" | "lifetime"> {
  const mark = [...marks.values()].find((m) => m.tid === tid && !m.deleted);
  if (mark?.lifetime.startsWith("insert:"))
    return {
      insertChangeId: mark.lifetime.slice("insert:".length),
      lifetime: mark.lifetime,
    };
  if (mark?.lifetime.startsWith("original:"))
    return {
      originalRowId: mark.lifetime.slice("original:".length),
      lifetime: mark.lifetime,
    };
  const canonical = snapshot.keys.find((k) =>
    k.columns.every((n) => before[n]?.text != null || k.nullsEqual),
  );
  if (!canonical) throw unsupportedExternalTable();
  const originalRowId = externalOriginalRowId(
    rdb,
    oid,
    canonical,
    canonical.columns.map((n) => before[n]?.text ?? null),
  );
  return { originalRowId, lifetime: "original:" + originalRowId };
}

/**
 * Finds the selected row in the external copy after this branch's row changes
 * and runs work with it. The row is identified by its replayed lifetime, or by
 * its original key when the branch hasn't touched it.
 */
async function withExternalRow<T>(
  ctx: CommandContext,
  i: Selection,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  intent: ExternalIntent,
  work: (row: Observed, calculation: Calculation) => Promise<T>,
) {
  if (ctx.pluginSqlView || isAgentActor(ctx.actor))
    throw new CommandError("forbidden", "Permission denied.", 403);
  if (i.createdTable || i.relationOid === undefined)
    throw new CommandError(
      "invalid_input",
      "Choose an existing external table.",
    );
  const { rdb, changes } = await externalBranch(ctx, i, runtime, "write");
  const { marks, applied } = displayChanges();
  let conflicts: string[] = [];
  const result = await withExternalReplay(
    ctx,
    runtime,
    overlay,
    { rdb, schema: i.schema, table: i.table },
    changes,
    async (snapshot, { session, table }, signal) => {
      if (Number(table.oid) !== i.relationOid) throw changed();
      conflicts = snapshot.replayConflicts;
      const key = i.row_key;
      const columnType = (name: string) =>
        snapshot.columns.find((c) => c.name === name)?.type;
      if (
        !snapshot.keys.some(
          (k) =>
            k.primary === (key.kind === "primary") &&
            isDeepStrictEqual(
              k.columns,
              key.columns.map((c) => c.name),
            ),
        ) ||
        key.columns.some(
          (c, n) =>
            columnType(c.name) !== c.type || key.oldValues[n]?.type !== c.type,
        )
      )
        throw changed();
      const found = await findRow(
        snapshot,
        key.columns,
        key.oldValues.map((v) => v.text),
        signal,
      );
      if (!found) throw changed();
      const { tid, before } = found;
      const identity = externalRowIdentity(
        rdb,
        table.oid,
        snapshot,
        marks,
        tid,
        before,
      );
      if (snapshot.blocked.has(identity.lifetime)) throw changed();
      // Map copy errors here: the external read reports any other error as
      // an unavailable database.
      return work(
        { ...identity, tid, before },
        { rdb, snapshot, table, session, signal },
      ).catch(mapError);
    },
    { intent, applied },
  ).catch(mapError);
  return { result, rdb, changes, conflicts };
}

export async function beginExternalRowEdit(
  ctx: CommandContext,
  i: Selection,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  // An edit stamp names a physical row version that external reads don't issue.
  if (i.editStamp) throw changed();
  const { result, conflicts } = await withExternalRow(
    ctx,
    i,
    runtime,
    overlay,
    "read",
    async ({ originalRowId, insertChangeId, before }, { session, table }) => {
      if (
        !session.writable ||
        !(table.privileges.update || table.privileges.delete)
      )
        throw new CommandError(
          "read_only",
          "This database connection is read-only.",
          403,
        );
      return { originalRowId, insertChangeId, before };
    },
  );
  return {
    ...(result.originalRowId && { originalRowId: result.originalRowId }),
    ...(result.insertChangeId && { insertChangeId: result.insertChangeId }),
    before: result.before,
    ...(conflicts.length && { conflicts }),
  };
}

async function recheck(
  ctx: CommandContext,
  i: Input,
  runtime: QueryRuntime | undefined,
  changes: unknown,
) {
  const current = await externalBranch(ctx, i, runtime, "write");
  if (!isDeepStrictEqual(changes, current.changes))
    throw new CommandError(
      "conflict",
      "The Issue data changed. Refresh the table.",
      409,
    );
  return current.changes;
}

function sameRow(observed: Observed, i: Input) {
  if (
    observed.originalRowId !== i.originalRowId ||
    observed.insertChangeId !== i.insertChangeId
  )
    throw changed();
}

export async function updateExternalRow(
  ctx: CommandContext,
  i: z.infer<typeof updateRow.input>,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  const { result, changes, conflicts } = await withExternalRow(
    ctx,
    i,
    runtime,
    overlay,
    "update",
    async (observed, { rdb, snapshot, table, session, signal }) => {
      sameRow(observed, i);
      const touched = Object.keys(i.values);
      if (
        !touched.length ||
        touched.some((n) => mismatch(observed.before[n], i.before[n]))
      )
        throw changed();
      // GENERATED ALWAYS identities can't be assigned, even their own value.
      const assigned = touched.filter((n) => {
        const column = snapshot.columns.find((c) => c.name === n);
        if (column?.identity !== "a") return true;
        if (i.values[n] !== observed.before[n]?.text)
          throw new CommandError(
            "invalid_input",
            "This column's value is generated by the database.",
          );
        return false;
      });
      if (!assigned.length) throw changed();
      const sets = assigned.map(
        (n, k) => quote(n) + "=" + placeholder(observed.before[n]?.type, k + 1),
      );
      const rows = await snapshot.scratch
        .unsafe(
          "update " +
            relation(scratchTarget) +
            " set " +
            sets.join(",") +
            " where ctid=$" +
            (assigned.length + 1) +
            "::pg_catalog.tid returning " +
            snapshot.projection,
          [...assigned.map((n) => i.values[n] ?? null), observed.tid],
        )
        .values()
        .signal(signal);
      const row = rows[0];
      if (rows.length !== 1 || !row) throw changed();
      const full = cellsOf(snapshot.columns, row);
      const texts = (cells: Cells) =>
        Object.fromEntries(
          Object.entries(cells).map(([n, cell]) => [n, cell.text]),
        );
      await checkExternalReferences(
        session,
        table,
        texts(observed.before),
        texts(full),
        signal,
      );
      const after = Object.fromEntries(
        touched.map((n) => [n, full[n] ?? changedCell()]),
      );
      return updateRow.output.parse({
        changes: [
          {
            op: "update",
            rdbId: rdb,
            branch: i.branch,
            schemaName: i.schema,
            tableName: i.table,
            relationOid: Number(table.oid),
            structureReadAt: table.observed.toISOString(),
            ...(observed.originalRowId && {
              originalRowId: observed.originalRowId,
            }),
            ...(observed.insertChangeId && {
              insertChangeId: observed.insertChangeId,
            }),
            before: observed.before,
            after,
            rowKey: {
              ...i.row_key,
              newValues: i.row_key.columns.map(
                (c) => full[c.name] ?? changedCell(),
              ),
            },
          },
        ],
      });
    },
  );
  checkRowLimit(await recheck(ctx, i, runtime, changes), result.changes);
  return { ...result, ...(conflicts.length && { conflicts }) };
}

function changedCell(): never {
  throw changed();
}

export async function deleteExternalRow(
  ctx: CommandContext,
  i: Input,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  const { result, changes, conflicts } = await withExternalRow(
    ctx,
    i,
    runtime,
    overlay,
    "delete",
    async (observed, { rdb, table, session, signal }) => {
      sameRow(observed, i);
      const names = Object.keys(observed.before);
      if (
        names.length !== Object.keys(i.before).length ||
        names.some((n) => mismatch(observed.before[n], i.before[n]))
      )
        throw changed();
      await checkExternalReferences(
        session,
        table,
        Object.fromEntries(names.map((n) => [n, observed.before[n]?.text])),
        null,
        signal,
      );
      return deleteRow.output.parse({
        changes: [
          {
            op: "delete",
            rdbId: rdb,
            branch: i.branch,
            schemaName: i.schema,
            tableName: i.table,
            relationOid: Number(table.oid),
            structureReadAt: table.observed.toISOString(),
            ...(observed.originalRowId && {
              originalRowId: observed.originalRowId,
            }),
            ...(observed.insertChangeId && {
              insertChangeId: observed.insertChangeId,
            }),
            before: observed.before,
            rowKey: i.row_key,
          },
        ],
      });
    },
  );
  checkRowLimit(await recheck(ctx, i, runtime, changes), result.changes);
  return { ...result, ...(conflicts.length && { conflicts }) };
}

type HistoryRow = Extract<
  z.infer<typeof dataChange>,
  { op: "insert" | "update" | "delete" }
>;
type Reversed = z.infer<typeof calculatedChange>;
const readOnly = () =>
  new CommandError("read_only", "This database connection is read-only.", 403);
const keyValues = (
  key: readonly { name: string }[],
  cells: Readonly<Record<string, Cell | undefined>>,
) => key.map((c) => cells[c.name] ?? changedCell());
const textsOf = (cells: Cells) =>
  Object.fromEntries(Object.entries(cells).map(([n, c]) => [n, c.text]));
// A reverse step that can't apply to the branch's current row is reported
// as a conflict of that History change. Other failures stop the revert.
const stepConflict = (e: unknown) =>
  (e instanceof CommandError &&
    (e.code === "conflict" || e.code === "invalid_input")) ||
  e instanceof ReferencedRowChange ||
  (e instanceof Error && "code" in e && /^(22|23)/.test(String(e.code)));

/**
 * 08 DV-20 for an external RDB: the reverse of applied History row changes,
 * calculated on the Issue branch copy of each table. A row that changed again
 * since the History entry is a conflict of that change.
 */
export async function revertExternalRows(
  ctx: CommandContext,
  input: {
    rdb: string;
    branch: Selection["branch"];
    local_changes: Selection["local_changes"];
  },
  history: readonly HistoryRow[],
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  const { rdb, changes } = await externalBranch(ctx, input, runtime, "write");
  const groups = new Map<string, HistoryRow[]>();
  for (const c of history) {
    const id = JSON.stringify([c.schemaName, c.tableName, c.relationOid]);
    groups.set(id, [...(groups.get(id) ?? []), c]);
  }
  const reversed: Reversed[] = [];
  const conflicts: string[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    if (!first) continue;
    const { marks, applied } = displayChanges();
    await withExternalReplay(
      ctx,
      runtime,
      overlay,
      { rdb, schema: first.schemaName, table: first.tableName },
      changes,
      async (snapshot, { session, table }, signal) => {
        if (Number(table.oid) !== first.relationOid || first.createdTable) {
          conflicts.push(...group.map((c) => c.id));
          return;
        }
        const target = {
          rdbId: rdb,
          branch: input.branch,
          schemaName: first.schemaName,
          tableName: first.tableName,
          relationOid: Number(table.oid),
          structureReadAt: table.observed.toISOString(),
        };
        for (const h of group) {
          const privilege =
            h.op === "insert"
              ? "delete"
              : h.op === "delete"
                ? "insert"
                : "update";
          if (!session.writable || !table.privileges[privilege])
            throw readOnly();
          const key = h.rowKey;
          if (!key) {
            conflicts.push(h.id);
            continue;
          }
          await snapshot.scratch.unsafe("savepoint external_revert_step");
          try {
            reversed.push(
              await reverseStep(
                h,
                key,
                { rdb, snapshot, table, session, signal },
                marks,
                target,
              ),
            );
            await snapshot.scratch.unsafe(
              "release savepoint external_revert_step",
            );
          } catch (e) {
            if (!stepConflict(e)) throw e;
            await snapshot.scratch.unsafe(
              "rollback to savepoint external_revert_step",
            );
            conflicts.push(h.id);
          }
        }
      },
      { intent: "read", applied },
    ).catch(mapError);
  }
  const current = await externalBranch(ctx, input, runtime, "write");
  if (!isDeepStrictEqual(changes, current.changes))
    throw new CommandError(
      "conflict",
      "The Issue data changed. Refresh the table.",
      409,
    );
  checkRowLimit(current.changes, reversed);
  return { changes: reversed, conflicts };
}

async function reverseStep(
  h: HistoryRow,
  key: NonNullable<HistoryRow["rowKey"]>,
  { rdb, snapshot, table, session, signal }: Calculation,
  marks: Marks,
  target: Omit<Reversed, "op" | "after" | "before" | "rowKey" | "primaryKey">,
): Promise<Reversed> {
  const historyCells = (value: unknown) =>
    z.record(z.string(), sqlCell).parse(value);
  if (h.op === "delete") {
    // Put the deleted row back with every value it had.
    const before = historyCells(h.before);
    const names = snapshot.columns.map((c) => c.name);
    if (names.some((n) => !Object.hasOwn(before, n))) throw changed();
    const rows = await snapshot.scratch
      .unsafe(
        "insert into " +
          relation(scratchTarget) +
          " (" +
          names.map(quote).join(",") +
          ") overriding system value values (" +
          snapshot.columns.map((c, n) => placeholder(c.type, n + 1)).join(",") +
          ") returning " +
          snapshot.projection,
        names.map((n) => before[n]?.text ?? null),
      )
      .values()
      .signal(signal);
    const row = rows[0];
    if (!row) throw changed();
    const after = cellsOf(snapshot.columns, row);
    await checkExternalReferences(session, table, null, textsOf(after), signal);
    return calculatedChange.parse({
      ...target,
      op: "insert",
      after,
      primaryKey: key.kind === "primary" ? key.columns.map((c) => c.name) : [],
      rowKey: {
        kind: key.kind,
        columns: key.columns,
        newValues: keyValues(key.columns, after),
      },
    });
  }
  // The row the History change left, found by the key it wrote.
  const values =
    h.rowKey?.newValues ?? keyValues(key.columns, historyCells(h.after));
  const found = await findRow(
    snapshot,
    key.columns,
    values.map((v) => v.text),
    signal,
  );
  if (!found) throw changed();
  const written = historyCells(h.after);
  if (
    Object.entries(written).some(([n, cell]) => mismatch(found.before[n], cell))
  )
    throw changed();
  const identity = externalRowIdentity(
    rdb,
    table.oid,
    snapshot,
    marks,
    found.tid,
    found.before,
  );
  if (snapshot.blocked.has(identity.lifetime)) throw changed();
  const ids = {
    originalRowId: identity.originalRowId,
    insertChangeId: identity.insertChangeId,
  };
  const oldValues = keyValues(key.columns, found.before);
  if (h.op === "insert") {
    await snapshot.scratch
      .unsafe(
        "delete from " +
          relation(scratchTarget) +
          " where ctid=$1::pg_catalog.tid",
        [found.tid],
      )
      .signal(signal);
    await checkExternalReferences(
      session,
      table,
      textsOf(found.before),
      null,
      signal,
    );
    return calculatedChange.parse({
      ...target,
      ...ids,
      op: "delete",
      before: found.before,
      rowKey: { kind: key.kind, columns: key.columns, oldValues },
    });
  }
  // Assign the previous values of the columns the update changed.
  const previous = historyCells(h.before);
  const names = Object.keys(written);
  for (const n of names) {
    const column = snapshot.columns.find((c) => c.name === n);
    if (!column || !Object.hasOwn(previous, n)) throw changed();
    if (column.identity === "a" && previous[n]?.text !== found.before[n]?.text)
      throw new CommandError(
        "invalid_input",
        "This column's value is generated by the database.",
      );
  }
  const assigned = names.filter(
    (n) => previous[n]?.text !== found.before[n]?.text,
  );
  if (!assigned.length) throw changed();
  const rows = await snapshot.scratch
    .unsafe(
      "update " +
        relation(scratchTarget) +
        " set " +
        assigned
          .map(
            (n, k) =>
              quote(n) + "=" + placeholder(found.before[n]?.type, k + 1),
          )
          .join(",") +
        " where ctid=$" +
        (assigned.length + 1) +
        "::pg_catalog.tid returning " +
        snapshot.projection,
      [...assigned.map((n) => previous[n]?.text ?? null), found.tid],
    )
    .values()
    .signal(signal);
  const row = rows[0];
  if (!row) throw changed();
  const full = cellsOf(snapshot.columns, row);
  await checkExternalReferences(
    session,
    table,
    textsOf(found.before),
    textsOf(full),
    signal,
  );
  return calculatedChange.parse({
    ...target,
    ...ids,
    op: "update",
    before: found.before,
    after: Object.fromEntries(
      assigned.map((n) => [n, full[n] ?? changedCell()]),
    ),
    rowKey: {
      kind: key.kind,
      columns: key.columns,
      oldValues,
      newValues: keyValues(key.columns, full),
    },
  });
}
