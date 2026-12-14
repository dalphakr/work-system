import type { z } from "zod";
import type { dataChange } from "./data-pulls.ts";
import {
  foldRowChange,
  isRowChange,
  lifetime,
  RowChainConflict,
  type RowChange,
} from "./fold-row-change.ts";
import { recordedColumnAdd } from "./table-column-add.ts";

type Change = z.infer<typeof dataChange>;
type Table = Pick<
  RowChange,
  "rdbId" | "relationOid" | "schemaName" | "tableName"
>;
export function scopedLife(table: Table, life: string) {
  return JSON.stringify([
    table.rdbId,
    table.schemaName,
    table.tableName,
    table.relationOid,
    life,
  ]);
}

export function retainedRows(changes: readonly Change[]) {
  return changes.reduce(
    (n, c) =>
      n +
      (c.op === "structure" && c.keptValues?.kind === "rows"
        ? c.keptValues.rows.length
        : 0),
    0,
  );
}

export function foldedRows(existing: readonly Change[]) {
  const rows = new Map<string, RowChange>();
  for (const row of existing) {
    if (!isRowChange(row)) continue;
    const id = scopedLife(row, lifetime(row) ?? row.id);
    const first = rows.get(id);
    if (!first) {
      rows.set(id, row);
      continue;
    }
    try {
      const folded = foldRowChange(first, row);
      if (folded) rows.set(id, folded);
      else rows.delete(id);
    } catch (e) {
      if (!(e instanceof RowChainConflict)) throw e;
    }
  }
  return rows;
}

// DV-09: count a branch in replay order. Keys without lifetime evidence cannot
// identify two records, even if every stored value agrees. Generated column
// backfills (P-285) share each backfilled row's lifetime on that table.
export function countDataRows(changes: readonly Change[]) {
  const lives = new Set(foldedRows(changes).keys());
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
  return lives.size + retainedRows(changes);
}
