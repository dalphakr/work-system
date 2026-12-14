import { useQueryClient } from "@tanstack/react-query";
import {
  foldRowChange,
  isRowChange,
  RowChainConflict,
  type RowChange,
  lifetime as rowLifetime,
} from "@work-system/protocol/fold-row-change";
import type { OriginalRowsPage } from "@work-system/protocol/rdb-structure";
import {
  beginRowEdit,
  type calculatedDelete,
  type calculatedUpdate,
  deleteRow,
  updateRow,
} from "@work-system/protocol/row-edits";
import {
  type DataGridRowAction,
  unidentifiableRowHint,
} from "@work-system/ui/patterns/structured-data/data-grid";
import type {
  DataCellPosition,
  DataValue,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { z } from "zod";
import { notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import { type CreatedTableRef, sameCreatedTable } from "./created-table";
import {
  type Change,
  deviceScope,
  deviceSnapshot,
  recordDeviceChanges,
} from "./device-edits";
import {
  deleteRowsFailureTitle,
  RowChangedError,
  rowActionFailureDescription,
} from "./row-action-failure";

type TableRow = OriginalRowsPage["rows"][number];
type RowKey = NonNullable<TableRow["rowKey"]>;
/**
 * Original rows of an existing table. External rows carry no edit stamp; the
 * server finds them by their key in the branch's replayed copy (08 DX-05).
 */
type PhysicalRows = { relationOid: number; baseHash: string; external?: true };
type EditableRow = { rowKey: RowKey } & (
  | { kind: "insert"; id: string; version: number }
  | { kind: "physical"; editStamp?: string; values: TableRow["values"] }
);
type Insert = Extract<Change, { op: "insert" }>;
type RowAction =
  | { kind: "preparing" | "saving"; row: string; column: string }
  | { kind: "deleting"; rows: ReadonlySet<string> };

/** What a row selection keeps across reloads: the device insert, or the original row as read. */
function selectionId(row: EditableRow) {
  if (row.kind === "insert") return row.id;
  const { kind, columns, oldValues } = row.rowKey;
  return `physical:${row.editStamp ?? rowSignature(kind, columns, oldValues)}`;
}

function insertedRowKey(insert: Insert) {
  const key = insert.rowKey;
  return key && rowSignature(key.kind, key.columns, key.newValues);
}

function rowSignature(
  kind: RowKey["kind"],
  columns: RowKey["columns"],
  values: RowKey["oldValues"],
) {
  return JSON.stringify([
    kind,
    columns.map((c) => [c.name, c.type]),
    values.map((v) => [v.type, v.text]),
  ]);
}

export function useTableRowActions(
  p: ScreenProps,
  {
    rdb,
    branch,
    schema,
    table,
    createdTable,
    physical,
    rechecking,
  }: {
    rdb: string;
    branch: string;
    schema: string;
    table: string;
    createdTable?: CreatedTableRef;
    physical?: PhysicalRows;
    rechecking?: boolean;
  },
  rows: OriginalRowsPage["rows"],
  changes: readonly Change[],
) {
  const toast = useFrameToastManager();
  const client = useQueryClient();
  const [selection, setSelection] = useState<{
    scope: string;
    targetKey: string | number;
    ids: ReadonlySet<string>;
  }>();
  const [editing, setEditing] = useState<{
    cell: DataCellPosition;
    witness: Witness;
    row: EditableRow;
  }>();
  const [pending, setPending] = useState<RowAction>();
  const lifetime = useRef<AbortController | undefined>(undefined);
  const active = useRef<{
    action: RowAction;
    controller: AbortController;
  }>(undefined);
  const allowed = createdTable !== undefined || physical !== undefined;
  const targetKey = createdTable?.id ?? physical?.relationOid;
  // Revalidating the same table briefly removes the rows. Keep only the
  // selected identities, never an edit or permission to act on a stale row.
  const selectionScope = JSON.stringify([
    p.session.workspace.id,
    p.session.member.id,
    rdb,
    branch,
    schema,
    table,
  ]);
  if (
    selection &&
    (selection.scope !== selectionScope ||
      (!rechecking && selection.targetKey !== targetKey))
  ) {
    setSelection(undefined);
  }
  const selected =
    selection?.scope === selectionScope && selection.targetKey === targetKey
      ? selection.ids
      : undefined;
  useLayoutEffect(() => {
    if (!allowed) return;
    const current = new AbortController();
    lifetime.current = current;
    return () => {
      active.current = undefined;
      current.abort();
    };
  }, [allowed, branch, p.session.member.id, rdb, schema, table, targetKey]);
  useEffect(() => {
    setEditing(undefined);
    setPending(undefined);
  }, [allowed, branch, p.session.member.id, rdb, schema, table, targetKey]);

  const inserts = new Map<string, Insert[]>();
  for (const change of changes) {
    // A row added on this device, to the table created on this branch or to an original table (08 DV-04).
    const sameTable = createdTable
      ? change.op === "insert" &&
        sameCreatedTable(createdTable, change.createdTable)
      : change.op === "insert" &&
        !change.createdTable &&
        physical !== undefined &&
        change.relationOid === physical.relationOid;
    if (!sameTable || change.op !== "insert") continue;
    const signature = insertedRowKey(change);
    if (signature) {
      const matches = inserts.get(signature) ?? [];
      matches.push(change);
      inserts.set(signature, matches);
    }
  }
  const editable = new Map<string, EditableRow>();
  for (const [index, row] of rows.entries()) {
    const key = row.rowKey;
    if (!key) continue;
    const signature = rowSignature(key.kind, key.columns, key.oldValues);
    if (
      physical &&
      (row.editStamp || physical.external) &&
      row.branch_status !== "added" &&
      row.branch_status !== "deleted"
    ) {
      editable.set(String(index), {
        kind: "physical",
        ...(row.editStamp && { editStamp: row.editStamp }),
        values: row.values,
        rowKey: key,
      });
    }
    if (row.branch_status !== "added") continue;
    const matches = inserts.get(signature);
    const match = matches?.[0];
    if (match && matches?.length === 1)
      editable.set(String(index), {
        kind: "insert",
        id: match.id,
        version: match.version,
        rowKey: key,
      });
  }
  const selectedRows = [...editable].filter(([, row]) =>
    selected?.has(selectionId(row)),
  );

  async function observe(
    snapshot: Awaited<ReturnType<typeof deviceSnapshot>>,
    row: EditableRow,
    signal: AbortSignal,
    localChanges: Change[] = snapshot.changes,
  ) {
    signal.throwIfAborted();
    if (row.kind === "insert") {
      const saved = snapshot.changes.find((change) => change.id === row.id);
      if (!(createdTable || physical) || saved?.version !== row.version)
        throw new RowChangedError("The row changed. Select it again.");
    } else if (!physical || physical.baseHash !== snapshot.hash) {
      throw new RowChangedError("The row changed. Select it again.");
    }
    const target = createdTable
      ? { createdTable }
      : { relationOid: physical?.relationOid };
    const input = {
      rdb,
      branch,
      schema,
      table,
      ...target,
      row_key: row.rowKey,
      local_changes: localChanges,
    };
    const { insertChangeId, originalRowId, before, conflicts } =
      await p.command(
        beginRowEdit,
        row.kind === "physical" && row.editStamp
          ? { ...input, editStamp: row.editStamp }
          : input,
        signal,
      );
    if (
      row.kind === "insert"
        ? insertChangeId !== row.id || conflicts?.includes(row.id)
        : !originalRowId
    )
      throw new RowChangedError("The row changed. Select it again.");
    return {
      snapshot,
      input: { ...input, insertChangeId, originalRowId, before },
    };
  }
  type Witness = Awaited<ReturnType<typeof observe>>;

  async function run(
    progress: RowAction,
    title: string,
    action: (signal: AbortSignal) => Promise<void>,
    pluralDelete = false,
  ) {
    const scopeSignal = lifetime.current?.signal;
    if (active.current || !scopeSignal || scopeSignal.aborted) return;
    const operation = { action: progress, controller: new AbortController() };
    const signal = AbortSignal.any([scopeSignal, operation.controller.signal]);
    active.current = operation;
    setPending(progress);
    try {
      await action(signal);
    } catch (cause) {
      if (!signal.aborted)
        notifyFailure(
          toast,
          title,
          cause,
          undefined,
          rowActionFailureDescription(cause, pluralDelete),
        );
    } finally {
      if (active.current === operation) {
        active.current = undefined;
        setPending(undefined);
      }
    }
  }

  const scope = deviceScope(p.session, rdb, branch);
  function start(cell: DataCellPosition, setNull = false) {
    const row = editable.get(cell.rowKey);
    if (
      !row ||
      editingCell ||
      (!setNull &&
        typeof rows[Number(cell.rowKey)]?.references?.[cell.column] ===
          "object")
    )
      return;
    void run(
      {
        kind: setNull ? "saving" : "preparing",
        row: selectionId(row),
        column: cell.column,
      },
      `Couldn't change ${cell.column}.`,
      async (signal) => {
        const witness = await observe(await deviceSnapshot(scope), row, signal);
        signal.throwIfAborted();
        if (
          row.kind === "physical" &&
          witness.input.before[cell.column]?.text !== row.values[cell.column]
        )
          throw new RowChangedError("The row changed. Select it again.");
        if (setNull) await update(witness, cell, null, signal);
        else setEditing({ cell, witness, row });
      },
    );
  }

  async function update(
    witness: Witness,
    cell: DataCellPosition,
    value: string | null,
    signal: AbortSignal,
  ) {
    if (witness.input.before[cell.column]?.text === value) return;
    const { changes } = await p.command(
      updateRow,
      {
        ...witness.input,
        values: { [cell.column]: value },
      },
      signal,
    );
    signal.throwIfAborted();
    await recordDeviceChanges({
      ...scope,
      requestId: dataRequestId(),
      baseHash: witness.snapshot.hash,
      changes,
    });
    await client.invalidateQueries({ queryKey: projectKey(p) });
  }

  const currentRow = editing && editable.get(editing.cell.rowKey);
  const editingCell =
    editing &&
    currentRow &&
    (editing.row.kind === "insert" && currentRow.kind === "insert"
      ? currentRow.id === editing.row.id &&
        currentRow.version === editing.row.version
      : editing.row.kind === "physical" &&
        currentRow.kind === "physical" &&
        selectionId(currentRow) === selectionId(editing.row) &&
        physical?.baseHash === editing.witness.snapshot.hash)
      ? editing.cell
      : undefined;
  let rowAction: DataGridRowAction | undefined;
  if (pending?.kind === "deleting") {
    rowAction = {
      kind: pending.kind,
      rowKeys: [...editable]
        .filter(([, row]) => pending.rows.has(selectionId(row)))
        .map(([key]) => key),
    };
  } else if (pending) {
    const match = [...editable].find(
      ([, row]) => selectionId(row) === pending.row,
    );
    if (match) {
      rowAction = {
        kind: pending.kind,
        cell: { rowKey: match[0], column: pending.column },
      };
    }
  }
  return {
    hasEditableRows: editable.size > 0,
    selectedRowKeys: selectedRows.map(([key]) => key),
    onSelectedRowKeysChange(keys: string[]) {
      if (active.current?.action.kind === "deleting") return;
      if (targetKey === undefined) return;
      setSelection({
        scope: selectionScope,
        targetKey,
        ids: new Set(
          keys.flatMap((key) => {
            const row = editable.get(key);
            return row ? selectionId(row) : [];
          }),
        ),
      });
    },
    onDeleteRows() {
      if (!selectedRows.length || editingCell) return;
      const count = selectedRows.length;
      const plural = count > 1;
      void run(
        {
          kind: "deleting",
          rows: new Set(selectedRows.map(([, row]) => selectionId(row))),
        },
        deleteRowsFailureTitle(count),
        async (signal) => {
          const snapshot = await deviceSnapshot(scope);
          const changes: (
            | z.infer<typeof calculatedDelete>
            | z.infer<typeof calculatedUpdate>
          )[] = [];
          let workingChanges: Change[] = [...snapshot.changes];
          let nextSeq = Math.max(0, ...workingChanges.map((c) => c.seq));
          const now = new Date().toISOString();
          for (const [, row] of selectedRows) {
            const witness = await observe(
              snapshot,
              row,
              signal,
              workingChanges,
            );
            const batch = (await p.command(deleteRow, witness.input, signal))
              .changes;
            changes.push(...batch);
            if (selectedRows.length > 1) {
              for (const calc of batch) {
                const targetId =
                  calc.createdTable?.targetId ??
                  workingChanges.find(
                    (c) =>
                      c.targetKind === "table" &&
                      c.schemaName === calc.schemaName &&
                      c.tableName === calc.tableName &&
                      "relationOid" in c &&
                      c.relationOid === calc.relationOid,
                  )?.targetId ??
                  dataRequestId();
                const primaryColumns =
                  calc.rowKey.kind === "primary"
                    ? calc.rowKey.columns.map((c) => c.name)
                    : [];
                const primaryEntries = primaryColumns.flatMap((n) => {
                  const cell = calc.before[n];
                  return cell ? [[n, cell] as const] : [];
                });
                const base = {
                  id: dataRequestId(),
                  version: 1,
                  seq: ++nextSeq,
                  rdbId: calc.rdbId,
                  targetKind: "table" as const,
                  targetId,
                  recordedBy: p.session.member.id,
                  recordedAgent: null,
                  recordedAt: now,
                  structureReadAt: calc.structureReadAt,
                  ...(calc.createdTable
                    ? { createdTable: calc.createdTable }
                    : { relationOid: calc.relationOid }),
                  schemaName: calc.schemaName,
                  tableName: calc.tableName,
                  ...(primaryEntries.length
                    ? { primaryKey: Object.fromEntries(primaryEntries) }
                    : {}),
                  ...(calc.cascadeGroups?.length
                    ? { cascadeGroups: calc.cascadeGroups }
                    : {}),
                  before: calc.before,
                  originalRowId: calc.originalRowId,
                  insertChangeId: calc.insertChangeId,
                };
                const synthetic: RowChange =
                  calc.op === "update"
                    ? {
                        ...base,
                        op: "update",
                        rowKey: calc.rowKey,
                        after: calc.after,
                      }
                    : {
                        ...base,
                        op: "delete",
                        rowKey: calc.rowKey,
                      };
                const life = rowLifetime(synthetic);
                const idx = life
                  ? workingChanges.findIndex(
                      (c) => isRowChange(c) && rowLifetime(c) === life,
                    )
                  : -1;
                if (idx >= 0) {
                  const prior = workingChanges[idx];
                  if (prior && isRowChange(prior)) {
                    try {
                      const folded = foldRowChange(prior, synthetic);
                      workingChanges = workingChanges.filter(
                        (_, i) => i !== idx,
                      );
                      if (folded) workingChanges.push(folded);
                      continue;
                    } catch (e) {
                      if (!(e instanceof RowChainConflict)) throw e;
                    }
                  }
                }
                workingChanges = [...workingChanges, synthetic];
              }
            }
          }
          signal.throwIfAborted();
          await recordDeviceChanges({
            ...scope,
            requestId: dataRequestId(),
            baseHash: snapshot.hash,
            changes,
          });
          if (!signal.aborted) setSelection(undefined);
          await client.invalidateQueries({ queryKey: projectKey(p) });
        },
        plural,
      );
    },
    grid: {
      rowAction,
      canEditRow: (key: string) => editable.has(key),
      // A row the server can't identify, such as one whose UNIQUE key has a
      // NULL (08 DE-03). A deleted row has no key either and stays silent.
      rowEditHint: (key: string) => {
        const row = rows[Number(key)];
        return row && !row.rowKey && row.branch_status !== "deleted"
          ? unidentifiableRowHint
          : undefined;
      },
      editingCell,
      onEditStart: start,
      onEditCancel: () => {
        const operation = active.current;
        if (operation?.action.kind === "preparing") {
          active.current = undefined;
          operation.controller.abort();
          setPending(undefined);
        }
        if (!operation) setEditing(undefined);
      },
      onEditCommit: (cell: DataCellPosition, value: DataValue) => {
        if (
          !editing ||
          !editingCell ||
          (value !== null && typeof value === "object")
        )
          return;
        void run(
          {
            kind: "saving",
            row: selectionId(editing.row),
            column: cell.column,
          },
          `Couldn't change ${cell.column}.`,
          async (signal) => {
            await update(
              editing.witness,
              cell,
              value === null ? null : String(value),
              signal,
            );
            if (!signal.aborted) setEditing(undefined);
          },
        );
      },
      onSetNull: (cell: DataCellPosition) => start(cell, true),
    },
  };
}
