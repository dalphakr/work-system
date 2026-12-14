import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { workspaces } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";

export async function exerciseRdbRefresh({
  db,
  owner,
  second,
  get,
  rpc,
  token,
  rdbId,
  origin,
}) {
  const input = { rdbId };
  await get(owner, "rdb.refreshStructure", input);
  const [ws] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, rdbId));
  const readers = [owner, second].map((client) => {
    const socket = new WebSocket(
      origin.replace(/^http/, "ws") + "/ws?after=" + ws.sequence,
      { headers: { cookie: client.cookie } },
    );
    const received = [];
    socket.on("message", (data) => received.push(JSON.parse(data)));
    return { socket, received, opened: once(socket, "open") };
  });
  const types = (reader) =>
    reader.received
      .filter((e) => e.type.startsWith("rdb."))
      .map((e) => [e.type, e.payload]);
  // A workspace event after the refresh proves that both readers drained the sequence.
  async function fence() {
    await get(owner, "workspace.update", { name: ws.name });
    const [{ sequence }] = await db
      .select({ sequence: workspaces.sequence })
      .from(workspaces)
      .where(eq(workspaces.id, rdbId));
    const until = Date.now() + 5000;
    while (
      readers.some(
        (r) =>
          !r.received.some(
            (e) => e.type === "workspace.updated" && e.sequence >= sequence,
          ),
      ) &&
      Date.now() < until
    )
      await delay(10);
    for (const r of readers)
      assert.ok(
        r.received.some(
          (e) => e.type === "workspace.updated" && e.sequence >= sequence,
        ),
      );
  }
  try {
    await Promise.all(readers.map((r) => r.opened));
    await db.$client`create schema subscriber_test`;
    const result = await rpc(token, "tools/call", {
      name: "rdb_refreshStructure",
      arguments: input,
    });
    assert.deepEqual(JSON.parse(result.body.result.content[0].text), {
      rdbId,
      schema_changed: true,
      sql_setup_required: false,
    });
    await fence();
    const initial = [["rdb.schemaChanged", input]];
    for (const r of readers) assert.deepEqual(types(r), initial);
    await db
      .insert(builtinRdbSettings)
      .values({ workspaceId: rdbId, private: true });
    assert.equal(
      (await second.call("rdb.refreshStructure", input)).status,
      404,
    );
    await db.$client`create table subscriber_test.private_list(id int)`;
    await db.$client`revoke select on work_system.members from ws_sql_reader`;
    const next = await get(owner, "rdb.refreshStructure", input);
    assert.deepEqual(next, {
      rdbId,
      schema_changed: true,
      sql_setup_required: true,
    });
    assert.equal(
      (await get(owner, "rdb.refreshStructure", input)).schema_changed,
      false,
    );
    await fence();
    assert.deepEqual(types(readers[1]), initial);
    assert.deepEqual(types(readers[0]), [
      ...initial,
      ...initial,
      ["rdb.updated", { rdbId, sql_setup_required: true }],
    ]);
    assert.deepEqual(
      (
        await get(owner, "table.list", {
          rdb: rdbId,
          schema: "subscriber_test",
        })
      ).tables.map((r) => r.name),
      ["private_list"],
    );
  } finally {
    for (const r of readers) r.socket.terminate();
    await db.$client`grant select on work_system.members to ws_sql_reader`;
    await db
      .delete(builtinRdbSettings)
      .where(eq(builtinRdbSettings.workspaceId, rdbId));
    await db.$client`drop schema if exists subscriber_test cascade`;
  }
}
