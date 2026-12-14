// Internal API. The caller binds workspace/member to the authenticated review
// transaction and supplies its stored change. No command accepts arbitrary SQL.
import { sql } from "drizzle-orm";
import { PostgresJsSession } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import {
  advanceOriginalIdentity,
  OriginalInsertError,
} from "./apply-original-inserts.ts";
import {
  externalReadGeneration,
  isExternalProductClient,
  isExternalProductTransaction,
} from "./external-read.ts";
import { fixedRowSource, UnprovedRead } from "./fixed-row-source.ts";
import type { Transaction } from "./index.ts";
import { installProductRowTriggers } from "./install-row-triggers.ts";
import { lockOrdinaryDdl, OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";
import {
  productForeignKeys,
  referenceCheckTrigger,
  storeRowWitness,
  trackedRelation,
  trackingFence,
  trackingFunctions,
} from "./original-row-tracker.ts";
import {
  castPlaceholder,
  columnsFor,
  type IncomingReference,
  isUnchangedIdentityUpdate,
  quote,
  relation,
  UnsupportedRowPreview,
} from "./row-preview.ts";

type Target = { schema: string; table: string; relationOid: number };
type Scope = { workspaceId: string; memberId: string; rdbId: string };
type Cell = { type: string; text: string | null };
type Row = Record<string, Cell>;
type Key = {
  kind: "primary" | "unique";
  columns: { name: string; type: string }[];
  oldValues: Cell[];
};
type Edit = { originalRowId?: string; before: Row } & (
  | { op: "update"; after: Row; rowKey: Key & { newValues: Cell[] } }
  | { op: "delete"; rowKey: Key }
);
export type PlannedRowEdit = {
  id: string;
  op: "update" | "delete";
  schemaName: string;
  tableName: string;
  relationOid: number;
  originalRowId: string;
  rowKey: Key | (Key & { newValues: Cell[] });
  before: Row;
  after?: Row;
  /** Columns added to this table between the current edit and this edit in the same batch. */
  priorAddedColumns?: ReadonlySet<string>;
  /** Physical column name (at current edit) -> branch column name (at this edit). */
  physicalToBranch?: ReadonlyMap<string, string>;
  /** Branch column name (at this edit) -> physical column name (at current edit). */
  branchToPhysical?: ReadonlyMap<string, string>;
  /** Physical column names dropped between the current edit and this edit. */
  droppedBetween?: ReadonlySet<string>;
};
export type CascadeApplyContext = {
  remaining: readonly PlannedRowEdit[];
  cascaded: Map<
    string,
    {
      cascadedColumns: Set<string>;
      postCascadeRow: Row;
    }
  >;
};
function conflict(): never {
  throw new OriginalInsertError("conflict");
}
function unavailable(): never {
  throw new OriginalInsertError("sql_setup_required");
}

/** 08 DE-13 5-2. Existing original rows can't be updated or deleted before the
 * server attaches the row lifetime triggers (P-279). "pending" tables get them
 * on the next tracking pass, "unavailable" ones can't get them at all. */
export class RowTrackingMissing extends OriginalInsertError {
  constructor(readonly state: "pending" | "unavailable") {
    super(
      "conflict",
      state === "pending"
        ? "Editing existing rows is being set up for this table. Try again in a minute."
        : "Existing rows in this table can't be edited or deleted. Ask a database administrator to let Work System track changes to it.",
    );
  }
}

export async function missingTracking(c: postgres.ISql, oid: string) {
  const [table] = await c`select c.relowner='ws_sql_writer'::regrole
      and has_schema_privilege('ws_sql_writer',c.relnamespace,'USAGE')
      and has_table_privilege('ws_sql_writer',c.oid,'SELECT')
      and has_table_privilege('ws_sql_writer',c.oid,'INSERT')
      and has_schema_privilege('ws_sql_reader',c.relnamespace,'USAGE')
      and has_table_privilege('ws_sql_reader',c.oid,'SELECT')
      and exists(select from pg_constraint k where k.conrelid=c.oid and k.contype in ('p','u'))
      and (exists(select from pg_event_trigger where evtname='ws_original_row_ddl')
        or exists(select from pg_roles where rolname=session_user and rolsuper)) as trackable
    from pg_class c where c.oid=${oid}::oid`;
  return table?.trackable && (await trackingFunctions(c))
    ? "pending"
    : "unavailable";
}

export async function original<T>(
  tx: Transaction,
  scope: Scope,
  target: Target,
  action: (c: postgres.ISql, owner: boolean, nested: Transaction) => Promise<T>,
  reading = false,
) {
  if (scope.rdbId !== scope.workspaceId)
    throw new OriginalInsertError("forbidden");
  if (
    !Number.isSafeInteger(target.relationOid) ||
    target.relationOid <= 0 ||
    target.relationOid > 4294967295 ||
    /^(pg_|work_system_)/.test(target.schema) ||
    ["work_system", "information_schema"].includes(target.schema) ||
    [target.schema, target.table].some(
      (s) => !s || s.includes("\0") || Buffer.byteLength(s) > 63,
    )
  )
    conflict();
  try {
    return await tx.transaction(async (nested) => {
      const session = nested._.session;
      if (!(session instanceof PostgresJsSession)) unavailable();
      const c: postgres.ISql = session.client;
      const [caller] =
        await c`select current_setting('search_path') as path,current_setting('role') as role where current_user=session_user and current_setting('transaction_isolation')='read committed'`;
      if (!caller) unavailable();
      await c`set local search_path=pg_catalog,pg_temp`;
      const [m] =
        await c`select role from work_system_internal.ws_member where id=${scope.memberId} and workspace_id=${scope.workspaceId}::uuid and active and not exists(select from work_system_internal.ws_workspace where id<>${scope.workspaceId}::uuid) for share`;
      if (!m) throw new OriginalInsertError("forbidden");
      if (m.role !== "owner") {
        const publicRead =
          reading &&
          !(
            await c`select 1 from work_system_internal.builtin_rdb_settings where workspace_id=${scope.workspaceId}::uuid and private`
          ).length;
        if (
          !publicRead &&
          !(
            await c`select 1 from work_system_internal.builtin_rdb_members where member_id=${scope.memberId} for share`
          ).length
        )
          throw new OriginalInsertError("forbidden");
      }
      if (isExternalProductTransaction()) await externalReadGeneration(c);
      await lockOrdinaryDdl(c);
      const [writer] =
        await c`select 1 from pg_roles r where rolname='ws_sql_writer' and pg_has_role(session_user,r.oid,'SET')
 and not(rolsuper or rolcanlogin or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)
 and not exists(select from pg_auth_members where member=r.oid)
 and r.oid<>(select datdba from pg_database where datname=current_database())
 and not has_schema_privilege(r.oid,'work_system_internal','USAGE,CREATE')
 and not exists(select from pg_namespace n where n.nspname='work_system_ref'
  and has_schema_privilege(r.oid,n.oid,'CREATE'))
 and not exists(select from pg_class t join pg_namespace n on n.oid=t.relnamespace
  where n.nspname='work_system_ref' and t.relkind in ('r','p','v','m','f')
   and (has_table_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
    or has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE')))`;
      if (!writer) unavailable();
      const [locked] =
        await c`select case when ${reading} then pg_try_advisory_xact_lock_shared(128007,${target.relationOid}::oid::integer) else pg_try_advisory_xact_lock(128007,${target.relationOid}::oid::integer) end as held`;
      if (!locked?.held) throw new OrdinaryDdlGuardError("busy");
      const result = await action(c, m.role === "owner", nested);
      await c`select set_config('role',${caller.role},true),set_config('search_path',${caller.path},true)`;
      return result;
    });
  } catch (e) {
    if (e instanceof UnsupportedRowPreview) conflict();
    if (e instanceof UnprovedRead) unavailable();
    if (e instanceof Error && "code" in e && typeof e.code === "string") {
      if (e.code === "55P03") throw new OrdinaryDdlGuardError("busy");
      if (/^(22|23)/.test(e.code)) conflict();
    }
    throw e;
  }
}

async function lockTarget(
  c: postgres.ISql,
  t: Target,
  mode: "share" | "exclusive" | "access exclusive" = "exclusive",
  physicalReferences = false,
) {
  await c`set local role ws_sql_writer`;
  const meta = await columnsFor(
    c,
    t,
    undefined,
    false,
    physicalReferences,
    false,
  );
  if (Number(meta.oid) !== t.relationOid) conflict();
  if (!meta.accessible) throw new RowTrackingMissing("unavailable");
  // Serialize with arbitrary SQL DML before the witness or candidate is read.
  await c.unsafe(`lock table only ${relation(t)} in ${mode} mode nowait`);
  return meta;
}

/** Hold the tracked source stable while a separate signed reader copies it.
 * A new row with identical key and values must not replace its witness between
 * materialization and observation. No user SQL is accepted on this connection. */
export function lockOriginalUpdateSource(
  tx: Transaction,
  scope: Scope,
  target: Target,
) {
  return original(tx, scope, target, async (c) => {
    const meta = await lockTarget(c, target, "exclusive", true);
    if (!meta.tracker)
      throw new RowTrackingMissing(await missingTracking(c, meta.oid));
  });
}

/** 08 DE-13 5-1 and 5-2. Whether existing original rows of the table can be
 * changed, without taking any lock. Rows of "pending" and "unavailable" tables
 * can be added but not updated or deleted, "unsupported" definitions can't be
 * reproduced for any row change. Undefined when the member or the database
 * roles can't decide it now. */
export async function originalRowEditing(
  tx: Transaction,
  scope: Scope,
  target: Target,
): Promise<
  "supported" | "pending" | "unavailable" | "unsupported" | undefined
> {
  try {
    return await original(
      tx,
      scope,
      target,
      async (c) => {
        await c`set local role ws_sql_writer`;
        try {
          const meta = await columnsFor(
            c,
            target,
            undefined,
            false,
            true,
            false,
          );
          if (Number(meta.oid) !== target.relationOid) return undefined;
          if (!meta.accessible) return "unavailable";
          return meta.tracker
            ? "supported"
            : await missingTracking(c, meta.oid);
        } catch (e) {
          if (e instanceof UnsupportedRowPreview) return "unsupported";
          throw e;
        }
      },
      true,
    );
  } catch (e) {
    if (e instanceof OriginalInsertError || e instanceof OrdinaryDdlGuardError)
      return undefined;
    throw e;
  }
}

// Test setup for one table. The product attaches the same triggers with
// trackOriginalTables. The read and apply entry points never install them.
export function prepareOriginalRowTracking(
  tx: Transaction,
  scope: Scope,
  t: Target,
) {
  return original(tx, scope, t, async (c, owner) => {
    if (!owner) throw new OriginalInsertError("forbidden");
    const [own] =
      await c`select c.relowner='ws_sql_writer'::regrole as supported from pg_class c where c.oid=${t.relationOid}::oid`;
    if (!own?.supported) unavailable();
    const functions = await trackingFunctions(c);
    if (!functions) unavailable();
    const [gate] = await c`select pg_try_advisory_xact_lock(128006,12) as held`;
    if (!gate?.held) throw new OrdinaryDdlGuardError("busy");
    const { oid } = await lockTarget(c, t, "access exclusive", true);
    if (await trackedRelation(c, oid)) return;
    await c`reset role`;
    const [fence] =
      await c`select 1 from pg_event_trigger where evtname='ws_original_row_ddl'`;
    if (!fence) {
      const [manager] =
        await c`select 1 from pg_roles where rolname=current_user and rolsuper`;
      if (!manager) unavailable();
      await c`create event trigger ws_original_row_ddl on ddl_command_end execute function work_system_internal.invalidate_original_rows()`;
      await c`alter event trigger ws_original_row_ddl enable always`;
    }
    await installProductRowTriggers(c, t, oid);
  });
}

export type TrackingPass = {
  tracked: number;
  skipped: { busy: number; unsupported: number; failed: number };
  fence: "present" | "created" | "unavailable";
};

/** P-279. The server prepares row lifetime tracking itself, apart from member
 * requests: the global DDL fence once, then the two row triggers on every keyed
 * user table owned by the product writer that has none yet. Each table takes
 * its own short transaction and waits at most 2 seconds for its lock. A table
 * skipped now is tried again on the next pass. */
export async function trackOriginalTables(
  sql: postgres.Sql,
): Promise<TrackingPass> {
  const pass: TrackingPass = {
    tracked: 0,
    skipped: { busy: 0, unsupported: 0, failed: 0 },
    fence: "present",
  };
  const external = isExternalProductClient(sql);
  let tables: { schema: string; table: string; relationOid: number }[];
  try {
    tables = await sql.begin(async (c) => {
      await c`set local search_path=pg_catalog,pg_temp`;
      if (external) await externalReadGeneration(c);
      const functions = await trackingFunctions(c);
      if (!functions) {
        pass.fence = "unavailable";
        return [];
      }
      if (!(await trackingFence(c, functions.invalidate))) {
        const [fence] =
          await c`select 1 from pg_event_trigger where evtname='ws_original_row_ddl'`;
        const [manager] =
          await c`select 1 from pg_roles where rolname=current_user and rolsuper`;
        // A disabled or foreign fence is left for the administrator to repair.
        if (fence || !manager) {
          pass.fence = "unavailable";
          return [];
        }
        await c`create event trigger ws_original_row_ddl on ddl_command_end execute function work_system_internal.invalidate_original_rows()`;
        await c`alter event trigger ws_original_row_ddl enable always`;
        pass.fence = "created";
      }
      return c<{ schema: string; table: string; relationOid: number }[]>`
      select n.nspname as schema, r.relname as table, r.oid::int8::float8 as "relationOid"
      from pg_class r join pg_namespace n on n.oid=r.relnamespace
      where r.relkind='r' and r.relowner='ws_sql_writer'::regrole
        and n.nspname !~ '^(pg_|work_system)' and n.nspname<>'information_schema'
        and has_schema_privilege('ws_sql_writer',n.oid,'USAGE')
        and has_table_privilege('ws_sql_writer',r.oid,'SELECT')
        and has_table_privilege('ws_sql_writer',r.oid,'INSERT')
        and has_schema_privilege('ws_sql_reader',n.oid,'USAGE')
        and has_table_privilege('ws_sql_reader',r.oid,'SELECT')
        and exists(select from pg_constraint k where k.conrelid=r.oid and k.contype in ('p','u'))
        and not exists(select from pg_trigger tg where tgrelid=r.oid and not ${referenceCheckTrigger(c)})
      order by r.oid`;
    });
  } catch (e) {
    if (e instanceof OrdinaryDdlGuardError) {
      pass.fence = "unavailable";
      return pass;
    }
    throw e;
  }
  for (const t of tables) {
    try {
      await sql.begin(async (c) => {
        await c`set local search_path=pg_catalog,pg_temp`;
        await c`set local lock_timeout='2s'`;
        if (external) await externalReadGeneration(c);
        const [gate] =
          await c`select pg_try_advisory_xact_lock(128006,12) as held`;
        const [table] =
          await c`select pg_try_advisory_xact_lock(128007,${t.relationOid}::oid::integer) as held`;
        if (!gate?.held || !table?.held)
          throw new OrdinaryDdlGuardError("busy");
        const { oid, tracker } = await lockTarget(
          c,
          t,
          "access exclusive",
          true,
        );
        if (!tracker) await installProductRowTriggers(c, t, oid);
      });
      pass.tracked++;
    } catch (e) {
      if (e instanceof UnsupportedRowPreview) pass.skipped.unsupported++;
      else if (
        e instanceof OrdinaryDdlGuardError ||
        (e instanceof Error && "code" in e && e.code === "55P03")
      )
        pass.skipped.busy++;
      else pass.skipped.failed++;
    }
  }
  return pass;
}

async function candidate(
  c: postgres.ISql,
  t: Target,
  key: Key,
  constraintOid?: string,
  reading = false,
  physicalReferences = false,
  observeTuple?: (revision: string) => void,
) {
  if (key.kind !== "primary" && key.kind !== "unique") conflict();
  const { oid, columns, keys, incoming } = await lockTarget(
    c,
    t,
    reading ? "share" : "exclusive",
    physicalReferences,
  );
  if (reading) await c`set local role ws_sql_reader`;
  // The witness ledger compares JSON keys across writer sessions. A timestamp
  // can appear in the captured row, but its rendered timezone is not a stable key.
  // Interval follows IntervalStyle and JSON containment is not equality.
  if (
    key.columns.some((col) =>
      ["timestamptz", "interval", "json", "jsonb"].includes(col.type),
    )
  )
    conflict();
  const tracker = await trackedRelation(c, oid);
  if (!tracker) throw new RowTrackingMissing(await missingTracking(c, oid));
  const constraint = keys.find(
    (k) =>
      (!constraintOid || k.oid === constraintOid) &&
      (k.nullsEqual || key.oldValues.every((v) => v.text !== null)) &&
      k.primary === (key.kind === "primary") &&
      k.columns.length === key.columns.length &&
      k.columns.every((name, i) => name === key.columns[i]?.name),
  );
  if (
    !constraint ||
    key.oldValues.length !== key.columns.length ||
    (keys.some((k) => k.primary) && !constraint.primary)
  )
    conflict();
  const names = constraint.columns;
  const predicates = names.map((name, i) => {
    const col = columns.find((v) => v.name === name);
    const value = key.oldValues[i];
    if (
      !col ||
      key.columns[i]?.type !== col.type ||
      !value ||
      value.type !== col.type ||
      (value.text === null && !constraint.nullsEqual)
    )
      conflict();
    const operator = value.text === null ? "is not distinct from" : "=";
    return `${quote(name)} ${operator} $${i + 1}::pg_catalog.${quote(col.type)}`;
  });
  const where = predicates.join(" and ");
  const values = key.oldValues.map((v) => v.text);
  const projection = columns
    .map((v) => `${quote(v.name)}::pg_catalog.text`)
    .join(",");
  // Read through writer privileges and keep JSON numerics inside Postgres.
  const keyProjection = key.columns
    .map(
      (col, i) =>
        `$${i + 1}::pg_catalog.${quote(col.type)} as ${quote(col.name)}`,
    )
    .join(",");
  const [encoded] = await c.unsafe<{ encoded: string }[]>(
    `select row_to_json(k.*)::text as encoded from (select ${keyProjection}) k`,
    values,
  );
  if (!encoded) conflict();
  const stamp = observeTuple
    ? ", concat_ws('/',pg_catalog.pg_relation_filenode(tableoid),xmin,ctid)"
    : "";
  const rows = await c
    .unsafe<Record<string, string | null>[]>(
      `select ${projection}${stamp} from ${relation(t)} where ${where}`,
      values,
    )
    .values();
  if (rows.length > 1) conflict();
  const raw = rows[0];
  const revision = raw?.[columns.length];
  if (revision) observeTuple?.(revision);
  const row: Row | undefined =
    raw &&
    Object.fromEntries(
      columns.map((col, i) => [
        col.name,
        { type: col.type, text: raw[i] ?? null },
      ]),
    );
  if (
    row &&
    names.some((name, i) => row[name]?.text !== key.oldValues[i]?.text)
  )
    conflict();
  return {
    constraint,
    keys,
    incoming,
    tracker,
    columns,
    row,
    keyJson: encoded.encoded,
    where,
    values,
    projection,
  };
}

type ProposedKey = { after: Row; newValues: Cell[] };

function matchesProposedKey(key: Key, row: Row, proposed: ProposedKey) {
  return (
    key.columns.length === proposed.newValues.length &&
    key.columns.every((col, i) => {
      const value = proposed.newValues[i];
      const expected = Object.hasOwn(proposed.after, col.name)
        ? proposed.after[col.name]
        : row[col.name];
      return (
        value?.type === col.type &&
        expected?.type === col.type &&
        value.text === expected.text
      );
    })
  );
}

// candidate() already validated the key's ordered columns and PG types and
// holds the source table lock. Read only the existence of a different tuple.
async function occupiedUpdateKey(
  c: postgres.ISql,
  t: Target,
  key: Key,
  row: Row,
  proposed: ProposedKey,
  where: string,
  nullsEqual: boolean,
) {
  if (
    !matchesProposedKey(key, row, proposed) ||
    (!nullsEqual && proposed.newValues.some((v) => v.text === null))
  )
    return false;
  await c`set local role ws_sql_reader`;
  const args = proposed.newValues.map((v) => v.text);
  const types = key.columns.map((col) => "pg_catalog." + col.type);
  const [invalid] =
    await c`select 1 from unnest(${args}::text[],${types}::text[]) p(v,t)
    where v is not null and not pg_input_is_valid(v,t) limit 1`;
  if (invalid) return false;
  const destination = key.columns
    .map((col, i) => {
      const op = args[i] === null ? "is not distinct from" : "=";
      return `${quote(col.name)} ${op} $${key.columns.length + i + 1}::pg_catalog.${quote(col.type)}`;
    })
    .join(" and ");
  const [other] = await c.unsafe(
    `select 1 from ${relation(t)} where (${where}) is not true and ${destination} limit 1`,
    [...key.oldValues.map((v) => v.text), ...args],
  );
  return Boolean(other);
}

async function rowWitness(
  c: postgres.ISql,
  scope: Scope,
  t: Target,
  selection: Awaited<ReturnType<typeof candidate>>,
  expectedWitness?: string,
) {
  const { keyJson, constraint, tracker } = selection;
  await c`reset role`;
  const [live] = await c<
    { id: string }[]
  >`select id from work_system_internal.original_row_witness
      where workspace_id=${scope.workspaceId} and relation_oid=${t.relationOid} and constraint_oid=${constraint.oid} and not deleted
        and current_key=${keyJson}::text::jsonb and watch_oid=${tracker.watch} and truncate_oid=${tracker.truncate} and fence_version=${tracker.fence}`;
  if (expectedWitness !== undefined && live?.id !== expectedWitness) conflict();
  return (
    live?.id ??
    storeRowWitness(
      c,
      scope.workspaceId,
      t.relationOid,
      constraint,
      tracker,
      keyJson,
    )
  );
}

export function captureOriginalRow(
  tx: Transaction,
  scope: Scope,
  t: Target,
  key: Key,
  expectedWitness?: string,
  proposed?: ProposedKey,
  observeTuple?: (revision: string) => void,
) {
  return original(
    tx,
    scope,
    t,
    async (c) => {
      const selection = await candidate(
        c,
        t,
        key,
        undefined,
        expectedWitness !== undefined,
        true,
        observeTuple,
      );
      const { row, constraint, where } = selection;
      if (!row) conflict();
      const id = await rowWitness(c, scope, t, selection, expectedWitness);
      if (proposed && expectedWitness !== undefined) {
        const occupied = await occupiedUpdateKey(
          c,
          t,
          key,
          row,
          proposed,
          where,
          constraint.nullsEqual,
        );
        return { originalRowId: id, before: row, occupied };
      }
      return { originalRowId: id, before: row };
    },
    expectedWitness !== undefined,
  );
}

function completeRecord(
  columns: { name: string; type: string }[],
  before: Row,
) {
  return (
    columns.length === Object.keys(before).length &&
    columns.every(
      (col) =>
        Object.hasOwn(before, col.name) && before[col.name]?.type === col.type,
    )
  );
}

// The PR caller locks and verifies its current version and passes the recorded
// INSERT. The canonical key identifies the user's selection, which need not be
// the constraint that the INSERT would violate.
export function observeInsertConflictTarget(
  tx: Transaction,
  scope: Scope,
  t: Target,
  selectedKey: Key,
  insertAfter: Row,
  expected?: { originalRowId: string; before: Row },
) {
  return original(tx, scope, t, async (c) => {
    const selection = await candidate(
      c,
      t,
      selectedKey,
      undefined,
      false,
      true,
    );
    const { row, columns, keys, where, values } = selection;
    if (!row || !completeRecord(columns, insertAfter)) conflict();
    if (
      expected &&
      (!expected.originalRowId ||
        !completeRecord(columns, expected.before) ||
        columns.some(
          ({ name }) => expected.before[name]?.text !== row[name]?.text,
        ))
    )
      conflict();

    // Ask PostgreSQL to compare the recorded INSERT using each actual unique
    // constraint's types, collation and null semantics on the selected row.
    const args = [...values];
    const alternatives = keys
      .filter(
        (k) =>
          k.nullsEqual ||
          k.columns.every((name) => insertAfter[name]?.text !== null),
      )
      .map(
        (k) =>
          "(" +
          k.columns
            .map((name) => {
              const value = insertAfter[name];
              if (!value) conflict();
              args.push(value.text);
              return quote(name) + " is not distinct from $" + args.length;
            })
            .join(" and ") +
          ")",
      );
    if (!alternatives.length) conflict();
    const [collision] = await c.unsafe(
      `select 1 from ${relation(t)} where (${where}) and (${alternatives.join(" or ")})`,
      args,
    );
    if (!collision) conflict();
    const originalRowId = await rowWitness(
      c,
      scope,
      t,
      selection,
      expected?.originalRowId,
    );
    return { originalRowId, before: row };
  });
}

// Read the same witness/fence and complete record as apply. An absent row at
// the old key alone does not prove that this deletion was already satisfied.
export function observeOriginalDelete(
  tx: Transaction,
  scope: Scope,
  t: Target,
  key: Key,
  id: string,
  before: Row,
) {
  return original(
    tx,
    scope,
    t,
    async (c) => {
      const { row, keyJson, constraint, tracker, columns } = await candidate(
        c,
        t,
        key,
        undefined,
        true,
        true,
      );
      if (
        !completeRecord(columns, before) ||
        key.columns.some(
          (col, i) => before[col.name]?.text !== key.oldValues[i]?.text,
        )
      )
        conflict();
      await c`reset role`;
      const [proof] =
        await c`select deleted from work_system_internal.original_row_witness
      where id=${id} and workspace_id=${scope.workspaceId} and relation_oid=${t.relationOid}
      and constraint_oid=${constraint.oid} and current_key=${keyJson}::text::jsonb
      and watch_oid=${tracker.watch} and truncate_oid=${tracker.truncate} and fence_version=${tracker.fence}`;
      if (!proof) conflict();
      if (proof.deleted && !row) return null;
      if (proof.deleted || !row) conflict();
      return { originalRowId: id, before: row };
    },
    true,
  );
}

type PlannedCascadeEntry = {
  target: Target;
  planned: PlannedRowEdit & { op: "update"; after: Row };
  preRow: Row;
  cascadedColumns: Set<string>;
  constraintOid: string;
  keyColumns: { name: string; type: string }[];
  tracker: NonNullable<Awaited<ReturnType<typeof trackedRelation>>>;
};

/** P-284 2b: Before executing an UPDATE on a parent table that triggers PG
 * ON UPDATE CASCADE/SET NULL/SET DEFAULT, lock every affected child table
 * (recursively) and verify every live referencing row matches a planned edit
 * in the current batch. Prevents any unrecorded child mutation. */
async function planUpdateCascades(
  c: postgres.ISql,
  scope: Scope,
  parentRow: Row,
  parentAfter: Row,
  parentIncoming: readonly IncomingReference[],
  cascadeCtx: CascadeApplyContext | undefined,
  tentative: Map<string, PlannedCascadeEntry>,
  visitedEdges: Set<string>,
) {
  const cascading = parentIncoming.filter((fk) => {
    if (["a", "r"].includes(fk.onUpdate)) return false;
    return fk.keyColumns.some(
      (name) =>
        Object.hasOwn(parentAfter, name) &&
        parentAfter[name]?.text !== parentRow[name]?.text,
    );
  });
  if (!cascading.length) return;

  for (const fk of cascading) {
    const keyValues = fk.keyColumns.map(
      (name) => parentRow[name]?.text ?? null,
    );
    if (keyValues.includes(null)) continue;
    if (!fk.readable) conflict();

    const edgeKey = `${fk.childOid}:${fk.name}:${JSON.stringify(keyValues)}`;
    if (visitedEdges.has(edgeKey)) continue;
    visitedEdges.add(edgeKey);

    await c`set local role ws_sql_reader`;
    const whereFk = fk.columns
      .map(
        (name, i) =>
          `${quote(name)} = ${castPlaceholder(fk.keyTypes[i] ?? fk.types[i] ?? "text", i + 1)}`,
      )
      .join(" and ");
    const [hit] = await c.unsafe<{ found: boolean }[]>(
      `select exists(select from ${relation(fk)} where ${whereFk}) as found`,
      keyValues,
    );
    await c`reset role`;
    if (!hit?.found) continue;

    if (!cascadeCtx) conflict();
    const childOid = Number(fk.childOid);
    const childTarget: Target = {
      schema: fk.schema,
      table: fk.table,
      relationOid: childOid,
    };
    const [locked] =
      await c`select pg_try_advisory_xact_lock(128007,${childOid}::oid::integer) as held`;
    if (!locked?.held) throw new OrdinaryDdlGuardError("busy");
    const childMeta = await lockTarget(c, childTarget, "exclusive", true);
    if (!childMeta.tracker) conflict();

    const childProjection = childMeta.columns
      .map((col) => `${quote(col.name)}::pg_catalog.text`)
      .join(",");
    const liveRowsRaw = await c
      .unsafe<Record<string, string | null>[]>(
        `select ${childProjection} from ${relation(childTarget)} where ${whereFk}`,
        keyValues,
      )
      .values();
    if (!liveRowsRaw.length) continue;

    const plannedForChild = cascadeCtx.remaining.filter(
      (p): p is PlannedRowEdit & { op: "update"; after: Row } =>
        p.op === "update" &&
        p.relationOid === childOid &&
        p.after !== undefined,
    );

    for (const raw of liveRowsRaw) {
      const liveRow: Row = Object.fromEntries(
        childMeta.columns.map((col, i) => [
          col.name,
          { type: col.type, text: raw[i] ?? null },
        ]),
      );

      // Find the unique planned edit whose witness and before-values match this live row.
      let matched:
        | {
            planned: PlannedRowEdit & { op: "update"; after: Row };
            constraintOid: string;
            physicalKeyCols: { name: string; type: string }[];
          }
        | undefined;

      for (const candidatePlan of plannedForChild) {
        const toPhysical = (name: string) =>
          candidatePlan.branchToPhysical?.get(name) ?? name;
        const keyCols = candidatePlan.rowKey.columns;
        const physicalKeyCols = keyCols.map((col) => ({
          name: toPhysical(col.name),
          type: col.type,
        }));
        const oldVals = candidatePlan.rowKey.oldValues;
        if (
          physicalKeyCols.some(
            (col, i) =>
              liveRow[col.name]?.type !== col.type ||
              liveRow[col.name]?.text !== oldVals[i]?.text,
          )
        )
          continue;
        if (
          Object.keys(candidatePlan.after).some((branchCol) => {
            if (!Object.hasOwn(candidatePlan.before, branchCol)) return true;
            const physCol = toPhysical(branchCol);
            if (!Object.hasOwn(liveRow, physCol)) {
              // A column added later in the same batch (before this child update
              // runs) does not exist on liveRow yet; its before-value is checked
              // against the live table once Branch A runs after ALTER TABLE.
              return (
                fk.columns.includes(physCol) ||
                !candidatePlan.priorAddedColumns?.has(branchCol)
              );
            }
            return (
              candidatePlan.before[branchCol]?.type !==
                liveRow[physCol]?.type ||
              candidatePlan.before[branchCol]?.text !== liveRow[physCol]?.text
            );
          })
        )
          continue;

        // Verify the witness ledger binds this exact live row to candidatePlan.originalRowId.
        const keyProjection = physicalKeyCols
          .map(
            (col, i) =>
              `$${i + 1}::pg_catalog.${quote(col.type)} as ${quote(col.name)}`,
          )
          .join(",");
        await c`set local role ws_sql_writer`;
        const [encoded] = await c.unsafe<{ encoded: string }[]>(
          `select row_to_json(k.*)::text as encoded from (select ${keyProjection}) k`,
          oldVals.map((v) => v.text),
        );
        await c`reset role`;
        if (!encoded) continue;
        const [proof] = await c<{ oid: string }[]>`
          select constraint_oid::text as oid
          from work_system_internal.original_row_witness
          where id=${candidatePlan.originalRowId}
            and workspace_id=${scope.workspaceId}
            and relation_oid=${childOid}
            and not deleted
            and current_key=${encoded.encoded}::text::jsonb
            and watch_oid=${childMeta.tracker.watch}
            and truncate_oid=${childMeta.tracker.truncate}
            and fence_version=${childMeta.tracker.fence}
          for update`;
        if (!proof) continue;
        if (matched) conflict();
        matched = {
          planned: candidatePlan,
          constraintOid: proof.oid,
          physicalKeyCols,
        };
      }

      if (!matched) conflict();
      const { planned, constraintOid, physicalKeyCols } = matched;
      const toBranch = (phys: string) =>
        planned.physicalToBranch?.get(phys) ?? phys;

      // Every FK column updated by PG cascade must be recorded in planned.after
      // (unless PG's action is a no-op keeping the current value).
      const expectedAfterForFk: Row = {};
      for (let i = 0; i < fk.columns.length; i++) {
        const colName = fk.columns[i];
        const parentKeyCol = fk.keyColumns[i];
        if (!colName || !parentKeyCol) conflict();
        const branchColName = toBranch(colName);
        const plannedCell = planned.after[branchColName];
        if (fk.onUpdate === "c") {
          const nextParentVal = parentAfter[parentKeyCol]?.text ?? null;
          if (liveRow[colName]?.text !== nextParentVal) {
            if (!Object.hasOwn(planned.after, branchColName) || !plannedCell)
              conflict();
            expectedAfterForFk[colName] = plannedCell;
          }
        } else if (fk.onUpdate === "n") {
          if (liveRow[colName]?.text !== null) {
            if (
              !Object.hasOwn(planned.after, branchColName) ||
              !plannedCell ||
              plannedCell.text !== null
            )
              conflict();
            expectedAfterForFk[colName] = plannedCell;
          }
        } else if (fk.onUpdate === "d") {
          if (Object.hasOwn(planned.after, branchColName) && plannedCell) {
            expectedAfterForFk[colName] = plannedCell;
          }
        }
      }

      const existing = tentative.get(planned.id);
      if (existing) {
        for (const colName of fk.columns) existing.cascadedColumns.add(colName);
      } else {
        tentative.set(planned.id, {
          target: childTarget,
          planned,
          preRow: liveRow,
          cascadedColumns: new Set(fk.columns),
          constraintOid,
          keyColumns: physicalKeyCols,
          tracker: childMeta.tracker,
        });
      }

      // Recursively check grandchildren triggered by this child's cascaded columns.
      if (Object.keys(expectedAfterForFk).length && childMeta.incoming.length) {
        await planUpdateCascades(
          c,
          scope,
          liveRow,
          expectedAfterForFk,
          childMeta.incoming,
          cascadeCtx,
          tentative,
          visitedEdges,
        );
      }
    }
  }
}

/** Verify post-cascade state of every child row touched by PG's ON UPDATE
 * cascade and register it in cascadeCtx so the child step doesn't re-run it. */
async function verifyAndRecordPostCascades(
  c: postgres.ISql,
  scope: Scope,
  tentative: Map<string, PlannedCascadeEntry>,
  cascadeCtx: CascadeApplyContext,
) {
  for (const entry of tentative.values()) {
    await c`reset role`;
    const [witness] = await c<{ current_key: Record<string, unknown> }[]>`
      select current_key from work_system_internal.original_row_witness
      where id=${entry.planned.originalRowId}
        and workspace_id=${scope.workspaceId}
        and relation_oid=${entry.target.relationOid}
        and constraint_oid=${entry.constraintOid}
        and not deleted`;
    if (!witness) conflict();

    await c`set local role ws_sql_writer`;
    const childMeta = await columnsFor(c, entry.target, undefined, false, true);
    const keyPredicates = entry.keyColumns.map((col, i) => {
      const val = witness.current_key[col.name];
      if (val === undefined) conflict();
      const text = val === null ? null : String(val);
      return {
        sql: `${quote(col.name)} ${text === null ? "is not distinct from" : "="} $${i + 1}::pg_catalog.${quote(col.type)}`,
        val: text,
      };
    });
    const projection = childMeta.columns
      .map((col) => `${quote(col.name)}::pg_catalog.text`)
      .join(",");
    const rows = await c
      .unsafe<Record<string, string | null>[]>(
        `select ${projection} from ${relation(entry.target)} where ${keyPredicates.map((p) => p.sql).join(" and ")}`,
        keyPredicates.map((p) => p.val),
      )
      .values();
    const raw = rows[0];
    if (rows.length !== 1 || !raw) conflict();
    const postRow: Row = Object.fromEntries(
      childMeta.columns.map((col, i) => [
        col.name,
        { type: col.type, text: raw[i] ?? null },
      ]),
    );

    // Every cascaded column must now equal the recorded planned value (or if
    // unchanged, match preRow), and every non-cascaded column must still equal preRow.
    const toBranch = (phys: string) =>
      entry.planned.physicalToBranch?.get(phys) ?? phys;
    for (const col of childMeta.columns) {
      const branchCol = toBranch(col.name);
      if (entry.cascadedColumns.has(col.name)) {
        const expected = Object.hasOwn(entry.planned.after, branchCol)
          ? entry.planned.after[branchCol]?.text
          : entry.preRow[col.name]?.text;
        if (postRow[col.name]?.text !== expected) conflict();
      } else if (postRow[col.name]?.text !== entry.preRow[col.name]?.text) {
        conflict();
      }
    }

    const postCascadeRow: Row = Object.fromEntries(
      Object.entries(postRow)
        .filter(([phys]) => !entry.planned.droppedBetween?.has(phys))
        .map(([phys, cell]) => [toBranch(phys), cell]),
    );
    const cascadedColumns = new Set(
      [...entry.cascadedColumns]
        .filter((phys) => !entry.planned.droppedBetween?.has(phys))
        .map(toBranch),
    );
    cascadeCtx.cascaded.set(entry.planned.id, {
      cascadedColumns,
      postCascadeRow,
    });
  }
}

export function applyOriginalRowEdit(
  tx: Transaction,
  scope: Scope,
  t: Target,
  edit: Edit,
  sessionId?: string,
  editId?: string,
  cascadeCtx?: CascadeApplyContext,
) {
  return original(tx, scope, t, async (c, _owner, nested) => {
    if (!edit.originalRowId || (edit.op !== "update" && edit.op !== "delete"))
      conflict();
    const [saved] = await c<
      { oid: string }[]
    >`select constraint_oid::text as oid from work_system_internal.original_row_witness where id=${edit.originalRowId} and workspace_id=${scope.workspaceId} and relation_oid=${t.relationOid}`;
    if (!saved) conflict();

    // Branch A: this child update was already partially or completely applied
    // by PG's ON UPDATE cascade when an earlier parent UPDATE ran in this tx.
    const priorCascade =
      editId && edit.op === "update"
        ? cascadeCtx?.cascaded.get(editId)
        : undefined;
    if (priorCascade && editId && edit.op === "update") {
      cascadeCtx?.cascaded.delete(editId);
      const postKey: Key = {
        kind: edit.rowKey.kind,
        columns: edit.rowKey.columns,
        oldValues: edit.rowKey.columns.map((col) => {
          const cell = priorCascade.postCascadeRow[col.name];
          if (!cell) conflict();
          return cell;
        }),
      };
      const {
        row,
        keyJson,
        constraint,
        tracker,
        columns,
        incoming,
        where,
        values,
        projection,
      } = await candidate(c, t, postKey, saved.oid, false, true);
      await c`reset role`;
      const [proof] =
        await c`select deleted,current_key= ${keyJson}::text::jsonb as matches
         from work_system_internal.original_row_witness where id=${edit.originalRowId} and workspace_id=${scope.workspaceId} and relation_oid=${t.relationOid}
         and constraint_oid=${constraint.oid} and watch_oid=${tracker.watch} and truncate_oid=${tracker.truncate} and fence_version=${tracker.fence} for update`;
      if (!proof?.matches || proof.deleted || !row) conflict();

      const touched = Object.keys(edit.after);
      if (
        !touched.length ||
        touched.some((name) => {
          if (!Object.hasOwn(row, name)) return true;
          if (Object.hasOwn(priorCascade.postCascadeRow, name)) {
            return (
              priorCascade.postCascadeRow[name]?.type !== row[name]?.type ||
              priorCascade.postCascadeRow[name]?.text !== row[name]?.text
            );
          }
          // Column was added by ALTER TABLE between the parent cascade and this
          // child update: verify its current backfilled value matches edit.before.
          return (
            !Object.hasOwn(edit.before, name) ||
            edit.before[name]?.type !== row[name]?.type ||
            edit.before[name]?.text !== row[name]?.text
          );
        })
      )
        conflict();

      if (
        !matchesProposedKey(edit.rowKey, row, {
          after: edit.after,
          newValues: edit.rowKey.newValues,
        })
      )
        conflict();

      const remainingTouched = touched.filter(
        (name) => row[name]?.text !== edit.after[name]?.text,
      );

      if (remainingTouched.length) {
        const refs = await c<{ anchor: string; column_name: string }[]>`
          select fk.anchor,fk.column_name from (${productForeignKeys(c)}) fk
          where fk.conrelid=${t.relationOid}::oid and fk.column_name in ${c(remainingTouched)}`;
        for (const { anchor, column_name } of refs) {
          const id = edit.after[column_name]?.text;
          if (id === null) continue;
          if (!sessionId || typeof id !== "string") conflict();
          const source = await fixedRowSource(nested, scope, sessionId, {
            schema: "work_system",
            table: anchor,
          });
          const visible = await source.query(
            sql`select 1 from work_system.${sql.identifier(anchor)} where id=${id}`,
          );
          if (!visible.length) conflict();
        }
        const remainingAfter: Row = Object.fromEntries(
          remainingTouched.flatMap((n) => {
            const cell = edit.after[n];
            return cell ? [[n, cell] as const] : [];
          }),
        );
        const tentative = new Map<string, PlannedCascadeEntry>();
        await planUpdateCascades(
          c,
          scope,
          row,
          remainingAfter,
          incoming,
          cascadeCtx,
          tentative,
          new Set(),
        );
        await c`set local role ws_sql_writer`;
        const bind = [...values];
        const assignments = remainingTouched.map((name) => {
          const value = edit.after[name];
          if (
            !value ||
            value.type !== row[name]?.type ||
            (value.text !== null && typeof value.text !== "string")
          )
            conflict();
          bind.push(value.text);
          return `${quote(name)}=$${bind.length}`;
        });
        const changed = await c
          .unsafe(
            `update ${relation(t)} set ${assignments.join(",")} where ${where} returning ${projection}`,
            bind,
          )
          .values();
        if (
          changed.length !== 1 ||
          columns.some(
            (col, i) =>
              changed[0]?.[i] !==
              (Object.hasOwn(edit.after, col.name)
                ? edit.after[col.name]
                : row[col.name]
              )?.text,
          )
        )
          conflict();
        for (const column of columns) {
          if (!column.identity || !remainingTouched.includes(column.name))
            continue;
          const next = edit.after[column.name]?.text;
          if (next !== row[column.name]?.text)
            await advanceOriginalIdentity(
              c,
              t,
              String(t.relationOid),
              column,
              next,
              true,
            );
        }
        if (tentative.size && cascadeCtx) {
          await verifyAndRecordPostCascades(c, scope, tentative, cascadeCtx);
        }
      }

      if (constraint.primary) {
        const keyColumns = edit.rowKey.columns;
        const oldValues = edit.rowKey.oldValues.map((cell) => cell.text);
        const newValues = edit.rowKey.newValues.map((cell) => cell.text);
        if (oldValues.some((value, i) => value !== newValues[i])) {
          await c`reset role`;
          await c`select work_system_internal.move_table_row_anchors(
            ${scope.workspaceId}::uuid, ${t.schema}::text, ${t.table}::text,
            ${JSON.stringify({ columns: keyColumns, values: oldValues })}::text::jsonb,
            ${JSON.stringify({ columns: keyColumns, values: newValues })}::text::jsonb)`;
        }
      }
      return "applied" as const;
    }

    const key = edit.rowKey;
    const {
      row,
      keyJson,
      constraint,
      tracker,
      columns,
      incoming,
      where,
      values,
      projection,
    } = await candidate(c, t, key, saved.oid, false, true);
    await c`reset role`;
    const [proof] =
      await c`select deleted,current_key= ${keyJson}::text::jsonb as matches
 from work_system_internal.original_row_witness where id=${edit.originalRowId} and workspace_id=${scope.workspaceId} and relation_oid=${t.relationOid}
 and constraint_oid=${constraint.oid} and watch_oid=${tracker.watch} and truncate_oid=${tracker.truncate} and fence_version=${tracker.fence} for update`;
    if (
      !proof?.matches ||
      key.columns.some(
        (col, i) =>
          edit.before[col.name]?.type !== col.type ||
          edit.before[col.name]?.text !== key.oldValues[i]?.text,
      )
    )
      conflict();
    if (edit.op === "delete" && !completeRecord(columns, edit.before))
      conflict();
    if (proof.deleted) {
      if (edit.op === "delete" && !row) return "already_deleted" as const;
      conflict();
    }
    if (!row) conflict();
    const touched =
      edit.op === "delete"
        ? columns.map((col) => col.name)
        : Object.keys(edit.after);
    if (
      !touched.length ||
      touched.some(
        (name) =>
          !Object.hasOwn(row, name) ||
          !Object.hasOwn(edit.before, name) ||
          edit.before[name]?.type !== row[name]?.type ||
          edit.before[name]?.text !== row[name]?.text,
      )
    )
      conflict();
    if (edit.op === "update") {
      // Native RI enforces existence. Only the current member's signed product
      // view can establish visibility for the FK values in this edit.
      const refs = await c<{ anchor: string; column_name: string }[]>`
        select fk.anchor,fk.column_name from (${productForeignKeys(c)}) fk
        where fk.conrelid=${t.relationOid}::oid and fk.column_name in ${c(touched)}`;
      for (const { anchor, column_name } of refs) {
        const id = edit.after[column_name]?.text;
        if (id === null) continue;
        if (!sessionId || typeof id !== "string") conflict();
        const source = await fixedRowSource(nested, scope, sessionId, {
          schema: "work_system",
          table: anchor,
        });
        const visible = await source.query(
          sql`select 1 from work_system.${sql.identifier(anchor)} where id=${id}`,
        );
        if (!visible.length) conflict();
      }
    }
    // P-284 2b: For DELETE, child changes precede parent DELETE, so no
    // referencing row may remain in any cascading incoming FK table.
    // For UPDATE, pre-verify every live referencing child row against the
    // planned edits in cascadeCtx before letting PG cascade once.
    const tentativeCascades = new Map<string, PlannedCascadeEntry>();
    if (edit.op === "delete") {
      const cascading = incoming.filter(
        (fk) => !["a", "r"].includes(fk.onDelete),
      );
      if (cascading.length) {
        await c`set local role ws_sql_reader`;
        for (const fk of cascading) {
          const keyValues = fk.keyColumns.map(
            (name) => row[name]?.text ?? null,
          );
          if (keyValues.includes(null)) continue;
          if (!fk.readable) conflict();
          const whereFk = fk.columns
            .map(
              (name, i) =>
                `${quote(name)} = ${castPlaceholder(fk.keyTypes[i] ?? fk.types[i] ?? "text", i + 1)}`,
            )
            .join(" and ");
          const [hit] = await c.unsafe<{ found: boolean }[]>(
            `select exists(select from ${relation(fk)} where ${whereFk}) as found`,
            keyValues,
          );
          if (hit?.found) conflict();
        }
        await c`reset role`;
      }
    } else {
      await planUpdateCascades(
        c,
        scope,
        row,
        edit.after,
        incoming,
        cascadeCtx,
        tentativeCascades,
        new Set(),
      );
    }
    await c`set local role ws_sql_writer`;
    if (edit.op === "delete") {
      const removed = await c.unsafe(
        `delete from ${relation(t)} where ${where}`,
        values,
      );
      if (removed.count !== 1) conflict();
    } else {
      if (
        !matchesProposedKey(key, row, {
          after: edit.after,
          newValues: edit.rowKey.newValues,
        })
      )
        conflict();
      // candidate() holds the table lock. The witness, before values and
      // proposed key above were all checked against this same live row.
      if (isUnchangedIdentityUpdate(columns, edit.after, row))
        return "applied" as const;
      const bind = [...values];
      const assignments = touched.map((name) => {
        const value = edit.after[name];
        if (
          !value ||
          value.type !== row[name]?.type ||
          (value.text !== null && typeof value.text !== "string")
        )
          conflict();
        bind.push(value.text);
        return `${quote(name)}=$${bind.length}`;
      });
      const changed = await c
        .unsafe(
          `update ${relation(t)} set ${assignments.join(",")} where ${where} returning ${projection}`,
          bind,
        )
        .values();
      if (
        changed.length !== 1 ||
        columns.some(
          (col, i) =>
            changed[0]?.[i] !==
            (Object.hasOwn(edit.after, col.name)
              ? edit.after[col.name]
              : row[col.name]
            )?.text,
        )
      )
        conflict();
      for (const column of columns) {
        if (!column.identity || !Object.hasOwn(edit.after, column.name))
          continue;
        const next = edit.after[column.name]?.text;
        if (next !== row[column.name]?.text)
          await advanceOriginalIdentity(
            c,
            t,
            String(t.relationOid),
            column,
            next,
            true,
          );
      }
      if (tentativeCascades.size && cascadeCtx) {
        await verifyAndRecordPostCascades(
          c,
          scope,
          tentativeCascades,
          cascadeCtx,
        );
      }
      if (constraint.primary) {
        const keyColumns = key.columns;
        // Both arrays have been checked against the locked row and RETURNING above.
        const oldValues = key.oldValues.map((cell) => cell.text);
        const newValues = edit.rowKey.newValues.map((cell) => cell.text);
        if (oldValues.some((value, i) => value !== newValues[i])) {
          // The product principal moves comment anchors after a verified UPDATE.
          // The row writer has no privileges on the internal channel tables.
          await c`reset role`;
          await c`select work_system_internal.move_table_row_anchors(
            ${scope.workspaceId}::uuid, ${t.schema}::text, ${t.table}::text,
            ${JSON.stringify({ columns: keyColumns, values: oldValues })}::text::jsonb,
            ${JSON.stringify({ columns: keyColumns, values: newValues })}::text::jsonb)`;
        }
      }
    }
    return "applied" as const;
  });
}
