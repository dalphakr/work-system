import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DrizzleSnapshotJSON } from "drizzle-kit/api";
import postgres from "postgres";
import * as defaultSchema from "./schema/index.js";
import * as legacySchema from "./schema/legacy-baseline.ts";

export const BASELINE_MIGRATION_ID = "0000_baseline";
const INTERNAL_SCHEMA_NAME = "work_system_internal";
export const defaultMigrationsDir = fileURLToPath(
  new URL("../migrations", import.meta.url),
);

export const schemaMismatch =
  "This checkout's schema differs from the installed database. Use the release that created it.";

const migrationLockId = 916538183;
const migrationFilePattern =
  /^(?:0000_baseline|\d{8}T\d{4}(?:\d{2})?Z?_[a-z0-9][a-z0-9_-]*)\.sql$/;
const compatHeaderPattern = /^--\s*compat:\s*(additive|breaking)\s*$/;

export type MigrationCompat = "additive" | "breaking";

export type MigrationFile = {
  id: string;
  filename: string;
  path: string;
  compat: MigrationCompat;
  checksum: string;
  sql: string;
};

export type AppliedMigration = {
  id: string;
  checksum: string;
  appliedAt: Date;
  compat: string;
};

export type MigrationRunResult = {
  applied: string[];
  baselined: boolean;
};

type SqlQueryable = postgres.ISql;

function parseCompat(id: string, sqlText: string): MigrationCompat {
  const firstLine = sqlText.split(/\r?\n/, 1)[0] ?? "";
  const match = compatHeaderPattern.exec(firstLine);
  if (!match) {
    throw new Error(
      `Migration ${id} must declare "-- compat: additive" or "-- compat: breaking" on its first line.`,
    );
  }
  return match[1] === "breaking" ? "breaking" : "additive";
}

/** Loads and validates forward-only SQL migration files in lexicographical order. */
export async function loadMigrations(
  migrationsDir: string = defaultMigrationsDir,
): Promise<MigrationFile[]> {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const filenames = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const migrations: MigrationFile[] = [];
  for (const filename of filenames) {
    if (!migrationFilePattern.test(filename)) {
      throw new Error(
        `Invalid migration filename "${filename}". Expected "0000_baseline.sql" or "<YYYYMMDDTHHMM>_<name>.sql".`,
      );
    }
    const id = filename.slice(0, -4);
    const path = join(migrationsDir, filename);
    const sqlText = await readFile(path, "utf8");
    const compat = parseCompat(id, sqlText);
    const checksum = createHash("sha256").update(sqlText, "utf8").digest("hex");
    migrations.push({
      id,
      filename,
      path,
      compat,
      checksum,
      sql: sqlText,
    });
  }

  if (migrations[0]?.id !== BASELINE_MIGRATION_ID) {
    throw new Error(
      `Migrations directory "${migrationsDir}" must start with "${BASELINE_MIGRATION_ID}.sql".`,
    );
  }

  return migrations;
}

async function hasMigrationsTable(tx: SqlQueryable): Promise<boolean> {
  const [row] = await tx<{ present: boolean }[]>`
    select exists (
      select 1 from information_schema.tables
      where table_schema = 'work_system_internal'
        and table_name = 'ws_migrations'
    ) as present
  `;
  return Boolean(row?.present);
}

async function hasLegacyVersionTable(tx: SqlQueryable): Promise<boolean> {
  const [row] = await tx<{ present: boolean }[]>`
    select exists (
      select 1 from information_schema.tables
      where table_schema = 'public'
        and table_name = 'ws_schema_version'
    ) as present
  `;
  return Boolean(row?.present);
}

async function hasCompleteLegacyVersionTable(
  tx: SqlQueryable,
): Promise<boolean> {
  const [row] = await tx<{ columns: number }[]>`
    select count(*)::int as columns from information_schema.columns
    where table_schema = 'public' and table_name = 'ws_schema_version'
      and column_name in ('definition', 'private_prompt_clock_repaired', 'web_sessions_ended')
  `;
  return row?.columns === 3;
}

