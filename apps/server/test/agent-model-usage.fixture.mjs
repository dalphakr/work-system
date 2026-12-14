import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

export async function exerciseAgentModelUsage({
  get,
  fails,
  owner,
  anotherDevice,
  second,
  model,
}) {
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Agent model usage",
  });
  const { id: threadId } = await get(owner, "thread.create", {
    channelId,
    body: "Metered Agent",
    visibility: "private",
  });
  const memberId = (await get(owner, "me.get")).member.id;
  const register = (actor, scope) =>
    get(actor, "aiModel.create", {
      scope,
      method: "api_key",
      provider: "compatible",
      ...(scope === "workspace"
        ? { apiKey: model.apiKey, baseUrl: model.baseUrl }
        : {}),
      models: [{ modelId: model.modelId, alias: `Meter ${scope}` }],
    });
  const personal = await register(owner, "personal");
  const foreign = await register(second, "personal");
  const shared = await register(owner, "workspace");
  const usage = (actor, row) =>
    get(actor, "aiModel.listUsage", { aiModelId: row.id });
  const start = async (actor = owner, rootId = threadId) => {
    const deviceKey = randomBytes(32).toString("hex"),
      runId = randomUUID();
    await get(actor, "agentRun.bind", {
      runId,
      deviceKey,
      threadId: rootId,
      answerId: randomUUID(),
      startedAt: new Date().toISOString(),
      harness: "codex",
      deviceName: "Metering fixture",
    });
    return { runId, deviceKey, updateSeq: 1, state: "completed" };
  };
  const first = await start();
  const end = {
    ...first,
    modelUsage: { aiModelId: personal.id, modelId: model.modelId },
  };
  await fails(
    owner,
    "agentRun.update",
    { ...end, state: "running" },
    "invalid_input",
  );
  await fails(second, "agentRun.update", end, "not_found");
  await fails(
    anotherDevice,
    "agentRun.update",
    { ...end, deviceKey: randomBytes(32).toString("hex") },
    "forbidden",
  );
  await fails(
    owner,
    "agentRun.update",
    { ...end, modelUsage: { ...end.modelUsage, aiModelId: foreign.id } },
    "not_found",
  );
  await fails(
    owner,
    "agentRun.update",
    { ...end, modelUsage: { ...end.modelUsage, modelId: "other" } },
    "invalid_input",
  );
  const finish = (input) => get(owner, "agentRun.update", input);
  const [firstAck, replayAck] = await Promise.all([finish(end), finish(end)]);
  assert.deepEqual(firstAck, replayAck);
  await finish({ ...end, modelUsage: { ...end.modelUsage, inputTokens: 999 } });
  await finish({
    ...(await start()),
    state: "failed",
    modelUsage: { ...end.modelUsage, inputTokens: 0, outputTokens: 3 },
  });
  await finish({
    ...(await start()),
    state: "interrupted",
    modelUsage: { ...end.modelUsage, inputTokens: null, outputTokens: 0 },
  });
  await finish({
    ...(await start()),
    usage: { inputTokens: 83, outputTokens: 54 },
  });
  const own = await usage(anotherDevice, personal);
  assert.deepEqual(own.groups, [
    {
      key: "agent_run",
      calls: 3,
      inputTokens: 0,
      outputTokens: 3,
      inputMeasuredCalls: 1,
      outputMeasuredCalls: 2,
    },
  ]);
  assert.deepEqual(
    own.records.map((r) => [r.inputTokens, r.outputTokens]),
    [
      [null, 0],
      [0, 3],
      [null, null],
    ],
  );
  assert.ok(
    own.records.every(
      (r) =>
        r.modelId === model.modelId &&
        r.memberId === memberId &&
        r.targetId === threadId,
    ),
  );
  await fails(
    second,
    "aiModel.listUsage",
    { aiModelId: personal.id },
    "not_found",
  );
  await finish({
    ...(await start()),
    modelUsage: { ...end.modelUsage, aiModelId: shared.id },
  });
  const sharedOwner = await usage(owner, shared),
    sharedReader = await usage(second, shared);
  assert.deepEqual(sharedOwner.groups, sharedReader.groups);
  assert.equal(sharedOwner.records[0].targetId, threadId);
  assert.equal(sharedReader.records[0].targetId, null);
  assert.ok(!JSON.stringify(sharedReader).includes(threadId));
  await get(second, "channel.join", { channelId });
  const otherRoot = await get(second, "thread.create", {
    channelId,
    body: "Another member's usage",
    visibility: "private",
  });
  const otherEnd = await start(second, otherRoot.id);
  await fails(
    second,
    "agentRun.update",
    { ...otherEnd, modelUsage: { ...end.modelUsage, aiModelId: shared.id } },
    "not_found",
  );
  await get(second, "agentRun.update", otherEnd);
  await get(owner, "thread.publish", { threadId, scope: "thread_only" });
  assert.equal((await usage(second, shared)).records[0].targetId, threadId);
  await get(owner, "thread.delete", { threadId });
  assert.equal((await usage(second, shared)).records[0].targetId, null);
  for (const [account, row] of [
    [owner, personal],
    [second, foreign],
    [owner, shared],
  ])
    await get(account, "aiModel.remove", { aiModelId: row.id });
}
