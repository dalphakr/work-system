import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import type { BranchRowState } from "@work-system/db/column-backfill";
import {
  captureOriginalRow,
  observeOriginalDelete,
} from "@work-system/db/original-row-edits";
import type {
  BranchRowKey,
  BranchTableRows,
  ReplayRow,
} from "@work-system/db/row-preview";
import type { dataChange } from "@work-system/protocol/data-pulls";
import { isRowChange, lifetime } from "@work-system/protocol/fold-row-change";
import { type oldRowKey, sqlCell } from "@work-system/protocol/row-key";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";

type Change = z.infer<typeof dataChange>;
type Key = z.infer<typeof oldRowKey>;
const cells = z.record(z.string(), sqlCell);
type Row = z.infer<typeof cells>;
type Table = { schema: string; table: string; relationOid?: number };
const conflict = () =>
  new CommandError("conflict", "The branch row has changed.", 409);
type State = {
  originalRowId?: string;
  insertChangeId?: string;
  initialKey?: Key;
  row: Row | null;
  originalKey?: Key | null;
  key: Key | null;
};
export async function branchRowReplay(
  ctx: CommandContext,
  table: Table,
  changes: Change[],
  trialIds?: ReadonlySet<string>,
  addedNullable?: ReadonlySet<string>,
  droppedColumns?: ReadonlySet<string>,
  defaultedColumns?: ReadonlySet<string>,
) {
  const steps: ReplayRow[] = [],
    conflicts: string[] = [];
  const blocked = new Set<string>();
  const states = new Map<string, State>();
  const stateLog: { seq: number; id: string; state: BranchRowState }[] = [];
  const recordState = (seq: number, id: string, state: State) => {
    stateLog.push({
      seq,
      id,
      state: {
        originalRowId: state.originalRowId,
        insertChangeId: state.insertChangeId,
        deleted: state.row === null,
        originalKey: state.originalKey,
        key: state.key,
      },
    });
  };
  const scope = {
    rdbId: ctx.actor.workspaceId,
    workspaceId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
  };
  for (const c of changes) {
    // Definition edits do not change the physical table or any of its rows.
    if (c.op === "entity" || c.op === "metric_view") continue;
    if (!isRowChange(c)) {
      // DV-05: a structure change to another table or schema leaves this
      // table's rows as they are. Changes to this table are reshaped by the
      // callers that support them before the row changes are replayed.
      const elsewhere =
        c.rdbId !== scope.rdbId ||
        c.schemaName !== table.schema ||
        (c.targetKind === "table" && c.tableName !== table.table);
      if (elsewhere) continue;
      throw new CommandError(
        "invalid_input",
        "This row preview requires row changes.",
      );
    }
    if (
      c.tableName !== table.table ||
      c.schemaName !== table.schema ||
      c.rdbId !== scope.rdbId
    )
      continue;
    const id = lifetime(c);
    if (!id || blocked.has(id)) {
      conflicts.push(c.id);
      continue;
    }
    const priorSteps = steps.length;
    const previous = states.get(id);
    try {
      if (
        !c.relationOid ||
        (table.relationOid !== undefined && c.relationOid !== table.relationOid)
      )
        throw conflict();
      const after = c.op === "delete" ? {} : cells.parse(c.after);
      if (c.op === "insert") {
        if (states.has(id)) throw conflict();
        steps.push({
          id: c.id,
          lifetime: id,
          op: "insert",
          oid: c.relationOid,
          values: after,
          match: {},
        });
        const insertedState: State = {
          insertChangeId: c.id,
          row: after,
          key: c.rowKey
            ? {
                kind: c.rowKey.kind,
                columns: c.rowKey.columns,
                oldValues: c.rowKey.newValues,
              }
            : null,
        };
        states.set(id, insertedState);
        recordState(c.seq, id, insertedState);
        continue;
      }
      if (!c.rowKey) throw conflict();
      // DV-08: a deletion recorded after a column was dropped on this branch
      // no longer lists that column. Its original row is still observed by key.
      const missesDropped =
        c.op === "delete" &&
        [...(droppedColumns ?? [])].some((n) => !Object.hasOwn(c.before, n));
      let state = states.get(id);
      if (!state) {
        if (!c.originalRowId) throw conflict();
        const target = { ...table, relationOid: c.relationOid };
        const originalBefore =
          c.op === "delete" && addedNullable?.size
            ? Object.fromEntries(
                Object.entries(cells.parse(c.before)).filter(
                  ([n]) => !addedNullable.has(n),
                ),
              )
            : c.op === "delete"
              ? cells.parse(c.before)
              : undefined;
        const obs =
          c.op === "delete" && !missesDropped && originalBefore
            ? await observeOriginalDelete(
                ctx.db,
                scope,
                target,
                c.rowKey,
                c.originalRowId,
                originalBefore,
              )
            : await captureOriginalRow(
                ctx.db,
                scope,
                target,
                c.rowKey,
                c.originalRowId,
              );
        if (!obs) {
          const gone: State = {
            row: null,
            originalKey: c.rowKey,
            key: c.rowKey,
            initialKey: c.rowKey,
            originalRowId: c.originalRowId,
          };
          states.set(id, gone);
          recordState(c.seq, id, gone);
          continue;
        }
        state = {
          originalRowId: obs.originalRowId,
          initialKey: c.rowKey,
          row: obs.before,
          originalKey: c.rowKey,
          key: c.rowKey,
        };
        states.set(id, state);
      }
      if (!state.row || !state.key || !sameKey(c.rowKey, state.key))
        throw conflict();
      const prev = cells.parse(c.before);
      const fields =
        c.op === "delete"
          ? [
              ...new Set([
                ...Object.keys(state.row).filter(
                  (n) => Object.hasOwn(prev, n) || !droppedColumns?.has(n),
                ),
                ...Object.keys(prev).filter((n) => addedNullable?.has(n)),
              ]),
            ]
          : Object.keys(after);
      const match: Row = {};
      for (const [i, col] of c.rowKey.columns.entries()) {
        const cell = c.rowKey.oldValues[i];
        if (!cell) throw conflict();
        match[col.name] = cell;
      }
      let trial = false;
      for (const n of fields) {
        const expected = prev[n],
          // A nullable column introduced on this branch starts as SQL NULL.
          // A column added with a default starts at that default, which only
          // the private copy evaluates: the step's match verifies it there.
          // The typed scratch definition is verified before replaying the step.
          actual =
            state.row[n] ??
            (expected && defaultedColumns?.has(n)
              ? expected
              : expected && addedNullable?.has(n)
                ? { type: expected.type, text: null }
                : undefined);
        if (!expected || !actual || expected.type !== actual.type)
          throw conflict();
        if (expected.text !== actual.text) {
          if (!trialIds?.has(c.id)) throw conflict();
          trial = true;
        }
        match[n] = actual;
      }
      steps.push({
        id: c.id,
        lifetime: id,
        op: c.op,
        oid: c.relationOid,
        values: after,
        match,
        ...(trial && { trial: true }),
      });
      state = { ...state };
      state.row = c.op === "delete" ? null : { ...state.row, ...after };
      if (c.op === "update") {
        if (
          c.rowKey.columns.some(
            (col, i) =>
              state.row?.[col.name]?.text !== c.rowKey?.newValues[i]?.text,
          )
        )
          throw conflict();
        state.key = {
          kind: c.rowKey.kind,
          columns: c.rowKey.columns,
          oldValues: c.rowKey.newValues,
        };
      }
      if (trial) {
        // Keep the published lifetime blocked even if its alternative succeeds.
        blocked.add(id);
        conflicts.push(c.id);
      } else {
        states.set(id, state);
        recordState(c.seq, id, state);
      }
    } catch (e) {
      if (
        !(
          (e instanceof OriginalInsertError || e instanceof CommandError) &&
          e.code === "conflict"
        )
      )
        throw e;
      steps.length = priorSteps;
      if (previous) states.set(id, previous);
      else states.delete(id);
      blocked.add(id);
      conflicts.push(c.id);
    }
  }
  async function observe(
    key: Key,
    relationOid: number,
    expectedOriginalId?: string,
    onIdentity?: (revision: string) => void,
  ) {
    // A moved or deleted original cannot be selected at its vacated key.
    const matches = [...states.values()].filter(
      (state) => state.row && state.key && sameKey(key, state.key),
    );
    if (matches.length > 1) throw conflict();
    const selected = matches[0];
    if (
      selected &&
      blocked.has(
        selected.originalRowId
          ? "original:" + selected.originalRowId
          : "insert:" + selected.insertChangeId,
      )
    )
      throw conflict();
    if (selected?.row) {
      onIdentity?.(
        selected.originalRowId
          ? "original:" + selected.originalRowId
          : "insert:" + selected.insertChangeId,
      );
      return {
        originalRowId: selected.originalRowId,
        insertChangeId: selected.insertChangeId,
        before: selected.row,
      };
    }
    const obs = await captureOriginalRow(
      ctx.db,
      scope,
      { ...table, relationOid },
      key,
      expectedOriginalId,
      undefined,
      onIdentity,
    );
    if (
      blocked.has("original:" + obs.originalRowId) ||
      states.has("original:" + obs.originalRowId)
    )
      throw conflict();
    return { ...obs, insertChangeId: undefined };
  }
  function branchStates(beforeSeq?: number): BranchRowState[] {
    const snapshot = new Map<string, BranchRowState>();
    for (const entry of stateLog) {
      if (beforeSeq !== undefined && entry.seq >= beforeSeq) break;
      snapshot.set(entry.id, entry.state);
    }
    return [...snapshot.values()];
  }
  function branchRows(): BranchTableRows {
    const removed: BranchRowKey[] = [];
    const rows: { values: Record<string, string | null> }[] = [];
    for (const state of states.values()) {
      if (state.originalRowId && state.initialKey) {
        removed.push({
          columns: state.initialKey.columns,
          values: state.initialKey.oldValues.map((v) => v.text),
        });
      }
      if (state.row) {
        rows.push({
          values: Object.fromEntries(
            Object.entries(state.row).map(([name, cell]) => [name, cell.text]),
          ),
        });
      }
    }
    return { schema: table.schema, table: table.table, removed, rows };
  }
  return { steps, observe, conflicts, branchStates, branchRows };
}
function sameKey(a: Key, b: Key) {
  return (
    a.kind === b.kind &&
    a.columns.length === b.columns.length &&
    a.columns.every(
      (v, i) =>
        v.name === b.columns[i]?.name &&
        v.type === b.columns[i]?.type &&
        a.oldValues[i]?.text === b.oldValues[i]?.text,
    )
  );
}
