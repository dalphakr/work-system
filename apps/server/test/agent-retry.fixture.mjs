import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { eq } from "drizzle-orm";

export async function exerciseRetry({
  get,
  fails,
  owner,
  anotherDevice,
  second,
  db,
  origin,
}) {
  const key = () => randomBytes(32).toString("hex");
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Retry",
  });
  const threadId = randomUUID(),
    answerId = randomUUID();
  await get(owner, "thread.syncPrivate", {
    id: threadId,
    channelId,
    kind: "thread",
    body: "Prompt",
    revision: 1,
  });
  const old = { runId: randomUUID(), deviceKey: key() };
  const bind = {
    ...old,
    answerId,
    threadId,
    harness: "work-system",
    settings: {
      harness: "work-system",
      model: "fixture",
      effort: null,
      permissionMode: "ask",
      planMode: false,
    },
    deviceName: "Original",
    startedAt: new Date().toISOString(),
  };
  await get(owner, "agentRun.bind", bind);
  const delegate = { agentId: "retry-agent", tools: [] };
  const { token } = await get(owner, "auth.delegate", {
    agentId: delegate.agentId,
    deviceKey: old.deviceKey,
    run: { id: old.runId, answerId, threadId, tools: [] },
  });
  const input = {
    ...old,
    requestId: randomUUID(),
    newRunId: randomUUID(),
    newDeviceKey: key(),
    startedAt: new Date().toISOString(),
    delegation: delegate,
  };
  await fails(owner, "agentRun.retry", input, "conflict");
  await get(owner, "agentRun.update", {
    ...old,
    updateSeq: 1,
    state: "interrupted",
    body: "Previous attempt",
    workLog: [
      {
        seq: 1,
        itemId: "old",
        at: bind.startedAt,
        method: "item/agentMessage/delta",
        kind: "message",
        detail: { text: "old" },
      },
    ],
  });
  await fails(
    anotherDevice,
    "agentRun.retry",
    { ...input, deviceKey: key() },
    "forbidden",
  );
  await fails(second, "agentRun.retry", input, "not_found");
  const alternate = {
    ...input,
    newRunId: randomUUID(),
    newDeviceKey: key(),
    requestId: randomUUID(),
  };
  const race = await Promise.all(
    [input, alternate].map((i) => owner.call("agentRun.retry", i)),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  const win = race[0].status === 200 ? 0 : 1,
    sent = [input, alternate][win],
    ack = race[win].value;
  assert.equal(ack.runId, sent.newRunId);
  assert.equal(ack.answerId, answerId);
  assert.ok(ack.delegation.token);
  assert.deepEqual(await get(owner, "agentRun.retry", sent), ack);
  await fails(
    owner,
    "agentRun.retry",
    { ...sent, delegation: undefined },
    "conflict",
  );
  await fails(
    owner,
    "agentRun.update",
    { ...old, updateSeq: 2, body: "Late result" },
    "not_found",
  );
  await fails(
    owner,
    "agentRun.bind",
    { ...bind, ...{ runId: randomUUID() } },
    "forbidden",
  );
  const sync = {
    kind: "answer",
    id: answerId,
    parentThreadId: threadId,
    channelId,
    revision: 99,
    body: "Stale reply",
  };
  const write = (credential, name, payload) =>
    fetch(origin + "/api/commands/" + name, {
      method: "POST",
      headers: {
        authorization: "Bearer " + credential,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  assert.equal((await write(token, "thread.syncPrivate", sync)).status, 401);
  await fails(owner, "thread.syncPrivate", sync, "forbidden");
  const instead = await get(anotherDevice, "agentRun.get", { answerId });
  assert.equal(instead.run.runId, sent.newRunId);
  assert.deepEqual(instead.items, []);
  assert.equal(instead.run.state, "running");
  assert.equal(instead.run.harness, bind.harness);
  assert.deepEqual(instead.run.settings, bind.settings);
  assert.equal(
    (await get(anotherDevice, "thread.get", { threadId: answerId })).thread
      .body,
    "",
  );
  const current = { runId: sent.newRunId, deviceKey: sent.newDeviceKey };
  await get(owner, "agentRun.update", {
    ...current,
    updateSeq: 1,
    body: "New answer",
    state: "failed",
  });
  assert.equal(
    (await get(anotherDevice, "thread.get", { threadId: answerId })).thread
      .body,
    "New answer",
  );
  const attempts = await db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.answerId, answerId));
  assert.equal(attempts.length, 2);
  for (const attempt of attempts) {
    assert.equal(attempt.harness, bind.harness);
    assert.deepEqual(attempt.promptSettings, bind.settings);
  }
  assert.equal(attempts.filter((r) => !r.retired).length, 1);
  const next = {
    ...sent,
    ...current,
    newRunId: randomUUID(),
    newDeviceKey: key(),
    requestId: randomUUID(),
    startedAt: new Date().toISOString(),
    delegation: undefined,
  };
  assert.equal((await get(owner, "agentRun.retry", next)).runId, next.newRunId);
  assert.equal(
    (await write(ack.delegation.token, "thread.syncPrivate", sync)).status,
    401,
  );
}