async function ensureMigrationsTable(tx: SqlQueryable): Promise<void> {
  await tx`create schema if not exists work_system_internal`;
  await tx`
    create table if not exists work_system_internal.ws_migrations (
      id text primary key,
      checksum text not null,
      applied_at timestamptz not null default now(),
      compat text not null check (compat in ('additive', 'breaking'))
    )
  `;
}

async function readAppliedMigrations(
  tx: SqlQueryable,
): Promise<AppliedMigration[]> {
  const rows = await tx<
    { id: string; checksum: string; applied_at: Date; compat: string }[]
  >`
    select id, checksum, applied_at, compat
    from work_system_internal.ws_migrations
    order by id
  `;
  return rows.map((row) => ({
    id: row.id,
    checksum: row.checksum,
    appliedAt: row.applied_at,
    compat: row.compat,
  }));
}

type SnapshotTableEntry = DrizzleSnapshotJSON["tables"][string];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tableNameAndSchema(
  value: unknown,
): { name: string; schema: string } | null {
  if (!isRecord(value) || typeof value.name !== "string") return null;
  const schema = typeof value.schema === "string" ? value.schema : "";
  return { name: value.name, schema };
}

function projectPublicSnapshotToInternal(
  snapshot: DrizzleSnapshotJSON,
): DrizzleSnapshotJSON | null {
  const entries = Object.entries(snapshot.tables);
  if (entries.length === 0) return null;
  for (const [key, rawTable] of entries) {
    const info = tableNameAndSchema(rawTable);
    if (
      !info ||
      key !== `public.${info.name}` ||
      (info.schema || "public") !== "public"
    ) {
      return null;
    }
  }
  const projected = structuredClone(snapshot);
  projected.schemas = {
    ...projected.schemas,
    [INTERNAL_SCHEMA_NAME]: INTERNAL_SCHEMA_NAME,
  };
  const nextTables: Record<string, SnapshotTableEntry> = {};
  for (const [, rawTable] of entries) {
    const table = structuredClone(rawTable);
    const info = tableNameAndSchema(table);
    if (!info || !isRecord(table)) return null;
    table.schema = INTERNAL_SCHEMA_NAME;
    if (isRecord(table.foreignKeys)) {
      for (const fk of Object.values(table.foreignKeys)) {
        if (isRecord(fk) && (!fk.schemaTo || fk.schemaTo === "public")) {
          fk.schemaTo = INTERNAL_SCHEMA_NAME;
        }
      }
    }
    const tableRef = `"${info.name}".`;
    if (isRecord(table.indexes)) {
      for (const idx of Object.values(table.indexes)) {
        if (isRecord(idx) && typeof idx.where === "string") {
          idx.where = idx.where.replaceAll(
            tableRef,
            `"${INTERNAL_SCHEMA_NAME}".${tableRef}`,
          );
        }
      }
    }
    if (isRecord(table.checkConstraints)) {
      for (const chk of Object.values(table.checkConstraints)) {
        if (isRecord(chk) && typeof chk.value === "string") {
          chk.value = chk.value.replaceAll(
            tableRef,
            `"${INTERNAL_SCHEMA_NAME}".${tableRef}`,
          );
        }
      }
    }
    nextTables[`${INTERNAL_SCHEMA_NAME}.${info.name}`] = table;
  }
  projected.tables = nextTables;
  return projected;
}

async function legacySnapshotMatchesCode(
  tx: SqlQueryable,
  targetSchema: Record<string, unknown>,
): Promise<boolean> {
  if (!(await hasCompleteLegacyVersionTable(tx))) return false;
  const [stored] = await tx<
    {
      definition: DrizzleSnapshotJSON;
      private_prompt_clock_repaired: boolean;
      web_sessions_ended: boolean;
    }[]
  >`
    select definition, private_prompt_clock_repaired, web_sessions_ended
    from public.ws_schema_version
    limit 1
  `;
  if (!stored?.private_prompt_clock_repaired || !stored.web_sessions_ended) {
    return false;
  }
  const { generateDrizzleJson, generateMigration } = await import(
    "drizzle-kit/api"
  );
  const target = generateDrizzleJson(
    targetSchema === defaultSchema ? legacySchema : targetSchema,
    stored.definition.id,
  );
  const targetTables = Object.values(target.tables);
  const allTargetInternal =
    targetTables.length > 0 &&
    targetTables.every(
      (rawTable) =>
        tableNameAndSchema(rawTable)?.schema === INTERNAL_SCHEMA_NAME,
    );
  const baselineCandidate = allTargetInternal
    ? projectPublicSnapshotToInternal(stored.definition)
    : stored.definition;
  if (!baselineCandidate) return false;
  const statements = await generateMigration(baselineCandidate, target);
  return statements.length === 0;
}

