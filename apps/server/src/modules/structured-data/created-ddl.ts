// 08 DE-09, P-318. A SQL statement that alters, renames, comments on or
// drops a table or schema this branch creates changes that creation, as the
// Structure view changes a CREATE TABLE before it is merged. This file works
// out the new definitions. The caller replaces the recorded creations and the
// rows added to them.
import { newTableDefinition } from "@work-system/protocol/table-create";
import type { z } from "zod";
import { CommandError } from "../../registry.ts";
import {
  type Proposal,
  parseNewTable,
  type SchemaProposal,
} from "../projects/data-pull-table-create.ts";

type Definition = z.infer<typeof newTableDefinition>;
type Column = Definition["columns"][number];
export type CreatedTable = { schema: string; definition: Definition };
export type CreatedEdit = {
  // The new schema and definition of each changed creation, or null when the
  // statement drops it.
  tables: Map<Proposal, CreatedTable | null>;
  // For each changed creation, the current name of each column its recorded
  // rows name, or null when the column was dropped.
  columns: Map<Proposal, Map<string, string | null>>;
  // The schema creation the statement renames (to name) or drops (null).
  schema?: { change: SchemaProposal; name: string | null };
};

const sqlError = (message: string, sqlstate: string) =>
  new CommandError("sql_error", message, 400, { sqlstate });
const dependents = (what: string) =>
  sqlError(
    "cannot drop " + what + " because other objects depend on it",
    "2BP01",
  );

/**
 * Returns undefined when the statement names no table or schema this branch
 * creates. Each change is checked as PostgreSQL checks it, so the batch fails
 * at the statement PostgreSQL would refuse.
 */
