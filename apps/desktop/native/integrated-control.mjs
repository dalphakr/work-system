// The port isn't a server identity. A child can receive its single grant only on
// the inherited socket, after its reported cluster matches this launch receipt.
import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const fields = [
  "dataDir",
  "pid",
  "postmasterPid",
  "postmasterStartedAt",
  "sha",
  "type",
  "workspaceId",
];

async function verifyReady(msg, { profile, pid, releaseFile }) {
  if (
    !msg ||
    Object.keys(msg).sort().join() !== fields.join() ||
    msg.type !== "ready" ||
    msg.pid !== pid ||
    !Number.isSafeInteger(msg.postmasterPid) ||
    msg.postmasterPid <= 1 ||
    !Number.isSafeInteger(msg.postmasterStartedAt) ||
    msg.postmasterStartedAt <= 0 ||
    typeof msg.workspaceId !== "string" ||
    !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(msg.workspaceId)
  )
    throw Error("Invalid integrated server identity");
  const data = join(await realpath(profile), "db", "first");
  const cluster = join(data, "postgres");
  if (msg.dataDir !== data || (await realpath(cluster)) !== cluster)
    throw Error("Unexpected integrated data directory");
  const stat = await lstat(cluster);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o077) !== 0
  )
    throw Error("Unexpected integrated PostgreSQL permissions");
  const catalog = JSON.parse(
    await readFile(
      join(dirname(releaseFile), "included-plugins/index.json"),
      "utf8",
    ),
  );
  const stamp = JSON.parse(await readFile(releaseFile, "utf8"));
  const [id, pgDir, started] = (
    await readFile(join(cluster, "postmaster.pid"), "utf8")
  ).split("\n");
  if (
    !/^[a-f0-9]{40}$/.test(catalog.commit) ||
    catalog.commit !== msg.sha ||
    stamp.build !== msg.sha.slice(0, 12) ||
    pgDir !== cluster ||
    String(msg.postmasterPid) !== id ||
    String(msg.postmasterStartedAt) !== started
  )
    throw Error("Unexpected integrated release or postmaster");
  const { stdout } = await exec("/bin/ps", ["-p", id, "-o", "ppid="], {
    timeout: 3000,
  });
  if (Number(stdout.trim()) !== pid)
    throw Error("PostgreSQL is not the server's child");
}

export function integratedControl(stream, launch, onFailure) {
  let phase = "waiting",
    serving = false,
    identity,
    failure,
    timer,
    resolveDrain;
  const drained = new Promise((resolve) => {
    resolveDrain = resolve;
  });
  function fail(error) {
    if (failure || phase === "closed") return;
    failure = error;
    phase = "closed";
    clearTimeout(timer);
    stream.destroy();
    resolveDrain();
    onFailure(error);
  }
  function activate() {
    if (!serving || phase !== "waiting" || !identity) return;
    phase = "active";
    stream.write(
      JSON.stringify({
        ...identity,
        type: "activate",
        generation: launch.generation,
      }) + "\n",
    );
  }
  async function receive(line) {
    const msg = JSON.parse(line);
    if (
      phase === "draining" &&
      msg?.type === "drained" &&
      Object.keys(msg).length === 1
    ) {
      phase = "closed";
      clearTimeout(timer);
      resolveDrain();
      return;
    }
    if (phase !== "waiting" || identity)
      throw Error("Unexpected integrated control message");
    await verifyReady(msg, launch);
    if (phase !== "waiting") return;
    identity = msg;
    activate();
  }
  (async () => {
    let pending = Buffer.alloc(0);
    for await (const chunk of stream) {
      for (let offset = 0; offset < chunk.length; ) {
        const nl = chunk.indexOf(10, offset);
        const end = nl < 0 ? chunk.length : nl;
        if (pending.length + end - offset > 4095)
          throw Error("Integrated control message too large");
        pending = Buffer.concat([pending, chunk.subarray(offset, end)]);
        if (nl < 0) break;
        await receive(
          new TextDecoder("utf-8", { fatal: true }).decode(pending),
        );
        pending = Buffer.alloc(0);
        offset = nl + 1;
      }
    }
    if (phase !== "closed")
      throw Error("Integrated generation lost its control socket");
  })().catch(fail);
  return {
    postmaster() {
      return identity?.postmasterPid;
    },
    serving() {
      serving = true;
      activate();
    },
    async drain() {
      if (phase === "active") {
        phase = "draining";
        timer = setTimeout(
          () => fail(Error("Integrated generation did not acknowledge drain")),
          35000,
        );
        stream.write('{"type":"drain"}\n');
      } else if (phase === "waiting") {
        // No lease has ever been admitted, including while waiting for the first Owner.
        phase = "closed";
        resolveDrain();
      }
      await drained;
      stream.end();
      if (failure) throw failure;
    },
  };
}