function validateAppliedMigrations(
  localMigrations: MigrationFile[],
  appliedRows: AppliedMigration[],
  readOnly: boolean,
): MigrationFile[] {
  const localById = new Map(localMigrations.map((m) => [m.id, m]));
  const appliedById = new Map(appliedRows.map((r) => [r.id, r]));

  for (const applied of appliedRows) {
    const local = localById.get(applied.id);
    if (local) {
      if (applied.checksum !== local.checksum) {
        throw new Error(
          readOnly
            ? `${schemaMismatch} (Migration checksum mismatch for ${applied.id}.)`
            : `Migration checksum mismatch for ${applied.id}: expected ${local.checksum}, found ${applied.checksum}.`,
        );
      }
      if (applied.compat !== local.compat) {
        throw new Error(
          readOnly
            ? `${schemaMismatch} (Migration compat mismatch for ${applied.id}.)`
            : `Migration compat mismatch for ${applied.id}: expected ${local.compat}, found ${applied.compat}.`,
        );
      }
    } else if (applied.compat !== "additive") {
      throw new Error(
        readOnly
          ? `${schemaMismatch} (Database has incompatible migration ${applied.id}: ${applied.compat}.)`
          : `Database has incompatible migration ${applied.id} (compat: ${applied.compat}) that this server does not know.`,
      );
    }
  }

  return localMigrations.filter((m) => !appliedById.has(m.id));
}

/**
 * Applies pending forward-only SQL migrations, each in its own transaction.
 * Existing databases without ws_migrations record 0000_baseline only when
 * their legacy ws_schema_version snapshot has zero diff against code schema.
 * When already up to date, zero DDL statements are sent.
 */
export async function runMigrations(
  client: postgres.Sql,
  {
    migrationsDir = defaultMigrationsDir,
    schema = defaultSchema,
  }: { migrationsDir?: string; schema?: Record<string, unknown> } = {},
): Promise<MigrationRunResult> {
  const migrations = await loadMigrations(migrationsDir);
  const baseline = migrations[0];
  if (!baseline || baseline.id !== BASELINE_MIGRATION_ID) {
    throw new Error(
      `Missing ${BASELINE_MIGRATION_ID}.sql in ${migrationsDir}.`,
    );
  }

  const initial = await client.begin(async (tx) => {
    await tx`set local search_path = work_system_internal, pg_temp`;
    await tx`select pg_advisory_xact_lock(${migrationLockId})`;
    if (await hasMigrationsTable(tx)) {
      return {
        baselined: false,
        appliedRows: await readAppliedMigrations(tx),
      };
    }
    if (await hasLegacyVersionTable(tx)) {
      const matches = await legacySnapshotMatchesCode(tx, schema);
      if (!matches) {
        throw new Error(
          `${schemaMismatch} Cannot record ${BASELINE_MIGRATION_ID} while the existing database differs from this checkout.`,
        );
      }
      await ensureMigrationsTable(tx);
      await tx`
        insert into work_system_internal.ws_migrations (id, checksum, compat)
        values (${baseline.id}, ${baseline.checksum}, ${baseline.compat})
      `;
      return {
        baselined: true,
        appliedRows: await readAppliedMigrations(tx),
      };
    }
    return {
      baselined: false,
      appliedRows: [] as AppliedMigration[],
    };
  });

  const pending = validateAppliedMigrations(
    migrations,
    initial.appliedRows,
    false,
  );
  if (pending.length === 0) {
    return { applied: [], baselined: initial.baselined };
  }

  const applied: string[] = [];
  for (const migration of pending) {
    await client.begin(async (tx) => {
      await tx`set local search_path = work_system_internal, pg_temp`;
      await tx`select pg_advisory_xact_lock(${migrationLockId})`;
      if (!(await hasMigrationsTable(tx))) {
        await ensureMigrationsTable(tx);
      }
      const currentRows = await readAppliedMigrations(tx);
      const stillPending = validateAppliedMigrations(
        migrations,
        currentRows,
        false,
      );
      if (!stillPending.some((item) => item.id === migration.id)) return;
      if (migration.id === BASELINE_MIGRATION_ID) {
        // The immutable bootstrap file creates its objects in public. Only run
        // it in a pristine schema controlled by this installer / the DB owner.
        const [namespace] = await tx`
          select not exists (select from pg_catalog.pg_depend d
            where d.refclassid='pg_catalog.pg_namespace'::regclass and d.refobjid=n.oid)
            and not exists (select from pg_catalog.aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
              where a.privilege_type='CREATE' and a.grantee not in (n.nspowner,current_user::regrole::oid))
            and n.nspowner in (current_user::regrole::oid,'pg_database_owner'::regrole::oid,
              (select datdba from pg_catalog.pg_database where datname=current_database()))
            and pg_has_role(current_user,n.nspowner,'USAGE') as trusted
          from pg_catalog.pg_namespace n where n.nspname='public'`;
        if (!namespace?.trusted)
          throw new Error(
            "The initial baseline requires an empty public schema with CREATE restricted to its installer or owner.",
          );
        await tx`set local search_path = public, pg_temp`;
      }
      await tx.unsafe(migration.sql).simple();
      await tx`
        insert into work_system_internal.ws_migrations (id, checksum, compat)
        values (${migration.id}, ${migration.checksum}, ${migration.compat})
      `;
      applied.push(migration.id);
    });
  }

  return { applied, baselined: initial.baselined };
}

