import { AsyncLocalStorage } from "node:async_hooks";
import type postgres from "postgres";
import { OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";

const externalClients = new WeakSet<object>();
const externalContext = new AsyncLocalStorage<boolean>();

export function markExternalProductClient(client: object) {
  externalClients.add(client);
}

export function isExternalProductClient(client: object) {
  return externalClients.has(client);
}

export function runInExternalProductContext<T>(work: () => T): T {
  return externalContext.run(true, work);
}

export function isExternalProductTransaction() {
  return externalContext.getStore() === true;
}

// Both the authenticated product transaction and the actual sandbox transaction
// keep this shared lease until they finish. The DBA controls its durable stamp.
export async function externalReadGeneration(
  conn: postgres.ISql,
  signal?: AbortSignal,
) {
  const [lease] =
    await conn`select pg_catalog.pg_try_advisory_xact_lock_shared(128006,15) as acquired`.signal(
      signal,
    );
  if (!lease?.acquired) throw new OrdinaryDdlGuardError("unavailable");
  const [row] = await conn<{ stamp: string }[]>`
    select pg_catalog.obj_description(n.oid,'pg_namespace') as stamp
    from pg_catalog.pg_namespace n
    cross join pg_catalog.pg_event_trigger e
    join pg_catalog.pg_roles r on r.oid=e.evtowner
    cross join pg_catalog.pg_database d
    where n.nspname='work_system_external_read_control' and e.evtname='ws_require_release'
      and e.evtenabled='A' and r.rolname not in ('ws_sql_sandbox','ws_sql_reader','ws_sql_writer')
      and d.datname=pg_catalog.current_database()
      and pg_catalog.current_setting('transaction_isolation')='read committed'
      and n.nspowner in (e.evtowner, d.datdba, 'pg_database_owner'::pg_catalog.regrole)
      and not exists (select from pg_catalog.pg_locks where locktype='advisory'
        and granted and database=d.oid and classid=128006 and objid=14 and objsubid=2)
      and case when pg_catalog.pg_is_in_recovery() then false else
        pg_catalog.obj_description(n.oid,'pg_namespace') like
          pg_catalog.concat_ws('/', 'ws-read-v1', d.oid,
            extract(epoch from pg_catalog.pg_postmaster_start_time()),
            pg_catalog.left(pg_catalog.pg_walfile_name(pg_catalog.pg_current_wal_lsn()),8)) || '/%'
        end`.signal(signal);
  if (!row?.stamp) throw new OrdinaryDdlGuardError("unavailable");
  return row.stamp;
}
