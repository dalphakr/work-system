import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { makeRegistry } from "../src/commands.ts";
import { attachEvents } from "../src/realtime.ts";

export async function subscribe(t, host, secret, accounts) {
  const server = createServer();
  const close = attachEvents(
    server,
    host.db,
    makeRegistry(),
    secret,
    host.listen,
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    close();
    await new Promise((resolve) => server.close(resolve));
  });
  return Promise.all(
    accounts.map(async (who) => {
      const socket = new WebSocket(
        origin.replace("http:", "ws:") + "/ws?from=latest",
        { headers: { origin, cookie: who.state.headers.get("cookie") } },
      );
      const messages = [];
      socket.on("message", (bytes) =>
        messages.push(JSON.parse(bytes.toString())),
      );
      await once(socket, "open");
      return messages;
    }),
  );
}

export async function exercisePrivateRoster(
  t,
  { host, secret, invoke, connection, a, b, c, foreign },
) {
  const input = {
    name: "roster_private",
    display_name: "Roster",
    visibility: "private",
    connection,
    included_schemas: ["sales"],
  };
  const { rdbId } = await invoke(a, "rdb.connect", input);
  const command = (who, name, extra = {}) =>
    invoke(who, "rdb." + name, { rdbId, ...extra });
  const list = async (who) =>
    (await invoke(who, "rdb.list", { includeExternal: true })).rdbs.find(
      (r) => r.id === rdbId,
    );
  const rows = (who) =>
    invoke(who, "table.rows", {
      rdb: rdbId,
      schema: "sales",
      table: "orders",
      limit: 2,
    });
  const missing = { code: "not_found" };
  await assert.rejects(command(b, "get"), missing);
  await assert.rejects(command(b, "join"), missing);
  await assert.rejects(command(b, "reconnect"), missing);
  await assert.rejects(
    command(a, "addMembers", { memberIds: [b.id, foreign.id] }),
    missing,
  );
  assert.equal((await command(a, "get")).member_count, 1);
  assert.equal(
    (await command(a, "addMembers", { memberIds: [c.id, b.id] })).changed,
    true,
  );
  assert.equal(
    (await command(a, "addMembers", { memberIds: [c.id, b.id] })).changed,
    false,
  );
  await assert.rejects(command(b, "update", { included_schemas: ["sales"] }), {
    code: "forbidden",
  });
  const promotions = await Promise.all(
    [1, 2].map(() =>
      command(a, "setMemberRole", { memberId: b.id, role: "admin" }),
    ),
  );
  assert.equal(promotions.filter((reply) => reply.changed).length, 1);
  await command(b, "update", { included_schemas: ["sales"] });
  await assert.rejects(
    command(b, "setMemberRole", { memberId: c.id, role: "admin" }),
    { code: "forbidden" },
  );
  assert.equal((await list(b)).my_role, "admin");
  assert.equal((await command(b, "get")).member_count, 3);
  assert.deepEqual(
    (await command(c, "listMembers")).members.map((r) => [r.id, r.role]),
    [
      [a.id, "owner"],
      [b.id, "admin"],
      [c.id, "member"],
    ],
  );
  for (const who of [a, b, c])
    assert.equal((await rows(who)).rows[0].values.id, "1");

  const [eventsA, eventsB, eventsC] = await subscribe(t, host, secret, [
    a,
    b,
    c,
  ]);
  assert.deepEqual(await command(b, "leave"), {
    rdbId,
    my_role: null,
    changed: true,
  });
  for (const name of ["get", "listMembers", "join", "update", "disconnect"]) {
    await assert.rejects(
      command(b, name, name === "update" ? { require_review: false } : {}),
      missing,
    );
  }
  assert.equal(await list(b), undefined);
  await assert.rejects(rows(b), missing);
  for (const who of [a, c]) {
    assert.equal((await command(who, "get")).member_count, 2);
    assert.deepEqual(
      (await command(who, "listMembers")).members.map((r) => r.id),
      [a.id, c.id],
    );
    assert.equal((await rows(who)).rows.length, 2);
  }
  await command(a, "disconnect");
  // A public event after disconnect bounds the observation for every socket.
  const { rdbId: marker } = await invoke(a, "rdb.connect", {
    ...input,
    name: "roster_marker",
    visibility: "public",
  });
  const seen = (events) => events.some((e) => e.payload?.rdbId === marker);
  const deadline = Date.now() + 10000;
  while (![eventsA, eventsB, eventsC].every(seen) && Date.now() < deadline)
    await delay(25);
  assert.ok(
    [eventsA, eventsB, eventsC].every(seen),
    "all three connections received the public marker",
  );
  const relevant = (events) => events.filter((e) => e.payload?.rdbId === rdbId);
  for (const events of [eventsA, eventsC])
    assert.deepEqual(
      relevant(events).map((e) => e.type),
      ["rdb.memberChanged", "rdb.updated"],
    );
  assert.deepEqual(
    relevant(eventsB).map((e) => [e.type, e.payload]),
    [["rdb.accessRevoked", { rdbId }]],
  );
  await command(a, "reconnect");
  await command(a, "removeMember", { memberId: c.id });
  await assert.rejects(rows(c), missing);
  await assert.rejects(command(a, "leave"), { code: "forbidden" });
  const joined = await invoke(c, "rdb.join", { rdbId: marker });
  assert.equal(joined.my_role, "member");
  await invoke(c, "rdb.leave", { rdbId: marker });
  assert.equal((await invoke(c, "rdb.get", { rdbId: marker })).my_role, null);
  await invoke(a, "rdb.disconnect", { rdbId: marker });
}
