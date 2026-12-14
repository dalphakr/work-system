import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { mirrorAiThreads } from "../src/ai-thread-mirror.ts";
import { LocalError } from "../src/http.ts";
import { PrivateStore } from "../src/private-store.ts";
import { serverAnswer } from "../src/run-widgets.ts";
import { Runtime } from "../src/runtime.ts";

const channelId = "11111111-1111-4111-8111-111111111111";
const line = (id, parent, body, extra = {}) =>
  JSON.stringify({
    id,
    parent_id: parent,
    channel_id: channelId,
    author: "Anna",
    agent: null,
    ai_thread_id: null,
    posted_at: "2026-12-01T00:00:00.000Z",
    edited_at: null,
    visibility: "private",
    type: "thread",
    issue: null,
    shared_from: null,
    deleted: false,
    body,
    ...extra,
  });

test("edits, deletions and publications from another device reach the local conversation store (04 13-8)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws ai mirror "));
  const store = new PrivateStore(join(dir, "store"));
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const threads = join(dir, "channels", "general--channel", "threads");
  await mkdir(threads, { recursive: true });
  const thread = (body) => ({
    id: crypto.randomUUID(),
    channelId,
    parentThreadId: null,
    projectId: null,
    cwd: dir,
    sessionId: null,
    harness: "codex",
    connectionId: "device",
    model: "fixture",
    body,
    createdAt: new Date().toISOString(),
  });
  const finished = (root, prompt, answer) => {
    store.saveThread(root, true);
    const run = store.newRun(root, prompt, false);
    store.saveRun({
      ...run,
      answer,
      summary: "Read two files.",
      state: "completed",
      endedAt: new Date().toISOString(),
    });
    store.db.exec("UPDATE outbox SET synced=1");
    store.acknowledge(root.id, 1);
    return run;
  };
  const longThread = thread("Long answer");
  const original = "가나다0123456789".repeat(9000);
  const longRun = finished(longThread, "Long prompt", original);
  const { device_name } = store.db
    .prepare("SELECT device_name FROM run_delivery WHERE run_id=?")
    .get(longRun.id);
  const shared = serverAnswer(original, device_name);
  const mirrorAnswer = (body) =>
    store.mirrorRemote(
      longThread.id,
      new Map([[longRun.answerId, { body, deleted: false }]]),
    );
  mirrorAnswer("");
  assert.equal(store.runs(longThread.id)[0].answer, original);
  mirrorAnswer(shared);
  assert.equal(store.runs(longThread.id)[0].answer, original);
  mirrorAnswer("Changed elsewhere");
  assert.equal(store.runs(longThread.id)[0].answer, "Changed elsewhere");
  store.deleteThread(longThread.id);

  const edited = thread("Root");
  const teammateReply = crypto.randomUUID();
  const editedRun = finished(edited, "Prompt", "Answer");
  const running = thread("Running root");
  store.saveThread(running, true);
  const live = store.newRun(running, "Live prompt", false);
  store.saveRun({ ...live, answer: "Partial" });
  store.db.exec("UPDATE outbox SET synced=1");
  store.acknowledge(running.id, 1);
  const unsent = thread("Unsent root");
  store.saveThread(unsent, true);
  const removed = thread("Removed root");
  finished(removed, "Removed prompt", "Removed answer");
  const gone = thread("Gone root");
  finished(gone, "Gone prompt", "Gone answer");
  const unreachable = thread("Unreachable root");
  finished(unreachable, "Unreachable prompt", "Unreachable answer");

  await writeFile(
    join(threads, `${edited.id}.jsonl`),
    [
      line(edited.id, null, "Root edited elsewhere", { visibility: "public" }),
      line(editedRun.promptId, edited.id, "Prompt edited elsewhere"),
      line(editedRun.answerId, edited.id, "Answer edited elsewhere"),
      line(teammateReply, edited.id, "A teammate's reply", {
        author: "Ben",
        visibility: "public",
        posted_at: "2026-12-01T00:05:00.000Z",
      }),
    ].join("\n"),
  );
  await writeFile(
    join(threads, `${running.id}.jsonl`),
    [
      line(running.id, null, "Running root"),
      line(live.answerId, running.id, "Older server text"),
    ].join("\n"),
  );
  await writeFile(
    join(threads, `${unsent.id}.jsonl`),
    line(unsent.id, null, "Server text"),
  );
  await writeFile(
    join(threads, `${removed.id}.jsonl`),
    line(removed.id, null, "", { deleted: true }),
  );
  const cache = {
    channelDirPath: async (id) =>
      id === channelId ? join(dir, "channels", "general--channel") : null,
    threadFilePath: async (id) =>
      [edited.id, running.id, unsent.id, removed.id].includes(id)
        ? join(threads, `${id}.jsonl`)
        : null,
  };
  const reads = [];
  const remote = async (name, input) => {
    reads.push([name, input.threadId]);
    if (input.threadId === gone.id)
      throw new LocalError("not_found", "Thread not found.", 404);
    throw new LocalError("server_unreachable", "Can't reach the server.", 0);
  };

  // A local edit that was not uploaded yet stays until the server resolves it.
  store.saveThread({ ...edited, body: "Root" }, false);
  store.enqueue({
    id: editedRun.answerId,
    parentThreadId: edited.id,
    aiThreadId: edited.id,
    channelId,
    body: "Local answer",
    kind: "answer",
  });
  await mirrorAiThreads(store, cache, remote);
  assert.equal(store.thread(edited.id).body, "Root edited elsewhere");
  // The publication and the teammate's reply reach the local store.
  assert.equal(store.thread(edited.id).visibility, "public");
  assert.deepEqual(store.remoteReplies(edited.id), [
    {
      id: teammateReply,
      body: "A teammate's reply",
      parentId: edited.id,
      author: "Ben",
      agent: null,
      visibility: "public",
      postedAt: "2026-12-01T00:05:00.000Z",
    },
  ]);
  assert.deepEqual(store.remoteReplies(unsent.id), []);
  let [run] = store.runs(edited.id);
  assert.equal(run.prompt, "Prompt edited elsewhere");
  assert.equal(run.answer, "Answer");

  store.db.exec("UPDATE outbox SET synced=1");
  await mirrorAiThreads(store, cache, remote);
  [run] = store.runs(edited.id);
  assert.equal(run.answer, "Answer edited elsewhere");
  assert.equal(run.summary, "Read two files.");
  assert.equal(store.runs(running.id)[0].answer, "Partial");
  assert.equal(store.thread(unsent.id).body, "Unsent root");
  assert.equal(store.hasThread(removed.id), false);
  assert.equal(store.hasThread(gone.id), false);
  assert.equal(store.hasThread(unreachable.id), true);
  assert.deepEqual(
    reads.filter(([, id]) => id === gone.id).map(([name]) => name),
    ["thread.get"],
  );

  // Deleting replies elsewhere clears them here without touching the run.
  await writeFile(
    join(threads, `${edited.id}.jsonl`),
    [
      line(edited.id, null, "Root edited elsewhere"),
      line(editedRun.promptId, edited.id, "Prompt edited elsewhere"),
      line(editedRun.answerId, edited.id, "", { deleted: true }),
      line(teammateReply, edited.id, "", { deleted: true }),
    ].join("\n"),
  );
  await mirrorAiThreads(store, cache, remote);
  [run] = store.runs(edited.id);
  assert.equal(run.answer, "");
  assert.equal(run.summary, "");
  assert.equal(run.prompt, "Prompt edited elsewhere");
  assert.deepEqual(store.remoteReplies(edited.id), []);
  assert.equal(store.pending().length, 0);
});

