import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { WebSocket } from "ws";
import { makeRegistry } from "../src/commands.ts";
import { context } from "../src/context.ts";
import { markChannelRefreshing } from "../src/modules/context/summaries.ts";
import { attachEvents } from "../src/realtime.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

async function readyStamp(origin, member) {
  const url = new URL("/ws?after=0&from=latest", origin);
  url.protocol = "ws:";
  const socket = new WebSocket(url, {
    headers: { origin, cookie: member.state.headers.get("cookie") },
  });
  try {
    const data = await new Promise((resolve, reject) => {
      socket.once("error", reject);
      socket.once("message", resolve);
    });
    const ready = JSON.parse(String(data));
    assert.equal(ready.type, "events.ready");
    return ready.payload.initialReadStamp;
  } finally {
    socket.close();
  }
}

test("HTTP startup and first WebSocket bind the same event position to one login; another member, login or workspace change cannot match", {
  timeout: 30_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "initial-workspace-read-"));
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const id = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await host.db.insert(workspaces).values({ id, name: "Startup" });
  const alice = await signup(host, "Alice", id, secret),
    bob = await signup(host, "Bob", id, secret);
  await host.db
    .insert(models)
    .values({
      workspaceId: id,
      creatorId: alice.id,
      modelId: "fixture",
      alias: "Local",
      baseUrl: "http://localhost",
      secret: "",
      keyLast4: "",
    });
  const registry = makeRegistry(),
    api = await listenToCommands(t, host.db, registry, secret);
  const stop = attachEvents(api.server, host.db, registry, secret, host.listen);
  try {
    const channel = await api.invoke(alice, "channel.create", { name: "before" });
    const session = await api.invoke(alice, "me.get", {
      includeReadStamp: true,
    });
    assert.equal(session.member.id, alice.id);
    assert.equal(session.workspace.id, id);
    const stamp = session.initialReadStamp;
    assert.match(stamp, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(await readyStamp(api.origin, alice), stamp);
    assert.notEqual(await readyStamp(api.origin, bob), stamp);
    const another = await alice.signInAgain(api.origin);
    assert.notEqual(await readyStamp(api.origin, another), stamp);
    const legacy = await api.invoke(alice, "me.get", {});
    assert.equal(legacy.initialReadStamp, undefined);
    assert.deepEqual(legacy.preferences, session.preferences);
    const progress = () => host.db.transaction(tx => markChannelRefreshing(
      context(tx, { workspaceId: id, memberId: alice.id, role: "admin" }), channel.id
    ));
    await progress();
    assert.equal(await readyStamp(api.origin, alice), stamp);
    assert.equal((await api.invoke(alice, "me.get", {includeReadStamp:true})).initialReadStamp, stamp);
    await api.invoke(bob, "channel.create", { name: "after" });
    // Even when the newest event is progress, it cannot cover the intervening change.
    await progress();
    const next = await readyStamp(api.origin, alice);
    assert.notEqual(next, stamp);
    assert.equal(
      (await api.invoke(alice, "me.get", { includeReadStamp: true }))
        .initialReadStamp,
      next,
    );
  } finally {
    stop();
  }
});
