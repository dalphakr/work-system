import assert from "node:assert/strict";
import { subagentItemId } from "@work-system/protocol/agent-runs";

// Continue the main run's journal at update 4, after its nine existing items.
export async function exerciseSubagentJournal({
  binding,
  at,
  send,
  read,
  owner,
  fails,
}) {
  const child = (seq, id) => ({
    seq,
    at,
    method: "item/started",
    kind: "subagent",
    itemId: subagentItemId(id),
    nativeThreadId: "sender",
    nativeTurnId: "turn",
    detail: {
      agentThreadId: id,
      name: id,
      status: "running",
      prompt: "inspect " + id,
    },
  });
  const one = child(10, "alpha"),
    two = child(11, "beta");
  const command = (seq, parent) => ({
    seq,
    at,
    kind: "command",
    method: "item/completed",
    itemId: "native-command",
    parentItemId: parent.itemId,
    nativeThreadId: parent.detail.agentThreadId,
    detail: { command: "inspect", status: "completed" },
  });
  const alphaLog = command(12, one),
    betaLog = command(13, two);
  const old = {
    seq: 14,
    at,
    itemId: "legacy-control",
    method: "item/completed",
    kind: "unknown",
    detail: {
      item: {
        type: "collabAgentToolCall",
        id: "legacy-control",
        receiverThreadIds: ["alpha", "beta"],
      },
    },
  };
  const start = { workLog: [one, two, alphaLog, betaLog, old] };
  const mismatch = (updateSeq, workLog) =>
    fails(
      owner,
      "agentRun.update",
      { ...binding, updateSeq, workLog },
      "conflict",
    );
  await mismatch(4, [one, { ...one, seq: two.seq }]);
  const first = await send(4, start);
  assert.deepEqual(await send(4, start), first);
  assert.equal(
    (await read()).items.find((r) => r.entry.seq === one.seq).entry.detail
      .status,
    "running",
  );
  const alphaUpdate = {
    ...one,
    revision: 2,
    method: "item/completed",
    detail: { ...one.detail, status: "completed", result: "a".repeat(8002) },
  };
  const betaUpdate = {
    ...two,
    revision: 2,
    method: "item/started",
    detail: { ...two.detail, status: "running", progress: ["working"] },
  };
  await mismatch(5, [alphaUpdate, { ...one, seq: 15 }]);
  await mismatch(5, [{ ...alphaLog, revision: 2, parentItemId: two.itemId }]);
  await mismatch(5, [
    { ...one, itemId: two.itemId, detail: two.detail, revision: 2 },
  ]);
  await mismatch(5, [{ ...one, seq: old.seq, revision: 2 }]);
  const page = await read({ after: first.cursor });
  assert.deepEqual(page.items, []);
  const updates = { workLog: [betaUpdate, alphaUpdate] };
  const updated = await send(5, updates);
  assert.deepEqual(await send(5, updates), updated);
  const delta = (await read({ after: first.cursor })).items.map((i) => i.entry);
  assert.deepEqual(
    delta.map((r) => [r.seq, r.revision]),
    [
      [11, 2],
      [10, 2],
    ],
  );
  assert.equal(delta[1].detail.result.length, 8000);
  assert.deepEqual(delta[1].truncation, [
    { field: "result", unit: "characters", original: 8002, omitted: 2 },
  ]);
  await send(6, { workLog: [one, alphaUpdate, two, betaUpdate] });
  assert.deepEqual((await read({ after: updated.cursor })).items, []);
  const all = (await read()).items.map((i) => i.entry);
  assert.deepEqual(
    all
      .filter((i) => i.kind === "subagent")
      .map((i) => i.seq)
      .sort((a, b) => a - b),
    [10, 11],
  );
  for (const nested of [alphaLog, betaLog])
    assert.equal(
      all.find((i) => i.seq === nested.seq).parentItemId,
      nested.parentItemId,
    );
  assert.deepEqual(all.find((i) => i.seq === old.seq).detail, old.detail);
}

export async function exerciseLateChildren({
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
}) {
  const cmd = "agentRun.syncChildLog";
  const before = await read();
  const child = before.items.find((i) => i.entry.seq === 11).entry;
  const completed = {
    ...child,
    revision: 3,
    status: "completed",
    finishedAt: at,
    method: "item/subAgentActivity",
    detail: {
      ...child.detail,
      status: "completed",
      result: "Finished after the parent",
    },
  };
  const message = {
    seq: 15,
    at,
    kind: "message",
    method: "item/completed",
    itemId: "late-native-message",
    parentItemId: child.itemId,
    nativeThreadId: child.detail.agentThreadId,
    nativeTurnId: "child-turn",
    detail: { text: "Late child text" },
  };
  const input = { ...binding, workLog: [completed, message] };
  for (const row of [
    { ...completed, seq: 15 },
    {
      ...completed,
      seq: 15,
      itemId: "subagent:new",
      detail: { agentThreadId: "new" },
    },
    { ...message, parentItemId: null },
    { ...message, nativeThreadId: "alpha" },
    {
      ...message,
      parentItemId: "subagent:other-run",
      nativeThreadId: "other-run",
    },
    {
      ...makeRequest(15, "permissions"),
      parentItemId: child.itemId,
      nativeThreadId: "beta",
    },
  ])
    await fails(owner, cmd, { ...binding, workLog: [row] }, "conflict");
  await fails(
    owner,
    cmd,
    { ...input, state: "running", body: "Replacement" },
    "invalid_input",
  );
  await fails(anotherDevice, cmd, { ...input, ...otherKey }, "forbidden");
  await fails(second, cmd, input, "not_found");
  const [ack, replay] = await Promise.all([
    get(owner, cmd, input),
    get(owner, cmd, input),
  ]);
  assert.deepEqual(ack, replay);
  assert.equal(ack.lastSeq, 15);
  assert.equal(ack.updateSeq, before.run.updateSeq);
  const after = await read();
  assert.deepEqual(after.run, {
    ...before.run,
    lastSeq: ack.lastSeq,
    cursor: ack.cursor,
  });
  const changed = (await read({ after: before.nextCursor })).items.map(
    (i) => i.entry,
  );
  assert.deepEqual(
    changed.map((i) => [i.seq, i.revision, i.detail.result ?? i.detail.text]),
    [
      [11, 3, "Finished after the parent"],
      [15, 1, "Late child text"],
    ],
  );
  assert.equal(changed[1].parentItemId, completed.itemId);
  await fails(
    owner,
    cmd,
    {
      ...binding,
      workLog: [
        { ...message, detail: { text: "same revision, different text" } },
      ],
    },
    "conflict",
  );
  assert.deepEqual(
    await get(owner, cmd, { ...binding, workLog: [child] }),
    ack,
  );
  assert.deepEqual((await read({ after: ack.cursor })).items, []);
  return ack;
}
