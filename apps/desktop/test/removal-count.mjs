import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { bundleHost, bundleLocal } from "../scripts/bundle-host.mjs";

test("countLocalWork succeeds before bind and while discover/bind is in progress, while real store errors still fail", {
  timeout: 20000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "desktop removal count "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = process.env.WORK_SYSTEM_TEST_INSTALLED_APP;
  const resources = app ? join(app, "Contents/Resources/runtime") : dir;
  const node = app
    ? join(app, "Contents/MacOS/work-system-node")
    : process.execPath;
  if (!app) {
    await bundleHost(dir);
    await mkdir(join(dir, "web"));
    await writeFile(join(dir, "web/index.html"), "<h1>Work System</h1>");
    await bundleLocal(dir);
  }

  let active = false;
  let holdMe = false;
  let meStarted;
  let releaseMe;
  const meArrived = new Promise((resolve) => {
    meStarted = resolve;
  });
  const server = createServer((req, res) => {
    const command = req.url.split("/").pop();
    res.setHeader("Content-Type", "application/json");
    if (command === "server.getInfo") return res.end('{"setupRequired":false}');
    if (command === "auth.signIn") {
      active = true;
      res.setHeader("set-cookie", "session=test; HttpOnly; Path=/");
      return res.end("{}");
    }
    if (command === "me.get") {
      if (req.headers.cookie !== "session=test" || !active)
        return res.writeHead(401).end("{}");
      const respond = () =>
        res.end(
          '{"member":{"id":"member-1","email":"member@example.test"},"workspace":{"id":"workspace-1","name":"Fixture"}}',
        );
      if (holdMe) {
        holdMe = false;
        releaseMe = respond;
        meStarted();
        return;
      }
      return respond();
    }
    res.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const target = `http://127.0.0.1:${server.address().port}`;
  const host = spawn(node, [join(resources, "host.mjs"), target], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "data") },
  });
  const exit = once(host, "exit");
  t.after(async () => {
    host.stdin.end();
    await exit;
  });

  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const nextMessage = async () => {
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw Error("Host stopped before replying.");
      const item = JSON.parse(value);
      if (!item.event) return item;
    }
  };
  const send = (msg) => {
    host.stdin.write(`${JSON.stringify(msg)}\n`);
  };
  const ask = async (msg) => {
    send(msg);
    return nextMessage();
  };

  const { origin } = await nextMessage();
  const login = await fetch(`${origin}/api/commands/auth.signIn`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: "{}",
  });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];

  const record = {
    origin: target,
    workspaceId: "workspace-1",
    memberId: "member-1",
  };
  const storageDir = (item) =>
    join(
      dir,
      "data",
      createHash("sha256")
        .update(JSON.stringify([item.origin, item.workspaceId, item.memberId]))
        .digest("hex"),
    );

  // Before discover has ever bound a sidecar, counting local work succeeds.
  assert.deepEqual(
    (await ask({ type: "countLocalWork", record, legacyUnique: true })).result,
    { agentThreads: 0, dataChanges: 0 },
  );

  // Seed one local unsynced thread so the count during bind verifies real SQLite reads.
  await mkdir(storageDir(record), { recursive: true });
  const seeded = new DatabaseSync(join(storageDir(record), "private.sqlite"));
  seeded.exec(
    "CREATE TABLE outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, synced INTEGER NOT NULL DEFAULT 0)",
  );
  seeded
    .prepare("INSERT INTO outbox(id,revision,data,synced) VALUES(?,?,?,0)")
    .run("thread-1", 1, JSON.stringify({ kind: "thread" }));
  seeded.close();

  // Start discover (which fetches me.get, spawns local.mjs, and runs bind) and request
  // countLocalWork while discover/bind is still in flight.
  holdMe = true;
  send({ type: "discover", cookie, knownKeys: [record] });
  await meArrived;
  send({ type: "countLocalWork", record, legacyUnique: true });
  releaseMe();

  const discovered = await nextMessage();
  assert.equal(discovered.result.accountId, "member-1");
  const counted = await nextMessage();
  assert.deepEqual(counted.result, { agentThreads: 1, dataChanges: 0 });

  // The bound local runtime stays healthy after the overlapping count.
  const ping = await fetch(
    `${discovered.result.baseUrl}/api/commands/local.ping`,
    {
      method: "POST",
      headers: {
        origin,
        authorization: `Bearer ${discovered.result.token}`,
        "content-type": "application/json",
      },
      body: "{}",
    },
  );
  assert.equal(ping.status, 200);

  // A genuinely damaged local store still reports an error instead of masking it.
  const damaged = { ...record, workspaceId: "damaged" };
  await mkdir(storageDir(damaged), { recursive: true });
  await writeFile(join(storageDir(damaged), "private.sqlite"), "corrupt");
  assert.ok(
    (await ask({ type: "countLocalWork", record: damaged, legacyUnique: true }))
      .error,
  );
});