/**
 * Verifies in a read-only transaction that the database matches this checkout's
 * migrations without altering anything (used when migrate: false).
 */
export async function verifyMigrations(
  client: postgres.Sql,
  {
    migrationsDir = defaultMigrationsDir,
    schema = defaultSchema,
  }: { migrationsDir?: string; schema?: Record<string, unknown> } = {},
): Promise<void> {
  const migrations = await loadMigrations(migrationsDir);
  await client.begin("read only", async (tx) => {
    await tx`set local search_path = work_system_internal, pg_temp`;
    if (await hasMigrationsTable(tx)) {
      const appliedRows = await readAppliedMigrations(tx);
      const pending = validateAppliedMigrations(migrations, appliedRows, true);
      if (pending.length > 0) throw new Error(schemaMismatch);
      return;
    }
    if (
      migrations.length === 1 &&
      migrations[0]?.id === BASELINE_MIGRATION_ID &&
      (await hasLegacyVersionTable(tx)) &&
      (await legacySnapshotMatchesCode(tx, schema))
    ) {
      return;
    }
    throw new Error(schemaMismatch);
  });
}

type TableSnapshot = {
  rlsEnabled: boolean;
  columns: Record<
    string,
    {
      dataType: string;
      notNull: boolean;
      columnDefault: string | null;
      identity: string;
      generated: string;
    }
  >;
  constraints: Record<string, { type: string; definition: string }>;
  indexes: Record<string, string>;
  policies: Record<
    string,
    {
      command: string;
      permissive: boolean;
      usingExpr: string | null;
      checkExpr: string | null;
    }
  >;
};

export type DatabaseCatalogSnapshot = {
  tables: Record<string, TableSnapshot>;
  enums: Record<string, string[]>;
  sequences: Record<
    string,
    {
      dataType: string;
      startValue: string;
      increment: string;
      minValue: string;
      maxValue: string;
      cache: string;
      cycle: boolean;
    }
  >;
  views: Record<string, { kind: string; definition: string }>;
};