export function planCreatedEdit(
  name: string,
  input: Record<string, unknown>,
  restrict: boolean,
  creates: readonly Proposal[],
  schemas: readonly SchemaProposal[],
): CreatedEdit | undefined {
  const schema = String(input.schema);
  const tables = new Map<Proposal, CreatedTable | null>();
  const columns = new Map<Proposal, Map<string, string | null>>();
  const current = (c: Proposal) => {
    const known = tables.get(c);
    if (known !== undefined) return known;
    const definition = newTableDefinition
      .strip()
      .parse(parseNewTable(c).definition);
    return {
      schema: c.schemaName,
      definition: {
        name: definition.name,
        description: definition.description,
        ...(definition.indexes && {
          indexes: definition.indexes.map((i) => ({
            ...i,
            columns: [...i.columns],
          })),
        }),
        columns: definition.columns.map((column) => ({ ...column })),
      },
    };
  };
  const edit = (c: Proposal) => {
    const table = current(c);
    if (!table) throw new Error("A dropped table can't change again.");
    tables.set(c, table);
    return table;
  };
  const columnNames = (c: Proposal) => {
    let names = columns.get(c);
    if (!names) {
      names = new Map(
        parseNewTable(c).definition.columns.map((column) => [
          column.name,
          column.name,
        ]),
      );
      columns.set(c, names);
    }
    return names;
  };
  const find = (schemaName: string, table: string) =>
    creates.findLast((c) => {
      const t = current(c);
      return t && t.schema === schemaName && t.definition.name === table;
    });
  // Every column of another creation that references the table.
  const references = (target: Proposal) => {
    const t = current(target);
    if (!t) return [];
    return creates.flatMap((c) => {
      const other = current(c);
      if (!other) return [];
      return other.definition.columns.flatMap((column) =>
        column.references?.schema === t.schema &&
        column.references.table === t.definition.name
          ? [{ create: c, column }]
          : [],
      );
    });
  };

  if (name === "schema.rename" || name === "schema.drop") {
    const created = schemas.findLast((s) => s.schemaName === schema);
    if (!created) return;
    const inside = creates.filter((c) => current(c)?.schema === schema);
    if (name === "schema.rename") {
      const newName = String(input.newName);
      if (schemas.some((s) => s.schemaName === newName))
        throw sqlError('schema "' + newName + '" already exists', "42P06");
      for (const c of creates)
        for (const column of current(c)?.definition.columns ?? [])
          if (column.references?.schema === schema) {
            edit(c);
          }
      for (const c of creates) {
        const t = tables.get(c);
        if (!t) continue;
        for (const column of t.definition.columns)
          if (column.references?.schema === schema)
            column.references = { ...column.references, schema: newName };
      }
      for (const c of inside) edit(c).schema = newName;
      return { tables, columns, schema: { change: created, name: newName } };
    }
    if (restrict && inside.length) throw dependents("schema " + schema);
    for (const c of creates) {
      if (inside.includes(c)) continue;
      const t = current(c);
      if (!t?.definition.columns.some((x) => x.references?.schema === schema))
        continue;
      // CASCADE drops the foreign keys into the schema's tables.
      for (const column of edit(c).definition.columns)
        if (column.references?.schema === schema) delete column.references;
    }
    for (const c of inside) tables.set(c, null);
    return { tables, columns, schema: { change: created, name: null } };
  }

  const tableName = String(input.table);
  const target = find(schema, tableName);
  if (!target) return;
  const relation = '"' + tableName + '"';
  const column = (n: string) =>
    edit(target).definition.columns.find((c) => c.name === n);
  const missing = (n: string) =>
    sqlError(
      'column "' + n + '" of relation ' + relation + " does not exist",
      "42703",
    );
  const exists = (n: string) =>
    sqlError(
      'column "' + n + '" of relation ' + relation + " already exists",
      "42701",
    );
  const unsupported = (message: string) =>
    new CommandError("invalid_input", message, 400);

  switch (name) {
    case "table.rename": {
      const newName = String(input.newName);
      if (find(schema, newName))
        throw sqlError('relation "' + newName + '" already exists', "42P07");
      for (const { create, column: c } of references(target)) {
        const from = edit(create).definition.columns.find(
          (x) => x.name === c.name,
        );
        if (from?.references)
          from.references = { ...from.references, table: newName };
      }
      edit(target).definition.name = newName;
      return { tables, columns };
    }
    case "table.drop": {
      if (references(target).some((r) => r.create !== target))
        throw dependents("table " + tableName);
      tables.set(target, null);
      return { tables, columns };
    }
    case "comment.set": {
      if (typeof input.column === "string") {
        const c = column(input.column);
        if (!c) throw missing(input.column);
        if (typeof input.description === "string" && input.description)
          c.description = input.description;
        else delete c.description;
        return { tables, columns };
      }
      edit(target).definition.description =
        typeof input.description === "string" ? input.description : "";
      return { tables, columns };
    }
    case "index.create": {
      const d = edit(target).definition;
      const index = String(input.index);
      if (
        creates.some((c) => {
          const t = current(c);
          return (
            t?.schema === schema &&
            (t.definition.name === index ||
              t.definition.indexes?.some((i) => i.name === index))
          );
        })
      )
        throw sqlError('relation "' + index + '" already exists', "42P07");
      if (
        !Array.isArray(input.columns) ||
        !input.columns.every((c) => typeof c === "string" && column(c))
      )
        throw unsupported("Choose valid index columns.");
      d.indexes = [
        ...(d.indexes ?? []),
        { name: index, columns: input.columns.map(String) },
      ];
      return { tables, columns };
    }
    case "index.drop": {
      const d = edit(target).definition;
      d.indexes = d.indexes?.filter((i) => i.name !== input.index);
      return { tables, columns };
    }
    case "table.alter":
      break;
    default:
      return;
  }

  const definition = edit(target).definition;
  if (input.addColumn) {
    const added = newTableDefinition.shape.columns.element.parse(
      input.addColumn,
    );
    if (column(added.name)) throw exists(added.name);
    if (added.primaryKey && definition.columns.some((c) => c.primaryKey))
      throw sqlError(
        "multiple primary keys for table " + relation + " are not allowed",
        "42P16",
      );
    definition.columns.push({ ...added });
    return { tables, columns };
  }
  if (typeof input.dropColumn === "string") {
    const dropped = input.dropColumn;
    if (!column(dropped)) throw missing(dropped);
    if (
      references(target).some(
        ({ column: c }) => c.references?.column === dropped,
      )
    )
      throw dependents("column " + dropped + " of table " + tableName);
    if (definition.columns.length === 1)
      throw unsupported(
        "Keep at least one column in a table this branch creates.",
      );
    if (definition.indexes)
      definition.indexes = definition.indexes.filter(
        (i) => !i.columns.includes(dropped),
      );
    definition.columns = definition.columns.filter((c) => c.name !== dropped);
    const names = columnNames(target);
    for (const [key, value] of names)
      if (value === dropped) names.set(key, null);
    return { tables, columns };
  }
  const columnName = String(input.column);
  const changed = column(columnName);
  if (!changed) throw missing(columnName);
  if (typeof input.newName === "string") {
    const newName = input.newName;
    if (column(newName)) throw exists(newName);
    for (const { create, column: c } of references(target)) {
      if (c.references?.column !== columnName) continue;
      const from = edit(create).definition.columns.find(
        (x) => x.name === c.name,
      );
      if (from?.references)
        from.references = { ...from.references, column: newName };
    }
    for (const index of definition.indexes ?? [])
      index.columns = index.columns.map((c) =>
        c === columnName ? newName : c,
      );
    changed.name = newName;
    const names = columnNames(target);
    for (const [key, value] of names)
      if (value === columnName) names.set(key, newName);
    return { tables, columns };
  }
  const alter = (input.alterColumn ?? {}) as Partial<
    Pick<Column, "type" | "defaultValue" | "nullable">
  >;
  if (alter.type !== undefined) changed.type = alter.type;
  if (alter.defaultValue !== undefined)
    changed.defaultValue = alter.defaultValue;
  if (alter.nullable !== undefined) {
    if (alter.nullable && changed.primaryKey)
      throw sqlError(
        'column "' + columnName + '" is in a primary key',
        "42P16",
      );
    changed.nullable = alter.nullable;
  }
  return { tables, columns };
}
