import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

export async function exerciseSideHistory({
  get,
  fails,
  owner,
  anotherDevice,
  second,
}) {
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Fork history",
  });
  const sync = (data) =>
    get(owner, "thread.syncPrivate", { channelId, revision: 1, ...data });
  const root = randomUUID(),
    prompt = randomUUID(),
    doomed = randomUUID(),
    answerId = randomUUID();
  await sync({ id: root, kind: "thread", body: "" });
  await sync({
    id: prompt,
    parentThreadId: root,
    kind: "prompt",
    body: "Original parent prompt",
  });
  await sync({
    id: doomed,
    parentThreadId: root,
    kind: "prompt",
    body: "Later deleted",
  });
  const binding = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
  };
  const at = new Date().toISOString();
  await get(owner, "agentRun.bind", {
    ...binding,
    threadId: root,
    answerId,
    harness: "codex",
    startedAt: at,
    deviceName: "Origin",
  });
  const item = (seq, kind, completed, detail) => ({
    seq,
    revision: 1,
    kind,
    method: completed ? "item/completed" : "item/started",
    at,
    itemId: "native-" + seq,
    detail,
  });
  const workLog = [
    item(1, "message", true, { text: "Finished message" }),
    item(2, "message", false, { text: "Draft" }),
    item(3, "tool_call", true, {
      name: "Read",
      status: "completed",
      resultSummary: "Device-only tool result",
    }),
    item(4, "tool_call", false, { name: "Pending", status: "running" }),
    {
      ...item(5, "subagent", true, {
        agentThreadId: "child",
        result: "Child result",
      }),
      itemId: "subagent:child",
    },
    {
      ...item(6, "message", true, { text: "Child-only message" }),
      parentItemId: "subagent:child",
    },
  ];
  const update = (updateSeq, fields) =>
    get(owner, "agentRun.update", { ...binding, updateSeq, ...fields });
  await update(1, { body: "Streaming", workLog });
  const post = (postId, text) => ({ kind: "post", postId, text });
  const side = {
    parentAiThreadId: root,
    baseRunId: binding.runId,
    history: [
      post(prompt, "Original parent prompt"),
      post(doomed, "Later deleted"),
      ...workLog.map((e) => ({
        kind: "item",
        runId: binding.runId,
        seq: e.seq,
        revision: 1,
      })),
      post(answerId, "Streaming"),
    ],
  };
  const child = {
    id: randomUUID(),
    kind: "thread",
    parentThreadId: answerId,
    body: "Separate prompt",
    side,
  };
  // The side outbox can arrive after a post edit, including a later revision of a finished item.
  await sync({
    id: prompt,
    parentThreadId: root,
    kind: "prompt",
    revision: 2,
    body: "Edited before delivery",
  });
  await update(2, {
    workLog: [
      { ...workLog[0], revision: 2, detail: { text: "Revised message" } },
    ],
  });
  assert.deepEqual(await sync(child), await sync(child));
  const history = (c, id) =>
    get(c, "aiThread.getSideHistory", { aiThreadId: id });
  const texts = async (c, id) =>
    (await history(c, id)).side.history.map((p) => p.text);
  assert.deepEqual(await texts(anotherDevice, child.id), [
    "Original parent prompt",
    "Later deleted",
    "Finished message",
  ]);
  assert.equal((await history(owner, root)).side, null);
  await fails(
    second,
    "aiThread.getSideHistory",
    { aiThreadId: child.id },
    "not_found",
  );
  const later = {
    ...workLog[1],
    revision: 2,
    method: "item/completed",
    detail: { text: "Finished later" },
  };
  await update(3, {
    state: "completed",
    body: "Parent final",
    workLog: [later],
  });
  await get(owner, "thread.delete", { threadId: doomed });
  assert.deepEqual(await texts(owner, child.id), [
    "Original parent prompt",
    "Finished message",
  ]);
  const withSide = (props) => ({ channelId, revision: 1, ...child, ...props });
  await fails(
    owner,
    "thread.syncPrivate",
    withSide({ side: { ...side, history: [] } }),
    "conflict",
  );
  const nested = {
    id: randomUUID(),
    kind: "thread",
    parentThreadId: child.id,
    body: "Nested",
    side: {
      parentAiThreadId: child.id,
      baseRunId: null,
      history: [post(child.id, child.body)],
    },
  };
  await sync(nested);
  assert.deepEqual(await texts(anotherDevice, nested.id), [
    "Original parent prompt",
    "Finished message",
    child.body,
  ]);
  const invalidId = randomUUID();
  await fails(
    owner,
    "thread.syncPrivate",
    withSide({ id: invalidId, parentThreadId: child.id }),
    "invalid_input",
  );
  await fails(
    owner,
    "aiThread.getSideHistory",
    { aiThreadId: invalidId },
    "not_found",
  );
  await fails(
    owner,
    "thread.syncPrivate",
    withSide({
      id: randomUUID(),
      side: { ...side, history: [post(nested.id, nested.body)] },
    }),
    "not_found",
  );
  await fails(
    owner,
    "thread.syncPrivate",
    withSide({
      id: randomUUID(),
      side: { ...side, history: [post(prompt, "Forged earlier text")] },
    }),
    "conflict",
  );
  await fails(
    owner,
    "thread.publish",
    { threadId: root, scope: "with_replies" },
    "conflict",
  );
  await get(owner, "thread.update", { threadId: root, body: "Parent topic" });
  await get(owner, "thread.publish", { threadId: root, scope: "with_replies" });
  assert.deepEqual(await texts(anotherDevice, nested.id), [
    "Original parent prompt",
    "Finished message",
    child.body,
  ]);
  await fails(
    second,
    "aiThread.getSideHistory",
    { aiThreadId: nested.id },
    "not_found",
  );
  assert.equal((await sync(child)).revision, 1);
  const before = {
    ...child,
    id: randomUUID(),
    side: {
      ...side,
      beforePromptId: prompt,
      history: [post(prompt, "Original parent prompt")],
    },
  };
  await sync(before);
  assert.deepEqual(await texts(owner, before.id), []);
  const laterRoot = randomUUID();
  await sync({ id: laterRoot, kind: "thread", body: "General private" });
  assert.equal((await history(owner, laterRoot)).side, null);
}