/** Introspects PostgreSQL system catalogs, excluding work_system_internal.ws_migrations. */
export async function inspectDatabaseSchema(
  client: SqlQueryable,
): Promise<DatabaseCatalogSnapshot> {
  const tables: Record<string, TableSnapshot> = {};
  const ensureTable = (key: string, rlsEnabled = false) => {
    let entry = tables[key];
    if (!entry) {
      entry = {
        rlsEnabled,
        columns: {},
        constraints: {},
        indexes: {},
        policies: {},
      };
      tables[key] = entry;
    }
    return entry;
  };

  const columnRows = await client<
    {
      schema_name: string;
      table_name: string;
      rls_enabled: boolean;
      column_name: string;
      data_type: string;
      not_null: boolean;
      column_default: string | null;
      identity: string;
      generated: string;
    }[]
  >`
    select
      n.nspname as schema_name,
      c.relname as table_name,
      c.relrowsecurity as rls_enabled,
      a.attname as column_name,
      pg_catalog.format_type(a.atttypid, a.atttypmod) as data_type,
      a.attnotnull as not_null,
      pg_catalog.pg_get_expr(ad.adbin, ad.adrelid) as column_default,
      a.attidentity::text as identity,
      a.attgenerated::text as generated
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid
    left join pg_catalog.pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
    where c.relkind in ('r', 'p')
      and n.nspname not like 'pg_%'
      and n.nspname <> 'information_schema'
      and not (n.nspname = 'work_system_internal' and c.relname = 'ws_migrations')
      and a.attnum > 0
      and not a.attisdropped
    order by n.nspname, c.relname, a.attname
  `;
  for (const row of columnRows) {
    const table = ensureTable(
      `${row.schema_name}.${row.table_name}`,
      row.rls_enabled,
    );
    table.rlsEnabled = row.rls_enabled;
    table.columns[row.column_name] = {
      dataType: row.data_type,
      notNull: row.not_null,
      columnDefault: row.column_default,
      identity: row.identity,
      generated: row.generated,
    };
  }

  const constraintRows = await client<
    {
      schema_name: string;
      table_name: string;
      constraint_name: string;
      constraint_type: string;
      definition: string;
    }[]
  >`
    select
      n.nspname as schema_name,
      c.relname as table_name,
      con.conname as constraint_name,
      con.contype::text as constraint_type,
      case when con.contype='t' then (select pg_catalog.pg_get_triggerdef(t.oid)
        from pg_catalog.pg_trigger t where t.tgconstraint=con.oid)
        else pg_catalog.pg_get_constraintdef(con.oid, true) end as definition
    from pg_catalog.pg_constraint con
    join pg_catalog.pg_class c on c.oid = con.conrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where con.conrelid <> 0
      and n.nspname not like 'pg_%'
      and n.nspname <> 'information_schema'
      and not (n.nspname = 'work_system_internal' and c.relname = 'ws_migrations')
    order by n.nspname, c.relname, con.conname
  `;
  for (const row of constraintRows) {
    const table = ensureTable(`${row.schema_name}.${row.table_name}`);
    table.constraints[row.constraint_name] = {
      type: row.constraint_type,
      definition: row.definition,
    };
  }

  const indexRows = await client<
    {
      schema_name: string;
      table_name: string;
      index_name: string;
      definition: string;
    }[]
  >`
    select
      n.nspname as schema_name,
      t.relname as table_name,
      i.relname as index_name,
      pg_catalog.pg_get_indexdef(idx.indexrelid) as definition
    from pg_catalog.pg_index idx
    join pg_catalog.pg_class i on i.oid = idx.indexrelid
    join pg_catalog.pg_class t on t.oid = idx.indrelid
    join pg_catalog.pg_namespace n on n.oid = t.relnamespace
    where n.nspname not like 'pg_%'
      and n.nspname <> 'information_schema'
      and not (n.nspname = 'work_system_internal' and t.relname = 'ws_migrations')
    order by n.nspname, t.relname, i.relname
  `;
  for (const row of indexRows) {
    const table = ensureTable(`${row.schema_name}.${row.table_name}`);
    table.indexes[row.index_name] = row.definition;
  }

  const policyRows = await client<
    {
      schema_name: string;
      table_name: string;
      policy_name: string;
      command: string;
      permissive: boolean;
      using_expr: string | null;
      check_expr: string | null;
    }[]
  >`
    select
      n.nspname as schema_name,
      c.relname as table_name,
      p.polname as policy_name,
      p.polcmd::text as command,
      p.polpermissive as permissive,
      pg_catalog.pg_get_expr(p.polqual, p.polrelid) as using_expr,
      pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) as check_expr
    from pg_catalog.pg_policy p
    join pg_catalog.pg_class c on c.oid = p.polrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname not like 'pg_%'
      and n.nspname <> 'information_schema'
      and not (n.nspname = 'work_system_internal' and c.relname = 'ws_migrations')
    order by n.nspname, c.relname, p.polname
  `;
  for (const row of policyRows) {
    const table = ensureTable(`${row.schema_name}.${row.table_name}`);
    table.policies[row.policy_name] = {
      command: row.command,
      permissive: row.permissive,
      usingExpr: row.using_expr,
      checkExpr: row.check_expr,
    };
  }

  const enums: Record<string, string[]> = {};
  const enumRows = await client<
    { schema_name: string; enum_name: string; labels: string[] }[]
  >`
    select
      n.nspname as schema_name,
      t.typname as enum_name,
      array_agg(e.enumlabel order by e.enumsortorder) as labels
    from pg_catalog.pg_type t
    join pg_catalog.pg_enum e on e.enumtypid = t.oid
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname not like 'pg_%'
      and n.nspname <> 'information_schema'
    group by n.nspname, t.typname
    order by n.nspname, t.typname
  `;
  for (const row of enumRows) {
    enums[`${row.schema_name}.${row.enum_name}`] = row.labels;
  }

  const sequences: DatabaseCatalogSnapshot["sequences"] = {};
  const sequenceRows = await client<
    {
      schema_name: string;
      sequence_name: string;
      data_type: string;
      start_value: string;
      increment: string;
      min_value: string;
      max_value: string;
      cache: string;
      cycle: boolean;
    }[]
  >`
    select
      n.nspname as schema_name,
      c.relname as sequence_name,
      pg_catalog.format_type(s.seqtypid, null) as data_type,
      s.seqstart::text as start_value,
      s.seqincrement::text as increment,
      s.seqmin::text as min_value,
      s.seqmax::text as max_value,
      s.seqcache::text as cache,
      s.seqcycle as cycle
    from pg_catalog.pg_sequence s
    join pg_catalog.pg_class c on c.oid = s.seqrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname not like 'pg_%'
      and n.nspname <> 'information_schema'
    order by n.nspname, c.relname
  `;
  for (const row of sequenceRows) {
    sequences[`${row.schema_name}.${row.sequence_name}`] = {
      dataType: row.data_type,
      startValue: row.start_value,
      increment: row.increment,
      minValue: row.min_value,
      maxValue: row.max_value,
      cache: row.cache,
      cycle: row.cycle,
    };
  }

  const views: DatabaseCatalogSnapshot["views"] = {};
  const viewRows = await client<
    {
      schema_name: string;
      view_name: string;
      kind: string;
      definition: string;
    }[]
  >`
    select
      n.nspname as schema_name,
      c.relname as view_name,
      c.relkind::text as kind,
      pg_catalog.pg_get_viewdef(c.oid, true) as definition
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('v', 'm')
      and n.nspname not like 'pg_%'
      and n.nspname <> 'information_schema'
    order by n.nspname, c.relname
  `;
  for (const row of viewRows) {
    views[`${row.schema_name}.${row.view_name}`] = {
      kind: row.kind,
      definition: row.definition,
    };
  }

  return { tables, enums, sequences, views };
}