test("an upload the server answers with a later edit keeps that edit (04 13-8)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws ai mirror "));
  const store = new PrivateStore(join(dir, "store"));
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = {
    id: crypto.randomUUID(),
    channelId,
    parentThreadId: null,
    projectId: null,
    cwd: dir,
    sessionId: null,
    harness: "codex",
    connectionId: "device",
    model: "fixture",
    body: "Root",
    createdAt: new Date().toISOString(),
  };
  store.saveThread(root, true);
  const run = store.newRun(root, "Prompt", false);
  store.saveRun({
    ...run,
    answer: "Answer",
    summary: "Read two files.",
    state: "completed",
    endedAt: new Date().toISOString(),
  });
  store.enqueue({
    id: run.answerId,
    parentThreadId: root.id,
    aiThreadId: root.id,
    channelId,
    body: "Local answer",
    kind: "answer",
  });
  const queued = store.pending().find((change) => change.id === run.answerId);
  assert.ok(Date.parse(queued.changedAt) <= Date.now());
  store.acknowledge(
    run.answerId,
    queued.revision,
    "<details><summary>Work summary</summary>\n\nEdited summary\n\n</details>\n\nAnswer edited later",
  );
  const [kept] = store.runs(root.id);
  assert.equal(kept.answer, "Answer edited later");
  assert.equal(kept.summary, "Edited summary");
  const prompt = store.pending().find((change) => change.id === run.promptId);
  store.acknowledge(run.promptId, prompt.revision, "Prompt edited later");
  assert.equal(store.runs(root.id)[0].prompt, "Prompt edited later");
});

