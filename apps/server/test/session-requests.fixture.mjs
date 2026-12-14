import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { WebSocket } from "ws";
import { eq } from "drizzle-orm";
import { session, workspaces } from "@work-system/db/schema/account";
import { threads, notifications } from "@work-system/db/schema/conversations";
import { agentRuns } from "@work-system/db/schema/agent-runs";

async function watch(origin, client, after) {
  const socket = new WebSocket(
    origin.replace("http:", "ws:") + "/ws?after=" + after,
    { headers: { cookie: client.cookie } },
  );
  const events = [];
  socket.on("message", (raw) => events.push(JSON.parse(raw)));
  await once(socket, "open", { signal: AbortSignal.timeout(5000) });
  return {
    socket,
    events,
    async wait(predicate) {
      if (events.some(predicate)) return;
      const deadline = AbortSignal.timeout(5000);
      while (!events.some(predicate))
        await once(socket, "message", { signal: deadline });
    },
  };
}
function device() {
  const deviceKey = randomBytes(32).toString("hex");
  return {
    deviceKey,
    deviceId: createHash("sha256").update(deviceKey).digest("hex"),
  };
}
export async function exerciseSessionRequests({
  db,
  actor,
  get,
  fails,
  owner,
  anotherDevice,
  second,
  expiring,
  origin,
}) {
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Session requests",
  });
  const aiThreadId = randomUUID();
  await get(owner, "thread.syncPrivate", {
    id: aiThreadId,
    channelId,
    kind: "thread",
    revision: 1,
    body: "Session without a run",
  });
  const start = async () => {
    const [row] = await db
      .select({ seq: workspaces.sequence })
      .from(workspaces)
      .where(eq(workspaces.id, actor.workspaceId));
    return row.seq;
  };
  const a = device(),
    b = device();
  const writer = { aiThreadId, ...a, sessionRef: randomUUID() };
  const other = { aiThreadId, ...b, sessionRef: randomUUID() };
  const bind = (client, input) =>
    get(client, "aiThread.bindSession", { ...input, deviceName: "Origin" });
  const display = {
    mode: "form",
    serverName: "fixture",
    message: "Choose a city",
    fields: [
      { id: "city", type: "string" },
      { id: "hidden", secret: true },
    ],
  };
  const card = {
    ...writer,
    requestId: 7,
    revision: 1,
    state: "pending",
    display,
  };
  const update = (client, input) =>
    get(client, "aiThread.updateSessionRequest", input);
  const read = (client, options = {}) =>
    get(client, "aiThread.listSessionRequests", { aiThreadId, ...options });
  await fails(owner, "aiThread.updateSessionRequest", card, "not_found");
  await bind(owner, writer);
  await bind(anotherDevice, other);
  await fails(
    anotherDevice,
    "aiThread.bindSession",
    { ...writer, ...b, deviceName: "Other" },
    "forbidden",
  );
  await fails(
    second,
    "aiThread.listSessionRequests",
    { aiThreadId },
    "not_found",
  );
  await fails(
    anotherDevice,
    "aiThread.updateSessionRequest",
    { ...card, deviceKey: b.deviceKey },
    "forbidden",
  );
  await fails(
    anotherDevice,
    "aiThread.updateSessionRequest",
    { ...card, ...b },
    "forbidden",
  );
  const baseline = await start();
  const sockets = [];
  try {
    const mine = await watch(origin, anotherDevice, baseline);
    sockets.push(mine);
    const stranger = await watch(origin, second, baseline);
    sockets.push(stranger);
    const initial = await update(owner, card);
    assert.deepEqual(await update(owner, card), initial);
    const textId = await update(owner, { ...card, requestId: "7" });
    const otherSession = await update(anotherDevice, { ...card, ...other });
    const page = await read(anotherDevice, { limit: 1 });
    assert.equal(page.hasMore, true);
    assert.deepEqual(
      page.items.map((i) => i.requestId),
      [7],
    );
    assert.deepEqual(
      (await read(owner, { after: page.nextCursor })).items.map((i) => [
        i.sessionRef,
        i.requestId,
      ]),
      [
        [writer.sessionRef, "7"],
        [other.sessionRef, 7],
      ],
    );
    assert.ok(!JSON.stringify(page).includes(a.deviceKey));
    assert.equal(
      (await get(owner, "agentRun.list", { state: "active" })).runs.some(
        (r) => r.threadId === aiThreadId,
      ),
      false,
    );
    const receipt = {
      ...card,
      revision: 3,
      state: "answered",
      display: { ...display, answers: { city: "Seoul" } },
    };
    await fails(
      owner,
      "aiThread.updateSessionRequest",
      {
        ...receipt,
        display: { ...display, answers: { hidden: "private-fixture" } },
      },
      "invalid_input",
    );
    await fails(
      owner,
      "aiThread.updateSessionRequest",
      {
        ...receipt,
        display: {
          ...display,
          fields: [{ id: "hidden" }],
          answers: { hidden: "private-fixture" },
        },
      },
      "conflict",
    );
    await fails(
      owner,
      "aiThread.updateSessionRequest",
      {
        ...card,
        requestId: 8,
        display: {
          mode: "url",
          message: "Visit",
          serverName: "fixture",
          origin: "https://example.test/login?code=private-fixture",
        },
      },
      "invalid_input",
    );
    await fails(
      owner,
      "aiThread.updateSessionRequest",
      {
        ...card,
        requestId: 8,
        display: { ...display, _meta: { proof: "private-fixture" } },
      },
      "invalid_input",
    );
    const settled = await update(owner, receipt);
    assert.deepEqual(await update(owner, { ...card, revision: 2 }), settled);
    assert.deepEqual(await update(owner, { ...card, revision: 4 }), settled);
    const recovered = await read(anotherDevice, { after: otherSession.cursor });
    assert.deepEqual(
      recovered.items.map((r) => r.display.answers),
      [{ city: "Seoul" }],
    );
    await mine.wait(
      (e) =>
        e.type === "aiThread.sessionRequestUpdated" &&
        e.payload.cursor === settled.cursor,
    );
    const sequence = mine.events.find(
      (e) =>
        e.type === "aiThread.sessionRequestUpdated" &&
        e.payload.cursor === settled.cursor,
    ).sequence;
    const resumed = await watch(origin, owner, sequence - 1);
    sockets.push(resumed);
    await resumed.wait((e) => e.sequence === sequence);
    const event = resumed.events.find((e) => e.sequence === sequence);
    assert.deepEqual(event.payload, settled);
    assert.ok(!("display" in event.payload));
    await get(owner, "thread.publish", {
      threadId: aiThreadId,
      scope: "thread_only",
    });
    await fails(
      second,
      "aiThread.listSessionRequests",
      { aiThreadId },
      "not_found",
    );
    await fails(second, "aiThread.updateSessionRequest", receipt, "not_found");
    await fails(
      anotherDevice,
      "aiThread.endSession",
      { ...writer, ...b },
      "forbidden",
    );
    const ended = await get(owner, "aiThread.endSession", writer);
    assert.equal(ended.ended, true);
    assert.deepEqual(await bind(owner, writer), ended);
    assert.deepEqual(await get(owner, "aiThread.endSession", writer), ended);
    const afterEnd = await read(owner, { after: settled.cursor });
    assert.deepEqual(
      afterEnd.items.map((i) => [i.requestId, i.state, i.revision]),
      [["7", "expired", 2]],
    );
    assert.equal(
      (await update(owner, { ...card, requestId: "7" })).state,
      "expired",
    );
    await fails(
      owner,
      "aiThread.updateSessionRequest",
      { ...receipt, requestId: "7" },
      "session_expired",
    );
    await fails(
      owner,
      "aiThread.updateSessionRequest",
      { ...card, requestId: "new" },
      "session_expired",
    );
    assert.equal(
      (await read(owner)).items.find((i) => i.cursor === otherSession.cursor)
        .state,
      "pending",
    );
    const raceReceipt = { ...receipt, ...other };
    const [click, close] = await Promise.all([
      anotherDevice.call("aiThread.updateSessionRequest", raceReceipt),
      anotherDevice.call("aiThread.endSession", other),
    ]);
    assert.equal(close.status, 200);
    assert.ok(
      click.status === 200 || click.value.error.code === "session_expired",
    );
    const result = (await read(owner)).items.find(
      (i) => i.sessionRef === other.sessionRef,
    );
    assert.equal(result.state, click.status === 200 ? "answered" : "expired");
    const marker = await start();
    await get(owner, "workspace.update", { name: "Updated" });
    await stranger.wait(
      (e) => e.type === "workspace.updated" && e.sequence > marker,
    );
    assert.ok(
      !stranger.events.some((e) => e.type === "aiThread.sessionRequestUpdated"),
    );
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.threadId, aiThreadId));
    const requests = rows.filter((n) => n.eventData?.sessionRequest);
    assert.equal(requests.length, 3);
    assert.ok(requests.every((n) => n.userId === actor.memberId));
    assert.deepEqual(
      requests
        .map((n) =>
          JSON.stringify([
            n.eventData.sessionRequest.sessionRef,
            n.eventData.sessionRequest.requestId,
          ]),
        )
        .sort(),
      [
        [writer.sessionRef, 7],
        [writer.sessionRef, "7"],
        [other.sessionRef, 7],
      ]
        .map((v) => JSON.stringify(v))
        .sort(),
    );
    assert.equal(
      (
        await db
          .select({ id: agentRuns.id })
          .from(agentRuns)
          .where(eq(agentRuns.threadId, aiThreadId))
      ).length,
      0,
    );
    assert.equal(
      (
        await db
          .select({ id: threads.id })
          .from(threads)
          .where(eq(threads.parentThreadId, aiThreadId))
      ).length,
      0,
    );
    // Expiry of one viewer's HTTP session must also close that viewer's subscription.
    const viewerSession = (await get(expiring, "session.list")).sessions.find(
      (s) => s.current,
    );
    const viewer = await watch(origin, expiring, await start());
    sockets.push(viewer);
    const disconnected = once(viewer.socket, "close", {
      signal: AbortSignal.timeout(6000),
    });
    await db
      .update(session)
      .set({ expiresAt: new Date(Date.now() - 60000) })
      .where(eq(session.id, viewerSession.id));
    await fails(
      expiring,
      "aiThread.listSessionRequests",
      { aiThreadId },
      "unauthenticated",
    );
    await disconnected;
    assert.equal((await read(anotherDevice)).items.length, 3);
    await get(owner, "thread.delete", { threadId: aiThreadId });
    await fails(
      owner,
      "aiThread.listSessionRequests",
      { aiThreadId },
      "not_found",
    );
    const replay = await watch(origin, owner, baseline);
    sockets.push(replay);
    await replay.wait(
      (e) => e.type === "workspace.updated" && e.sequence > marker,
    );
    assert.ok(
      !replay.events.some(
        (e) =>
          e.type === "aiThread.sessionRequestUpdated" &&
          e.payload.aiThreadId === aiThreadId,
      ),
    );
    assert.ok(textId.cursor > initial.cursor);
  } finally {
    for (const s of sockets) s.socket.terminate();
  }
}
