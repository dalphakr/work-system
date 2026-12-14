import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ExternalSession } from "@work-system/db/external-rdb";
import { quote } from "@work-system/db/row-preview";
import type { dataChange, keptValues } from "@work-system/protocol/data-pulls";
import type { columnDefinition } from "@work-system/protocol/table-column-add";
import {
  missingExternalRestoreEvidence,
  tableArchive,
} from "@work-system/protocol/table-drop";
import type { z } from "zod";
import { CommandError } from "../../registry.ts";
import {
  isColumnAdd,
  isColumnAlteration,
  isColumnDrop,
  isColumnNarrow,
  isColumnRename,
  isColumnRestore,
  isIndexCreate,
  isIndexDrop,
  isNarrowRestore,
  isNewSchema,
  isNewTable,
  isSchemaEdit,
  isTableComment,
  isTableDrop,
  isTableRename,
  isTableRestore,
  parseNewTable,
  type TableDrop,
  type TableRestore,
} from "../projects/data-pull-table-create.ts";

import { inspectExternalDrop } from "./external-drop-archive.ts";

// Structure changes of a member-connected PostgreSQL RDB (08 DX-05, DE-07, P-311).
// The external database itself checks each change inside one transaction:
// a calculation rolls it back (DV-08), a merge or Original Apply commits it
// (DR-15, DE-14). Records use the built-in RDB's change formats.

type Tx = ExternalSession["tx"];
type Change = z.infer<typeof dataChange>;
type StructureChange = Extract<Change, { op: "structure" }>;
export type KeptRow = Extract<
  z.infer<typeof keptValues>,
  { kind: "rows" }
>["rows"][number];
export type ColumnDefinition = z.infer<typeof columnDefinition>;
/** What a deletion kept (DH-03). A table deletion also keeps the table it removed. */
export type KeptSource = {
  rows: readonly KeptRow[];
  table?: TableDrop["before"];
};

export type ExternalColumn = {
  name: string;
  number: number;
  type: string;
  nullable: boolean;
  defaultValue: string | null;
  description: string | null;
  identity: "" | "a" | "d";
  generated: string;
};
export type ExternalIndex = {
  name: string;
  oid: number;
  columns: (string | null)[];
  unique: boolean;
  primary: boolean;
  constraint: boolean;
};
export type ExternalTableDefinition = {
  oid: number;
  schema: string;
  name: string;
  description: string | null;
  owned: boolean;
  acl: string;
  columns: ExternalColumn[];
  indexes: ExternalIndex[];
  constraints: { name: string; kind: string; definition: string }[];
};

/**
 * A recorded change no longer matches the external database. As a
 * CommandError it leaves the external transaction unchanged and reads as a
 * merge conflict where nothing more specific applies.
 */
export class ExternalStructureConflict extends CommandError {
  constructor(
    readonly changeId: string,
    message = "Conflicts with original data",
  ) {
    super("not_mergeable", message, 409);
  }
}

export const structureForbidden = () =>
  new CommandError(
    "forbidden",
    "This database connection can't change the table structure.",
    403,
  );

export const schemaForbidden = () =>
  new CommandError(
    "forbidden",
    "This database connection can't change the schema.",
    403,
  );

/** Tables changed in this transaction keep the definition they had when first seen. */
export type ExternalStructureState = {
  includedSchemas: readonly string[];
  baselines: Map<number, string>;
  /** What a column or table deletion kept, by the deletion's change ID (DH-03). */
  kept: Map<string, KeptSource>;
};

export async function prepareStructureTransaction(tx: Tx) {
  await tx`select pg_catalog.set_config('lock_timeout','3s',true)`;
}

/**
 * The registration's shown schemas after these changes (08 DX-03): a new
 * schema joins the list, a renamed one keeps its place under the new name and
 * a deleted one leaves it.
 */
export function followSchemaChanges(
  schemas: readonly string[],
  changes: readonly Change[],
) {
  let next = [...schemas];
  for (const change of changes) {
    if (isNewSchema(change))
      next = [
        ...next.filter((s) => s !== change.schemaName),
        change.schemaName,
      ];
    else if (isSchemaEdit(change)) {
      const after = change.after;
      next = after
        ? next.map((s) => (s === change.schemaName ? after.name : s))
        : next.filter((s) => s !== change.schemaName);
    }
  }
  return next;
}

/** The schema renames of these changes, in order. */
export function schemaRenames(changes: readonly Change[]) {
  return changes.flatMap((change) =>
    isSchemaEdit(change) && change.after
      ? [{ from: change.schemaName, to: change.after.name }]
      : [],
  );
}

export type ExternalSchema = {
  oid: number;
  owned: boolean;
  /** The connection may create schemas in this database. */
  creatable: boolean;
  tables: string[];
  /** Views, routines, types and other objects that a drop doesn't remove. */
  other: boolean;
};

