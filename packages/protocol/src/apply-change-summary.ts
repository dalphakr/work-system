import type { z } from "zod";
import type { applyDeletion } from "./data-apply.ts";
import type { dataChange } from "./data-pulls.ts";
import { recordedSchemaCreate } from "./schema-create.ts";
import { parsedSchemaDrop, parsedSchemaRename } from "./schema-edit.ts";
import { recordedColumnAdd } from "./table-column-add.ts";
import {
  recordedColumnAlteration,
  recordedColumnTypeChange,
} from "./table-column-alter.ts";
import {
  recordedColumnDrop,
  recordedColumnNarrow,
  recordedColumnRestore,
  recordedNarrowRestore,
} from "./table-column-drop.ts";
import { tableCommentState } from "./table-comment.ts";
import { calculatedTableCreate } from "./table-create.ts";
import { recordedTableDrop } from "./table-drop.ts";
import { recordedTableIndex } from "./table-index.ts";
import { parsedRename } from "./table-rename.ts";
import { parsedViewChange, type ViewState } from "./view-ddl.ts";

type Change = z.output<typeof dataChange>;
type ApplyDeletion = z.output<typeof applyDeletion>;

const viewName = (view: ViewState) => `${view.schema}.${view.name}`;

function viewChangeLine(before: ViewState, after: ViewState) {
  if (before.schema !== after.schema || before.name !== after.name)
    return `Rename view ${viewName(before)} to ${viewName(after)}`;
  if (
    before.query === after.query &&
    before.options.join() === after.options.join() &&
    before.columns.every(
      (column, i) =>
        column.name === after.columns[i]?.name &&
        column.type === after.columns[i]?.type,
    ) &&
    before.columns.length === after.columns.length
  )
    return `Change the description of view ${viewName(after)}`;
  return `Replace view ${viewName(after)}`;
}

function isTableCreateChange(change: Extract<Change, { op: "structure" }>) {
  if (
    change.targetKind !== "table" ||
    change.before !== null ||
    change.keptValues !== undefined ||
    !change.tableName ||
    change.name !== change.tableName
  )
    return false;
  const { data } = calculatedTableCreate.shape.after.safeParse(change.after);
  return (
    data?.name === change.tableName &&
    new Set(data.columns.map((column) => column.name)).size ===
      data.columns.length
  );
}

function isTableDescriptionChange(
  change: Extract<Change, { op: "structure" }>,
) {
  if (
    change.targetKind !== "table" ||
    !change.tableName ||
    change.name !== change.tableName ||
    change.keptValues !== undefined
  )
    return false;
  const before = tableCommentState.safeParse(change.before).data;
  const after = tableCommentState.safeParse(change.after).data;
  return (
    before &&
    after &&
    !before.column &&
    !after.column &&
    before.relationOid === after.relationOid &&
    before.definitionHash === after.definitionHash
  );
}

/**
 * The Apply changes Dialog lines for the structure changes and deleted rows
 * being applied to the original branch (08 DE-08, DE-09, DE-14).
 */