test("a refresh asked for while the cache is read runs again, so a stopped run's root text stays (04 2-9, 13-8)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws ai mirror refresh "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rt = new Runtime();
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://workspace.invalid",
  });
  t.after(async () => {
    rt.close();
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    await rm(dir, { recursive: true, force: true });
  });
  const store = rt.agents.store;
  const root = {
    id: crypto.randomUUID(),
    channelId,
    parentThreadId: null,
    projectId: null,
    cwd: dir,
    sessionId: null,
    harness: "codex",
    connectionId: "device",
    model: "fixture",
    body: "",
    createdAt: new Date().toISOString(),
  };
  store.saveThread(root, true);
  store.db.exec("UPDATE outbox SET synced=1");
  store.acknowledge(root.id, 1);
  const file = join(dir, `${root.id}.jsonl`);
  let serverBody = "";
  let refreshes = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  rt.agents.attachCache({
    updatedAt: () => null,
    refresh: async () => {
      refreshes++;
      const body = serverBody;
      if (refreshes === 1) await gate;
      await writeFile(file, line(root.id, null, body));
    },
    call: async () => {
      throw new LocalError("server_unreachable", "Can't reach the server.", 0);
    },
    threadFilePath: async (id) => (id === root.id ? file : null),
    channelDirPath: async () => null,
  });
  // The run stops while the first refresh has already read the empty root:
  // the device fills the root from the prompt and the server accepts it.
  store.keepRootBody(root.id, "Update the notes.");
  serverBody = "Update the notes.";
  const afterUpload = rt.agents.refreshCache();
  release();
  await afterUpload;
  assert.equal(store.thread(root.id).body, "Update the notes.");
  assert.equal(refreshes, 2);
});

test("a first run that ends without root text fills it from the prompt's first line however it ends (04 2-9)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws ai root fill "));
  const path = join(dir, "store");
  let store = new PrivateStore(path);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const start = (prompt) => {
    const root = {
      id: crypto.randomUUID(),
      channelId,
      parentThreadId: null,
      projectId: null,
      cwd: dir,
      sessionId: null,
      harness: "codex",
      connectionId: "device",
      model: "fixture",
      body: "",
      createdAt: new Date().toISOString(),
    };
    store.saveThread(root, true);
    const run = store.newRun(root, prompt, false);
    store.saveRun({ ...run, state: "running" });
    return { root, run };
  };
  const failed = start("Fix the build\nwith the details below");
  store.checkpoint(failed.root, {
    ...failed.run,
    state: "failed",
    error: "The harness exited.",
    endedAt: new Date().toISOString(),
  });
  // Quit and stop ends every running run on the device.
  const quit = start("x".repeat(100));
  store.interruptUnfinishedProjectRuns(null, new Set());
  // A run the device was still running when it shut down ends at next start.
  const crashed = start("Update the notes.");
  store.db.close();
  store = new PrivateStore(path);

  assert.equal(store.thread(failed.root.id).body, "Fix the build");
  assert.equal(store.thread(quit.root.id).body, "x".repeat(80));
  assert.equal(store.runs(quit.root.id)[0].state, "interrupted");
  assert.equal(store.thread(crashed.root.id).body, "Update the notes.");
  assert.equal(store.runs(crashed.root.id)[0].state, "interrupted");
  // Each filled root is uploaded so other screens and members read the same text.
  for (const [{ root }, body] of [
    [failed, "Fix the build"],
    [quit, "x".repeat(80)],
    [crashed, "Update the notes."],
  ])
    assert.ok(
      store
        .pending()
        .some((change) => change.id === root.id && change.body === body),
    );
});