// The same contents check as the built-in RDB's schema drop (08 DE-07).
export async function readExternalSchema(
  tx: Tx,
  name: string,
): Promise<ExternalSchema | undefined> {
  const [row] = await tx<ExternalSchema[]>`
    select n.oid::int8::float8 as oid,pg_catalog.pg_has_role(n.nspowner,'USAGE') as owned,
      pg_catalog.has_database_privilege(pg_catalog.current_database(),'CREATE') as creatable,
      array(select r.relname::text from pg_catalog.pg_class r where r.relnamespace=n.oid and r.relkind='r'
        order by r.relname::text collate "C") as tables,
      exists(select from pg_catalog.pg_class r where r.relnamespace=n.oid and r.relkind not in ('r','i','S','t'))
      or exists(select from pg_catalog.pg_class s where s.relnamespace=n.oid and s.relkind='S' and not exists(
        select from pg_catalog.pg_depend d where d.classid='pg_catalog.pg_class'::pg_catalog.regclass and d.objid=s.oid and d.deptype in ('a','i')))
      or exists(select from pg_catalog.pg_proc p where p.pronamespace=n.oid)
      or exists(select from pg_catalog.pg_type t where t.typnamespace=n.oid and t.typrelid=0 and not exists(
        select from pg_catalog.pg_type e where e.oid=t.typelem and e.typrelid<>0))
      or exists(select from pg_catalog.pg_operator o where o.oprnamespace=n.oid)
      or exists(select from pg_catalog.pg_collation o where o.collnamespace=n.oid)
      or exists(select from pg_catalog.pg_conversion o where o.connamespace=n.oid)
      or exists(select from pg_catalog.pg_opfamily o where o.opfnamespace=n.oid)
      or exists(select from pg_catalog.pg_ts_config o where o.cfgnamespace=n.oid)
      or exists(select from pg_catalog.pg_ts_dict o where o.dictnamespace=n.oid)
      or exists(select from pg_catalog.pg_statistic_ext o where o.stxnamespace=n.oid) as other
    from pg_catalog.pg_namespace n where n.nspname=${name}`;
  return row;
}

// 08 DE-07 on an external RDB: CREATE SCHEMA needs the database's CREATE
// privilege, a rename needs it and ownership, a drop needs ownership. The
// approved table drops of the same change have emptied a dropped schema.
async function applyExternalSchemaChange(
  tx: Tx,
  state: ExternalStructureState,
  change: StructureChange,
) {
  if (isNewSchema(change)) {
    const [database] = await tx<{ creatable: boolean }[]>`
      select pg_catalog.has_database_privilege(pg_catalog.current_database(),'CREATE') as creatable`;
    if (await readExternalSchema(tx, change.schemaName))
      throw new ExternalStructureConflict(change.id);
    if (!database?.creatable) throw schemaForbidden();
    await runDDL(tx, `create schema ${quote(change.schemaName)}`);
  } else if (isSchemaEdit(change)) {
    if (!state.includedSchemas.includes(change.schemaName))
      throw new ExternalStructureConflict(change.id);
    const schema = await readExternalSchema(tx, change.schemaName);
    if (!schema || schema.oid !== change.before.oid)
      throw new ExternalStructureConflict(change.id);
    if (!schema.owned) throw schemaForbidden();
    if (change.after) {
      if (!schema.creatable) throw schemaForbidden();
      if (await readExternalSchema(tx, change.after.name))
        throw new ExternalStructureConflict(change.id);
      await runDDL(
        tx,
        `alter schema ${quote(change.schemaName)} rename to ${quote(change.after.name)}`,
      );
    } else {
      if (schema.tables.length || schema.other)
        throw new ExternalStructureConflict(change.id);
      await runDDL(tx, `drop schema ${quote(change.schemaName)}`);
    }
  } else
    throw new CommandError(
      "invalid_input",
      "Choose supported external structure changes.",
    );
  state.includedSchemas = followSchemaChanges(state.includedSchemas, [change]);
}

export async function readExternalTable(
  tx: Tx,
  target: { oid: number } | { schema: string; table: string },
): Promise<ExternalTableDefinition | undefined> {
  const where =
    "oid" in target
      ? tx`c.oid=${target.oid}::oid`
      : tx`n.nspname=${target.schema} and c.relname=${target.table}`;
  const [row] = await tx<
    {
      oid: number;
      schema: string;
      name: string;
      description: string | null;
      owned: boolean;
      acl: string;
      columns: string;
      indexes: string;
      constraints: string;
    }[]
  >`select c.oid::int8::float8 as oid,n.nspname::text as schema,c.relname::text as name,
    pg_catalog.obj_description(c.oid,'pg_class') as description,
    pg_catalog.pg_has_role(c.relowner,'USAGE') as owned,coalesce(c.relacl::text,'') as acl,
    coalesce((select pg_catalog.json_agg(pg_catalog.json_build_object('name',a.attname,'number',a.attnum,
        'type',pg_catalog.format_type(a.atttypid,a.atttypmod),'nullable',not a.attnotnull,
        'defaultValue',pg_catalog.pg_get_expr(d.adbin,d.adrelid),'description',pg_catalog.col_description(c.oid,a.attnum),
        'identity',a.attidentity,'generated',a.attgenerated) order by a.attnum)
      from pg_catalog.pg_attribute a left join pg_catalog.pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
      where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped),'[]')::text as columns,
    coalesce((select pg_catalog.json_agg(pg_catalog.json_build_object('name',ic.relname,'oid',ic.oid::int8,
        'columns',array(select a.attname from unnest(i.indkey) with ordinality k(num,pos)
          left join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum=k.num order by k.pos),
        'unique',i.indisunique,'primary',i.indisprimary,
        'constraint',exists(select from pg_catalog.pg_constraint k where k.conindid=i.indexrelid and k.conrelid=c.oid))
        order by ic.relname)
      from pg_catalog.pg_index i join pg_catalog.pg_class ic on ic.oid=i.indexrelid where i.indrelid=c.oid),'[]')::text as indexes,
    coalesce((select pg_catalog.json_agg(pg_catalog.json_build_object('name',k.conname,'kind',k.contype,
        'definition',pg_catalog.pg_get_constraintdef(k.oid)) order by k.conname)
      from pg_catalog.pg_constraint k where k.conrelid=c.oid),'[]')::text as constraints
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where c.relkind='r' and pg_catalog.has_schema_privilege(n.oid,'USAGE') and ${where}`;
  if (!row) return;
  return {
    ...row,
    columns: JSON.parse(row.columns),
    indexes: JSON.parse(row.indexes),
    constraints: JSON.parse(row.constraints),
  };
}