function diffRecords<T>(
  label: string,
  actual: Record<string, T>,
  expected: Record<string, T>,
): string[] {
  const diffs: string[] = [];
  const keys = Array.from(
    new Set([...Object.keys(actual), ...Object.keys(expected)]),
  ).sort();
  for (const key of keys) {
    const hasActual = Object.hasOwn(actual, key);
    const hasExpected = Object.hasOwn(expected, key);
    if (hasActual && !hasExpected) {
      diffs.push(`extra ${label}: ${key}`);
    } else if (!hasActual && hasExpected) {
      diffs.push(`missing ${label}: ${key}`);
    } else if (JSON.stringify(actual[key]) !== JSON.stringify(expected[key])) {
      diffs.push(
        `changed ${label} ${key}: migrated=${JSON.stringify(actual[key])} schema=${JSON.stringify(expected[key])}`,
      );
    }
  }
  return diffs;
}

/** Computes human-readable schema differences between migrated DB and Drizzle schema DB. */
export function diffDatabaseSchemas(
  actual: DatabaseCatalogSnapshot,
  expected: DatabaseCatalogSnapshot,
): string[] {
  const diffs: string[] = [];
  const tableKeys = Array.from(
    new Set([...Object.keys(actual.tables), ...Object.keys(expected.tables)]),
  ).sort();
  for (const tableKey of tableKeys) {
    const a = actual.tables[tableKey];
    const e = expected.tables[tableKey];
    if (a && !e) {
      diffs.push(`extra table: ${tableKey}`);
      continue;
    }
    if (!a && e) {
      diffs.push(`missing table: ${tableKey}`);
      continue;
    }
    if (!a || !e) continue;
    if (a.rlsEnabled !== e.rlsEnabled) {
      diffs.push(
        `changed table ${tableKey} rlsEnabled: migrated=${a.rlsEnabled} schema=${e.rlsEnabled}`,
      );
    }
    diffs.push(...diffRecords(`column on ${tableKey}`, a.columns, e.columns));
    diffs.push(
      ...diffRecords(`constraint on ${tableKey}`, a.constraints, e.constraints),
    );
    diffs.push(...diffRecords(`index on ${tableKey}`, a.indexes, e.indexes));
    diffs.push(...diffRecords(`policy on ${tableKey}`, a.policies, e.policies));
  }
  diffs.push(...diffRecords("enum", actual.enums, expected.enums));
  diffs.push(...diffRecords("sequence", actual.sequences, expected.sequences));
  diffs.push(...diffRecords("view", actual.views, expected.views));
  return diffs;
}

