import { PostgresJsSession } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import {
  externalReadGeneration,
  isExternalProductTransaction,
} from "./external-read.ts";
import type { Transaction } from "./index.ts";
import { lockOrdinaryDdl, OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";

export class OriginalInsertError extends Error {
  constructor(
    readonly code: "forbidden" | "conflict" | "sql_setup_required",
    reason?: string,
  ) {
    super(
      reason ??
        {
          forbidden: "Join the database to merge its data changes.",
          conflict: "Conflicts with original data.",
          sql_setup_required: "The original row writer is unavailable.",
        }[code],
    );
  }
}
export type OriginalWriteScope = {
  workspaceId: string;
  memberId: string;
  rdbId: string;
};

// Keep current membership and the ordinary DDL fence locked through the caller's
// review/History commit. User objects are touched only after switching roles.
export async function withOriginalWriter<T>(
  tx: Transaction,
  scope: OriginalWriteScope,
  targetOids: readonly (number | undefined)[],
  write: (conn: postgres.ISql) => Promise<T>,
): Promise<T> {
  if (scope.rdbId !== scope.workspaceId)
    throw new OriginalInsertError("forbidden");
  return await tx.transaction(async (nested) => {
    const session = nested._.session;
    if (!(session instanceof PostgresJsSession))
      throw new OriginalInsertError("sql_setup_required");
    const conn: postgres.ISql = session.client;
    const [caller] =
      await conn`select current_setting('search_path') as path, current_setting('role') as role
        where current_user=session_user and current_setting('transaction_isolation')='read committed'`;
    if (!caller) throw new OriginalInsertError("sql_setup_required");
    await conn`set local search_path=pg_catalog,pg_temp`;
    const [member] =
      await conn`select m.role from work_system_internal.ws_member m where m.id=${scope.memberId} and
        m.workspace_id=${scope.workspaceId}::uuid and m.active and not exists(select from work_system_internal.ws_workspace where id<>${scope.workspaceId}::uuid) for share of m`;
    if (!member) throw new OriginalInsertError("forbidden");
    if (member.role !== "owner") {
      const [participant] =
        await conn`select 1 from work_system_internal.builtin_rdb_members where member_id=${scope.memberId} for share`;
      if (!participant) throw new OriginalInsertError("forbidden");
    }
    if (isExternalProductTransaction()) await externalReadGeneration(conn);
    await lockOrdinaryDdl(conn);
    const [writer] =
      await conn`select 1 from pg_roles r where rolname='ws_sql_writer'
        and not (rolcanlogin or rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)
        and not exists(select from pg_auth_members where member=r.oid)
        and not has_schema_privilege(r.oid,'work_system_internal','USAGE,CREATE')
        and not exists(select from pg_namespace n where n.nspname='work_system_ref'
          and has_schema_privilege(r.oid,n.oid,'CREATE'))
        and not exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='work_system_ref' and c.relkind in ('r','p','v','m','f')
            and (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
              or has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE')))
        and pg_has_role(session_user,r.oid,'SET') and r.oid<>(select datdba from pg_database where datname=current_database())`;
    if (!writer) throw new OriginalInsertError("sql_setup_required");
    // Lock overlapping batches in catalog OID order before the first INSERT.
    // An unavailable lock retries in a fresh transaction, releasing the DDL fence.
    for (const oid of [...new Set(targetOids)].sort(
      (a, b) => (a ?? 0) - (b ?? 0),
    )) {
      if (!Number.isSafeInteger(oid) || !oid || oid < 1 || oid > 4294967295)
        throw new OriginalInsertError("conflict");
      const [lock] =
        await conn`select pg_try_advisory_xact_lock(128007,${oid}::oid::integer) as held`;
      if (!lock?.held) throw new OrdinaryDdlGuardError("busy");
    }
    await conn`set local role ws_sql_writer`;
    const result = await write(conn);
    await conn`select set_config('role',${caller.role},true),set_config('search_path',${caller.path},true)`;
    return result;
  });
}
