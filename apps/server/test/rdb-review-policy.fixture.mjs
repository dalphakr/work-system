import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";
import { attachEvents } from "../src/realtime.ts";

// The apply fixture already has a recorded insert. Change its policy without
// replacing the request or discarding the member's pending change.
export async function exerciseReviewPolicy(
  { a, b, db, host, invoke, rdb, registry, transport, secret },
  pendingApply,
) {
  const stop = attachEvents(
    transport.server,
    db,
    registry,
    secret,
    host.listen,
  );
  const socket = new WebSocket(
    `${transport.origin.replace(/^http/, "ws")}/ws?from=latest`,
    {
      headers: { cookie: b.state.headers.get("cookie") },
    },
  );
  const received = [];
  socket.on("message", (data) => received.push(JSON.parse(data)));
  const waitFor = async (type, after = 0) => {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      const event = received.find((e) => e.type === type && e.sequence > after);
      if (event) return event;
      await delay(10);
    }
    assert.fail(`Missing subscribed event ${type}`);
  };
  const input = { rdbId: rdb };
  const update = (who, require_review) =>
    invoke(who, "rdb.update", { ...input, require_review });
  const get = (who) => invoke(who, "rdb.get", input);
  try {
    await once(socket, "open");
    assert.equal((await get(b)).my_role, "member");
    await assert.rejects(update(b, true), { status: 403, code: "forbidden" });
    const race = await Promise.all([update(a, true), update(a, true)]);
    assert.deepEqual(race.map((row) => row.changed).sort(), [false, true]);
    const enabled = await waitFor("rdb.updated");
    assert.deepEqual(enabled.payload, { ...input, require_review: true });
    await assert.rejects(pendingApply(), {
      status: 409,
      code: "review_required",
    });

    await db
      .update(builtinRdbMembers)
      .set({ admin: true })
      .where(eq(builtinRdbMembers.memberId, b.id));
    assert.equal((await get(b)).my_role, "admin");
    assert.deepEqual(await update(b, false), {
      ...input,
      require_review: false,
      changed: true,
    });
    const disabled = await waitFor("rdb.updated", enabled.sequence);
    assert.deepEqual(disabled.payload, { ...input, require_review: false });
    assert.equal((await get(a)).require_review, false);
    assert.equal(
      (await invoke(b, "rdb.list", {})).rdbs[0].require_review,
      false,
    );

    const applied = await Promise.all([pendingApply(), pendingApply()]);

    await db
      .update(builtinRdbSettings)
      .set({ private: true })
      .where(eq(builtinRdbSettings.workspaceId, rdb));
    await invoke(b, "rdb.leave", input);
    const revoked = await waitFor("rdb.accessRevoked");
    await assert.rejects(update(b, false), { status: 404, code: "not_found" });
    await assert.rejects(get(b), { status: 404, code: "not_found" });
    await update(a, true);
    await update(a, false);
    assert.equal((await get(a)).visibility, "private");
    await invoke(a, "workspace.update", { name: "Review policy" });
    await waitFor("workspace.updated", revoked.sequence);
    assert.deepEqual(
      received
        .filter((e) => e.type === "rdb.updated")
        .map((e) => e.payload.require_review),
      [true, false],
    );

    await db
      .update(builtinRdbSettings)
      .set({ private: false })
      .where(eq(builtinRdbSettings.workspaceId, rdb));
    assert.equal((await get(b)).my_role, null);
    await assert.rejects(update(b, false), { status: 403, code: "forbidden" });
    await invoke(b, "rdb.join", input);
    return applied;
  } finally {
    socket.terminate();
    stop();
  }
}
