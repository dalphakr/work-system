// DQ-12. This fence covers ordinary transactional DDL in the current database.
// The server owns authorization and must drain reads for uncovered maintenance.
import type postgres from "postgres";
import { readGenerations, readSignals } from "./read-signal.ts";
import { checkedReadStatements, type ReadRelation } from "./structured-read.ts";

// SHA-256 over pg_proc.prosrc (the $guard$ body in sql/release-guard.sql).
// An old or unrecognized implementation still supports ordinary product startup.
const ordinaryDdlV1 =
  "379390342dde4a26b792f34c524af0815875bbf40493fa201b21062c128e5620";

export class OrdinaryDdlGuardError extends Error {
  constructor(readonly reason: "unavailable" | "busy") {
    super(
      reason === "busy"
        ? "A schema change is in progress."
        : "The ordinary DDL read guard is unavailable.",
    );
  }
}

/** Invoke inside userSql.run("read") on its leased connection. The callback
 * must consume the checked input and finish on this connection before returning.
 * The transaction-scoped fence stays held until the surrounding transaction ends.
 * This does not certify role changes, disabled event triggers or maintenance
 * spanning multiple transactions. Such installations must gate reads separately. */
export async function withCheckedOrdinaryDdlRead<T>(
  conn: postgres.ISql,
  input: string,
  read: (
    conn: postgres.ISql,
    checkedInput: string,
    statements: readonly string[],
  ) => Promise<T>,
  onRelation?: (relation: ReadRelation) => void,
): Promise<T> {
  const signal = readSignals.get(conn);
  signal?.throwIfAborted();
  // SAVEPOINT is refused outside an explicit transaction; SET LOCAL alone
  // would only warn there and an autocommit advisory lock would expire.
  await conn`savepoint ws_ordinary_ddl_read`.signal(signal);
  await conn`release savepoint ws_ordinary_ddl_read`.signal(signal);
  const [session] =
    await conn`select current_user as role,session_user as login,
    pg_catalog.current_setting('search_path') as path,
    pg_catalog.current_setting('transaction_read_only') as ro,
    pg_catalog.current_setting('transaction_isolation') as isolation`.signal(
      signal,
    );
  if (
    session?.role !== "ws_sql_reader" ||
    session.login !== "ws_sql_sandbox" ||
    session.path !== "public, work_system" ||
    session.ro !== "on" ||
    session.isolation !== "read committed"
  )
    throw new OrdinaryDdlGuardError("unavailable");

  await conn`set local search_path = pg_catalog, pg_temp`.signal(signal);
  await lockOrdinaryDdl(conn);
  await conn`set local search_path = public, work_system`.signal(signal);
  const statements = await checkedReadStatements(conn, input, onRelation);
  signal?.throwIfAborted();
  return read(conn, input, statements);
}

// Both callers establish a READ COMMITTED transaction and a catalog-only path.
export async function lockOrdinaryDdl(conn: postgres.ISql) {
  const signal = readSignals.get(conn);
  // A separate statement after the lock gets a fresh READ COMMITTED snapshot
  // if another DDL transaction committed just before acquisition.
  const [lock] =
    await conn`select pg_catalog.pg_try_advisory_xact_lock_shared(128006::pg_catalog.int4,12::pg_catalog.int4) as acquired`.signal(
      signal,
    );
  if (!lock?.acquired) throw new OrdinaryDdlGuardError("busy");
  const [guard] = await conn`select exists (
    select from pg_event_trigger e join pg_proc p on p.oid=e.evtfoid
    join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang
    where e.evtname='ws_require_release' and e.evtevent='ddl_command_start'
      and e.evtenabled='A' and e.evttags is null and current_setting('event_triggers')='on'
      and n.nspname='work_system_internal' and p.proname='ws_require_release'
      and l.lanname='plpgsql' and not p.prosecdef and p.pronargs=0
      and p.prorettype='event_trigger'::regtype and p.proconfig=array['search_path=pg_catalog, pg_temp']
      and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=${ordinaryDdlV1}
  ) as supported`.signal(signal);
  if (!guard?.supported) throw new OrdinaryDdlGuardError("unavailable");
}

export type { ReadRelation } from "./structured-read.ts";

export function readLeaseGeneration(conn: postgres.ISql) {
  return readGenerations.get(conn);
}
