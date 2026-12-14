// The deployment owner must authenticate the supervisor before supplying this
// connected socket. An environment variable or a well-formed packet is not proof.
import { lstat, readFile, realpath } from "node:fs/promises";
import type { Socket } from "node:net";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { openDatabase } from "@work-system/db/connection";
import {
  OrdinaryDdlGuardError,
  withCheckedOrdinaryDdlRead,
} from "@work-system/db/ordinary-ddl-read";
import { workspaces } from "@work-system/db/schema/account";
import { generationWriteOverlay } from "@work-system/db/write-overlay";
import { z } from "zod";
import { installedRelease } from "../../installed-release.ts";
import { prematureReadControl } from "./managed-launch.ts";
import { QueryRuntime } from "./query.ts";

const identitySchema = z.object({
  pid: z.int().positive(),
  sha: z.string().regex(/^[a-f0-9]{40,64}$/),
  dataDir: z.string(),
  workspaceId: z.uuid(),
  postmasterPid: z.int().positive(),
  postmasterStartedAt: z.int().positive(),
});
const messageSchema = z.discriminatedUnion("type", [
  identitySchema
    .extend({
      type: z.literal("activate"),
      generation: z.string().regex(/^[a-f0-9]{32}$/),
    })
    .strict(),
  z.strictObject({ type: z.literal("drain") }),
]);

// Explain why SQL reads stay closed for this server generation.
function notIdentified(reason: string) {
  console.error(`SQL reads stay closed: ${reason}`);
  return undefined;
}

async function identify(
  database: Awaited<ReturnType<typeof openDatabase>>,
  dataDir: string,
  sha: string | undefined,
) {
  const dir = await realpath(dataDir);
  if (!sha) return notIdentified("this server has no installed release.");
  const rows = await database.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .limit(2);
  const workspace = rows[0];
  if (!workspace) return notIdentified("no workspace exists yet.");
  if (rows.length !== 1)
    return notIdentified("the database holds more than one workspace.");
  const [pg] = await database.db
    .$client`select current_setting('data_directory') as dir, floor(extract(epoch from pg_postmaster_start_time()))::bigint as started`;
  const cluster = await realpath(join(dir, "postgres"));
  if (!pg || (await realpath(pg.dir)) !== cluster)
    return notIdentified("PostgreSQL serves a different data directory.");
  const [pid, pgDir, started] = (
    await readFile(join(cluster, "postmaster.pid"), "utf8")
  ).split("\n");
  // PostgreSQL writes its first start time to postmaster.pid and records
  // pg_postmaster_start_time() later, after reading pg_control, loading
  // libraries and creating shared memory. A slow start crosses a second.
  if (
    !pgDir ||
    (await realpath(pgDir)) !== cluster ||
    !(Number(started) <= Number(pg.started))
  )
    return notIdentified(
      "postmaster.pid does not match the running PostgreSQL.",
    );
  const identity = identitySchema.parse({
    pid: process.pid,
    sha,
    dataDir: dir,
    workspaceId: workspace.id,
    postmasterPid: Number(pid),
    postmasterStartedAt: Number(started),
  });
  // Prove the actual reader role, path, isolation and installed DDL fence.
  await database.userSql.run("read", (conn) =>
    withCheckedOrdinaryDdlRead(conn, "select 1", async () => {}),
  );
  return identity;
}

// Only called with an attested, dedicated service socket and a verified running
// database. The parent owns the generation and refuses backup while it exists.
async function managedOverlay(
  generation: string,
  ready: z.infer<typeof identitySchema>,
) {
  if (!/^[0-9a-f]{32}$/.test(generation))
    throw Error("Invalid overlay generation.");
  const root = dirname(dirname(ready.dataDir));
  const receipt = JSON.parse(
    await readFile(join(root, "query-child.json"), "utf8"),
  );
  if (
    receipt.generation !== generation ||
    receipt.sha !== ready.sha ||
    receipt.database !== basename(ready.dataDir)
  )
    throw Error("Unexpected managed overlay owner.");
  const directory = join(root, "write-overlays", generation);
  for (const path of [dirname(directory), directory]) {
    const stat = await lstat(path);
    if (
      !stat.isDirectory() ||
      (stat.mode & 0o7777) !== 0o700 ||
      stat.uid !== process.getuid?.() ||
      (await realpath(path)) !== path
    )
      throw Error("Invalid managed overlay directory.");
  }
  return generationWriteOverlay(directory);
}

/** For the verified, single-instance embedded supervisor only. All other
 * installations continue to use makeRegistry without a QueryRuntime. */
