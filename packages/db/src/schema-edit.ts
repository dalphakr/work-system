import type postgres from "postgres";
import type { Transaction } from "./index.ts";
import { OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
  withOriginalWriter,
} from "./original-writer.ts";
import { readSignals } from "./read-signal.ts";
import { quote } from "./row-preview.ts";
import { checkSchema } from "./sql-policy.ts";

export type SchemaState = { name: string; oid: number };

export class SchemaContentsError extends Error {
  constructor() {
    super("Remove the views, functions and types in this schema first.");
  }
}
export class SchemaOwnerError extends Error {
  constructor() {
    super("Only schemas created in Work System can be renamed or deleted.");
  }
}

async function schemaOccupied(c: postgres.ISql, name: string) {
  const [row] =
    await c`select exists(select from pg_namespace where nspname::text=${name}) as occupied`.signal(
      readSignals.get(c),
    );
  return row?.occupied === true;
}

export async function readSchemaOid(c: postgres.ISql, name: string) {
  const [row] = await c<
    { oid: number }[]
  >`select oid::int as oid from pg_namespace where nspname::text=${name}`.signal(
    readSignals.get(c),
  );
  return row?.oid;
}

// DE-07 edits only a schema the restricted writer owns. A drop removes the
// schema's ordinary tables through their own table drops, so any other object
// in the namespace (views, routines, types, operators) blocks it.
export async function observeSchemaEdit(
  c: postgres.ISql,
  name: string,
  newName?: string,
  options?: { ignoredOccupiedNames?: ReadonlySet<string> },
) {
  checkSchema(name, true);
  if (newName !== undefined) checkSchema(newName, false);
  const [row] = await c<
    {
      oid: number;
      owned: boolean;
      writable: boolean;
      tables: string[];
      other: boolean;
      at: Date;
    }[]
  >`select n.oid::int as oid,
      n.nspowner='ws_sql_writer'::regrole and has_schema_privilege('ws_sql_reader',n.oid,'USAGE') as owned,
      has_database_privilege('ws_sql_writer',current_database(),'CREATE') as writable,
      array(select r.relname::text from pg_class r where r.relnamespace=n.oid and r.relkind='r'
        order by r.relname::text collate "C") as tables,
      exists(select from pg_class r where r.relnamespace=n.oid and r.relkind not in ('r','i','S','t'))
      or exists(select from pg_class s where s.relnamespace=n.oid and s.relkind='S' and not exists(
        select from pg_depend d where d.classid='pg_class'::regclass and d.objid=s.oid and d.deptype in ('a','i')))
      or exists(select from pg_proc p where p.pronamespace=n.oid)
      or exists(select from pg_type t where t.typnamespace=n.oid and t.typrelid=0 and not exists(
        select from pg_type e where e.oid=t.typelem and e.typrelid<>0))
      or exists(select from pg_operator o where o.oprnamespace=n.oid)
      or exists(select from pg_collation o where o.collnamespace=n.oid)
      or exists(select from pg_conversion o where o.connamespace=n.oid)
      or exists(select from pg_opfamily o where o.opfnamespace=n.oid)
      or exists(select from pg_ts_config o where o.cfgnamespace=n.oid)
      or exists(select from pg_ts_dict o where o.dictnamespace=n.oid)
      or exists(select from pg_statistic_ext o where o.stxnamespace=n.oid) as other,
      statement_timestamp() as at
    from pg_namespace n where n.nspname::text=${name}`.signal(
    readSignals.get(c),
  );
  if (!row)
    throw new OriginalInsertError("conflict", "This schema no longer exists.");
  if (!row.writable) throw new OriginalInsertError("sql_setup_required");
  if (!row.owned) throw new SchemaOwnerError();
  if (
    newName !== undefined &&
    !options?.ignoredOccupiedNames?.has(newName) &&
    (await schemaOccupied(c, newName))
  )
    throw new OriginalInsertError(
      "conflict",
      "A schema with this name already exists.",
    );
  return {
    before: { name, oid: row.oid } satisfies SchemaState,
    tables: row.tables,
    other: row.other,
    structureReadAt: new Date(row.at).toISOString(),
  };
}

async function exclusiveDdl(conn: postgres.ISql) {
  const [lock] =
    await conn`select pg_try_advisory_xact_lock(128006,12) as held`;
  if (!lock?.held) throw new OrdinaryDdlGuardError("busy");
}
function ddlConflict(error: unknown) {
  return (
    error instanceof SchemaOwnerError ||
    (error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      ["42P06", "3F000", "2BP01", "42501", "23505"].includes(error.code))
  );
}

export async function applySchemaRename(
  tx: Transaction,
  scope: OriginalWriteScope,
  before: SchemaState,
  after: SchemaState,
) {
  await withOriginalWriter(tx, scope, [], async (conn) => {
    await exclusiveDdl(conn);
    try {
      const current = await observeSchemaEdit(conn, before.name, after.name);
      if (current.before.oid !== before.oid || after.oid !== before.oid)
        throw new OriginalInsertError("conflict");
      await conn.unsafe(
        `alter schema ${quote(before.name)} rename to ${quote(after.name)}`,
      );
    } catch (error) {
      if (ddlConflict(error)) throw new OriginalInsertError("conflict");
      throw error;
    }
  });
}

// The approved table drops in the same batch have already emptied the schema.
// RESTRICT turns anything created since review into a conflict.
export async function applySchemaDrop(
  tx: Transaction,
  scope: OriginalWriteScope,
  before: SchemaState,
) {
  await withOriginalWriter(tx, scope, [], async (conn) => {
    await exclusiveDdl(conn);
    try {
      const current = await observeSchemaEdit(conn, before.name);
      if (
        current.before.oid !== before.oid ||
        current.tables.length ||
        current.other
      )
        throw new OriginalInsertError("conflict");
      await conn.unsafe(`drop schema ${quote(before.name)} restrict`);
    } catch (error) {
      if (ddlConflict(error)) throw new OriginalInsertError("conflict");
      throw error;
    }
  });
}
