import type { dataChange } from "@work-system/protocol/data-pulls";
import {
  countDataRows,
  foldedRows,
  retainedRows,
  scopedLife,
} from "@work-system/protocol/data-row-count";
import {
  foldRowChange,
  RowChainConflict,
} from "@work-system/protocol/fold-row-change";
import type { calculatedChange } from "@work-system/protocol/row-edits";
import {
  type calculatedColumnAdd,
  recordedColumnAdd,
} from "@work-system/protocol/table-column-add";
import type { z } from "zod";
import { CommandError } from "../../registry.ts";

function withinRowLimit(count: number) {
  if (count > 10000)
    throw new CommandError(
      "too_many_changes",
      "Data changes are limited to 10,000 rows per branch.",
    );
  return count;
}

export function moveRowCount(
  existing: z.infer<typeof dataChange>[],
  otherRdbRows: number,
) {
  return withinRowLimit(countDataRows(existing) + otherRdbRows);
}

function backfillLives(changes: readonly z.infer<typeof dataChange>[]) {
  const lives = new Set<string>();
  for (const c of changes) {
    if (c.op !== "structure") continue;
    const add = recordedColumnAdd.safeParse(c);
    if (!add.success || !add.data.after.backfill) continue;
    const table = {
      rdbId: c.rdbId,
      schemaName: c.schemaName,
      tableName: add.data.tableName,
      relationOid: add.data.after.relationOid,
    };
    for (const row of add.data.after.backfill.rows) {
      const life = row.originalRowId
        ? `original:${row.originalRowId}`
        : `insert:${row.insertChangeId}`;
      lives.add(scopedLife(table, life));
    }
  }
  return lives;
}

export function checkColumnAddRowLimit(
  existing: z.infer<typeof dataChange>[],
  addition: z.infer<typeof calculatedColumnAdd>,
) {
  if (!addition.after.backfill?.rows.length) return;
  const lives = new Set([
    ...foldedRows(existing).keys(),
    ...backfillLives(existing),
  ]);
  const table = {
    rdbId: addition.rdbId,
    schemaName: addition.schemaName,
    tableName: addition.tableName,
    relationOid: addition.after.relationOid,
  };
  for (const row of addition.after.backfill.rows) {
    const life = row.originalRowId
      ? `original:${row.originalRowId}`
      : `insert:${row.insertChangeId}`;
    lives.add(scopedLife(table, life));
  }
  withinRowLimit(lives.size + retainedRows(existing));
}

// A newly calculated insert has no device ID until local.data.record. The
// other calculated edits carry the identity observed in the preview.
export function checkRowLimit(
  existing: z.infer<typeof dataChange>[],
  edits: z.infer<typeof calculatedChange>[],
) {
  const retained = retainedRows(existing);
  const existingBackfills = backfillLives(existing);
  if (
    existing.length + edits.length + retained + existingBackfills.size <=
    10000
  )
    return;
  const rows = foldedRows(existing);
  const newOriginals = new Set<string>(existingBackfills);
  let inserts = 0;
  for (const edit of edits) {
    if (edit.op === "insert") {
      inserts++;
      continue;
    }
    if (
      edit.op === "update" &&
      Object.entries(edit.after).every(
        ([n, v]) =>
          edit.before[n]?.type === v.type && edit.before[n]?.text === v.text,
      )
    )
      continue;
    const id = scopedLife(
      edit,
      edit.originalRowId
        ? `original:${edit.originalRowId}`
        : `insert:${edit.insertChangeId}`,
    );
    const first = rows.get(id);
    if (!first) {
      newOriginals.add(id);
      continue;
    }
    // The calculated edit is already bound to this row. Counting needs no
    // new recording ID or metadata and must not allocate a device change.
    const next = { ...first, ...edit, primaryKey: first.primaryKey };
    try {
      const folded = foldRowChange(first, next);
      if (folded) rows.set(id, folded);
      else rows.delete(id);
    } catch (e) {
      if (!(e instanceof RowChainConflict)) throw e;
    }
  }
  const combined = new Set([...rows.keys(), ...newOriginals]);
  withinRowLimit(combined.size + inserts + retained);
}
