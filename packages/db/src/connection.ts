import { randomBytes, randomUUID } from "node:crypto";
import {
  access,
  link,
  mkdir,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";

import postgres from "postgres";
import { loadEmbeddedPostgres } from "./embedded-postgres.ts";
import { markExternalProductClient } from "./external-read.ts";
import { initializeExternalReadControl } from "./external-read-setup.ts";
import { setSeparatePools, trackTransactions } from "./index.ts";
import { runMigrations, verifyMigrations } from "./migrate.ts";
import { availablePort } from "./postgres-port.ts";
import {
  openReferenceCleanup,
  provisionReferenceCleanup,
} from "./reference-cleanup.ts";
import { clearStalePostmasterPid } from "./stale-postmaster.ts";
import { provisionEmbeddedUserSql, userSqlPool } from "./user-sql.ts";

export async function installationSecret(directory: string, filename: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, filename);
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  const temporary = `${path}.${randomUUID()}`;
  await writeFile(temporary, randomBytes(32).toString("hex"), {
    mode: 0o600,
    flag: "wx",
  });
  try {
    await link(temporary, path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
      throw error;
  } finally {
    await unlink(temporary);
  }
  return readFile(path, "utf8");
}
/** Set on every connection of an installed release so its schema changes pass the guard below. */
const releaseSetting = "work_system.release";

/**
 * Makes the database refuse schema changes from any connection that does not
 * carry releaseSetting, such as an older checkout or psql, and keeps the
 * read-only investigation role ws_readonly with the password in
 * readonly.secret. Runs on every start of an installed release, so a database
 * created before the guard gets it on its next start.
 */
async function guardSchema(admin: postgres.Sql, dataDir: string) {
  const password = await installationSecret(dataDir, "readonly.secret");
  if (!/^[0-9a-f]+$/.test(password))
    throw new Error("readonly.secret must be a hex string.");
  const ddl = await readFile(
    new URL("../sql/release-guard.sql", import.meta.url),
    "utf8",
  );
  await admin.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(916538183)`;
    await tx.unsafe(ddl).simple();
    await tx`do $role$ begin
      if not exists (select from pg_roles where rolname='ws_readonly') then create role ws_readonly; end if;
    end $role$`;
    await tx.unsafe(
      `alter role ws_readonly with login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`,
    );
    await tx`alter role ws_readonly set default_transaction_read_only = on`;
    await tx`grant pg_read_all_data to ws_readonly`;
  });
}

// A restricted installation verifies the DBA-owned guard before the first
// migration. It never needs CREATE EVENT TRIGGER, CREATEROLE or role passwords.
async function externallyManagedGuard(admin: postgres.Sql) {
  const [row] = await admin`
    select (select rolsuper from pg_catalog.pg_roles where rolname=current_user) as privileged,
      exists (select from pg_catalog.pg_event_trigger e
        join pg_catalog.pg_proc p on p.oid=e.evtfoid
        join pg_catalog.pg_namespace n on n.oid=p.pronamespace
        where e.evtname='ws_require_release' and e.evtevent='ddl_command_start'
          and e.evtenabled='A' and e.evttags is null
          and n.nspname='work_system_internal' and p.proname='ws_require_release') as guarded`;
  if (row?.privileged) return false;
  if (!row?.guarded)
    throw new Error(
      "Ask the database administrator to install packages/db/sql/release-guard.sql before starting this release.",
    );
  return true;
}

/**
 * Opens the database in dataDir, or at url. By default forward-only SQL
 * migrations are applied up to this checkout. With migrate: false nothing is
 * changed and a database whose schema differs from this checkout is refused,
 * so tools never alter an installed database that a release owns.
 * An installed release passes its name as release. Its connections carry
 * releaseSetting and the database is guarded against schema changes from
 * connections without it.
 */
export async function openDatabase(
  dataDir: string,
  url?: string,
  {
    migrate = true,
    release,
    externalProductRelease,
    migrationsDir,
    referenceCleanup = false,
  }: {
    referenceCleanup?: boolean;
    migrate?: boolean;
    release?: string;
    /** Verified Docker stamp for the external product pools only. DBA owns the guard and roles. */
    externalProductRelease?: string;
    migrationsDir?: string;
  } = {},
) {
  let stopCluster: (() => Promise<void>) | undefined;
  const releaseSignalHooks: Array<() => void> = [];
  const embedded = !url;
  const productRelease =
    release ?? (embedded ? undefined : externalProductRelease);
  const externalFence = !embedded && Boolean(productRelease);
  if (!url) {
    const signals = ["SIGINT", "SIGTERM"] as const;
    const existing = signals.map(
      (signal) => new Set(process.listeners(signal)),
    );
    const { default: EmbeddedPostgres } = await loadEmbeddedPostgres();
    // The package installs signal listeners on import that stop PostgreSQL
    // immediately. The server takes ownership once its own handlers are ready.
    for (const [i, signal] of signals.entries()) {
      for (const listener of process.listeners(signal)) {
        if (!existing[i]?.has(listener))
          releaseSignalHooks.push(() => process.off(signal, listener));
      }
    }
    const password = await installationSecret(dataDir, "postgres.secret");
    const databaseDir = join(dataDir, "postgres");
    const port = await availablePort();
    const cluster = new EmbeddedPostgres({
      databaseDir,
      port,
      user: "work_system",
      password,
      authMethod: "scram-sha-256",
      persistent: true,
      autoRehydrateSymlinks: true,
      initdbFlags: ["--encoding=UTF8", "--locale=C"],
      postgresFlags: ["-h", "127.0.0.1", "-c", "unix_socket_directories="],
      onLog: () => {},
      onError: (message) => console.error(message),
    });
    if (
      !(await access(join(databaseDir, "PG_VERSION")).then(
        () => true,
        () => false,
      ))
    ) {
      if (!migrate) throw new Error(`No database in ${databaseDir}`);
      await cluster.initialise();
    }
    await clearStalePostmasterPid(databaseDir);
    await cluster.start();
    stopCluster = () => cluster.stop();
    url = `postgres://work_system:${password}@127.0.0.1:${port}/postgres`;
  }
  const pool = (max: number) =>
    postgres(url, {
      max,
      onnotice: () => {},
      connection: {
        search_path: "work_system_internal,pg_catalog",
        ...(productRelease ? { [releaseSetting]: productRelease } : {}),
      },
    });
  const client = pool(8);
  const announcementClient = pool(2);
  const commitClient = pool(2);
  if (externalFence) {
    for (const each of [client, announcementClient, commitClient])
      markExternalProductClient(each);
  }
  const db = drizzle(client);
  const announcements = drizzle(announcementClient);
  const commits = drizzle(commitClient);
  for (const each of [db, announcements, commits])
    trackTransactions(each, externalFence);
  setSeparatePools(db, { announcements, commits });
  let userSql: ReturnType<typeof userSqlPool> | undefined;
  let cleanup: ReturnType<typeof openReferenceCleanup> | undefined;
  async function close() {
    try {
      await Promise.all([
        cleanup?.close(),
        userSql?.close(),
        ...[client, announcementClient, commitClient].map((each) =>
          each.end({ timeout: 5 }),
        ),
      ]);
    } finally {
      await stopCluster?.();
    }
  }
  try {
    if (!migrate) await verifyMigrations(client, { migrationsDir });
    else {
      const dbaGuard =
        productRelease && !embedded && (await externallyManagedGuard(client));
      await runMigrations(client, { migrationsDir });
      if (release && !dbaGuard) await guardSchema(client, dataDir);
      if (externalFence) await initializeExternalReadControl(client);
    }
    let sandboxPassword: string | undefined;
    if (migrate && embedded) {
      sandboxPassword = await installationSecret(dataDir, "sql-sandbox.secret");
      await provisionEmbeddedUserSql(client, sandboxPassword);
    } else if (migrate) {
      sandboxPassword = process.env.WORK_SYSTEM_SQL_SANDBOX_PASSWORD;
    }
    userSql = userSqlPool(url, sandboxPassword, externalFence);
    if (migrate && referenceCleanup) {
      let password = process.env.WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD;
      if (embedded) {
        password = await installationSecret(dataDir, "anchor-cleanup.secret");
        await provisionReferenceCleanup(client, password);
      }
      if (password) cleanup = openReferenceCleanup(url, password);
    }
    return {
      cleanupNextReferenceAnchor: cleanup?.next,
      userSql,
      db,
      close,
      /** Calls onNotify with each payload sent on the channel once its transaction commits. onListen runs after every (re)connect. */
      listen(
        channel: string,
        onNotify: (payload: string) => void,
        onListen: () => void,
      ) {
        return client.listen(channel, onNotify, onListen);
      },
      takeOwnershipOfShutdownSignals() {
        for (const release of releaseSignalHooks.splice(0)) release();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export type { PluginSqlView } from "./user-sql.ts";
