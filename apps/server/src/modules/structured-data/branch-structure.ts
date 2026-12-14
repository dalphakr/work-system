import type { dataChange } from "@work-system/protocol/data-pulls";
import type { OriginalTableDescription } from "@work-system/protocol/rdb-structure";
import { recordedSchemaCreate } from "@work-system/protocol/schema-create";
import {
  parsedSchemaDrop,
  parsedSchemaRename,
} from "@work-system/protocol/schema-edit";
import { recordedColumnAdd } from "@work-system/protocol/table-column-add";
import {
  recordedColumnAlteration,
  recordedColumnTypeChange,
} from "@work-system/protocol/table-column-alter";
import {
  recordedColumnDrop,
  recordedColumnNarrow,
  recordedColumnRestore,
  recordedNarrowRestore,
} from "@work-system/protocol/table-column-drop";
import { calculatedTableComment } from "@work-system/protocol/table-comment";
import { calculatedTableCreate } from "@work-system/protocol/table-create";
import {
  recordedTableDrop,
  recordedTableRestore,
  type tableArchive,
} from "@work-system/protocol/table-drop";
import { recordedTableIndex } from "@work-system/protocol/table-index";
import { parsedRename } from "@work-system/protocol/table-rename";
import type { z } from "zod";

type Change = z.infer<typeof dataChange>;
type Description = OriginalTableDescription;
type Column = Description["columns"][number];
export type CatalogTable = {
  oid: number;
  name: string;
  kind: Description["kind"];
  description: string | null;
  estimated_rows: number | null;
};
export type BranchTable = {
  /** Which table this is across renames: its original address or the change that made it. */
  key: string;
  oid: number | null;
  name: string;
  kind: Description["kind"];
  description: string | null;
  estimated_rows: number | null;
  added: boolean;
  /** The original address of a table the branch keeps. */
  source?: { schema: string; table: string };
  /** The tracked table's definition, changed along the branch. */
  detail?: Description;
};
export type BranchCatalog = Map<string, Map<string, BranchTable>>;

const tableComment = calculatedTableComment.omit({ branch: true }).strip();
const newTable = calculatedTableCreate.shape.after;

const originalKey = (schema: string, table: string) =>
  JSON.stringify(["original", schema, table]);

function createdDetail(
  schema: string,
  definition: z.infer<typeof newTable>,
): Description {
  return {
    schema,
    name: definition.name,
    kind: "table",
    description: definition.description || null,
    columns: definition.columns.map((column) => ({
      name: column.name,
      type: column.type,
      default_value: column.defaultValue || null,
      nullable: column.nullable,
      primary_key: column.primaryKey,
      unique: column.unique,
      description: null,
    })),
    indexes: [],
    constraints: definition.columns.flatMap((column) =>
      column.references ? [foreignKey(definition.name, column)] : [],
    ),
    view_definition: null,
    linked_entities: [],
  };
}

function foreignKey(
  table: string,
  column: z.infer<typeof newTable>["columns"][number],
): Description["constraints"][number] {
  const target = column.references;
  if (!target) throw new Error("Missing column reference.");
  return {
    name: `${table}_${column.name}_fkey`,
    kind: "foreign key",
    columns: [column.name],
    definition: "",
    references: {
      schema: target.schema,
      table: target.table,
      columns: [target.column],
      on_delete: target.onDelete,
      on_update: "NO ACTION",
    },
  };
}

function restoredDetail(
  schema: string,
  name: string,
  archive: z.infer<typeof tableArchive>,
): Description {
  const keyed = (column: string, primary: boolean) =>
    archive.keys.some(
      (key) =>
        key.primary === primary &&
        key.columns.includes(column) &&
        (primary || key.columns.length === 1),
    );
  return {
    schema,
    name,
    kind: "table",
    description: archive.description,
    columns: archive.columns.map((column) => ({
      name: column.name,
      type: column.type,
      default_value: column.defaultValue,
      nullable: column.nullable,
      primary_key: keyed(column.name, true),
      unique: keyed(column.name, false),
      description: column.description,
    })),
    indexes: (archive.indexes ?? []).map((index) => ({
      name: index.name,
      method: "btree",
      unique: false,
      primary: false,
      columns: index.columns,
      definition: "",
    })),
    constraints: archive.keys.map((key) => ({
      name: key.name,
      kind: key.primary ? "primary key" : "unique",
      columns: key.columns,
      definition: "",
      references: null,
    })),
    view_definition: null,
    linked_entities: [],
  };
}

function renameColumn(detail: Description, from: string, to: string) {
  const renamed = (names: string[]) => names.map((n) => (n === from ? to : n));
  for (const column of detail.columns)
    if (column.name === from) column.name = to;
  for (const index of detail.indexes) index.columns = renamed(index.columns);
  for (const constraint of detail.constraints)
    constraint.columns = renamed(constraint.columns);
}

function dropColumn(detail: Description, name: string) {
  detail.columns = detail.columns.filter((column) => column.name !== name);
  detail.indexes = detail.indexes.filter((i) => !i.columns.includes(name));
  detail.constraints = detail.constraints.filter(
    (c) => !c.columns.includes(name),
  );
}

function changeColumn(
  detail: Description,
  name: string,
  patch: Partial<Column>,
) {
  const column = detail.columns.find((c) => c.name === name);
  if (column) Object.assign(column, patch);
}

