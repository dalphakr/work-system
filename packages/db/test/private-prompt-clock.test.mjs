import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { eq, sql } from "drizzle-orm";
import { openDatabase } from "../src/connection.ts";
import { repairPrivatePromptClock } from "../src/migrations/private-prompt-clock.ts";
import { events, members, user, workspaces } from "../src/schema/account.ts";
import { agentRuns, queuedPrompts } from "../src/schema/agent-runs.ts";
import { channels, threads } from "../src/schema/conversations.ts";

const epoch = Date.parse("2026-11-27T20:48:29.367Z");
const received = new Date(epoch + 30000).toISOString();
function deviceId(ms, sequence) {
  const clock = ms.toString(16).padStart(12, "0");
  return (
    clock.slice(0, 8) +
    "-" +
    clock.slice(8) +
    "-7" +
    sequence.toString(16).padStart(3, "0") +
    randomUUID().slice(18)
  );
}

test("upgrade repairs proven private prompt clocks and preserves publication order and cursors", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "legacy private prompts "));
  const host = await openDatabase(dir);
  t.after(async () => {
    try {
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const db = host.db;
  const [ws] = await db
    .insert(workspaces)
    .values({ name: "Fixture", sequence: 91 })
    .returning();
  for (const id of ["owner", "member"]) {
    await db.insert(user).values({ id, name: id, email: id + "@example.test" });
    await db.insert(members).values({ id, workspaceId: ws.id, role: id });
  }
  await db.insert(channels).values({
    id: "channel",
    name: "Old turns",
    type: "workspace",
    workspaceId: ws.id,
    creatorId: "owner",
  });
  const common = {
    channelId: "channel",
    authorId: "owner",
    isPrivate: true,
    syncRevision: 1,
    createdAt: received,
  };
  for (const id of ["root", "other"]) {
    await db.insert(threads).values({
      ...common,
      id,
      rootId: id,
      path: [],
      agentPostKind: "thread",
      body: "AI thread",
    });
  }
  async function turn(
    ms,
    {
      queued = true,
      owner = "owner",
      parent = "root",
      extra = {},
      seq = 10,
    } = {},
  ) {
    const id = deviceId(ms, seq);
    const promptId = deviceId(ms, seq + 1);
    const answerId = deviceId(ms, seq + 2);
    const originalAt = new Date(ms).toISOString();
    const child = {
      ...common,
      rootId: "root",
      path: ["root"],
      parentThreadId: "root",
    };
    const prompt = {
      ...child,
      rootId: parent,
      path: [parent],
      parentThreadId: parent,
      authorId: owner,
      agentPostKind: "prompt",
      id: promptId,
      body: "Same text in every turn",
      ...extra,
    };
    await db.insert(threads).values([
      prompt,
      {
        ...child,
        id: answerId,
        agentPostKind: "answer",
        authorAgent: "codex",
        body: "answer",
        createdAt: originalAt,
      },
    ]);
    await db.insert(agentRuns).values({
      id,
      workspaceId: ws.id,
      ownerId: "owner",
      threadId: "root",
      answerId,
      deviceHash: "legacy",
      deviceName: "Device",
      harness: "codex",
      cursor: 23,
      startedAt: queued ? received : originalAt,
    });
    if (queued)
      await db
        .insert(queuedPrompts)
        .values({ runId: id, threadId: "root", promptId, settings: {} });
    return { id, prompt, answerId, originalAt };
  }
  const first = await turn(epoch);
  const second = await turn(epoch + 15);
  const queue = await turn(epoch + 30, { queued: true });
  const published = await turn(epoch + 40, {
    extra: { isPrivate: false, publishedAt: received },
  });
  await turn(epoch + 50, { owner: "member" });
  await turn(epoch + 60, { parent: "other" });
  await turn(epoch + 70, { queued: false }); // No durable run-to-prompt link.
  const missingPrompt = await turn(epoch + 80, { queued: false });
  await db.delete(threads).where(eq(threads.id, missingPrompt.prompt.id));
  // The original prompt is absent. The other device's only candidate even
  // has the same counter, author, parent, body and UUIDv7 millisecond.
  await db
    .insert(threads)
    .values({ ...missingPrompt.prompt, id: deviceId(epoch + 80, 11) });
  await turn(epoch + 100, { extra: { deletedAt: received } });
  await turn(epoch + 105, {
    extra: { createdAt: new Date(epoch).toISOString() },
  });
  const eventOnly = await turn(epoch + 110);
  for (const [idx, turn] of [published, eventOnly].entries()) {
    await db.insert(events).values({
      workspaceId: ws.id,
      sequence: 90 + idx,
      type: "thread.published",
      payload: { threadId: turn.prompt.id, channelId: "channel" },
      audience: { type: "channel", id: "channel" },
    });
  }
  const snapshot = async () => ({
    posts: await db.select().from(threads).orderBy(threads.id),
    runs: await db.select().from(agentRuns).orderBy(agentRuns.id),
    events: await db.select().from(events).orderBy(events.sequence),
    queue: await db.select().from(queuedPrompts),
    workspace: await db.select().from(workspaces),
  });
  const expected = await snapshot();
  for (const turn of [first, second, queue]) {
    const answer = expected.posts.find((row) => row.id === turn.answerId);
    expected.posts.find((row) => row.id === turn.prompt.id).createdAt =
      answer.createdAt;
  }
  for (let run = 0; run < 2; run++) {
    await db.transaction(repairPrivatePromptClock);
    assert.deepEqual(await snapshot(), expected);
  }
  assert.equal((await db.transaction(repairPrivatePromptClock)).count, 0);
  const rows = await db
    .select({ id: threads.id })
    .from(threads)
    .where(
      sql`id in (${first.prompt.id},${first.answerId},${second.prompt.id},${second.answerId})`,
    )
    .orderBy(threads.createdAt, threads.id);
  assert.deepEqual(
    rows.map((r) => r.id),
    [first.prompt.id, first.answerId, second.prompt.id, second.answerId],
  );

  // Hold each writer's row lock until the other PostgreSQL backend actually blocks.
  async function race(id, repairFirst) {
    const publish = (tx) =>
      tx
        .update(threads)
        .set({ isPrivate: false, publishedAt: received })
        .where(eq(threads.id, id));
    const waiting = Promise.withResolvers();
    let contender;
    try {
      await db.transaction(async (tx) => {
        if (repairFirst) await repairPrivatePromptClock(tx);
        else await publish(tx);
        contender = db.transaction(async (other) => {
          const [row] = await other.execute(
            sql`select pg_backend_pid() as pid`,
          );
          waiting.resolve(row.pid);
          if (repairFirst) await publish(other);
          else await repairPrivatePromptClock(other);
        });
        const pid = await waiting.promise;
        const deadline = Date.now() + 5000;
        while (true) {
          const [row] = await tx.execute(
            sql`select pg_backend_pid()=any(pg_blocking_pids(${pid})) as blocked`,
          );
          if (row.blocked) break;
          assert.ok(
            Date.now() < deadline,
            "second writer must be waiting on the first writer",
          );
          await delay(10);
        }
      });
    } finally {
      await contender;
    }
    const [result] = await db.select().from(threads).where(eq(threads.id, id));
    assert.equal(result.isPrivate, false);
    assert.equal(Date.parse(result.publishedAt), Date.parse(received));
    return Date.parse(result.createdAt);
  }
  const publishing = await turn(epoch + 120);
  assert.equal(await race(publishing.prompt.id, false), Date.parse(received));
  const repairing = await turn(epoch + 130);
  assert.equal(await race(repairing.prompt.id, true), epoch + 130);
});
