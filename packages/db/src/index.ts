import { AsyncLocalStorage } from "node:async_hooks";
import { aliasedTable, getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { runInExternalProductContext } from "./external-read.ts";
export type Database = PostgresJsDatabase;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

// PostgreSQL requires an unqualified relation name in FOR UPDATE/NO KEY UPDATE/SHARE OF,
// even when the FROM clause uses a schema-qualified table.
export function lockTarget<T extends PgTable>(table: T): T {
  return aliasedTable(table, getTableName(table));
}

/**
 * Small pools for transactions a command opens beside its own. They are apart
 * from the main pool so commands holding every main connection can't starve
 * them. Announcements wait for the workspace sequence row that a command holds
 * after it emits, so they have their own pool and can't starve separate
 * commits, which never wait for that row.
 */
export type SeparatePools = { announcements: Database; commits: Database };
const separatePools = new WeakMap<Database, SeparatePools>();
export function setSeparatePools(db: Database, pools: SeparatePools) {
  separatePools.set(db, pools);
}
/** The separate pools opened with db, or db itself for a bare connection. */
export function separatePoolsOf(db: Database): SeparatePools {
  return separatePools.get(db) ?? { announcements: db, commits: db };
}

// Provider health observations outlive a failed command or nested savepoint.
// Flush only after the outer transaction has released its row locks.
type Observation = (db: Database) => Promise<void>;
const observations = new AsyncLocalStorage<{
  db: Database;
  list: Observation[];
}>();
export function afterTransaction(observe: Observation) {
  const scope = observations.getStore();
  if (!scope) throw new Error("Missing database transaction");
  scope.list.push(observe);
}
/** A provider can publish progress independently of the transaction running its turn. */
export function transactionAnnouncements() {
  const scope = observations.getStore();
  if (!scope) throw new Error("Missing database transaction");
  return separatePoolsOf(scope.db).announcements;
}
export function trackTransactions(db: Database, externalFence = false) {
  const transaction = db.transaction.bind(db);
  db.transaction = async (work, config) => {
    const list: Observation[] = [];
    const run = () =>
      observations.run({ db, list }, () => transaction(work, config));
    try {
      return await (externalFence ? runInExternalProductContext(run) : run());
    } finally {
      // An observation runs after the outcome is decided. Its own failure is
      // logged so it neither replaces the command's error nor fails a
      // committed transaction, and the later observations still run.
      for (const observe of list)
        await observe(db).catch((error: unknown) =>
          console.error("After-transaction observation failed", error),
        );
    }
  };
}
