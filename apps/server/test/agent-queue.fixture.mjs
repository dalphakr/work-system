import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { events } from "@work-system/db/schema/account";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import { eq } from "drizzle-orm";

export async function exerciseQueue({
  get,
  fails,
  owner,
  anotherDevice,
  second,
  db,
}) {
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Queued prompts",
  });
  const root = async (parentThreadId, body = "Queue") => {
    const id = randomUUID();
    await get(owner, "thread.syncPrivate", {
      id,
      channelId,
      parentThreadId,
      kind: "thread",
      body,
      revision: 1,
    });
    return id;
  };
  const threadId = await root(),
    sideId = await root(threadId);
  const key = () => randomBytes(32).toString("hex");
  const settings = {
    harness: "codex",
    model: "fixture",
    effort: "medium",
    permissionMode: "ask",
    planMode: false,
  };
  const queued = (rootId, deviceName) => ({
    threadId: rootId,
    deviceName,
    runId: randomUUID(),
    deviceKey: key(),
    promptId: randomUUID(),
    answerId: randomUUID(),
    startedAt: new Date().toISOString(),
    harness: "codex",
    prompt: "  initial prompt  ",
    settings,
    queueRevision: 1,
    requestId: randomUUID(),
  });
  // One account reads the same queue from the released and updated clients.
  const mixed = await root(undefined, "");
  const attempts = [];
  for (const harness of ["codex", "claude", "work-system"]) {
    const input = {
      ...queued(mixed, "Origin"),
      prompt: `Draft with ${harness}\n\nPrivate second paragraph`,
      harness,
      settings: { ...settings, harness },
    };
    await get(owner, "aiThread.sendPrompt", input);
    attempts.push(input);
  }
  const oldRead = (name, input) => get(anotherDevice, name, input, {});
  const newRead = (name, input) => get(anotherDevice, name, input);
  async function checkRunList(read, expected, state) {
    const { runs } = await read("agentRun.list", { state });
    assert.deepEqual(
      runs
        .filter((run) => run.threadId === mixed)
        .map((run) => [run.runId, run.harness])
        .sort(),
      expected.map((run) => [run.runId, run.harness]).sort(),
    );
    return runs;
  }
  const legacyAttempts = attempts.slice(0, 2);
  for (const [read, expected] of [
    [oldRead, legacyAttempts],
    [newRead, attempts],
  ]) {
    const runs = await checkRunList(read, expected, "active");
    for (const input of expected) {
      const pending = runs.find((r) => r.runId === input.runId);
      assert.equal(pending.title, "");
      assert.equal(pending.promptPreview, input.prompt.split("\n")[0]);
    }
    const { items } = await read("agentRun.listQueued", { threadId: mixed });
    assert.deepEqual(
      items.map((row) => [row.runId, row.settings.harness]),
      expected.map((run) => [run.runId, run.harness]),
    );
    for (const run of attempts) {
      const detail = await read("agentRun.get", { answerId: run.answerId });
      if (expected.includes(run)) {
        assert.equal(detail.run.harness, run.harness);
        assert.equal(detail.run.settings.harness, run.harness);
      } else {
        assert.deepEqual(detail, {
          run: null,
          items: [],
          nextCursor: 0,
          hasMore: false,
        });
      }
    }
    const choice = await read("aiThread.getPromptSettings", {
      aiThreadId: mixed,
    });
    assert.equal(choice.revision, 3);
    assert.deepEqual(
      choice.settings,
      read === oldRead ? null : attempts[2].settings,
    );
  }
  await fails(
    second,
    "agentRun.get",
    { answerId: attempts[2].answerId },
    "not_found",
  );
  for (const { runId, deviceKey } of attempts)
    await get(owner, "agentRun.cancelQueued", {
      runId,
      deviceKey,
      expectedRevision: 1,
      requestId: randomUUID(),
    });
  await checkRunList(oldRead, legacyAttempts, "recent");
  await checkRunList(newRead, attempts, "recent");
  const separate = await root();
  const restored = (actor, id) =>
    get(actor, "aiThread.getPromptSettings", { aiThreadId: id });
  assert.deepEqual(await restored(owner, separate), {
    revision: 0,
    settings: null,
  });
  const firstBind = {
    threadId: separate,
    runId: randomUUID(),
    answerId: randomUUID(),
    startedAt: new Date().toISOString(),
    deviceKey: key(),
    deviceName: "settings A",
    harness: "codex",
    settings: { ...settings, provider: "fixture-provider" },
    settingsRevision: 0,
  };
  const offlineBind = {
    ...firstBind,
    answerId: randomUUID(),
    runId: randomUUID(),
    deviceKey: key(),
    deviceName: "settings B",
    settings: { ...settings, model: "offline-choice" },
  };
  const newAck = await get(owner, "agentRun.bind", firstBind);
  assert.equal(newAck.settingsApplied, true);
  assert.deepEqual(await get(owner, "agentRun.bind", firstBind), newAck);
  assert.equal(
    (await get(anotherDevice, "agentRun.bind", offlineBind)).settingsApplied,
    false,
  );
  const signals = (
    await db
      .select()
      .from(events)
      .where(eq(events.type, "aiThread.promptSettingsUpdated"))
  ).filter((event) => event.payload.aiThreadId === separate);
  assert.equal(signals.length, 1);
  assert.deepEqual(signals[0].payload, { aiThreadId: separate, revision: 1 });
  assert.deepEqual(signals[0].audience, {
    type: "aiThreadOwner",
    id: separate,
  });
  assert.deepEqual(await restored(anotherDevice, separate), {
    revision: 1,
    settings: firstBind.settings,
  });
  assert.deepEqual(
    (await get(owner, "agentRun.get", { answerId: offlineBind.answerId })).run
      .settings,
    offlineBind.settings,
  );
  await fails(
    owner,
    "agentRun.bind",
    { ...firstBind, settings: offlineBind.settings },
    "conflict",
  );
  await get(owner, "agentRun.update", {
    runId: firstBind.runId,
    deviceKey: firstBind.deviceKey,
    updateSeq: 1,
    state: "completed",
    body: "Published fixture",
  });
  await get(owner, "thread.publish", {
    threadId: separate,
    scope: "thread_only",
  });
  await get(owner, "thread.publish", {
    threadId: firstBind.answerId,
    scope: "thread_only",
    includeWorkLogs: true,
  });
  await fails(
    second,
    "aiThread.getPromptSettings",
    { aiThreadId: separate },
    "not_found",
  );
  assert.equal(
    "settings" in
      (await get(second, "agentRun.get", { answerId: firstBind.answerId })).run,
    false,
  );
  // The answer post keeps "{Prefix} {alias}" as its Agent name (04 1-6).
  const authorAgent = async (id) =>
    (
      await db
        .select({ name: threads.authorAgent })
        .from(threads)
        .where(eq(threads.id, id))
    )[0].name;
  const first = { ...queued(threadId, "A"), agentName: "Codex Fixture" },
    next = {
      ...queued(threadId, "B"),
      startedAt: new Date(0).toISOString(),
      prompt: "Second arrival",
    },
    side = queued(sideId, "A");
  const enqueue = (actor, i) => get(actor, "aiThread.sendPrompt", i);
  const action = (i, expectedRevision = 1) => ({
    runId: i.runId,
    deviceKey: i.deviceKey,
    expectedRevision,
    requestId: randomUUID(),
  });
  const claim = (actor, i) => get(actor, "agentRun.claimQueued", i);
  const x = (
    await get(owner, "thread.create", {
      parentThreadId: threadId,
      body: "Nested X",
      visibility: "private",
    })
  ).id;
  await get(second, "channel.join", { channelId });

  const foreign = (
    await get(second, "thread.create", {
      parentThreadId: separate,
      body: "Other member",
    })
  ).id;
  await fails(
    owner,
    "aiThread.sendPrompt",
    { ...queued(separate, "foreign parent"), parentThreadId: foreign },
    "not_found",
  );
  const listQueue = async (actor, rootId = threadId) =>
    (await get(actor, "agentRun.listQueued", { threadId: rootId })).items;
  const item = (
    { runId, threadId, answerId, promptId, parentThreadId, prompt, settings },
    revision = 1,
  ) => ({
    runId,
    threadId,
    answerId,
    promptId,
    ...(parentThreadId && { parentThreadId }),
    prompt,
    revision,
    settings,
  });
  const deep = {
    ...queued(threadId, "deep device"),
    parentThreadId: x,
    harness: "work-system",
    settings: { ...settings, harness: "work-system" },
  };
  await enqueue(owner, deep);
  assert.deepEqual(await listQueue(anotherDevice), [item(deep)]);
  assert.equal(
    (await get(anotherDevice, "agentRun.get", { answerId: deep.answerId })).run
      .parentThreadId,
    x,
  );
  const rows = async (actor, parent) =>
    (await get(actor, "thread.listReplies", { threadId: parent })).threads.map(
      (t) => t.id,
    );
  for (const actor of [owner, anotherDevice]) {
    assert.deepEqual(await rows(actor, x), [deep.promptId, deep.answerId]);
    assert.ok(!(await rows(actor, threadId)).includes(deep.answerId));
  }
  const { runs } = await get(anotherDevice, "agentRun.list", {
    state: "active",
  });
  const listed = runs.find((r) => r.runId === deep.runId);
  assert.equal(listed.threadId, threadId);
  assert.equal(listed.harness, "work-system");
  assert.equal(
    runs.find((r) => r.runId === offlineBind.runId).harness,
    "codex",
  );
  await fails(second, "agentRun.get", { answerId: deep.answerId }, "not_found");
  await fails(
    owner,
    "aiThread.sendPrompt",
    { ...queued(threadId, "wrong side"), parentThreadId: sideId },
    "not_found",
  );
  await fails(
    owner,
    "aiThread.sendPrompt",
    { ...queued(sideId, "wrong root"), parentThreadId: x },
    "not_found",
  );
  await get(owner, "agentRun.editQueued", {
    ...action(deep),
    prompt: "Edited at X",
    settings: { ...deep.settings, model: "edited-model" },
  });
  const editedDeep = (await listQueue(anotherDevice))[0];
  assert.equal(editedDeep.settings.harness, "work-system");
  assert.equal(editedDeep.settings.model, "edited-model");
  await get(owner, "agentRun.cancelQueued", action(deep, 2));
  assert.deepEqual(await listQueue(anotherDevice), []);
  const immediate = {
    ...firstBind,
    threadId,
    parentThreadId: x,
    runId: randomUUID(),
    answerId: randomUUID(),
    deviceKey: key(),
    startedAt: new Date(0).toISOString(),
    settingsRevision: undefined,
  };
  const prompt = {
    id: randomUUID(),
    kind: "prompt",
    body: "Immediate at X",
    revision: 1,
    parentThreadId: x,
    aiThreadId: threadId,
    channelId,
  };
  await fails(
    owner,
    "thread.syncPrivate",
    { ...prompt, aiThreadId: sideId },
    "not_found",
  );
  await get(owner, "thread.syncPrivate", prompt);
  const bound = await get(owner, "agentRun.bind", immediate);
  assert.deepEqual(await get(owner, "agentRun.bind", immediate), bound);
  // A client that sends no Agent name keeps the harness name.
  assert.equal(await authorAgent(immediate.answerId), "codex");
  await fails(
    owner,
    "agentRun.bind",
    { ...immediate, parentThreadId: threadId },
    "conflict",
  );
  const delegation = {
    agentId: "deep-agent",
    deviceKey: immediate.deviceKey,
    run: {
      id: immediate.runId,
      threadId,
      parentThreadId: x,
      answerId: immediate.answerId,
      tools: [],
    },
  };
  await fails(
    owner,
    "auth.delegate",
    { ...delegation, run: { ...delegation.run, parentThreadId: threadId } },
    "forbidden",
  );
  await get(owner, "auth.delegate", delegation);
  await get(owner, "agentRun.update", {
    runId: immediate.runId,
    deviceKey: immediate.deviceKey,
    updateSeq: 1,
    body: "Deep answer",
    state: "completed",
  });
  assert.deepEqual((await rows(anotherDevice, x)).slice(-2), [
    prompt.id,
    immediate.answerId,
  ]);
  await fails(owner, "auth.delegate", delegation, "forbidden");
  const a = await enqueue(owner, first);
  assert.equal(a.outcome, "queued");
  assert.deepEqual(await enqueue(owner, first), a);
  assert.equal(await authorAgent(first.answerId), "Codex Fixture");
  await enqueue(anotherDevice, next);
  for (const actor of [owner, anotherDevice])
    assert.deepEqual(await listQueue(actor), [item(first), item(next)]);
  const publicQueue = {
    ...queued(separate, "Visible root, private queue"),
    prompt: "privatequeuevisibilitytest",
  };
  await enqueue(owner, publicQueue);
  assert.deepEqual(await listQueue(anotherDevice, separate), [
    item(publicQueue),
  ]);
  await get(second, "thread.get", { threadId: separate });
  await fails(
    second,
    "agentRun.listQueued",
    { threadId: separate },
    "not_found",
  );
  async function invisibleToPeer() {
    for (const id of [publicQueue.promptId, publicQueue.answerId]) {
      await get(owner, "thread.get", { threadId: id });
      await fails(second, "thread.get", { threadId: id }, "not_found");
    }
    await fails(
      second,
      "agentRun.get",
      { answerId: publicQueue.answerId },
      "not_found",
    );
    const search = { query: publicQueue.prompt, channel: channelId };
    const hits = await get(second, "search.threads", search);
    assert.equal(hits.count, 0);
    assert.deepEqual(hits.results, []);
    const { runs } = await get(second, "agentRun.list", { state: "active" });
    assert.equal(
      runs.some((r) => r.runId === publicQueue.runId),
      false,
    );
  }
  await invisibleToPeer();
  await get(owner, "agentRun.cancelQueued", action(publicQueue));
  await invisibleToPeer();
  const req = action(next);
  assert.equal((await claim(anotherDevice, req)).outcome, "waiting");
  await fails(
    anotherDevice,
    "agentRun.claimQueued",
    { ...req, deviceKey: key() },
    "forbidden",
  );
  await fails(second, "agentRun.claimQueued", req, "not_found");
  const edit = {
    ...action(first),
    prompt: "Edited",
    settings: { ...settings, model: "chosen" },
    agentName: "Codex Chosen",
  };
  const edited = await get(owner, "agentRun.editQueued", edit);
  assert.equal(edited.revision, 2);
  assert.equal(await authorAgent(first.answerId), "Codex Chosen");
  assert.deepEqual(await listQueue(anotherDevice), [
    item({ ...first, ...edit }, 2),
    item(next),
  ]);
  assert.deepEqual(await get(owner, "agentRun.editQueued", edit), edited);
  const snapshot = await get(anotherDevice, "agentRun.get", {
    answerId: first.answerId,
  });
  assert.equal(snapshot.run.queue.settings.model, "chosen");
  assert.equal((await claim(owner, action(first))).outcome, "conflict");
  await fails(
    owner,
    "agentRun.update",
    {
      runId: first.runId,
      deviceKey: first.deviceKey,
      updateSeq: 1,
      state: "running",
    },
    "conflict",
  );
  await fails(
    owner,
    "auth.delegate",
    {
      agentId: "queued",
      deviceKey: first.deviceKey,
      run: {
        id: first.runId,
        threadId: first.threadId,
        answerId: first.answerId,
        tools: [],
      },
    },
    "forbidden",
  );
  const claimFirst = action(first, 2);
  const [won, retried] = await Promise.all([
    claim(owner, claimFirst),
    claim(owner, claimFirst),
  ]);
  assert.equal(won.outcome, "claimed");
  assert.deepEqual(won, retried);
  assert.deepEqual(await listQueue(anotherDevice), [item(next)]);
  assert.equal((await claim(anotherDevice, req)).outcome, "waiting");
  await enqueue(owner, side);
  assert.deepEqual(await listQueue(anotherDevice, sideId), [item(side)]);
  assert.deepEqual(await listQueue(owner), [item(next)]);
  assert.equal((await claim(owner, action(side))).outcome, "claimed");
  await db
    .update(agentRuns)
    .set({ lastSeenAt: new Date(Date.now() - 121000).toISOString() })
    .where(eq(agentRuns.id, first.runId));
  assert.equal((await claim(anotherDevice, req)).outcome, "claimed");
  const finish = (i) => ({
    runId: i.runId,
    deviceKey: i.deviceKey,
    updateSeq: 1,
    state: "completed",
    body: "Finished",
  });
  assert.equal(
    (await get(owner, "agentRun.update", finish(first))).state,
    "completed",
  );
  const tail = queued(threadId, "A");
  await enqueue(owner, tail);
  const tailClaim = action(tail);
  assert.equal((await claim(owner, tailClaim)).outcome, "waiting");
  await get(anotherDevice, "agentRun.update", finish(next));
  assert.equal((await claim(owner, tailClaim)).outcome, "claimed");
  await get(owner, "agentRun.update", finish(tail));
  const race = queued(threadId, "B");
  await enqueue(anotherDevice, race);
  const replies = await Promise.all([
    get(anotherDevice, "agentRun.editQueued", {
      ...action(race),
      prompt: "Race",
      settings,
    }),
    get(anotherDevice, "agentRun.cancelQueued", action(race)),
    claim(anotherDevice, action(race)),
  ]);
  assert.equal(replies.filter((r) => r.outcome !== "conflict").length, 1);
  const cancel = queued(threadId, "A");
  await enqueue(owner, cancel);
  const cancelRequest = action(cancel);
  const canceled = await get(owner, "agentRun.cancelQueued", cancelRequest);
  assert.equal(canceled.state, "interrupted");
  assert.deepEqual(
    await get(owner, "agentRun.cancelQueued", cancelRequest),
    canceled,
  );
  const after = await get(owner, "agentRun.get", { answerId: cancel.answerId });
  assert.equal(after.run.body, "Canceled before start");
  assert.equal(after.run.usage, null);
}
