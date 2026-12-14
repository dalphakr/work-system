import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { workspaces } from "@work-system/db/schema/account";
import { agentRunItems } from "@work-system/db/schema/agent-runs";
import { notifications } from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { WebSocket } from "ws";
import { context } from "../src/context.ts";
import { publishRunLogs } from "../src/modules/agent-runs/index.ts";
import {
  exerciseLateChildren,
  exerciseSubagentJournal,
} from "./subagent-journal.fixture.mjs";

// Uses the real HTTP and replay endpoints of a dedicated, temporary PostgreSQL server.
export async function exerciseRunJournal({
  get,
  fails,
  owner,
  anotherDevice,
  second,
  origin,
}) {
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Run journal",
  });
  const { id: visibleThreadId } = await get(owner, "thread.create", {
    channelId,
    body: "Visible prompt target",
  });
  const missingThreadId = randomUUID();
  const { id: threadId } = await get(owner, "thread.create", {
    channelId,
    // 01 D-45: the run list title hides shortcut/collapsed references and
    // duplicate definitions where the first definition is inaccessible, drops
    // leading definitions, and keeps visible `# ` labels intact.
    body: [
      `[notes]: thread://${missingThreadId}`,
      `[notes]: thread://${visibleThreadId}`,
      `[collapsed]: thread://${missingThreadId}`,
      "",
      `[# Release notes](thread://${visibleThreadId}) [notes] [collapsed][]`,
    ].join("\n"),
  });
  const at = new Date().toISOString();
  const answerId = randomUUID();
  const binding = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
  };
  const bind = {
    ...binding,
    answerId,
    threadId,
    startedAt: at,
    harness: "codex",
    deviceName: "Execution device",
  };
  const otherKey = { ...binding, deviceKey: randomBytes(32).toString("hex") };
  const first = await get(owner, "agentRun.bind", bind);
  assert.deepEqual(first, await get(owner, "agentRun.bind", bind));
  const delegate = {
    agentId: "journal-agent",
    run: { id: binding.runId, answerId, threadId, tools: [] },
  };
  await fails(anotherDevice, "auth.delegate", delegate, "forbidden");
  await get(owner, "auth.delegate", {
    ...delegate,
    deviceKey: binding.deviceKey,
  });
  await fails(second, "agentRun.get", { answerId }, "not_found");
  const read = (page = {}) =>
    get(anotherDevice, "agentRun.get", { answerId, ...page });
  const send = (updateSeq, values) =>
    get(owner, "agentRun.update", { ...binding, updateSeq, ...values });
  const message = {
    seq: 1,
    itemId: "item-a",
    at,
    method: "item/agentMessage/delta",
    kind: "message",
    detail: { text: "first" },
  };
  const makeRequest = (seq, kind, extra = {}) => ({
    seq,
    itemId: "same-native-item",
    at,
    method: "fixture/request",
    nativeRequestId: seq,
    kind: "request",
    detail: {},
    request: {
      id: "rpc-" + seq,
      kind,
      reason: "Read the remote reference.",
      permissions: null,
      scopes: [],
      choices: [],
      params: {},
      ...extra,
    },
  });
  const approval = makeRequest(2, "permissions", {
    permissions: { network: { enabled: true } },
    scopes: ["turn"],
    choices: [{ id: "once", label: "Allow for this turn" }],
  });
  // A Work System card answers with the chosen approval scope (04 9-5). Cards synced
  // before their scopes were recorded list them only as choices.
  const cardRun = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
  };
  const { id: cardThreadId } = await get(owner, "thread.create", {
    channelId,
    body: "Agent prompt with Work System actions",
  });
  await get(owner, "agentRun.bind", {
    ...bind,
    ...cardRun,
    answerId: randomUUID(),
    threadId: cardThreadId,
  });
  const cardChoices = ["call", "run", "always", "deny"].map((id) => ({
    id,
    label: id,
    value: id,
  }));
  await get(owner, "agentRun.update", {
    ...cardRun,
    updateSeq: 1,
    workLog: [
      { scopes: [], seq: 1 },
      { scopes: ["call", "run", "always"], seq: 2 },
      { scopes: [], seq: 3, method: "fixture/request" },
    ].map(({ scopes, seq, method }) => ({
      ...makeRequest(seq, "tool", { scopes, choices: cardChoices }),
      itemId: "work-system-card-" + seq,
      method: method ?? "workSystem/action/requestApproval",
    })),
  });
  const scoped = (requestId, scope, choiceId = scope) => ({
    ...cardRun,
    requestId,
    responseId: randomUUID(),
    choiceId,
    scope,
    outcome: "allowed",
  });
  // The scope must be the chosen card button, and only Work System cards fall back to choices.
  for (const mismatch of [
    scoped("rpc-1", "always", "run"),
    scoped("rpc-2", "always", "run"),
    scoped("rpc-3", "run"),
  ])
    await fails(owner, "agentRun.respond", mismatch, "invalid_input");
  for (const [requestId, scope] of [
    ["rpc-1", "run"],
    ["rpc-2", "always"],
  ])
    assert.equal(
      (await get(owner, "agentRun.respond", scoped(requestId, scope)))
        .resolution.scope,
      scope,
    );
  const question = makeRequest(3, "question", {
    params: {
      questions: [
        { id: "public", isSecret: false },
        { id: "credential", isSecret: true },
      ],
    },
  });
  const workLog = [message, approval, question];
  const id = binding.runId;
  const events = [];
  const sockets = [owner, second].map((viewer, index) => {
    const socket = new WebSocket(
      origin.replace("http:", "ws:") + "/ws?after=0",
      { headers: { cookie: viewer.cookie } },
    );
    events[index] = [];
    socket.on("message", (data) => events[index].push(JSON.parse(data)));
    return socket;
  });
  try {
    await Promise.all(sockets.map((s) => once(s, "open")));
    const initial = await send(1, { workLog, body: "Partial answer" });
    assert.equal(initial.state, "waiting_approval");
    assert.deepEqual(await send(1, { workLog }), initial);
    const page = await read({ limit: 2 });
    assert.equal(page.hasMore, true);
    assert.deepEqual(
      page.items.map((i) => i.entry.seq),
      [1, 2],
    );
    assert.deepEqual(
      [page.run.pendingApprovals, page.run.pendingInputs],
      [1, 1],
    );
    assert.equal(page.run.body, "Partial answer");
    const active = (
      await get(anotherDevice, "agentRun.list", { state: "active" })
    ).runs.find((r) => r.runId === id);
    assert.deepEqual(
      [
        active.channelId,
        active.title,
        active.pendingApprovals,
        active.pendingInputs,
      ],
      [
        channelId,
        "# Release notes Private conversation Private conversation",
        1,
        1,
      ],
    );
    assert.ok(
      !(await get(second, "agentRun.list", { state: "active" })).runs.some(
        (r) => r.runId === id,
      ),
    );
    assert.equal(JSON.stringify(page).includes(binding.deviceKey), false);
    const next = await read({ after: page.nextCursor });
    assert.deepEqual(
      next.items.map((i) => i.entry.seq),
      [3],
    );
    assert.equal(next.items[0].entry.request.secret, true);
    await fails(
      owner,
      "agentRun.update",
      {
        ...binding,
        updateSeq: 2,
        workLog: [
          { ...message, revision: 2, detail: { text: "rolled back" } },
          { ...message, seq: 6 },
        ],
      },
      "conflict",
    );
    assert.equal((await read()).items[0].entry.detail.text, "first");
    await fails(
      owner,
      "agentRun.update",
      {
        ...binding,
        updateSeq: 2,
        workLog: [
          {
            ...approval,
            revision: 2,
            request: { ...approval.request, scopes: ["session"] },
          },
        ],
      },
      "conflict",
    );
    await fails(
      owner,
      "agentRun.update",
      {
        ...binding,
        updateSeq: 2,
        body:
          '{% ws_widget plugin="other" resource="ui://other" result="' +
          randomUUID() +
          '" /%}',
      },
      "invalid_widget",
    );
    assert.equal((await read()).run.body, "Partial answer");
    const response = {
      ...binding,
      requestId: "rpc-2",
      responseId: randomUUID(),
      choiceId: "once",
      granted: { network: { enabled: true } },
      scope: "turn",
      outcome: "allowed",
    };
    await fails(
      anotherDevice,
      "agentRun.respond",
      { ...response, ...otherKey },
      "forbidden",
    );
    await fails(second, "agentRun.respond", response, "not_found");
    await fails(
      owner,
      "agentRun.respond",
      { ...response, scope: "session" },
      "invalid_input",
    );
    await fails(
      owner,
      "agentRun.respond",
      { ...response, granted: { fileSystem: { write: ["/"] } } },
      "invalid_input",
    );
    const accepted = await get(owner, "agentRun.respond", response);
    assert.deepEqual(await get(owner, "agentRun.respond", response), accepted);
    assert.deepEqual(accepted.resolution.granted, approval.request.permissions);
    assert.equal(accepted.resolution.scope, "turn");
    assert.equal((await read()).run.state, "waiting_input");
    const form = { ...binding, requestId: "rpc-3", responseId: randomUUID() };
    await fails(
      owner,
      "agentRun.respond",
      {
        ...form,
        answer: { answers: { credential: { answers: ["secret-fixture"] } } },
      },
      "invalid_input",
    );
    const receipt = await get(owner, "agentRun.respond", {
      ...form,
      answer: { answers: { public: { answers: ["Visible"] } } },
    });
    assert.equal(receipt.resolution.status, "resolved");
    assert.equal((await read()).run.state, "running");
    const search = {
      ...message,
      seq: 7,
      itemId: "search",
      method: "item/started",
      nativeThreadId: "native-thread",
      nativeTurnId: "native-turn",
      kind: "web_search",
      detail: { query: "first\nsecond" },
    };
    const legacy = {
      ...search,
      seq: 8,
      itemId: "legacy-search",
      kind: "unknown",
      detail: {
        item: { id: "legacy-search", type: "webSearch", query: "first" },
      },
    };
    await send(2, {
      workLog: [
        { ...message, revision: 2, detail: { text: "full" } },
        makeRequest(4, "unknown", { blocking: false }),
        makeRequest(5, "mcp_input", { blocking: false }),
        {
          ...message,
          kind: "unknown",
          seq: 6,
          itemId: "legacy-account",
          method: "account/rateLimits/updated",
          detail: { limitName: "fixture-private-quota", usedPercent: 86 },
        },
        search,
        legacy,
        { ...legacy, seq: 9, itemId: "opaque", detail: "old truncated JSON" },
      ],
    });
    const pending = (await read()).run;
    assert.deepEqual(
      [pending.state, pending.pendingApprovals, pending.pendingInputs],
      ["running", 1, 1],
    );
    const recovered = await read({ after: next.nextCursor });
    assert.equal(
      recovered.items.find((i) => i.entry.seq === 1).entry.detail.text,
      "full",
    );
    assert.deepEqual(
      recovered.items.find((i) => i.entry.seq === 7).entry.detail,
      search.detail,
    );
    assert.deepEqual(
      recovered.items.find((i) => i.entry.seq === 8).entry.detail,
      legacy.detail,
    );
    const resultUrl = "https://example.test/" + "x".repeat(1999);
    const completedSearch = {
      ...search,
      revision: 2,
      finishedAt: new Date().toISOString(),
      status: "completed",
      detail: { ...search.detail, sources: [{ url: resultUrl }] },
    };
    const upgraded = {
      ...completedSearch,
      seq: legacy.seq,
      itemId: legacy.itemId,
    };
    for (const mismatch of [
      { ...upgraded, nativeTurnId: "different-turn" },
      { ...upgraded, seq: 9, itemId: "opaque" },
    ]) {
      await fails(
        owner,
        "agentRun.update",
        {
          ...binding,
          updateSeq: 3,
          workLog: [mismatch],
        },
        "conflict",
      );
    }
    const concurrent = {
      ...binding,
      requestId: "rpc-4",
      responseId: randomUUID(),
      outcome: "denied",
    };
    const [click, withdrawal] = await Promise.all([
      owner.call("agentRun.respond", concurrent),
      owner.call("agentRun.update", {
        ...binding,
        updateSeq: 3,
        expireRequestIds: ["rpc-4"],
        workLog: [completedSearch, upgraded],
      }),
    ]);
    assert.equal(withdrawal.status, 200);
    const raced = (await read()).items.find(
      (i) => i.entry.seq === 4,
    ).resolution;
    if (click.status === 200)
      assert.equal(raced.responseId, concurrent.responseId);
    else {
      assert.equal(click.value.error.code, "approval_expired");
      assert.equal(raced.status, "expired");
    }
    const updatedSearch = (
      await read({ after: recovered.nextCursor })
    ).items.filter((i) => i.entry.kind === "web_search");
    assert.deepEqual(
      updatedSearch.map((i) => i.entry.seq),
      [7, 8],
    );
    for (const { entry } of updatedSearch) {
      assert.equal(entry.revision, 2);
      assert.equal(entry.status, "completed");
      assert.deepEqual(entry.detail.sources, [
        { url: resultUrl.slice(0, 2000) },
      ]);
      assert.deepEqual(entry.truncation, [
        {
          field: "sources.0.url",
          unit: "characters",
          original: 2020,
          omitted: 20,
        },
      ]);
    }
    assert.equal(
      (await read()).items.find((i) => i.entry.seq === 9).entry.kind,
      "unknown",
    );
    await exerciseSubagentJournal({ binding, at, send, read, owner, fails });
    const end = await send(7, {
      state: "completed",
      body: "Final",
      durationMs: 1200,
      usage: { inputTokens: 3, outputTokens: 2 },
    });
    assert.equal(end.state, "completed");
    await fails(
      owner,
      "agentRun.respond",
      { ...concurrent, requestId: "rpc-5" },
      "approval_expired",
    );
    const finished = await read();
    assert.deepEqual(
      [finished.run.pendingInputs, finished.run.pendingApprovals],
      [0, 0],
    );
    assert.equal(
      finished.items.find((i) => i.entry.seq === 5).resolution.status,
      "expired",
    );
    assert.deepEqual(await send(7, { state: "completed" }), end);
    await fails(
      owner,
      "agentRun.update",
      { ...binding, updateSeq: 8, state: "running" },
      "conflict",
    );
    const late = await exerciseLateChildren({
      binding,
      at,
      get,
      fails,
      owner,
      second,
      anotherDevice,
      read,
      otherKey,
      makeRequest,
    });
    await fails(
      owner,
      "auth.delegate",
      { ...delegate, deviceKey: binding.deviceKey },
      "forbidden",
    );
    const watermark = Math.max(0, ...events.flat().map((e) => e.sequence));
    await get(owner, "workspace.update", { name: "Updated" });
    const until = Date.now() + 8000;
    while (
      Date.now() < until &&
      !events.every((es) =>
        es.some(
          (e) => e.type === "workspace.updated" && e.sequence > watermark,
        ),
      )
    )
      await new Promise((r) => setTimeout(r, 25));
    assert.ok(
      events.every((es) =>
        es.some(
          (e) => e.type === "workspace.updated" && e.sequence > watermark,
        ),
      ),
    );
    const mine = events[0].filter(
      (e) => e.type === "agentRun.updated" && e.payload.runId === id,
    );
    const terminalEvents = mine.filter((e) => e.payload.state === "completed");
    assert.deepEqual(
      terminalEvents.map((e) => e.payload.cursor),
      [end.cursor, late.cursor],
    );
    assert.ok(
      !events[0].some(
        (e) =>
          e.sequence > terminalEvents[0].sequence &&
          e.sequence <= terminalEvents[1].sequence &&
          ["notification.created", "thread.updated"].includes(e.type),
      ),
    );

    assert.deepEqual(Object.keys(mine[0].payload).sort(), [
      "answerId",
      "cursor",
      "runId",
      "state",
      "updateSeq",
    ]);
    assert.ok(!events[1].some((e) => e.payload?.runId === id));
    // Reconnect from the exact event sequence observed before the terminal update.
    const sequence = mine.find((e) => e.payload.state === "completed").sequence;
    const replay = new WebSocket(
      origin.replace("http:", "ws:") + "/ws?after=" + (sequence - 1),
      { headers: { cookie: anotherDevice.cookie } },
    );
    try {
      const [first] = await once(replay, "message", {
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(JSON.parse(first).sequence, sequence);
      assert.equal(JSON.parse(first).payload.runId, id);
    } finally {
      replay.terminate();
    }
    assert.ok(
      (
        await get(anotherDevice, "agentRun.list", { state: "recent" })
      ).runs.some((r) => r.runId === id),
    );
    await fails(second, "agentRun.get", { answerId }, "not_found");
  } finally {
    for (const socket of sockets) socket.terminate();
  }
  return answerId;
}

export async function exercisePublishedJournal({
  db,
  actor,
  origin,
  get,
  owner,
  second,
  answerId,
}) {
  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.threadId, answerId));
  const ownRun = await get(owner, "agentRun.get", { answerId });
  const item = ownRun.items.find(
    (x) => x.entry.method === "account/rateLimits/updated",
  );
  assert.deepEqual(item.entry.detail, {});
  const runId = ownRun.run.runId;
  const where = and(
    eq(agentRunItems.runId, runId),
    eq(agentRunItems.seq, item.entry.seq),
  );
  const [stored] = await db.select().from(agentRunItems).where(where);
  assert.deepEqual(stored.entry.detail, {});
  const legacy = {
    ...stored.entry,
    detail: { limitName: "fixture-private-quota", usedPercent: 86 },
  };
  await db.update(agentRunItems).set({ entry: legacy }).where(where);
  const notices = rows.filter((n) => n.type === "agent_run");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].userId, actor.memberId);
  assert.equal(notices[0].eventData.state, "completed");
  await get(owner, "thread.publish", {
    threadId: answerId,
    scope: "thread_only",
    includeWorkLogs: false,
  });
  const audience = () => get(second, "agentRun.get", { answerId });
  const closed = await audience();
  assert.equal(closed.run.logsVisible, false);
  assert.equal(closed.run.usage, null);
  assert.deepEqual(closed.items, []);
  await db.transaction((tx) =>
    publishRunLogs(context(tx, actor), [answerId], true),
  );
  const published = await audience();
  assert.deepEqual(
    published.items
      .filter((row) => row.entry.kind === "subagent")
      .map((row) => row.entry.detail.agentThreadId)
      .sort(),
    ["alpha", "beta"],
  );
  assert.equal(
    published.items.find((row) => row.entry.seq === 12).entry.parentItemId,
    "subagent:alpha",
  );
  assert.deepEqual(
    published.items.find((x) => x.entry.seq === item.entry.seq).entry.detail,
    {},
  );
  assert.ok(!JSON.stringify(published).includes("fixture-private-quota"));
  const replayEvent = await db.transaction(async (tx) => {
    await context(tx, actor).emit(
      "agentRun.updated",
      {
        runId,
        answerId,
        cursor: ownRun.run.cursor,
        updateSeq: ownRun.run.updateSeq,
        state: "completed",
        workLog: [legacy],
      },
      { type: "agentRun", id: runId },
    );
    const [w] = await tx
      .select({ sequence: workspaces.sequence })
      .from(workspaces)
      .where(eq(workspaces.id, actor.workspaceId));
    return w.sequence;
  });
  const stream = new WebSocket(
    origin.replace("http:", "ws:") + "/ws?after=" + (replayEvent - 1),
    { headers: { cookie: second.cookie } },
  );
  try {
    const [data] = await once(stream, "message", {
      signal: AbortSignal.timeout(5000),
    });
    const event = JSON.parse(data);
    assert.equal(event.sequence, replayEvent);
    assert.deepEqual(Object.keys(event.payload).sort(), [
      "answerId",
      "cursor",
      "runId",
      "state",
      "updateSeq",
    ]);
  } finally {
    stream.terminate();
  }
  await get(owner, "thread.delete", { threadId: answerId });
  assert.equal(
    (await second.call("agentRun.get", { answerId })).value.error.code,
    "not_found",
  );
}