function databaseUrlWithName(adminUrl: string, dbName: string): string {
  const parsed = new URL(adminUrl);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

/**
 * CI check: applies all SQL migration files to an empty PG database and
 * compares the resulting catalog against a fresh PG database initialized from
 * the Drizzle schema definitions. Returns an empty array when diff is zero.
 */
export async function verifyMigrationsMatchSchema(
  adminUrl: string,
  {
    migrationsDir = defaultMigrationsDir,
    schema = defaultSchema,
  }: { migrationsDir?: string; schema?: Record<string, unknown> } = {},
): Promise<string[]> {
  const suffix = randomBytes(6).toString("hex");
  const migratedDbName = `ws_ci_migrated_${suffix}`;
  const expectedDbName = `ws_ci_expected_${suffix}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  let migratedClient: postgres.Sql | undefined;
  let expectedClient: postgres.Sql | undefined;

  try {
    await admin.unsafe(`create database "${migratedDbName}"`);
    await admin.unsafe(`create database "${expectedDbName}"`);

    migratedClient = postgres(databaseUrlWithName(adminUrl, migratedDbName), {
      max: 2,
      onnotice: () => {},
    });
    expectedClient = postgres(databaseUrlWithName(adminUrl, expectedDbName), {
      max: 2,
      onnotice: () => {},
    });

    await runMigrations(migratedClient, { migrationsDir, schema });

    const { generateDrizzleJson, generateMigration } = await import(
      "drizzle-kit/api"
    );
    const statements = await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson(schema),
    );
    if (statements.length > 0) {
      await expectedClient.begin(async (tx) => {
        await tx.unsafe(statements.join("\n")).simple();
      });
    }

    const [actualCatalog, expectedCatalog] = await Promise.all([
      inspectDatabaseSchema(migratedClient),
      inspectDatabaseSchema(expectedClient),
    ]);
    const expectedThreads =
      expectedCatalog.tables["work_system_internal.threads"];
    if (
      expectedThreads &&
      schema.threadReferenceLifetimeConstraint ===
        defaultSchema.threadReferenceLifetimeConstraint
    ) {
      expectedThreads.constraints.thread_reference_lifetime =
        defaultSchema.threadReferenceLifetimeConstraint;
    }
    return diffDatabaseSchemas(actualCatalog, expectedCatalog);
  } finally {
    await Promise.all([
      migratedClient?.end({ timeout: 5 }).catch(() => {}),
      expectedClient?.end({ timeout: 5 }).catch(() => {}),
    ]);
    await admin
      .unsafe(`drop database if exists "${migratedDbName}" with (force)`)
      .catch(() => {});
    await admin
      .unsafe(`drop database if exists "${expectedDbName}" with (force)`)
      .catch(() => {});
    await admin.end({ timeout: 5 }).catch(() => {});
  }
}