// A change to one table's columns, description or indexes, applied to the
// definition this read follows.
function changeDetail(table: BranchTable, change: Change) {
  const comment = tableComment.safeParse(change);
  if (comment.success) {
    const { column, description } = comment.data.after;
    if (!column) table.description = description;
    if (!table.detail) return;
    if (column) changeColumn(table.detail, column.name, { description });
    else table.detail.description = description;
    return;
  }
  const detail = table.detail;
  if (!detail) return;
  const rename = parsedRename(change);
  if (rename) {
    renameColumn(detail, rename.before.name, rename.after.name);
    return;
  }
  const drop = recordedColumnDrop.safeParse(change);
  if (drop.success) {
    dropColumn(detail, drop.data.before.column.name);
    return;
  }
  const narrow =
    recordedColumnNarrow.safeParse(change).data ??
    recordedNarrowRestore.safeParse(change).data;
  if (narrow) {
    changeColumn(detail, narrow.after.column.name, {
      type: narrow.after.column.type,
    });
    return;
  }
  const restore = recordedColumnRestore.safeParse(change);
  if (restore.success) {
    const column = restore.data.after.column;
    detail.columns.push({
      name: column.name,
      type: column.type,
      default_value: column.defaultValue,
      nullable: column.nullable,
      primary_key: false,
      unique: false,
      description: column.description,
    });
    return;
  }
  const alteration =
    recordedColumnAlteration.safeParse(change).data ??
    recordedColumnTypeChange.safeParse(change).data;
  if (alteration) {
    const { name, type, defaultValue, nullable } = alteration.after.column;
    changeColumn(detail, name, {
      type,
      default_value: defaultValue,
      nullable,
    });
    return;
  }
  const add = recordedColumnAdd.safeParse(change);
  if (add.success) {
    const column = add.data.after.column;
    detail.columns.push({
      name: column.name,
      type: column.type,
      default_value: column.defaultValue || null,
      nullable: column.nullable,
      primary_key: column.primaryKey,
      unique: column.unique,
      description: null,
    });
    if (column.references)
      detail.constraints.push(foreignKey(detail.name, column));
    return;
  }
  const index = recordedTableIndex.safeParse(change);
  if (index.success) {
    const { before, after } = index.data;
    if (after.index)
      detail.indexes.push({
        name: after.index.name,
        method: "btree",
        unique: false,
        primary: false,
        columns: after.index.columns,
        definition: "",
      });
    else if (before.index) {
      const removed = before.index.name;
      detail.indexes = detail.indexes.filter((i) => i.name !== removed);
    }
  }
}

/**
 * 08 DA-05, DV-01: the schemas and tables of the built-in database on a data
 * branch. Its changes are replayed over the original catalog in recorded
 * order, each naming its schema and table as the branch had them then.
 * With `track`, the table with that key also carries its definition along
 * the branch: `original` is an original table's description.
 */
export function branchCatalog(
  schemas: readonly { name: string; tables: readonly CatalogTable[] }[],
  changes: readonly Change[],
  rdb: string,
  track?: { key: string; original?: Description },
): BranchCatalog {
  const catalog: BranchCatalog = new Map(
    schemas.map((schema) => [
      schema.name,
      new Map(
        schema.tables.map((table) => {
          const key = originalKey(schema.name, table.name);
          const entry: BranchTable = {
            ...table,
            key,
            added: false,
            source: { schema: schema.name, table: table.name },
          };
          if (track?.key === key && track.original)
            entry.detail = structuredClone(track.original);
          return [table.name, entry];
        }),
      ),
    ]),
  );
  for (const change of changes) {
    if (change.rdbId !== rdb || change.op !== "structure") continue;
    if (change.targetKind === "schema") {
      if (recordedSchemaCreate.safeParse(change).success) {
        if (!catalog.has(change.schemaName))
          catalog.set(change.schemaName, new Map());
        continue;
      }
      const rename = parsedSchemaRename(change);
      const tables = catalog.get(change.schemaName);
      if (rename && tables) {
        catalog.delete(change.schemaName);
        catalog.set(rename.after.name, tables);
      } else if (parsedSchemaDrop(change)) catalog.delete(change.schemaName);
      continue;
    }
    const tables = catalog.get(change.schemaName);
    if (change.targetKind !== "table" || !tables || !change.tableName) continue;
    const created =
      change.before === null && !change.keptValues
        ? newTable.safeParse(change.after)
        : undefined;
    if (created?.success) {
      const key = JSON.stringify(["created", change.id]);
      tables.set(change.tableName, {
        key,
        oid: null,
        name: change.tableName,
        kind: "table",
        description: created.data.description || null,
        estimated_rows: null,
        added: true,
        ...(track?.key === key && {
          detail: createdDetail(change.schemaName, created.data),
        }),
      });
      continue;
    }
    const restored = recordedTableRestore.safeParse(change);
    if (restored.success) {
      const key = JSON.stringify(["restored", change.id]);
      tables.set(change.tableName, {
        key,
        oid: null,
        name: change.tableName,
        kind: "table",
        description: restored.data.after.description,
        estimated_rows: null,
        added: true,
        ...(track?.key === key && {
          detail: restoredDetail(
            change.schemaName,
            change.tableName,
            restored.data.after,
          ),
        }),
      });
      continue;
    }
    const table = tables.get(change.tableName);
    if (!table) continue;
    if (recordedTableDrop.safeParse(change).success) {
      tables.delete(change.tableName);
      continue;
    }
    const rename = parsedRename(change);
    if (rename && rename.before.columnNumber === undefined) {
      tables.delete(change.tableName);
      table.name = rename.after.name;
      if (table.detail) table.detail.name = rename.after.name;
      tables.set(rename.after.name, table);
      continue;
    }
    changeDetail(table, change);
  }
  return catalog;
}