/** Binds a recorded change to the table definition it was calculated against. */
export function externalDefinitionHash(table: ExternalTableDefinition) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        table.columns.map((c) => [
          c.name,
          c.number,
          c.type,
          c.nullable,
          c.defaultValue,
          c.identity,
          c.generated,
        ]),
        table.indexes.map((i) => [i.name, i.columns, i.unique, i.primary]),
        table.constraints.map((k) => [k.name, k.kind, k.definition]),
      ]),
    )
    .digest("hex");
}

export function tableBaseline(
  state: ExternalStructureState,
  table: ExternalTableDefinition,
) {
  const saved = state.baselines.get(table.oid);
  if (saved) return saved;
  const hash = externalDefinitionHash(table);
  state.baselines.set(table.oid, hash);
  return hash;
}

const typeName = String.raw`(?:[A-Za-z_][A-Za-z0-9_]*|"[^"\0]+")`;
const typePattern = new RegExp(
  `^${typeName}(?:\\.${typeName})?(?: [A-Za-z]+)*(?:\\(\\s*\\d+\\s*(?:,\\s*\\d+\\s*)?\\))?(?: [A-Za-z]+)*(?:\\[\\])*$`,
);
const invalidDefinition = () =>
  new CommandError(
    "invalid_input",
    "The column definition does not fit the current table or its rows.",
  );

/** A type name that can't end the column clause or add another one. */
export function checkedType(type: string) {
  const text = type.trim();
  if (!typePattern.test(text)) throw invalidDefinition();
  return text;
}

/** One parenthesizable SQL expression: no statement, clause or comment breaks. */
export function checkedExpression(expression: string) {
  const text = expression.trim();
  if (!text || /[\\\0;$]/.test(text)) throw invalidDefinition();
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const end = text.indexOf(ch, i + 1);
      if (end < 0) throw invalidDefinition();
      i = end;
    } else if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth < 0) throw invalidDefinition();
    } else if (
      (ch === "," && depth === 0) ||
      (ch === "-" && text[i + 1] === "-") ||
      (ch === "/" && text[i + 1] === "*")
    )
      throw invalidDefinition();
  }
  if (depth !== 0) throw invalidDefinition();
  return text;
}

const identityDefault = /^generated by default as identity$/i;

const deleteActions = [
  "NO ACTION",
  "RESTRICT",
  "CASCADE",
  "SET NULL",
  "SET DEFAULT",
];

export function columnClause(
  column: Omit<ColumnDefinition, "references"> & {
    references?: {
      schema: string;
      table: string;
      column: string;
      onDelete: string;
    };
  },
  includedSchemas: readonly string[],
) {
  const parts = [quote(column.name), checkedType(column.type)];
  const defaultValue = column.defaultValue.trim();
  if (identityDefault.test(defaultValue))
    parts.push("generated by default as identity");
  else if (defaultValue)
    parts.push(`default (${checkedExpression(defaultValue)})`);
  if (!column.nullable) parts.push("not null");
  if (column.primaryKey) parts.push("primary key");
  else if (column.unique) parts.push("unique");
  const reference = column.references;
  if (reference) {
    if (!includedSchemas.includes(reference.schema))
      throw new CommandError("not_found", "Table not found.", 404);
    if (!deleteActions.includes(reference.onDelete)) throw invalidDefinition();
    parts.push(
      `references ${quote(reference.schema)}.${quote(reference.table)}(${quote(reference.column)}) on delete ${reference.onDelete}`,
    );
  }
  return parts.join(" ");
}

export function relationName(schema: string, table: string) {
  return `${quote(schema)}.${quote(table)}`;
}

// User type names resolve in public like the built-in RDB's type list (P-309).
export async function runDDL(tx: Tx, statement: string) {
  await tx`select pg_catalog.set_config('search_path','pg_catalog, public',true)`;
  await tx.unsafe(statement);
  await tx`select pg_catalog.set_config('search_path','pg_catalog',true)`;
}

