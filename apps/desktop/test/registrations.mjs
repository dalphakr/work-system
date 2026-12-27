import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { keyOf, Registrations } from "../native/registrations.mjs";

async function until(check) {
  for (let n = 0; n < 100; n++) {
    if (check()) return;
    await delay(25);
  }
  assert.fail("Registration state did not settle.");
}
async function fixture(t) {
  const users = new Map([
    ["a", { memberId: "a", workspaceId: "w", notifications: 1 }],
    ["b", { memberId: "b", workspaceId: "w", notifications: 3 }],
  ]);
  const sockets = new Map();
  const socketServer = new WebSocketServer({ noServer: true });
  const server = createServer((req, res) => {
    const user = users.get(req.headers.cookie);
    if (!user) return res.writeHead(401).end("{}");
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify(
        req.url.endsWith("/me.get")
          ? {
              workspace: {
                id: user.workspaceId,
                ...(user.workspaceName ? { name: user.workspaceName } : {}),
              },
              member: { id: user.memberId },
            }
          : { notifications: user.notifications },
      ),
    );
  });
  server.on("upgrade", (req, conn, head) => {
    const cookie = req.headers.cookie;
    if (!users.has(cookie)) return conn.destroy();
    socketServer.handleUpgrade(req, conn, head, (ws) =>
      sockets.set(cookie, ws),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const ws of socketServer.clients) ws.terminate();
    socketServer.close();
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    users,
    sockets,
    row: (id) => ({
      origin,
      workspaceId: "w",
      memberId: id,
      workspaceName: "Fixture",
      memberEmail: id + "@example.test",
      slot: id,
      cookie: id,
    }),
  };
}
test("two accounts on one server and matching IDs on another update and expire independently", async (t) => {
  const one = await fixture(t),
    two = await fixture(t);
  const ended = [];
  const manager = new Registrations(
    () => {},
    (row) => ended.push(row),
  );
  t.after(() => manager.close());
  const a = one.row("a"),
    b = one.row("b"),
    other = two.row("a");
  manager.watch(a);
  manager.watch(b);
  manager.watch(other);
  await until(
    () =>
      manager.snapshot().length === 3 &&
      one.sockets.size === 2 &&
      two.sockets.size === 1,
  );
  assert.ok(
    manager.snapshot().every((row) => !("cookie" in row) && !("slot" in row)),
  );
  one.users.get("b").notifications = 7;
  one.sockets.get("b").send('{"sequence":1,"type":"notification.created"}');
  const count = (row) =>
    manager.snapshot().find((item) => keyOf(item) === keyOf(row))
      ?.notifications;
  await until(() => count(b) === 7);
  assert.equal(count(a), 1);
  assert.equal(count(other), 1);
  one.users.delete("a");
  one.sockets.get("a").send('{"sequence":2}');
  await until(() => ended.length === 1);
  assert.equal(keyOf(ended[0]), keyOf(a));
  assert.equal(count(a), undefined);
  manager.drop(keyOf(b));
  assert.equal(count(other), 1);
  assert.equal(manager.snapshot().length, 1);
});
test("unverified and mismatched identities never enter the snapshot", async (t) => {
  const server = await fixture(t),
    ended = [];
  const manager = new Registrations(
    () => {},
    (row) => ended.push(row),
  );
  t.after(() => manager.close());
  manager.watch({ ...server.row("a"), memberId: "different" });
  manager.watch({ ...server.row("b"), workspaceId: "other-workspace" });
  manager.watch({ ...server.row("b"), cookie: "signed-out" });
  await until(() => ended.length === 3);
  assert.deepEqual(manager.snapshot(), []);
});
test("me.get and workspace.updated refresh the workspace display name without touching credentials", async (t) => {
  const server = await fixture(t);
  server.users.get("a").workspaceName = "Renamed On Server";
  server.users.get("b").workspaceName = "Fixture";
  let changes = 0;
  const renamed = [];
  const manager = new Registrations(
    () => {
      changes++;
    },
    () => {},
    (entry) => renamed.push(entry),
  );
  t.after(() => manager.close());
  const a = server.row("a");
  const b = server.row("b");
  manager.watch(a);
  manager.watch(b);
  await until(
    () => manager.snapshot().length === 2 && server.sockets.size === 2,
  );
  const nameOf = (row) =>
    manager.snapshot().find((item) => keyOf(item) === keyOf(row))
      ?.workspaceName;
  assert.equal(nameOf(a), "Renamed On Server");
  assert.equal(nameOf(b), "Fixture");
  assert.deepEqual(renamed, [
    {
      origin: a.origin,
      workspaceId: a.workspaceId,
      memberId: a.memberId,
      workspaceName: "Renamed On Server",
    },
  ]);
  const storedA = manager.rows.get(keyOf(a)).record;
  assert.equal(storedA.cookie, a.cookie);
  assert.equal(storedA.slot, a.slot);
  assert.equal(storedA.memberId, a.memberId);
  assert.equal(storedA.workspaceId, a.workspaceId);

  const beforeLive = changes;
  // Mismatched workspace ID or blank name must be ignored.
  server.sockets.get("b").send(
    JSON.stringify({
      sequence: 1,
      type: "workspace.updated",
      payload: { id: "other", name: "Wrong Workspace" },
    }),
  );
  server.sockets.get("b").send(
    JSON.stringify({
      sequence: 2,
      type: "workspace.updated",
      payload: { id: "w", name: "   " },
    }),
  );
  server.sockets.get("b").send(
    JSON.stringify({
      sequence: 3,
      type: "workspace.updated",
      payload: { id: "w", name: "Live Renamed" },
    }),
  );
  await until(() => nameOf(b) === "Live Renamed");
  assert.ok(changes > beforeLive);
  assert.deepEqual(renamed.at(-1), {
    origin: b.origin,
    workspaceId: b.workspaceId,
    memberId: b.memberId,
    workspaceName: "Live Renamed",
  });
  const storedB = manager.rows.get(keyOf(b)).record;
  assert.equal(storedB.cookie, b.cookie);
  assert.equal(storedB.slot, b.slot);
});

