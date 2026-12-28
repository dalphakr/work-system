import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { contextBindings } from "@work-system/db/schema/agent-context-access";
import { agentRunItems, agentRuns } from "@work-system/db/schema/agent-runs";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { sideBranches } from "@work-system/db/schema/side-history";
import { eq } from "drizzle-orm";
import { context } from "../src/context.ts";
import { rememberContextAccess } from "../src/modules/agent-runs/context-access.ts";
import { registerSideHistory } from "../src/modules/agent-runs/side-history.ts";
import { registerPrivateSync } from "../src/modules/conversations/private-sync.ts";
import { postThread } from "../src/modules/conversations/threads.ts";
import { Registry } from "../src/registry.ts";

test("remote restore returns only the authorized side path and its frozen originals", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-side-"));
  const connection = await openDatabase(dir);
  t.after(async () => {
    await connection.close();
    await rm(dir, { recursive: true, force: true });
  });
  const db = connection.db;
  const registry = new Registry();
  registerSideHistory(registry);
  registerPrivateSync(registry);
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Fixture" })
    .returning();
  const owner = {
    workspaceId: workspace.id,
    memberId: randomUUID(),
    role: "owner",
  };
  const other = { ...owner, memberId: randomUUID(), role: "member" };
  for (const { memberId: id, role } of [owner, other]) {
    await db
      .insert(user)
      .values({ id, name: role, email: `${id}@example.test` });
    await db.insert(members).values({ id, workspaceId: workspace.id, role });
  }
  const channelId = randomUUID();
  await db.insert(channels).values({
    id: channelId,
    name: "Design",
    type: "workspace",
    creatorId: owner.memberId,
    workspaceId: workspace.id,
  });
  await db
    .insert(channelMembers)
    .values([owner, other].map((a) => ({ channelId, userId: a.memberId })));
  const call = (actor, name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  const sync = (id, parentThreadId, kind, body, side, revision = 1) =>
    call(owner, "thread.syncPrivate", {
      channelId,
      revision,
      id,
      parentThreadId,
      kind,
      body,
      side,
    });
  const read = async (id, who = owner) =>
    (await call(who, "aiThread.getSideHistory", { aiThreadId: id })).side;
  const outside = await db.transaction((tx) =>
    postThread(context(tx, owner), { channelId, body: "External" }),
  );
  const [main, prompt, child, next, edit, nested, revised] = Array.from(
    { length: 7 },
    () => randomUUID(),
  );
  const post = (postId, text) => ({ kind: "post", postId, text });
  const branch = (parentAiThreadId, history, beforePromptId) => ({
    parentAiThreadId,
    history,
    beforePromptId,
    baseRunId: null,
  });
  await sync(main, outside.id, "thread", "Main");
  await sync(prompt, main, "prompt", "Original purpose");
  await sync(
    child,
    prompt,
    "thread",
    "Child request",
    branch(main, [post(prompt, "Original purpose")]),
  );
  await sync(prompt, main, "prompt", "Later parent edit", undefined, 2);
  await sync(next, child, "prompt", "Do not replay");
  const history = [post(child, "Child request"), post(next, "Do not replay")];
  await sync(edit, child, "thread", "New first", branch(child, history, child));
  assert.deepEqual(
    (await read(edit)).history.map((p) => p.text),
    ["Original purpose"],
  );
  await sync(
    nested,
    next,
    "thread",
    "Replacement",
    branch(child, history, next),
  );
  const result = await read(nested);
  assert.deepEqual(
    result.history.map((p) => [p.sourceThreadId, p.text]),
    [
      [main, "Original purpose"],
      [child, "Child request"],
    ],
  );
  assert.deepEqual(result.external, {
    channelId,
    threadId: outside.id,
    excludeThreadIds: [main, child, nested],
  });
  await assert.rejects(read(nested, other), { code: "not_found" });
  await assert.rejects(read(nested, { ...owner, runId: randomUUID() }), {
    code: "not_found",
  });
  await sync(
    revised,
    nested,
    "thread",
    "Nested again",
    branch(nested, [post(nested, "Replacement")]),
  );
  const answerId = randomUUID(),
    runId = randomUUID(),
    cut = randomUUID();
  await sync(answerId, main, "answer", "Draft");
  const at = new Date().toISOString();
  const run = {
    id: runId,
    threadId: main,
    workspaceId: workspace.id,
    ownerId: owner.memberId,
    answerId,
    deviceHash: "fixture",
    deviceName: "fixture",
    harness: "codex",
    state: "running",
    startedAt: at,
  };
  await db.insert(agentRuns).values(run);
  const accessId = await db.transaction((tx) =>
    rememberContextAccess(
      context(tx, owner),
      { channelId, threadId: outside.id },
      [outside.id],
    ),
  );
  await db.insert(contextBindings).values({ accessId, answerId, runId });
  const refs = [];
  for (const seq of [1, 2, 3]) {
    const completed = seq !== 2;
    const tool = seq === 3;
    await db.insert(agentRunItems).values({
      runId,
      seq,
      cursor: seq,
      entry: {
        at,
        seq,
        revision: 1,
        kind: tool ? "tool_call" : "message",
        itemId: `test${seq}`,
        method: completed ? "item/completed" : "item/started",
        detail: tool
          ? {
              name: "Inspect",
              status: "completed",
              resultSummary: "Do not transfer",
            }
          : { text: completed ? "Finished original" : "Still drafting" },
      },
    });
    refs.push({ kind: "item", seq, revision: 1, runId });
  }
  const bound = {
    ...branch(main, [...refs, post(answerId, "Draft")]),
    baseRunId: runId,
  };
  await sync(cut, answerId, "thread", "Side during execution", bound);
  assert.deepEqual(
    (await read(cut)).history.map((v) => v.text),
    ["Finished original"],
  );
  await db
    .update(agentRuns)
    .set({ state: "completed", finishedAt: at })
    .where(eq(agentRuns.id, runId));
  await db
    .update(threads)
    .set({ body: "Final answer" })
    .where(eq(threads.id, answerId));
  assert.deepEqual(
    (await read(cut)).history.map((v) => v.text),
    ["Finished original"],
  );
  const finishedSide = randomUUID();
  await sync(finishedSide, answerId, "thread", "After", {
    ...bound,
    history: [...refs, post(answerId, "Final answer")],
  });
  const finished = await read(finishedSide);
  assert.deepEqual(
    finished.history.map((v) => v.text),
    ["Finished original", "Final answer"],
  );
  assert.equal(finished.baseRunId, runId);
  await db
    .update(threads)
    .set({ body: "Replaced source" })
    .where(eq(threads.id, outside.id));
  for (const id of [cut, finishedSide]) {
    const denied = await read(id);
    assert.deepEqual(denied.history, []);
    assert.equal(denied.baseRunId, null);
  }
  await db
    .update(agentRuns)
    .set({ retired: true })
    .where(eq(agentRuns.id, runId));
  await db
    .insert(agentRuns)
    .values({ ...run, id: randomUUID(), state: "completed", retryOf: runId });
  assert.deepEqual((await read(finishedSide)).history, []);

  const hidden = async (id) => {
    await db
      .update(threads)
      .set({ deletedAt: new Date().toISOString() })
      .where(eq(threads.id, id));
    await assert.rejects(read(revised), { code: "not_found" });
    await db.update(threads).set({ deletedAt: null }).where(eq(threads.id, id));
  };
  await hidden(child);
  await hidden(outside.id);
  await db
    .update(sideBranches)
    .set({ parentAiThreadId: revised })
    .where(eq(sideBranches.childId, child));
  await assert.rejects(read(revised), { code: "not_found" });
});
