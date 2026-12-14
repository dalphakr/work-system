import { isIP } from "node:net";
import postgres, { type TransactionSql } from "postgres";

interface Target {
  host: string;
  port: number;
  user: string;
  database: string;
  password: string;
  sslMode: "require" | "verify-full" | "disable";
}
interface CatalogRow {
  schema_name: string;
  name: string | null;
  oid: number | null;
  kind: "table" | "materialized_view" | "view";
  description: string | null;
  estimated_rows: number | null;
  writable: boolean;
}
export interface ExternalSession {
  tx: TransactionSql;
  version: string;
  writable: boolean;
}
export interface ExternalReadOptions {
  queryTimeoutSeconds?: number;
  statementTimeoutMs?: number;
  signal?: AbortSignal;
  // Every statement of the read sees one snapshot of the original.
  repeatableRead?: boolean;
}
export class UnsupportedPostgresVersion extends Error {}
export async function withExternalPostgresRead<T>(
  target: Target,
  addresses: string[],
  read: (session: ExternalSession) => Promise<T>,
  options?: ExternalReadOptions,
) {
  return withExternalTransaction(target, addresses, "read only", read, options);
}
export function withExternalInsertTransaction<T>(
  target: Target,
  addresses: string[],
  write: (session: ExternalSession) => Promise<T>,
) {
  return withExternalTransaction(target, addresses, "read write", write);
}
async function withExternalTransaction<T>(
  target: Target,
  addresses: string[],
  mode: "read only" | "read write",
  read: (session: ExternalSession) => Promise<T>,
  options?: ExternalReadOptions,
) {
  options?.signal?.throwIfAborted();
  const queryTimeout = options?.queryTimeoutSeconds ?? 8;
  const statementTimeout = options?.statementTimeoutMs ?? 5000;
  // Use the approved IP for transport and the original hostname for certificate verification.
  const db = postgres({
    host: addresses,
    port: target.port,
    database: target.database,
    user: target.user,
    password: () => target.password,
    ssl:
      target.sslMode === "disable"
        ? false
        : target.sslMode === "require"
          ? "require"
          : {
              rejectUnauthorized: true,
              ...(!isIP(target.host) && { servername: target.host }),
            },
    max: 1,
    connect_timeout: 5,
    query_timeout: queryTimeout,
    fetch_types: false,
    onnotice: () => {},
    connection: {
      application_name: "work-system-external-catalog",
      options: `-c search_path=pg_catalog -c statement_timeout=${statementTimeout}`,
    },
  });
  let work: Promise<T> | undefined;
  try {
    const begin = options?.repeatableRead
      ? `isolation level repeatable read ${mode}`
      : mode;
    const result = await db.begin(begin, async (tx) => {
      const [version] = await tx<
        { version: string; num: number; standby: boolean; read_only: boolean }[]
      >`select current_setting('server_version') as version,
             current_setting('server_version_num')::int as num,
             pg_is_in_recovery() as standby,
             current_setting('default_transaction_read_only')='on' as read_only`;
      if (!version || version.num < 130000)
        throw new UnsupportedPostgresVersion();
      work = read({
        tx,
        version: version.version,
        writable: !version.standby && !version.read_only,
      });
      return { value: await work };
    });
    return result.value;
  } finally {
    // A broken lease rejects begin() independently of the callback. The caller
    // still holds product locks until its in-flight bookkeeping has settled.
    if (mode === "read write" && work) await work.catch(() => {});
    await db.end({ timeout: 1 });
  }
}
export function readExternalCatalog(tx: TransactionSql) {
  return tx<
    CatalogRow[]
  >`select n.nspname as schema_name,c.relname as name,c.oid::int8::float8 as oid,
 case c.relkind when 'm' then 'materialized_view' when 'v' then 'view' else 'table' end as kind,
 obj_description(c.oid,'pg_class') description, case when c.reltuples>=0 then floor(c.reltuples)::float8 end estimated_rows,
 (has_schema_privilege(n.oid,'CREATE') or coalesce(c.writable,false)) writable
 from pg_namespace n left join (
 select c.*,has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE') or has_any_column_privilege(c.oid,'INSERT,UPDATE') writable
 from pg_class c where c.relkind in ('r','p','v','m')
 and (has_table_privilege(c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') or has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE'))
 ) c on c.relnamespace=n.oid
 where not starts_with(n.nspname::text,'pg_') and n.nspname<>'information_schema' and has_schema_privilege(n.oid,'USAGE') order by n.nspname,c.relname`;
}