/** Maps a PostgreSQL error from a member's structure change to the reason shown. */
export function structureError(error: unknown, invalid = invalidDefinition) {
  if (error instanceof CommandError) return error;
  const code =
    error instanceof Error && "code" in error ? String(error.code) : "";
  if (code === "42501") return structureForbidden();
  if (code === "55P03" || code === "57014" || code === "40P01")
    return new CommandError("busy", "The table is busy.", 503);
  if (/^(22|23|42)/.test(code)) return invalid();
  return error;
}

async function tableForChange(
  tx: Tx,
  state: ExternalStructureState,
  change: StructureChange,
  binding: { relationOid: number; definitionHash: string },
) {
  if (!state.includedSchemas.includes(change.schemaName))
    throw new ExternalStructureConflict(change.id);
  const table = await readExternalTable(tx, { oid: binding.relationOid });
  if (
    !table ||
    table.schema !== change.schemaName ||
    table.name !== change.tableName ||
    tableBaseline(state, table) !== binding.definitionHash
  )
    throw new ExternalStructureConflict(change.id);
  if (!table.owned) throw structureForbidden();
  return table;
}

function columnSettings(column: ExternalColumn) {
  return {
    name: column.name,
    number: column.number,
    type: column.type,
    defaultValue: column.defaultValue,
    nullable: column.nullable,
  };
}

export function retainedColumn(column: ExternalColumn) {
  return {
    name: column.name,
    number: column.number,
    type: column.type,
    nullable: column.nullable,
    defaultValue: column.defaultValue,
    description: column.description,
  };
}

/**
 * Columns that identify each row, with their types in key order: the primary
 * key, or else the first unique constraint whose columns are all NOT NULL, so
 * the database guarantees one row per key (08 DE-03, DE-13).
 */
export function rowKeyColumns(table: ExternalTableDefinition) {
  const keyOf = (index: ExternalIndex) => {
    const keys = [];
    for (const name of index.columns) {
      const column = table.columns.find((c) => c.name === name);
      if (!column) return;
      keys.push({ name: column.name, type: column.type, column });
    }
    return keys;
  };
  const primary = table.indexes.find((i) => i.primary);
  const candidates = primary
    ? [keyOf(primary)]
    : table.indexes
        .filter((i) => i.unique && i.constraint)
        .map(keyOf)
        .filter((keys) => keys?.every((k) => !k.column.nullable));
  return candidates[0]?.map(({ name, type }) => ({ name, type }));
}

/**
 * The retained values of one column by row key, each row's version, and the
 * values' hash (DV-20).
 */
export async function readColumnValues(
  tx: Tx,
  table: ExternalTableDefinition,
  column: string,
  keys: { name: string }[],
) {
  const keyList = keys.map((k) => `${quote(k.name)}::text`).join(",");
  const rows = await tx.unsafe<{ row: string; version: string }[]>(
    `select pg_catalog.json_build_array(array[${keyList}],${quote(column)}::text)::text as row, xmin::text as version from only ${relationName(table.schema, table.name)} order by ${keys.map((k) => quote(k.name)).join(",")}`,
  );
  const hash = createHash("sha256");
  const values = rows.map(({ row, version }) => {
    const [k, v]: [(string | null)[], string | null] = JSON.parse(row);
    hash.update(`${JSON.stringify([k, v])}\n`);
    return { k, v, version };
  });
  return { rows: values, dataHash: hash.digest("hex") };
}

/** All values of every row as text, and their hash (DV-20). */
export async function readTableValues(tx: Tx, table: ExternalTableDefinition) {
  const names = table.columns.map((c) => c.name);
  const array = `array[${names.map((n) => `${quote(n)}::text`).join(",")}]::text[]`;
  const rows = await tx.unsafe<{ v: string }[]>(
    `select pg_catalog.to_json(${array})::text as v from only ${relationName(table.schema, table.name)} order by (${array})::text collate "C"`,
  );
  const hash = createHash("sha256");
  const values = rows.map((row) => {
    const cells: (string | null)[] = JSON.parse(row.v);
    hash.update(`${JSON.stringify(cells)}\n`);
    return Object.fromEntries(names.map((name, i) => [name, cells[i] ?? null]));
  });
  return { rows: values, dataHash: hash.digest("hex") };
}

/**
 * What a table deletion keeps of the definition to create the table again
 * (08 DH-03): columns, keys, CHECK, foreign key and exclusion constraints and,
 * when asked, the other indexes.
 */
