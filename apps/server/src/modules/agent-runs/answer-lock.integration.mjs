import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import { eq, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { checkRunAnswer } from "../plugins/widget-results.ts";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// aiThread.sendPrompt and agentRun.bind lock the AI root's queue, then the
// root row, then the answer. thread.syncPrivate's run check used to lock only
// the answer when the answer had no run yet, and syncPrivate then waited for
// the root row that sendPrompt held while sendPrompt waited for the answer
// (40P01). Holding the run's lock keeps sendPrompt between the root row and
// the answer long enough for the synchronisation to start.
test("queuing a prompt and synchronising its first answer don't deadlock", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-answer-lock-"));
  const connection = await openDatabase(directory);
  t.after(async () => {
    await connection.close();
    await rm(directory, { recursive: true, force: true });
  });
  const db = connection.db;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Answer locks" })
    .returning();
  const memberId = randomUUID();
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "owner@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId: workspace.id, role: "owner" });
  const actor = { memberId, workspaceId: workspace.id, role: "owner" };
  const registry = makeRegistry();
  const call = (name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  const { id: channelId } = await call("channel.create", { name: "General" });
  const threadId = randomUUID();
  await call("thread.syncPrivate", {
    id: threadId,
    channelId,
    body: "Plan the launch",
    kind: "thread",
    revision: 1,
  });
  const runId = randomUUID();
  const answerId = randomUUID();
  let ready;
  const held = new Promise((done) => {
    ready = done;
  });
  const holding = db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${runId}, 419))`,
    );
    ready();
    await delay(800);
  });
  await held;
  const queuing = call("aiThread.sendPrompt", {
    threadId,
    runId,
    requestId: randomUUID(),
    promptId: randomUUID(),
    answerId,
    deviceKey: randomBytes(32).toString("hex"),
    deviceName: "Original device",
    harness: "codex",
    startedAt: new Date().toISOString(),
    prompt: "Draft the announcement",
    queueRevision: 1,
    settings: {
      harness: "codex",
      model: "fixture",
      effort: "low",
      permissionMode: "ask",
      planMode: false,
    },
  });
  await delay(300);
  // As commands.ts dispatches it: the run check comes first.
  const answer = {
    id: answerId,
    channelId,
    parentThreadId: threadId,
    body: "",
    kind: "answer",
    revision: 1,
  };
  const syncing = db.transaction(async (tx) => {
    const ctx = context(tx, actor);
    await checkRunAnswer(ctx, answer);
    return registry.commands.get("thread.syncPrivate").run(answer, ctx);
  });
  const results = await Promise.allSettled([queuing, syncing, holding]);
  for (const result of results)
    assert.equal(
      result.status,
      "fulfilled",
      String(result.reason?.cause?.code ?? result.reason?.code) +
        " " +
        result.reason?.message,
    );
  const [saved] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, answerId));
  assert.equal(saved.agentPostKind, "answer");
  assert.equal(saved.parentThreadId, threadId);
});

// A run can also answer an ordinary thread, where agentRun.bind locks that
// thread's queue, then its row, then the answer. Without a run the answer
// sync must find the same queue from its parent; the ordinary thread has no
// AI root, so the sync used to lock only the answer and then wait for the
// thread row bind held while bind waited for the answer (40P01).
test("binding a run on an ordinary thread and synchronising its first answer don't deadlock", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-answer-lock-"));
  const connection = await openDatabase(directory);
  t.after(async () => {
    await connection.close();
    await rm(directory, { recursive: true, force: true });
  });
  const db = connection.db;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Answer locks" })
    .returning();
  const memberId = randomUUID();
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "owner@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId: workspace.id, role: "owner" });
  const actor = { memberId, workspaceId: workspace.id, role: "owner" };
  const registry = makeRegistry();
  const call = (name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  const { id: channelId } = await call("channel.create", { name: "General" });
  const { id: threadId } = await call("thread.create", {
    channelId,
    body: "Can an Agent check the launch notes?",
  });
  const answerId = randomUUID();
  const answer = {
    id: answerId,
    channelId,
    parentThreadId: threadId,
    body: "",
    kind: "answer",
    revision: 1,
  };
  let checked;
  const answerChecked = new Promise((done) => {
    checked = done;
  });
  let resume;
  const binding = new Promise((done) => {
    resume = done;
  });
  // As commands.ts dispatches it: the run check comes first, and the bind
  // starts while the check's locks are held.
  const syncing = db.transaction(async (tx) => {
    const ctx = context(tx, actor);
    await checkRunAnswer(ctx, answer);
    checked();
    await binding;
    return registry.commands.get("thread.syncPrivate").run(answer, ctx);
  });
  await answerChecked;
  const bound = call("agentRun.bind", {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
    deviceName: "Original device",
    answerId,
    threadId,
    harness: "codex",
    startedAt: new Date().toISOString(),
  });
  await delay(300);
  resume();
  const [synced, bind] = await Promise.allSettled([syncing, bound]);
  const failure = (result) =>
    String(result.reason?.cause?.code ?? result.reason?.code) +
    " " +
    result.reason?.message;
  assert.equal(synced.status, "fulfilled", failure(synced));
  // The answer now exists, so the late bind is refused as a conflict instead
  // of aborting either transaction.
  assert.equal(bind.status, "rejected");
  assert.equal(bind.reason.code, "conflict", failure(bind));
  const [saved] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, answerId));
  assert.equal(saved.agentPostKind, "answer");
  assert.equal(saved.parentThreadId, threadId);
});
