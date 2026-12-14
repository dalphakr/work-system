// DV-08/DV-20. This factory never accepts a source URL, database directory or
// credentials. Only server-generated materialization and edit code runs here.
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { loadEmbeddedPostgres } from "./embedded-postgres.ts";
import { availablePort } from "./postgres-port.ts";
import { provisionEmbeddedUserSql } from "./user-sql.ts";

class OverlayCleanupError extends Error {}

export async function openWriteOverlay(
  generationDirectory?: string,
  { detachSignals = false }: { detachSignals?: boolean } = {},
) {
  const port = await availablePort();
  if (generationDirectory)
    await mkdir(generationDirectory, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(
    join(generationDirectory ?? tmpdir(), "ws-overlay-"),
  );
  try {
    return await startOverlay(directory, port, detachSignals);
  } catch (error) {
    if (error instanceof OverlayCleanupError) throw error;
    try {
      await rm(directory, { recursive: true, force: true });
    } catch (cause) {
      throw new OverlayCleanupError("Could not remove the failed overlay.", {
        cause,
      });
    }
    throw error;
  }
}

async function startOverlay(
  directory: string,
  port: number,
  detachSignals: boolean,
) {
  const signals = ["SIGINT", "SIGTERM"] as const;
  const existing = detachSignals
    ? signals.map((signal) => new Set(process.listeners(signal)))
    : undefined;
  const { default: EmbeddedPostgres } = await loadEmbeddedPostgres();
  if (existing) {
    for (const [i, signal] of signals.entries()) {
      for (const listener of process.listeners(signal)) {
        if (!existing[i]?.has(listener)) process.off(signal, listener);
      }
    }
  }
  const password = randomBytes(32).toString("hex");
  const sandboxPassword = randomBytes(32).toString("hex");
  const cluster = new EmbeddedPostgres({
    databaseDir: join(directory, "postgres"),
    port,
    user: "overlay_bootstrap",
    password,
    authMethod: "scram-sha-256",
    persistent: false,
    autoRehydrateSymlinks: true,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["-h", "127.0.0.1", "-c", "unix_socket_directories="],
    onLog: () => {},
    onError: () => {},
  });
  const options = {
    host: "127.0.0.1",
    port,
    database: "postgres",
    max: 1,
    prepare: false,
    connect_timeout: 5,
    onnotice: () => {},
  };
  const admin = postgres({ ...options, user: "overlay_bootstrap", password });
  const writer = postgres({
    ...options,
    user: "ws_sql_sandbox",
    password: sandboxPassword,
  });
  let started = false;
  let closing: Promise<void> | undefined;
  const leases = new Set<Promise<unknown>>();
  function close() {
    closing ??= shutdown();
    return closing;
  }
  async function shutdown() {
    // A connection can already be lost. The process exit and directory
    // removal determine whether the generation still needs offline recovery.
    await Promise.allSettled([
      writer.end({ timeout: 0 }),
      admin.end({ timeout: 5 }),
    ]);
    if (started) await cluster.stop();
    await Promise.allSettled([...leases]);
    await rm(directory, { recursive: true, force: true });
  }
  try {
    await cluster.initialise();
    await cluster.start();
    started = true;
    await provisionEmbeddedUserSql(admin, sandboxPassword);
    await admin.end();
  } catch (error) {
    try {
      await close();
    } catch (cause) {
      throw new OverlayCleanupError("Could not confirm overlay shutdown.", {
        cause: new AggregateError([error, cause]),
      });
    }
    throw error;
  }

  return {
    close,
    // Each lease starts from the empty user schema. The caller materializes
    // only authorized data inside this transaction, including its sequences.
    async preview<T>(calculate: (connection: postgres.ISql) => Promise<T>) {
      if (closing) throw Error("Overlay generation is closed.");
      const lease = preview(calculate);
      leases.add(lease);
      try {
        return await lease;
      } finally {
        leases.delete(lease);
      }
    },
  };
  async function preview<T>(
    calculate: (connection: postgres.ISql) => Promise<T>,
  ) {
    const connection = await writer.reserve();
    try {
      await connection`begin`;
      await connection`set local role ws_sql_writer`;
      await connection`set local search_path = public, work_system`;
      await connection`set local statement_timeout = '30s'`;
      return await calculate(connection);
    } finally {
      try {
        await connection`rollback`;
        await connection`discard all`;
      } finally {
        connection.release();
      }
    }
  }
}

// Opening is deferred until the existing QueryRuntime admits a write preview.
// close() seals the generation even when initialization is still in flight.
export function generationWriteOverlay(
  directory?: string,
): Awaited<ReturnType<typeof openWriteOverlay>> {
  let opening: ReturnType<typeof openWriteOverlay> | undefined;
  let closed = false;
  return {
    async preview<T>(calculate: (connection: postgres.ISql) => Promise<T>) {
      if (closed) throw Error("Overlay generation is closed.");
      opening ??= openWriteOverlay(directory, { detachSignals: true }).catch(
        (error) => {
          if (!(error instanceof OverlayCleanupError)) opening = undefined;
          throw error;
        },
      );
      const overlay = await opening;
      if (closed) throw Error("Overlay generation is closed.");
      return overlay.preview(calculate);
    },
    async close() {
      closed = true;
      // A failed start with confirmed cleanup has nothing left to drain.
      const overlay = await opening?.catch((error) => {
        if (error instanceof OverlayCleanupError) throw error;
      });
      await overlay?.close();
    },
  };
}
