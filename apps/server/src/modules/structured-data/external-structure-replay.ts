// 08 DX-05, P-311. An Issue branch's structure changes to an external table,
// replayed on its copy in the isolated PG so that branch rows show the
// branch's columns. Descriptions and indexes don't change the rows read.
import { type CreateScratchTable, quote } from "@work-system/db/row-preview";
import type { dataChange } from "@work-system/protocol/data-pulls";
import type { z } from "zod";
import {
  isColumnAdd,
  isColumnAlteration,
  isColumnDrop,
  isColumnRename,
  isTableRename,
} from "../projects/data-pull-table-create.ts";
import {
  checkedExpression,
  checkedType,
  columnClause,
} from "./external-structure.ts";

type Change = z.infer<typeof dataChange>;
type Scratch = Parameters<CreateScratchTable>[1];

/**
 * Names the table had on this branch, from its original name to the name in
 * `table`. Changes recorded under any of them belong to the table.
 */
export function externalTableNames(
  changes: readonly Change[],
  rdb: string,
  target: { schema: string; table: string },
) {
  const names = [target.table];
  for (const c of [...changes].sort((a, b) => b.seq - a.seq)) {
    if (c.rdbId !== rdb || !isTableRename(c)) continue;
    if (c.schemaName !== target.schema) continue;
    if (c.after.name === names[0]) names.unshift(c.before.name);
  }
  return names;
}

/** Runs the branch's column changes on the copy, in recorded order. */
export async function replayExternalStructure(
  scratch: Scratch,
  relation: string,
  changes: readonly Change[],
  signal: AbortSignal,
) {
  // Enum types of the copy live in public like the definition it came from.
  await scratch`set local search_path=pg_catalog,public`.signal(signal);
  try {
    for (const c of [...changes].sort((a, b) => a.seq - b.seq)) {
      const statement = structureStatement(c, relation);
      if (statement) await scratch.unsafe(statement).signal(signal);
    }
  } finally {
    await scratch`set local search_path=pg_catalog,pg_temp`.signal(signal);
  }
}

function structureStatement(c: Change, relation: string) {
  if (isColumnAdd(c)) {
    // References point at tables the copy doesn't have.
    const { references: _references, ...column } = c.after.column;
    return `alter table ${relation} add column ${columnClause(column, [])}`;
  }
  if (isColumnDrop(c))
    return `alter table ${relation} drop column ${quote(c.before.column.name)}`;
  if (isColumnRename(c))
    return `alter table ${relation} rename column ${quote(c.before.name)} to ${quote(c.after.name)}`;
  if (!isColumnAlteration(c)) return;
  const { before, after } = c;
  const name = quote(after.column.name);
  const actions = [];
  if (before.column.type !== after.column.type) {
    const type = checkedType(after.column.type);
    actions.push(`alter column ${name} type ${type} using ${name}::${type}`);
  }
  if (before.column.defaultValue !== after.column.defaultValue)
    actions.push(
      after.column.defaultValue === null
        ? `alter column ${name} drop default`
        : `alter column ${name} set default (${checkedExpression(after.column.defaultValue)})`,
    );
  if (before.column.nullable !== after.column.nullable)
    actions.push(
      `alter column ${name} ${after.column.nullable ? "drop" : "set"} not null`,
    );
  return `alter table ${relation} ${actions.join(", ")}`;
}
