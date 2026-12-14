import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  mergeAgentReplies,
  projectAgentThread,
} from "../../web/src/features/local/thread-projection.ts";
import { postId } from "../src/post-id.ts";
import { PrivateStore } from "../src/private-store.ts";

// The acceptance run also opens this fixture with the .510 release's original writer.
test("an acknowledged .510 pair keeps its order on the original device after restart without changing server rows", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "legacy prompt clock "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const OriginalStore = process.env.WS_625_LEGACY_STORE
    ? (await import(process.env.WS_625_LEGACY_STORE)).PrivateStore
    : PrivateStore;
  const writer = new OriginalStore(dir);
  const thread = {
    id: postId(),
    channelId: "c",
    parentThreadId: null,
    projectId: null,
    connectionId: "conn",
    harness: "codex",
    model: "model",
    cwd: dir,
    sessionId: "native",
    imported: false,
    body: "prompt",
    createdAt: new Date().toISOString(),
  };
  let run;
  try {
    writer.transaction(() => {
      writer.saveThread(thread, true);
      run = writer.newRun(thread, "prompt");
      run.state = "completed";
      run.answer = "answer";
      run.endedAt = new Date().toISOString();
      writer.checkpointFree(thread, run);
    });
    for (const change of writer.pending())
      writer.acknowledge(change.id, change.revision);
    writer.db
      .prepare(
        "UPDATE run_delivery SET bound=1,done=1,last_state='completed' WHERE run_id=?",
      )
      .run(run.id);
    assert.deepEqual(writer.pending(), []);
  } finally {
    writer.db.close();
  }
  const store = new PrivateStore(dir);
  t.after(() => store.db.close());
  const session = { member: { id: "owner" } };
  const detail = {
    ownerId: session.member.id,
    thread: store.thread(thread.id),
    runs: store.runs(thread.id),
    pendingReplyIds: store.pendingReplyIds(thread.id),
    history: [],
  };
  const projection = projectAgentThread(session, detail);
  assert.deepEqual(projection.pendingReplies, []);
  const [prompt, answer] = projection.replies;
  const receivedAt = new Date(Date.parse(run.createdAt) + 8000).toISOString();
  const delayed = {
    ...prompt,
    createdAt: receivedAt,
    body: "Server-edited prompt",
    reactions: [{ emoji: "+1", count: 1, mine: true }],
  };
  const server = [answer, delayed];
  const merge = (rows, pairs = projection.replyPairs) =>
    mergeAgentReplies(rows, [], pairs);
  const result = merge(server);
  assert.deepEqual(result, [{ ...delayed, createdAt: run.createdAt }, answer]);
  assert.equal(delayed.createdAt, receivedAt);
  assert.deepEqual(merge(server, []), server);
  assert.deepEqual(merge([answer]), [answer]);
  const replacement = { ...delayed, id: postId() };
  assert.deepEqual(merge([answer, replacement]), [answer, replacement]);
  for (const change of [
    { publishedAt: receivedAt },
    { isPrivate: false },
    { deletedAt: receivedAt },
    { authorId: "someone" },
    { agentPostKind: null },
    { channelId: "other" },
    { parentThreadId: postId() },
  ]) {
    const untouched = [{ ...answer, ...change }, delayed];
    assert.deepEqual(merge(untouched), untouched);
  }
  assert.equal(projectAgentThread({ member: { id: "other" } }, detail), null);
  const noEvidence = projectAgentThread(session, {
    ...detail,
    runs: [],
    history: [],
  });
  assert.deepEqual(merge(server, noEvidence.replyPairs), server);
  assert.deepEqual(store.pending(), []);
});