export async function externalTableArchive(
  tx: Tx,
  table: ExternalTableDefinition,
  includeIndexes: boolean,
  includedSchemas: readonly string[],
) {
  const { externalRestore, sequences } = await inspectExternalDrop(
    tx,
    table,
    includeIndexes,
    includedSchemas,
  );
  for (const column of table.columns) {
    checkedType(column.type);
    if (column.defaultValue !== null) checkedExpression(column.defaultValue);
  }
  const independent = table.indexes.filter((i) => !i.unique && !i.constraint);
  const constraints = table.constraints.filter((k) =>
    ["c", "f", "x"].includes(k.kind),
  );
  const definition = tableArchive.safeParse({
    description: table.description,
    acl: table.acl,
    columns: table.columns.map((c) => ({
      name: c.name,
      type: c.type,
      nullable: c.nullable,
      notNullName: null,
      defaultValue: c.defaultValue,
      description: c.description,
      identity: c.identity,
      sequence: sequences.get(c.name) ?? null,
      ...(c.generated ? { generated: c.generated } : {}),
    })),
    ...(includeIndexes && independent.length
      ? {
          indexes: independent.map((i) => ({
            name: i.name,
            columns: i.columns,
          })),
        }
      : {}),
    keys: table.indexes
      .filter((i) => i.constraint && i.unique)
      .map((i) => ({ name: i.name, primary: i.primary, columns: i.columns })),
    ...(constraints.length
      ? {
          constraints: constraints.map((k) => ({
            name: k.name,
            definition: k.definition,
          })),
        }
      : {}),
  });
  if (!definition.success)
    throw new CommandError(
      "invalid_input",
      "The complete external table definition cannot be retained.",
    );
  return { externalRestore, definition: definition.data };
}

/** A table deletion's kept rows with their primary key values (08 DH-03). */
export function keptTableRows(
  target: { schemaName: string; tableName: string },
  table: ExternalTableDefinition,
  rows: readonly Record<string, string | null>[],
): KeptRow[] {
  const primary = table.indexes.find((i) => i.primary)?.columns ?? [];
  return rows.map((row) => ({
    schemaName: target.schemaName,
    tableName: target.tableName,
    primaryKey: primary.length
      ? Object.fromEntries(
          primary.map((name) => [name, row[name ?? ""] ?? null]),
        )
      : null,
    values: row,
  }));
}

async function setDescription(
  tx: Tx,
  target: string,
  description: string | null,
) {
  const [literal] = await tx<
    { text: string }[]
  >`select pg_catalog.quote_nullable(${description}::text) as text`;
  if (!literal) throw new Error("Missing description literal");
  await runDDL(tx, `comment on ${target} is ${literal.text}`);
}

/**
 * Applies one recorded structure change in the external transaction after
 * checking that the database still matches what the change was calculated
 * against. Throws ExternalStructureConflict when it doesn't.
 */