export async function attachManagedReadControl(
  socket: Socket,
  database: Awaited<ReturnType<typeof openDatabase>>,
  dataDir: string,
  codePath: string,
  integratedOverlay?: ReturnType<typeof generationWriteOverlay>,
  managedGeneration?: string,
) {
  return attachVerifiedReadControl(
    socket,
    database,
    dataDir,
    installedRelease(dataDir, codePath),
    integratedOverlay,
    managedGeneration,
    { managedGeneration },
  );
}

// The caller has already verified the owning launcher. Only the managed
// launcher uses managedOverlay; the integrated launcher supplies its FD4 lease.
export async function attachVerifiedReadControl(
  socket: Socket,
  database: Awaited<ReturnType<typeof openDatabase>>,
  dataDir: string,
  release: string | undefined,
  integratedOverlay: ReturnType<typeof generationWriteOverlay> | undefined,
  expectedGeneration: string | undefined,
  {
    managedGeneration,
    onDdlBusy,
    waitForActivation = false,
  }: {
    managedGeneration?: string;
    onDdlBusy?: () => void;
    waitForActivation?: boolean;
  } = {},
) {
  if (socket.destroyed || socket.readableEnded) return;
  let overlay = integratedOverlay;
  const parent = new AbortController();
  const retire = () => {
    parent.abort();
    void overlay?.close().catch(() => {});
    socket.destroy();
  };
  socket.once("error", retire);
  socket.once("end", retire);
  socket.once("close", retire);
  // Even a valid grant must follow this child's ready message.
  socket.on("data", retire);
  try {
    let ready: Awaited<ReturnType<typeof identify>>;
    for (;;) {
      parent.signal.throwIfAborted();
      try {
        ready = await identify(database, dataDir, release);
        break;
      } catch (error) {
        if (
          !onDdlBusy ||
          !(error instanceof OrdinaryDdlGuardError) ||
          error.reason !== "busy"
        )
          throw error;
        onDdlBusy();
        // The preceding read transaction has ended. Check the whole identity
        // again on a fresh lease before sending ready for this generation.
        await delay(500, undefined, { signal: parent.signal });
      }
    }
    if (!ready || parent.signal.aborted) {
      retire();
      return;
    }
    if (managedGeneration !== undefined) {
      overlay = await managedOverlay(managedGeneration, ready);
      if (parent.signal.aborted) {
        await overlay.close();
        return;
      }
    }
    const launch = JSON.stringify(ready);
    const runtime = new QueryRuntime(
      database.userSql,
      ready.workspaceId,
      launch,
      parent.signal,
    );
    let notifyActivation: (() => void) | undefined;
    const activation =
      waitForActivation &&
      new Promise<void>((resolve) => {
        notifyActivation = resolve;
        parent.signal.addEventListener("abort", () => resolve(), {
          once: true,
        });
      });
    let pending = Buffer.alloc(0);
    let drained = false;
    function receive(line: Buffer) {
      const msg = messageSchema.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)),
      );
      if (msg.type === "drain") {
        if (drained) {
          retire();
          return;
        }
        drained = true;
        void Promise.all([
          runtime.drainForMaintenance(),
          overlay?.close(),
        ]).then(() => {
          if (!socket.destroyed) socket.write('{"type":"drained"}\n');
        }, retire);
        return;
      }
      if (
        JSON.stringify(identitySchema.parse(msg)) !== launch ||
        (expectedGeneration !== undefined &&
          msg.generation !== expectedGeneration)
      )
        throw new Error("Unexpected launch identity.");
      runtime.activateVerifiedGeneration(launch);
      notifyActivation?.();
    }
    socket.off("data", prematureReadControl);
    socket.off("data", retire);
    socket.on("data", (chunk: Buffer) => {
      try {
        let offset = 0;
        while (offset < chunk.length && !parent.signal.aborted) {
          const lf = chunk.indexOf(10, offset);
          const end = lf === -1 ? chunk.length : lf;
          if (pending.length + end - offset > 4095) {
            retire();
            return;
          }
          const bytes = chunk.subarray(offset, end);
          pending = Buffer.concat([pending, bytes]);
          if (lf === -1) return;
          receive(pending);
          pending = Buffer.alloc(0);
          offset = lf + 1;
        }
      } catch {
        retire();
      }
    });
    socket.write(JSON.stringify({ type: "ready", ...ready }) + "\n");
    if (activation) {
      await activation;
      if (!runtime.accepting) return;
    }
    return {
      runtime,
      overlay,
      async stop() {
        await Promise.all([runtime.drainForMaintenance(), overlay?.close()]);
        retire();
      },
    };
  } catch (error) {
    // A closed control socket aborts the attempt on purpose.
    if (!parent.signal.aborted)
      console.error(
        "SQL reads stay closed: the server could not verify its database.",
        error,
      );
    retire();
    return;
  }
}