test("an event from a replaced listener cannot rename the new registration", async (t) => {
  const server = await fixture(t);
  const renamed = [];
  const manager = new Registrations(
    () => {},
    () => {},
    (row) => renamed.push(row),
  );
  t.after(() => manager.close());
  const row = server.row("a");
  manager.watch(row);
  await until(() => server.sockets.has("a"));
  const previous = manager.rows.get(keyOf(row)).ws;
  manager.watch({ ...row, slot: "replacement", workspaceName: "Current" });
  previous.emit(
    "message",
    JSON.stringify({
      type: "workspace.updated",
      payload: { id: row.workspaceId, name: "Old" },
    }),
  );
  assert.deepEqual(renamed, []);
  await until(() => manager.snapshot().length === 1);
  assert.equal(manager.snapshot()[0].workspaceName, "Current");
});

test("display email follows only the verified member and teardown leaves the next window alone", async (t) => {
  const server = await fixture(t);
  let changes = 0;
  const manager = new Registrations(
    () => changes++,
    () => {},
  );
  t.after(() => manager.close());
  const row = server.row("a");
  manager.watch(row);
  await until(() => server.sockets.has("a"));
  const socket = manager.rows.get(keyOf(row)).ws;
  const update = (id, email) =>
    socket.emit(
      "message",
      JSON.stringify({ type: "member.updated", payload: { id, email } }),
    );
  update("b", "other@example.test");
  assert.equal(manager.snapshot()[0].memberEmail, row.memberEmail);
  update("a", "updated@example.test");
  assert.equal(manager.snapshot()[0].memberEmail, "updated@example.test");
  const before = changes;
  manager.close();
  assert.equal(changes, before);
  assert.deepEqual(manager.snapshot(), []);
});