export async function applyExternalStructureChange(
  tx: Tx,
  state: ExternalStructureState,
  change: Change,
) {
  if (change.op === "structure" && change.targetKind === "schema") {
    await applyExternalSchemaChange(tx, state, change);
    return;
  }
  if (change.op !== "structure" || change.targetKind !== "table")
    throw new CommandError(
      "invalid_input",
      "Choose supported external structure changes.",
    );
  if (isNewTable(change)) {
    if (!state.includedSchemas.includes(change.schemaName))
      throw new ExternalStructureConflict(change.id);
    const [schema] = await tx<{ creatable: boolean }[]>`
      select pg_catalog.has_schema_privilege(oid,'CREATE') as creatable
      from pg_catalog.pg_namespace where nspname=${change.schemaName}`;
    if (!schema) throw new ExternalStructureConflict(change.id);
    if (!schema.creatable) throw structureForbidden();
    if (
      await readExternalTable(tx, {
        schema: change.schemaName,
        table: change.tableName,
      })
    )
      throw new ExternalStructureConflict(change.id);
    const { definition } = parseNewTable(change);
    const relation = relationName(change.schemaName, change.tableName);
    await runDDL(
      tx,
      `create table ${relation} (${definition.columns.map((c) => columnClause(c, state.includedSchemas)).join(", ")})`,
    );
    if (definition.description)
      await setDescription(tx, `table ${relation}`, definition.description);
    return;
  }
  if (isTableDrop(change)) {
    if (!state.includedSchemas.includes(change.schemaName))
      throw new ExternalStructureConflict(change.id);
    await tx.unsafe(
      `lock table only ${relationName(change.schemaName, change.tableName)} in access exclusive mode`,
    );
    const table = await tableForChange(tx, state, change, change.before);
    const archive = await externalTableArchive(
      tx,
      table,
      !!change.before.definition.indexes,
      state.includedSchemas,
    );
    if (
      !isDeepStrictEqual(archive.externalRestore, change.before.externalRestore)
    )
      throw new ExternalStructureConflict(
        change.id,
        "Recalculate this deletion to verify the original table definition.",
      );
    const values = await readTableValues(tx, table);
    // The kept definition and rows are what a Revert creates again.
    if (
      values.dataHash !== change.before.dataHash ||
      !isDeepStrictEqual(archive.definition, change.before.definition) ||
      (change.keptValues.kind === "rows" &&
        !isDeepStrictEqual(
          change.keptValues.rows,
          keptTableRows(change, table, values.rows),
        ))
    )
      throw new ExternalStructureConflict(change.id);
    await runDDL(tx, `drop table ${relationName(table.schema, table.name)}`);
    return;
  }
  if (isTableRestore(change)) {
    try {
      await restoreTable(tx, state, change);
    } catch (error) {
      // A kept definition that no longer fits the database conflicts.
      throw structureError(
        error,
        () => new ExternalStructureConflict(change.id),
      );
    }
    return;
  }
  if (isColumnDrop(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    const column = table.columns.find(
      (c) => c.number === change.before.column.number,
    );
    if (
      !column ||
      !isDeepStrictEqual(retainedColumn(column), change.before.column) ||
      !isDeepStrictEqual(rowKeyColumns(table), change.before.keys) ||
      (await readColumnValues(tx, table, column.name, change.before.keys))
        .dataHash !== change.before.dataHash
    )
      throw new ExternalStructureConflict(change.id);
    await runDDL(
      tx,
      `alter table ${relationName(table.schema, table.name)} drop column ${quote(column.name)}`,
    );
    return;
  }
  if (isColumnAdd(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    if (table.columns.some((c) => c.name === change.after.column.name))
      throw new ExternalStructureConflict(change.id);
    await runDDL(
      tx,
      `alter table ${relationName(table.schema, table.name)} add column ${columnClause(change.after.column, state.includedSchemas)}`,
    );
    return;
  }
  // A narrowing's restore also reads as a widening; it writes values back too.
  if (isColumnAlteration(change) && !isNarrowRestore(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    const column = table.columns.find(
      (c) => c.number === change.before.column.number,
    );
    if (
      !column ||
      !isDeepStrictEqual(columnSettings(column), change.before.column)
    )
      throw new ExternalStructureConflict(change.id);
    const { before, after } = change;
    const actions = [];
    if (before.column.type !== after.column.type) {
      const type = checkedType(after.column.type);
      actions.push(
        `alter column ${quote(column.name)} type ${type} using ${quote(column.name)}::${type}`,
      );
    }
    if (before.column.defaultValue !== after.column.defaultValue)
      actions.push(
        after.column.defaultValue === null
          ? `alter column ${quote(column.name)} drop default`
          : `alter column ${quote(column.name)} set default (${checkedExpression(after.column.defaultValue)})`,
      );
    if (before.column.nullable !== after.column.nullable)
      actions.push(
        `alter column ${quote(column.name)} ${after.column.nullable ? "drop" : "set"} not null`,
      );
    await runDDL(
      tx,
      `alter table ${relationName(table.schema, table.name)} ${actions.join(", ")}`,
    );
    return;
  }
  if (isColumnRename(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    const column = table.columns.find(
      (c) => c.number === change.before.columnNumber,
    );
    if (column?.name !== change.before.name)
      throw new ExternalStructureConflict(change.id);
    await runDDL(
      tx,
      `alter table ${relationName(table.schema, table.name)} rename column ${quote(column.name)} to ${quote(change.after.name)}`,
    );
    return;
  }
  if (isTableRename(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    if (table.name !== change.before.name)
      throw new ExternalStructureConflict(change.id);
    await runDDL(
      tx,
      `alter table ${relationName(table.schema, table.name)} rename to ${quote(change.after.name)}`,
    );
    return;
  }
  if (isTableComment(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    const target = change.before.column;
    if (target) {
      const column = table.columns.find((c) => c.number === target.number);
      if (
        column?.name !== target.name ||
        column.description !== change.before.description
      )
        throw new ExternalStructureConflict(change.id);
      await setDescription(
        tx,
        `column ${relationName(table.schema, table.name)}.${quote(column.name)}`,
        change.after.description,
      );
      return;
    }
    if (table.description !== change.before.description)
      throw new ExternalStructureConflict(change.id);
    await setDescription(
      tx,
      `table ${relationName(table.schema, table.name)}`,
      change.after.description,
    );
    return;
  }
  if (isIndexCreate(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    const { name, columns } = change.after.index;
    if (!columns.every((c) => table.columns.some((t) => t.name === c)))
      throw new ExternalStructureConflict(change.id);
    const [taken] =
      await tx`select from pg_catalog.pg_class c join pg_catalog.pg_namespace n
      on n.oid=c.relnamespace where n.nspname=${table.schema} and c.relname=${name}`;
    if (taken) throw new ExternalStructureConflict(change.id);
    await runDDL(
      tx,
      `create index ${quote(name)} on ${relationName(table.schema, table.name)} (${columns.map(quote).join(", ")})`,
    );
    return;
  }
  if (isIndexDrop(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    const recorded = change.before.index;
    const index = table.indexes.find((i) => i.name === recorded.name);
    if (
      !index ||
      index.unique ||
      index.constraint ||
      !isDeepStrictEqual(index.columns, recorded.columns)
    )
      throw new ExternalStructureConflict(change.id);
    await runDDL(tx, `drop index ${relationName(table.schema, index.name)}`);
    return;
  }
  if (isColumnRestore(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    const column = change.after.column;
    const rows = state.kept.get(change.before.changeId)?.rows;
    const keys = rowKeyColumns(table);
    if (!rows || !keys || table.columns.some((c) => c.name === column.name))
      throw new ExternalStructureConflict(change.id);
    const relation = relationName(table.schema, table.name);
    const name = quote(column.name);
    const type = checkedType(column.type);
    await runDDL(
      tx,
      `alter table ${relation} add column ${name} ${type}${column.defaultValue === null ? "" : ` default (${checkedExpression(column.defaultValue)})`}`,
    );
    await writeKeptValues(tx, change, relation, keys, column, rows);
    if (!column.nullable)
      await runDDL(
        tx,
        `alter table ${relation} alter column ${name} set not null`,
      );
    if (column.description !== null)
      await setDescription(
        tx,
        `column ${relation}.${name}`,
        column.description,
      );
    return;
  }
  if (isColumnNarrow(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    const column = table.columns.find(
      (c) => c.number === change.before.column.number,
    );
    if (
      !column ||
      !isDeepStrictEqual(retainedColumn(column), change.before.column) ||
      !isDeepStrictEqual(rowKeyColumns(table), change.before.keys) ||
      (await readColumnValues(tx, table, column.name, change.before.keys))
        .dataHash !== change.before.dataHash
    )
      throw new ExternalStructureConflict(change.id);
    const type = checkedType(change.after.column.type);
    await runDDL(
      tx,
      `alter table ${relationName(table.schema, table.name)} alter column ${quote(column.name)} type ${type} using ${quote(column.name)}::${type}`,
    );
    return;
  }
  if (isNarrowRestore(change)) {
    const table = await tableForChange(tx, state, change, change.before);
    const recorded = change.before.column;
    const column = table.columns.find((c) => c.name === recorded.name);
    const rows = state.kept.get(change.before.changeId)?.rows;
    const keys = rowKeyColumns(table);
    if (!column || column.type !== recorded.type || !rows || !keys)
      throw new ExternalStructureConflict(change.id);
    const relation = relationName(table.schema, table.name);
    const type = checkedType(change.after.column.type);
    await runDDL(
      tx,
      `alter table ${relation} alter column ${quote(column.name)} type ${type}`,
    );
    await writeKeptValues(
      tx,
      change,
      relation,
      keys,
      change.after.column,
      rows,
    );
    return;
  }
  throw new CommandError(
    "invalid_input",
    "Choose supported external structure changes.",
  );
}

/**
 * Creates a deleted table again with the definition and rows its deletion
 * kept (08 DH-03). Both come from the applied History entry the restore
 * names, which the deletion checked against the database.
 */
async function restoreTable(
  tx: Tx,
  state: ExternalStructureState,
  change: TableRestore,
) {
  const kept = state.kept.get(change.before.changeId);
  const source = kept?.table;
  if (
    !kept ||
    !source ||
    source.relationOid !== change.before.relationOid ||
    source.definitionHash !== change.before.definitionHash ||
    !isDeepStrictEqual(source.definition, change.after) ||
    !state.includedSchemas.includes(change.schemaName)
  )
    throw new ExternalStructureConflict(change.id);
  const definition = change.after;
  const names = [
    change.tableName,
    ...definition.keys.map((k) => k.name),
    ...(definition.indexes ?? []).map((i) => i.name),
  ];
  const [schema] = await tx<{ creatable: boolean; taken: boolean }[]>`
    select pg_catalog.has_schema_privilege(n.oid,'CREATE') as creatable,
      exists(select from pg_catalog.pg_class c where c.relnamespace=n.oid and c.relname::text=any(${names}::text[]))
      or exists(select from pg_catalog.pg_type t where t.typnamespace=n.oid and t.typname::text=${change.tableName}) as taken
    from pg_catalog.pg_namespace n where n.nspname=${change.schemaName}`;
  if (!schema || schema.taken) throw new ExternalStructureConflict(change.id);
  if (!schema.creatable) throw structureForbidden();
  const relation = relationName(change.schemaName, change.tableName);

  if (!source.externalRestore)
    throw new CommandError("conflict", missingExternalRestoreEvidence, 409);
  if (
    !source.externalRestore.referencedSchemas.every((schema) =>
      state.includedSchemas.includes(schema),
    )
  )
    throw new ExternalStructureConflict(change.id);
  const [role] = await tx<{ owner: string }[]>`select current_user as owner`;
  if (role?.owner !== source.externalRestore.owner)
    throw new ExternalStructureConflict(
      change.id,
      "The original table owner has changed.",
    );
  const sequenceOptions = (
    sequence: NonNullable<(typeof definition.columns)[number]["sequence"]>,
  ) => {
    const { increment, start, min, max, cycle } = sequence;
    if (![increment, start, min, max].every((s) => /^-?\d+$/.test(s)))
      throw new ExternalStructureConflict(change.id);
    return `increment by ${increment} minvalue ${min} maxvalue ${max} start with ${start} ${cycle ? "cycle" : "no cycle"}`;
  };
  for (const column of definition.columns) {
    if (!column.sequence || column.identity) continue;
    const seq = relationName(change.schemaName, column.sequence.name);
    await runDDL(
      tx,
      `create sequence ${seq} as ${checkedType(column.type)} ${sequenceOptions(column.sequence)}`,
    );
  }

  const columns = definition.columns.map((column) => {
    const parts = [quote(column.name), checkedType(column.type)];
    if (column.generated)
      parts.push(
        `generated always as (${checkedExpression(column.defaultValue ?? "")}) ${column.generated === "s" ? "stored" : "virtual"}`,
      );
    else if (column.identity)
      parts.push(
        `generated ${column.identity === "a" ? "always" : "by default"} as identity${column.sequence ? ` (sequence name ${relationName(change.schemaName, column.sequence.name)} ${sequenceOptions(column.sequence)})` : ""}`,
      );
    else if (column.defaultValue !== null)
      parts.push(`default (${checkedExpression(column.defaultValue)})`);
    if (!column.nullable) parts.push("not null");
    return parts.join(" ");
  });
  const keys = definition.keys.map(
    (k) =>
      `constraint ${quote(k.name)} ${k.primary ? "primary key" : "unique"} (${k.columns.map(quote).join(", ")})`,
  );
  await runDDL(
    tx,
    `create table ${relation} (${[...columns, ...keys].join(", ")})`,
  );
  for (const column of definition.columns) {
    if (!column.sequence || column.identity) continue;
    await runDDL(
      tx,
      `alter sequence ${relationName(change.schemaName, column.sequence.name)} owned by ${relation}.${quote(column.name)}`,
    );
  }

  const written = definition.columns.filter((c) => !c.generated);
  const rows = kept.rows.map((row) =>
    written.map((c) => row.values[c.name] ?? null),
  );
  await tx`select pg_catalog.set_config('search_path','pg_catalog, public',true)`;
  const inserted = await tx.unsafe(
    `insert into ${relation} (${written.map((c) => quote(c.name)).join(", ")}) overriding system value
      select ${written.map((c, i) => `(j.value->>${i})::${checkedType(c.type)}`).join(", ")}
      from pg_catalog.json_array_elements($1::pg_catalog.text::pg_catalog.json) j`,
    [JSON.stringify(rows)],
  );
  await tx`select pg_catalog.set_config('search_path','pg_catalog',true)`;
  if (inserted.count !== rows.length)
    throw new ExternalStructureConflict(change.id);
  for (const column of definition.columns) {
    if (!column.sequence) continue;
    const seq = relationName(change.schemaName, column.sequence.name);
    await tx`select pg_catalog.setval(${seq}::regclass, ${column.sequence.value}::bigint, ${column.sequence.called})`;
  }

  for (const constraint of definition.constraints ?? [])
    await runDDL(
      tx,
      `alter table ${relation} add constraint ${quote(constraint.name)} ${constraint.definition}`,
    );
  for (const index of definition.indexes ?? [])
    await runDDL(
      tx,
      `create index ${quote(index.name)} on ${relation} (${index.columns.map(quote).join(", ")})`,
    );
  if (definition.description !== null)
    await setDescription(tx, `table ${relation}`, definition.description);
  for (const column of definition.columns)
    if (column.description !== null)
      await setDescription(
        tx,
        `column ${relation}.${quote(column.name)}`,
        column.description,
      );
  const restored = await readExternalTable(tx, {
    schema: change.schemaName,
    table: change.tableName,
  });
  if (!restored) throw new ExternalStructureConflict(change.id);
  const archive = await externalTableArchive(
    tx,
    restored,
    !!definition.indexes,
    state.includedSchemas,
  );
  if (
    !isDeepStrictEqual(archive.externalRestore, source.externalRestore) ||
    !isDeepStrictEqual(archive.definition, definition)
  )
    throw new ExternalStructureConflict(
      change.id,
      "The restored table would have a different definition or access privileges.",
    );
  const { dataHash } = await readTableValues(tx, restored);
  if (source.dataHash !== dataHash)
    throw new ExternalStructureConflict(
      change.id,
      "The restored table would contain different row values.",
    );
}

/**
 * Writes a column's kept values back by row key (DH-03). Rows the
 * calculation skipped stay as they are, and a kept row whose key is gone
 * since then conflicts.
 */
async function writeKeptValues(
  tx: Tx,
  change: { id: string; before: { skipped: number[] } },
  relation: string,
  keys: { name: string; type: string }[],
  column: { name: string; type: string },
  rows: readonly KeptRow[],
) {
  const restored = rows
    .filter((_, i) => !change.before.skipped.includes(i))
    .map((row) => ({
      k: keys.map((k) => row.primaryKey?.[k.name] ?? null),
      v: row.values[column.name] ?? null,
    }));
  const match = keys
    .map(
      (k, i) =>
        `t.${quote(k.name)}=(j.value->'k'->>${i})::${checkedType(k.type)}`,
    )
    .join(" and ");
  await tx`select pg_catalog.set_config('search_path','pg_catalog, public',true)`;
  const updated = await tx.unsafe(
    `update only ${relation} t set ${quote(column.name)}=(j.value->>'v')::${checkedType(column.type)}
      from pg_catalog.json_array_elements($1::pg_catalog.text::pg_catalog.json) j where ${match}`,
    [JSON.stringify(restored)],
  );
  await tx`select pg_catalog.set_config('search_path','pg_catalog',true)`;
  if (updated.count !== restored.length)
    throw new ExternalStructureConflict(change.id);
}

export async function applyExternalStructureChanges(
  tx: Tx,
  state: ExternalStructureState,
  changes: readonly Change[],
) {
  for (const change of changes)
    if (change.op === "structure")
      await applyExternalStructureChange(tx, state, change);
}