export function applyChangeSummary(changes: readonly Change[]) {
  const structureChanges: string[] = [];
  const irreversible: string[] = [];
  const deletions: ApplyDeletion[] = [];
  const droppedSchemas = new Set(
    changes.flatMap((change) => {
      const drop = parsedSchemaDrop(change);
      return drop ? [drop.schemaName] : [];
    }),
  );
  // 08 DE-09. Rows an SQL statement without WHERE, or TRUNCATE, changed are
  // listed by table apart from the other deleted rows.
  const wholeTables = new Map<
    string,
    { table: string; op: "update" | "delete"; rows: number }
  >();
  let deletedRows = 0;
  for (const change of changes) {
    if (change.op !== "update" && change.op !== "delete") continue;
    if (!change.wholeTable?.includes(change.op)) {
      if (change.op === "delete") deletedRows++;
      continue;
    }
    const table = `${change.schemaName}.${change.tableName}`;
    const key = `${change.op} ${table}`;
    const entry = wholeTables.get(key) ?? { table, op: change.op, rows: 0 };
    entry.rows++;
    wholeTables.set(key, entry);
  }
  for (const change of changes) {
    if (change.op !== "structure") continue;
    const view = parsedViewChange(change);
    if (view) {
      if (view.before && view.after)
        structureChanges.push(viewChangeLine(view.before, view.after));
      else if (view.after)
        structureChanges.push(`Create view ${viewName(view.after)}`);
      else if (view.before)
        irreversible.push(`Delete view ${viewName(view.before)}`);
      continue;
    }
    const schema = change.schemaName ?? "";
    const table = `${schema}.${change.tableName ?? change.name}`;
    const created = recordedSchemaCreate.safeParse(change);
    const schemaRename = parsedSchemaRename(change);
    const schemaDrop = parsedSchemaDrop(change);
    const tableDrop = recordedTableDrop.safeParse(change);
    const columnAdd = recordedColumnAdd.safeParse(change);
    const columnDrop = recordedColumnDrop.safeParse(change);
    const columnRestore = recordedColumnRestore.safeParse(change);
    const narrow = recordedColumnNarrow.safeParse(change);
    const narrowRestore = recordedNarrowRestore.safeParse(change);
    const typeChange = recordedColumnTypeChange.safeParse(change);
    const alteration = recordedColumnAlteration.safeParse(change);
    const index = recordedTableIndex.safeParse(change);
    const rename = parsedRename(change);
    if (created.success) structureChanges.push(`Create schema ${schema}`);
    else if (schemaRename)
      structureChanges.push(
        `Rename schema ${schemaRename.before.name} to ${schemaRename.after.name}`,
      );
    else if (schemaDrop) {
      const tables = changes.filter(
        (other) =>
          other.op === "structure" &&
          other.schemaName === schema &&
          recordedTableDrop.safeParse(other).success,
      ).length;
      irreversible.push(
        tables === 0
          ? `Delete schema ${schema}`
          : tables === 1
            ? `Delete schema ${schema} and its table`
            : `Delete schema ${schema} and its ${tables} tables`,
      );
      deletions.push({ kind: "schema", name: schema });
    } else if (tableDrop.success) {
      // A dropped schema's line already names its tables.
      if (droppedSchemas.has(schema)) continue;
      irreversible.push(`Delete table ${table}`);
      deletions.push({
        kind: "table",
        name: change.tableName ?? change.name,
        target: table,
      });
    } else if (isTableCreateChange(change))
      structureChanges.push(`Create table ${table}`);
    else if (columnAdd.success)
      structureChanges.push(
        `Add column ${columnAdd.data.after.column.name} to ${table}`,
      );
    else if (columnDrop.success)
      irreversible.push(
        `Drop column ${columnDrop.data.before.column.name} from ${table}`,
      );
    else if (narrow.success)
      irreversible.push(
        `Change column ${narrow.data.before.column.name} in ${table} from ${narrow.data.before.column.type} to ${narrow.data.after.column.type}`,
      );
    else if (narrowRestore.success)
      structureChanges.push(
        `Change column ${narrowRestore.data.after.column.name} in ${table} from ${narrowRestore.data.before.column.type} to ${narrowRestore.data.after.column.type}`,
      );
    else if (columnRestore.success)
      structureChanges.push(
        `Restore column ${columnRestore.data.after.column.name} to ${table}`,
      );
    else if (typeChange.success)
      structureChanges.push(
        `Change column ${typeChange.data.before.column.name} in ${table} from ${typeChange.data.before.column.type} to ${typeChange.data.after.column.type}`,
      );
    else if (alteration.success)
      structureChanges.push(
        `Change column ${alteration.data.before.column.name} in ${table}`,
      );
    else if (index.success)
      structureChanges.push(
        index.data.after.index
          ? `Create index ${index.data.after.index.name} on ${table}`
          : `Delete index ${index.data.before.index?.name} from ${table}`,
      );
    else if (rename)
      structureChanges.push(
        rename.before.columnNumber === undefined
          ? `Rename table ${table} to ${rename.after.name}`
          : `Rename column ${rename.before.name} in ${table} to ${rename.after.name}`,
      );
    else if (isTableDescriptionChange(change))
      structureChanges.push(`Change the description of ${table}`);
    else structureChanges.push(`Change ${table}`);
  }
  if (deletedRows)
    irreversible.push(
      `Delete ${deletedRows} ${deletedRows === 1 ? "row" : "rows"}`,
    );
  for (const { table, op, rows } of wholeTables.values())
    irreversible.push(
      rows === 1
        ? `${op === "update" ? "Update" : "Delete"} all rows in ${table} (1 row)`
        : `${op === "update" ? "Update" : "Delete"} all ${rows} rows in ${table}`,
    );
  return { structureChanges, irreversible, deletions };
}
