import {
  parsedSchemaDrop,
  parsedSchemaRename,
} from "@work-system/protocol/schema-edit";
import { recordedTableDrop } from "@work-system/protocol/table-drop";
import { parsedRename } from "@work-system/protocol/table-rename";
import type { Change } from "./device-edits";

export type TableName = { schema: string; table: string };

/** A rename of the table itself, as opposed to one of its columns. */
export function tableRename(change: Change) {
  const rename = parsedRename(change);
  return rename && rename.before.columnNumber === undefined
    ? rename
    : undefined;
}

/**
 * The name an original schema has on a data branch, or undefined when the
 * branch deletes it (08 DV-01).
 */
export function branchSchemaName(
  changes: readonly Change[],
  rdb: string,
  schema: string,
) {
  let current: string | undefined = schema;
  for (const change of changes) {
    if (
      change.rdbId !== rdb ||
      change.op !== "structure" ||
      change.schemaName !== current
    )
      continue;
    const rename = parsedSchemaRename(change);
    if (rename) current = rename.after.name;
    else if (parsedSchemaDrop(change)) current = undefined;
  }
  return current;
}

/** The original name of a schema the branch shows as `schema`. */
export function originalSchemaName(
  changes: readonly Change[],
  rdb: string,
  schema: string,
) {
  let current = schema;
  for (const change of changes.toReversed()) {
    const rename = change.rdbId === rdb && parsedSchemaRename(change);
    if (rename && rename.after.name === current) current = rename.schemaName;
  }
  return current;
}

/**
 * The name an original table has on a data branch, or undefined when the
 * branch deletes it or its schema (08 DV-01). Changes name the table as the
 * branch had it when they were recorded.
 */
export function branchTableName(
  changes: readonly Change[],
  rdb: string,
  address: TableName,
): TableName | undefined {
  const current = { ...address };
  for (const change of changes) {
    if (
      change.rdbId !== rdb ||
      change.op !== "structure" ||
      change.schemaName !== current.schema
    )
      continue;
    const schemaRename = parsedSchemaRename(change);
    if (schemaRename) {
      current.schema = schemaRename.after.name;
      continue;
    }
    if (parsedSchemaDrop(change)) return undefined;
    if (!("tableName" in change) || change.tableName !== current.table)
      continue;
    if (recordedTableDrop.safeParse(change).success) return undefined;
    const rename = tableRename(change);
    if (rename) current.table = rename.after.name;
  }
  return current;
}

/** The original name of a table the branch shows at `address`. */
export function originalTableName(
  changes: readonly Change[],
  rdb: string,
  address: TableName,
): TableName {
  const current = { ...address };
  for (const change of changes.toReversed()) {
    if (change.rdbId !== rdb) continue;
    const schemaRename = parsedSchemaRename(change);
    if (schemaRename?.after.name === current.schema) {
      current.schema = schemaRename.schemaName;
      continue;
    }
    const rename = tableRename(change);
    if (
      rename?.after.name === current.table &&
      rename.schemaName === current.schema
    )
      current.table = rename.before.name;
  }
  return current;
}
