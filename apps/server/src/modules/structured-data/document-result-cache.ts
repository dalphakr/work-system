import type { consumeMemberQuery } from "@work-system/db/consume-member-query";
import {
  readLeaseGeneration,
  withCheckedOrdinaryDdlRead,
} from "@work-system/db/ordinary-ddl-read";

type Lease = Parameters<typeof consumeMemberQuery>[0];
type Result = Awaited<ReturnType<typeof consumeMemberQuery>> & {
  resultAt: string;
};

// bindViewer allocates a transaction ID even for a read. Consecutive quiet
// snapshots prove that no other transaction could have changed the database
// between the materialized rows and their reuse (including external DML).
async function quietReader(lease: Lease, signal: AbortSignal) {
  const [row] = await lease<{ xid: string | null }[]>`
    select case when pg_catalog.pg_snapshot_xmax(s) = pg_catalog.pg_current_xact_id()
      and pg_catalog.pg_snapshot_xmin(s) = pg_catalog.pg_snapshot_xmax(s)
      then pg_catalog.pg_current_xact_id()::text end as xid
    from pg_catalog.pg_current_snapshot() s`.signal(signal);
  return row?.xid ?? null;
}

type ExternalStamp = { server: string; snapshot: string; quiet: string | null };

export type CachedDocumentRead = {
  cache: DocumentResultCache;
  key: string;
  fresh: boolean;
};

export class DocumentResultCache {
  private nextReader: bigint | undefined;
  private entries = new Map<
    string,
    { expires: number; result: Result; stamp?: ExternalStamp }
  >();
  private remember(key: string, result: Result, stamp?: ExternalStamp) {
    if (Buffer.byteLength(JSON.stringify(result)) > 512 * 1024) return;
    for (const [id, entry] of this.entries) {
      if (entry.expires <= Date.now() || this.entries.size >= 32)
        this.entries.delete(id);
    }
    this.entries.set(key, { expires: Date.now() + 300_000, result, stamp });
  }

  // External reads have no bindViewer transaction ID. Bind the entry to
  // the remote server and its MVCC snapshot in the same read-only transaction
  // as the query. A DML or privilege commit makes the old snapshot unusable.
  async readExternal(
    key: string,
    fresh: boolean,
    tx: Lease,
    signal: AbortSignal,
    read: () => Promise<Omit<Result, "resultAt">>,
  ) {
    const [stamp] = await tx<ExternalStamp[]>`
      select pg_catalog.concat_ws('/', pg_catalog.inet_server_addr(),
        pg_catalog.inet_server_port(), extract(epoch from pg_catalog.pg_postmaster_start_time()),
        current_database(), current_user, pg_catalog.pg_is_in_recovery()) as server,
        s::text as snapshot, case when pg_catalog.pg_snapshot_xmin(s) = pg_catalog.pg_snapshot_xmax(s)
        then pg_catalog.pg_snapshot_xmax(s)::text end as quiet
      from pg_catalog.pg_current_snapshot() s`.signal(signal);
    if (!stamp) throw new Error("Missing external database snapshot.");
    const saved = this.entries.get(key);
    if (
      !fresh &&
      saved?.stamp?.server === stamp.server &&
      saved.expires > Date.now()
    ) {
      if (saved.stamp.snapshot === stamp.snapshot) return saved.result;
      // When both databases share a cluster, the branch preview's product viewer
      // allocates and rolls back one XID. An aborted transaction changed no rows
      // or grants. Every committed or unaccounted-for XID forces a new read.
      if (
        saved.stamp.quiet &&
        stamp.quiet &&
        BigInt(saved.stamp.quiet) + 1n === BigInt(stamp.quiet)
      ) {
        const [previous] = await tx<{ aborted: boolean }[]>`
          select pg_catalog.pg_xact_status(${saved.stamp.quiet}::pg_catalog.xid8) = 'aborted' as aborted`.signal(
          signal,
        );
        if (previous?.aborted) return saved.result;
      }
    }
    this.entries.delete(key);
    const result = { ...(await read()), resultAt: new Date().toISOString() };
    this.remember(key, result, stamp);
    return result;
  }

  async read(
    key: string,
    fresh: boolean,
    lease: Lease,
    sql: string,
    signal: AbortSignal,
    read: () => Promise<Awaited<ReturnType<typeof consumeMemberQuery>>>,
  ) {
    const generation = readLeaseGeneration(lease);
    if (generation) key = JSON.stringify([generation, key]);
    const before = await quietReader(lease, signal);
    const xid = before ? BigInt(before) : undefined;
    if (xid === undefined || this.nextReader !== xid) this.entries.clear();
    this.nextReader = xid === undefined ? undefined : xid + 1n;
    const saved = this.entries.get(key);
    if (!fresh && before && saved && saved.expires > Date.now()) {
      const cached = await withCheckedOrdinaryDdlRead(
        lease,
        sql,
        async () => (await quietReader(lease, signal)) === before,
      );
      if (cached) return saved.result;
    }
    this.entries.delete(key);
    const result = { ...(await read()), resultAt: new Date().toISOString() };
    if (
      before &&
      this.nextReader === BigInt(before) + 1n &&
      (await quietReader(lease, signal)) === before
    )
      this.remember(key, result);
    return result;
  }
}
