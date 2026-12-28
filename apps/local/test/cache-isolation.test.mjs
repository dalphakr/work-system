import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { mirrorAiThreads } from "../src/ai-thread-mirror.ts";
import { ConversationCache } from "../src/conversation-cache.ts";
import { LocalError } from "../src/http.ts";
import { postId } from "../src/post-id.ts";
import { PrivateStore } from "../src/private-store.ts";
import { remoteConversation } from "../src/side-conversation.ts";

const time = "2026-12-21T01:00:00Z";
const channelId = randomUUID(),
  workspace = randomUUID();
const parent = randomUUID(),
  child = randomUUID(),
  sibling = randomUUID();
const reply = randomUUID(),
  other = randomUUID(),
  share = randomUUID(),
  source = randomUUID();
const entry = (id, ai, body, parentId = null, extra = {}) => ({
  rootId: parent,
  authorId: "owner",
  post: {
    id,
    channel_id: channelId,
    parent_id: parentId,
    author: "Owner",
    agent: null,
    ai_thread_id: ai,
    body,
    posted_at: time,
    visibility: "private",
    deleted: false,
    shared_from: null,
    type: "thread",
    issue: null,
    edited_at: null,
    ...extra,
  },
});
const root = (id) => ({
  id,
  rootId: parent,
  channelId,
  parentThreadId: parent,
  projectId: null,
  body: "Prompt",
  agentPostKind: "thread",
  authorId: "owner",
  authorAgent: null,
  createdAt: time,
  deletedAt: null,
  isPrivate: true,
  replyCount: 1,
});
const location = {
  channelId: "dt-private",
  rdbId: workspace,
  rdbName: "Confidential source",
  schema: "public",
  type: "table",
  table: "forecasts",
};
const texts = (messages) => messages.map((m) => m.content[0].text);
const initial = () => [
  entry(reply, child, "Only this answer", child, {
    agent: "Test",
    posted_at: "2026-12-21T10:01:00+09:00",
  }),
  entry(other, sibling, "Sibling answer", sibling, { agent: "Test" }),
  entry(sibling, sibling, "Sibling", parent),
  entry(parent, parent, "Parent"),
  entry(child, child, "Prompt", parent),
  {
    ...entry(share, parent, "Member share", parent, { shared_from: source }),
    sharedFromLocation: location,
  },
];

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "device-cache-"));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const state = {
    owner: "owner",
    posts: initial(),
    roots: [root(child), root(sibling)],
    changes: {
      cursor: 4,
      revokedChannelIds: [],
      resyncChannelIds: [],
      channels: [],
      contexts: [],
      upsertPosts: [],
      deletedPosts: [],
      sharedChanges: [],
    },
  };
  const call = async (name, input) => {
    if (name === "me.get")
      return { member: { id: state.owner }, workspace: { id: workspace } };
    if (name === "thread.listAgentRoots") return { threads: state.roots };
    if (name === "channel.list") return [{ id: channelId }];
    if (name === "cache.listDirectChannels") return [];
    if (name === "thread.get") {
      if (state.failure) throw state.failure;
      return { thread: state.requested ?? root(input.threadId) };
    }
    if (name === "cache.exportChannel") {
      if (input.cursor && state.secondPage) await state.secondPage();
      if (state.unsupported)
        throw new LocalError("unknown_command", "Unknown command", 404);
      if (state.swap) state.owner = "other";
      if (state.denied)
        throw new LocalError("forbidden", "Access withdrawn", 403);
      return {
        channel: {
          id: channelId,
          name: "General",
          type: "workspace",
          project: null,
          parent_channel: null,
          status: "ready",
          updated_at: time,
        },
        posts: state.split
          ? input.cursor
            ? state.posts.slice(1)
            : state.posts.slice(0, 1)
          : state.posts,
        context: null,
        cursor: 4,
        nextCursor:
          state.split && !input.cursor ? { id: reply, postedAt: time } : null,
      };
    }
    if (name === "cache.listChanges") return state.changes;
    if (name === "aiThread.getSideHistory") return { side: null };
    if (name === "thread.listReplies")
      return {
        threads: [
          {
            ...root(reply),
            agentPostKind: "answer",
            body: "Unverified reply",
            authorAgent: "Test",
            parentThreadId: child,
            replyCount: 0,
          },
          {
            ...root(other),
            agentPostKind: "prompt",
            body: "Wrong user",
            authorId: "other",
            parentThreadId: child,
            replyCount: 0,
          },
        ],
        nextBefore: null,
      };
    throw Error(name);
  };
  const cache = new ConversationCache(dir, "owner", call, workspace, store.db);
  const read = () => remoteConversation(cache, child, channelId);
  await cache.refresh();
  const file = await cache.threadFilePath(child);
  return { state, cache, dir, store, file, read, call };
}

test("only the requested session survives a mixed file, tombstones and a missing tag", async (t) => {
  const { cache, file, read, state } = await fixture(t);
  assert.deepEqual(texts((await read()).messages), [
    "Prompt",
    "Only this answer",
  ]);
  assert.deepEqual(await cache.history(reply), []);
  const write = async (posts) =>
    writeFile(file, posts.map((row) => JSON.stringify(row.post)).join("\n"));
  await write([
    ...initial(),
    entry(reply, child, "", child, { deleted: true }),
    entry(randomUUID(), child, "Wrong channel", child, {
      channel_id: randomUUID(),
    }),
  ]);
  assert.deepEqual(texts(await cache.history(child)), ["Prompt"]);
  await write(
    initial().map((e) => ({ ...e, post: { ...e.post, ai_thread_id: null } })),
  );
  assert.deepEqual(await cache.history(child), []);
  state.posts = initial().filter((e) => e.post.id !== child);
  await assert.rejects(read, { code: "not_found" });
  assert.deepEqual(await cache.history(child), []);
  assert.ok(texts(await cache.history(sibling)).includes("Sibling answer"));
});

test("a missing share edge removes its JSONL pointer and data location even when the cursor does not move", async (t) => {
  const { cache, file } = await fixture(t);
  const dir = await cache.channelDirPath(channelId);
  const metadata = () => readFile(join(dir, "channel.json"), "utf8");
  assert.match(await metadata(), /Confidential source/);
  await cache.refresh();
  for (const content of [await metadata(), await readFile(file, "utf8")]) {
    assert.ok(!content.includes(source));
    assert.ok(!content.includes("Confidential source"));
  }
  assert.ok(texts(await cache.history(parent)).includes("Member share"));
});

test("failed authorization is distinct from an empty read; losing one root preserves its sibling", async (t) => {
  const { cache, state, read, file } = await fixture(t);
  state.failure = new TypeError("Disconnected");
  await assert.rejects(read, /Disconnected/);
  assert.deepEqual(await cache.history(randomUUID()), []);
  state.failure = new LocalError("forbidden", "No access", 403);
  await assert.rejects(read, { code: "forbidden" });
  assert.deepEqual(await cache.history(child), []);
  assert.ok(!(await readFile(file, "utf8")).includes("Only this answer"));
  assert.ok(texts(await cache.history(sibling)).includes("Sibling answer"));
  assert.deepEqual(
    (await cache.roots()).map((r) => r.id),
    [sibling],
  );
});

test("legacy reply lists cannot restore unverified assistants or other private users", async (t) => {
  const { read, state, file } = await fixture(t);
  state.unsupported = true;
  assert.deepEqual(texts((await read()).messages), ["Prompt"]);
  const disk = await readFile(file, "utf8");
  assert.doesNotMatch(disk, /Only this answer|Unverified reply|Wrong user/);
  assert.match(disk, /Sibling answer/);
});

test("switching accounts during an export clears the bound projection only", async (t) => {
  const { cache, state, read, dir } = await fixture(t);
  const unrelated = join(dir, "user-file.md");
  await writeFile(unrelated, "Unrelated");
  state.swap = true;
  await assert.rejects(read, { code: "wrong_account" });
  assert.deepEqual(await cache.history(child), []);
  assert.deepEqual(await cache.roots(), []);
  assert.equal(await cache.size(), 0);
  assert.equal(await readFile(unrelated, "utf8"), "Unrelated");
});

test("SQLite mirrors only scoped replies; removal, denied probes and channel loss preserve local work", async (t) => {
  const { store, cache, dir, state, call, file } = await fixture(t);
  for (const id of [child, sibling]) {
    store.saveThread(
      {
        ...root(id),
        cwd: dir,
        sessionId: null,
        harness: "codex",
        connectionId: "fixture",
        model: "test",
        imported: true,
      },
      false,
    );
  }
  // Simulate an old mirror with the sibling's post assigned to the wrong root.
  store.db
    .prepare("INSERT INTO remote_replies(id,thread_id,data) VALUES(?,?,?)")
    .run(other, child, JSON.stringify({ id: other, body: "Prior leak" }));
  const mirrored = (id) => store.remoteReplies(id).map((row) => row.body);
  await mirrorAiThreads(store, cache, call);
  assert.deepEqual(mirrored(child), ["Only this answer"]);
  assert.deepEqual(mirrored(sibling), ["Sibling answer"]);
  state.changes.deletedPosts = [{ id: reply, channelId, rootId: parent }];
  await cache.refresh();
  assert.deepEqual(mirrored(child), []);
  await mirrorAiThreads(store, cache, call);
  assert.deepEqual(mirrored(child), []);
  assert.deepEqual(mirrored(sibling), ["Sibling answer"]);
  store.enqueue({ id: child, channelId, kind: "thread", body: "Unsent" });
  await rm(file);
  await mirrorAiThreads(store, cache, async () => {
    throw new LocalError("not_found", "Hidden", 404);
  });
  assert.deepEqual(mirrored(sibling), []);
  assert.ok(store.hasThread(sibling));
  assert.equal(
    store.pending().find((change) => change.id === child).body,
    "Unsent",
  );
  state.changes.revokedChannelIds = [channelId];
  await cache.refresh();
  assert.equal(await cache.channelDirPath(channelId), null);
  assert.deepEqual(await cache.roots(), []);
  assert.ok(store.hasThread(child));
});

function holdSecondPage(state) {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  state.split = true;
  state.secondPage = () => {
    entered.resolve();
    return release.promise;
  };
  return {
    entered: entered.promise,
    release: release.resolve,
    reject: release.reject,
  };
}

test("readers queued during an export see a complete projection including intervening deletions", async (t) => {
  const { state, cache, read } = await fixture(t);
  state.posts.find((r) => r.post.id === other).post.posted_at =
    "2026-12-21T01:02:00Z";
  const page = holdSecondPage(state);
  const updating = read();
  await page.entered;
  const first = cache.history(child);
  const second = cache.history(sibling);
  state.changes.deletedPosts = [{ id: reply, channelId, rootId: parent }];
  page.release();
  const [remote, local, peer] = await Promise.all([updating, first, second]);
  assert.deepEqual(texts(remote.messages), ["Prompt"]);
  assert.deepEqual(texts(local), ["Prompt"]);
  assert.deepEqual(texts(peer), ["Sibling", "Sibling answer"]);
});

test("tied local posts retain predecessor IDs and sequence when an export arrives out of order", async (t) => {
  const { cache, state } = await fixture(t);
  const id = postId(),
    question = postId(),
    answer = postId(),
    follow = postId();
  state.posts = [
    entry(follow, id, "Follow-up", answer),
    entry(answer, id, "Answer", question, { agent: "Test" }),
    entry(question, id, "Question", id),
    entry(id, id, "Start", parent),
  ];
  const fresh = await remoteConversation(cache, id, channelId);
  for (const messages of [fresh.messages, await cache.history(id)]) {
    assert.deepEqual(
      messages.map((m) => m.metadata.thread_id),
      [id, question, answer, follow],
    );
    assert.deepEqual(
      messages.map((m) => m.metadata.parent_id),
      [parent, id, question, answer],
    );
    assert.deepEqual(texts(messages), [
      "Start",
      "Question",
      "Answer",
      "Follow-up",
    ]);
  }
});

test("a refresh cannot replace the file between a history read and its metadata check", async (t) => {
  const { state, cache } = await fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const read = cache.readChannelMeta.bind(cache);
  const authenticate = cache.authenticated.bind(cache);
  const order = [];
  t.mock.method(cache, "readChannelMeta", async (id) => {
    entered.resolve();
    await release.promise;
    return read(id);
  });
  t.mock.method(cache, "authenticated", () => {
    order.push("refresh");
    return authenticate();
  });
  const reading = cache.history(child).then((messages) => {
    order.push("read");
    return messages;
  });
  await entered.promise;
  state.changes.deletedPosts = [{ id: reply, channelId, rootId: parent }];
  const refreshing = cache.refresh();
  release.resolve();
  assert.deepEqual(texts(await reading), ["Prompt", "Only this answer"]);
  await refreshing;
  assert.equal(order[0], "read");
  assert.deepEqual(texts(await cache.history(child)), ["Prompt"]);
});

test("a previously ready conversation waits for its own required resync", async (t) => {
  const { state, cache } = await fixture(t);
  const page = holdSecondPage(state);
  state.changes.resyncChannelIds = [channelId];
  const updating = cache.refresh();
  await page.entered;
  const view = cache.cachedThread(child);
  state.changes.resyncChannelIds = [];
  state.changes.deletedPosts = [{ id: reply, channelId, rootId: parent }];
  page.release();
  const [result] = await Promise.all([view, updating]);
  assert.equal(result.thread.id, child);
  assert.deepEqual(texts(result.messages), ["Prompt"]);
});

test("a queued read cannot recover a revoked channel from a previous export", async (t) => {
  const { state, cache, read } = await fixture(t);
  const page = holdSecondPage(state);
  const updating = assert.rejects(read(), { code: "forbidden" });
  await page.entered;
  const history = cache.history(child);
  const view = cache.cachedThread(child);
  state.denied = true;
  page.release();
  await updating;
  assert.deepEqual(await history, []);
  assert.equal(await view, undefined);
  assert.deepEqual(await cache.roots(), []);
});

test("a queued read cannot cross a member change during export", async (t) => {
  const { state, cache, read } = await fixture(t);
  const page = holdSecondPage(state);
  const updating = assert.rejects(read(), { code: "wrong_account" });
  await page.entered;
  const history = assert.rejects(cache.history(child), {
    code: "session_closed",
  });
  const view = assert.rejects(cache.cachedThread(child), {
    code: "session_closed",
  });
  state.owner = "another account";
  page.release();
  await Promise.all([updating, history, view]);
  assert.deepEqual(await cache.roots(), []);
});

test("sign-out cancels an in-flight local read even after the file has opened", async (t) => {
  const { cache } = await fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const read = cache.readChannelMeta.bind(cache);
  t.mock.method(cache, "readChannelMeta", async (id) => {
    const meta = await read(id);
    entered.resolve();
    await release.promise;
    return meta;
  });
  const opening = assert.rejects(cache.cachedThread(child), {
    code: "session_closed",
  });
  await entered.promise;
  const signOut = cache.clearForSignOut();
  release.resolve();
  await Promise.all([opening, signOut]);
  assert.equal(await cache.size(), 0);
});

test("an interrupted export remains unreadable until a complete refresh succeeds", async (t) => {
  const { state, cache } = await fixture(t);
  const page = holdSecondPage(state);
  const updating = cache.cacheThread(child);
  await page.entered;
  const waiting = cache.history(child);
  const failed = assert.rejects(updating, /Disconnected/);
  const incomplete = assert.rejects(waiting, { code: "cache_syncing" });
  state.secondPage = undefined;
  page.reject(new TypeError("Disconnected"));
  await Promise.all([failed, incomplete]);
  assert.deepEqual(cache.syncingChannelIds(), []);
  await assert.rejects(cache.history(child), { code: "cache_syncing" });
  await cache.refresh();
  assert.deepEqual(texts(await cache.history(child)), [
    "Prompt",
    "Only this answer",
  ]);
  await writeFile(await cache.threadFilePath(child), "");
  await assert.rejects(cache.history(child), { code: "cache_incomplete" });
});

test("revocation between pages removes an answer before the download becomes readable", async (t) => {
  const { state, file, read, cache } = await fixture(t);
  state.split = true;
  state.changes.deletedPosts = [{ id: reply, channelId, rootId: parent }];
  assert.deepEqual(texts((await read()).messages), ["Prompt"]);
  assert.doesNotMatch(
    await readFile(file, "utf8"),
    /Only this answer|Confidential source/,
  );
  assert.ok(texts(await cache.history(sibling)).includes("Sibling answer"));
  state.denied = true;
  await assert.rejects(read, { code: "forbidden" });
  assert.deepEqual(await cache.history(sibling), []);
  assert.equal(await cache.channelDirPath(channelId), null);
});

test("direct restore prunes withdrawn SQLite replies even without the background mirror", async (t) => {
  const { state, dir, store, read, cache, call } = await fixture(t);
  store.saveThread(
    {
      ...root(child),
      cwd: dir,
      sessionId: null,
      harness: "codex",
      connectionId: "fixture",
      model: "test",
      imported: true,
    },
    false,
  );
  await mirrorAiThreads(store, cache, call);
  assert.equal(store.remoteReplies(child).length, 1);
  state.posts = state.posts.filter((e) => e.post.id !== reply);
  await read();
  assert.deepEqual(store.remoteReplies(child), []);
  assert.ok(store.hasThread(child));
});

test("a reader may download another member's public share without importing their AI session", async (t) => {
  const { state, cache } = await fixture(t);
  const card = {
    ...entry(share, null, "Visible discussion", null, {
      visibility: "public",
      shared_from: source,
    }),
    rootId: share,
    authorId: "writer",
    agentPostKind: null,
    sharedFromLocation: location,
  };
  state.posts = [card];
  state.requested = {
    ...root(share),
    rootId: share,
    parentThreadId: null,
    authorId: "writer",
    isPrivate: false,
    agentPostKind: null,
    shared: true,
    source: { id: source, channelId: location.channelId },
    body: "Visible discussion",
  };
  await cache.cacheThread(share);
  const [current] = await cache.history(share);
  assert.equal(current.metadata.shared_from, source);
  assert.deepEqual(current.metadata.shared_from_location, location);
  await assert.rejects(remoteConversation(cache, share, channelId), {
    code: "not_found",
  });

  // Model a withdrawal after thread.get: only the later export is current.
  state.posts = [
    {
      ...card,
      post: { ...card.post, shared_from: null },
      sharedFromLocation: undefined,
    },
  ];
  const refreshed = await cache.cacheThread(share);
  assert.equal(refreshed.source, null);
  const [after] = await cache.history(share);
  assert.deepEqual(texts([after]), ["Visible discussion"]);
  assert.equal(after.metadata.shared_from, null);
  assert.equal(after.metadata.shared_from_location, undefined);
  const channel = await cache.channelDirPath(channelId);
  for (const file of [cache.file(share), join(channel, "channel.json")]) {
    const text = await readFile(file, "utf8");
    for (const value of [
      source,
      location.channelId,
      location.rdbName,
      location.table,
    ])
      assert.ok(!text.includes(value));
  }
  state.requested.agentPostKind = "thread";
  await assert.rejects(cache.cacheThread(share), { code: "not_found" });
  state.requested.agentPostKind = null;
  state.requested.isPrivate = true;
  await assert.rejects(cache.cacheThread(share), { code: "not_found" });
});

test("only current author IDs identify side history, including when a display name equals the owner ID", async (t) => {
  const { cache, state, read, file, dir } = await fixture(t);
  const teammate = entry(randomUUID(), child, "Teammate note", child, {
    visibility: "public",
    author: "owner",
  });
  teammate.authorId = "teammate-id";
  state.posts.push(teammate);
  const { messages } = await read();
  const ids = new Map(
    messages.map((m) => [m.metadata.thread_id, m.metadata.author]),
  );
  assert.equal(ids.get(child), "owner");
  assert.equal(ids.get(reply), "owner");
  assert.equal(ids.get(teammate.post.id), "teammate-id");
  const disk = (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(disk.find((p) => p.id === child).author, "Owner");
  assert.equal(disk.find((p) => p.id === teammate.post.id).author, "owner");
  const offline = new ConversationCache(
    dir,
    "owner",
    () => assert.fail("offline"),
    workspace,
  );
  assert.ok(
    (await offline.history(child)).every((m) => m.metadata.author === ""),
  );
  const forged = messages.find((m) => m.metadata.thread_id === child);
  await writeFile(
    file,
    JSON.stringify({
      ...forged,
      metadata: { ...forged.metadata, parent_id: null, author: "owner" },
    }),
  );
  assert.equal((await cache.history(child))[0].metadata.author, "");
  state.posts.find((entry) => entry.post.id === child).authorId = "other";
  await assert.rejects(read, { code: "cache_mismatch" });
});

test("cached link permissions are tied to the exact authenticated text, never to a copied file or raw legacy post", async (t) => {
  const { state, cache, read, file, dir, store, call } = await fixture(t);
  store.saveThread(
    {
      ...root(child),
      cwd: dir,
      sessionId: null,
      harness: "codex",
      connectionId: "fixture",
      model: "test",
      imported: true,
    },
    false,
  );
  const channelTarget = randomUUID(),
    threadTarget = randomUUID();
  const body = `Retain [docs](https://example.test/guide). [**Classified**][meeting] and [Staff](CHANNEL://${channelTarget} "Closed").\n\n[meeting]: thread://${threadTarget} "Restricted"`;
  const line = state.posts.find((e) => e.post.id === reply);
  line.post.body = body;
  assert.ok(texts((await read()).messages).includes(body));
  await mirrorAiThreads(store, cache, call);
  assert.equal(store.remoteReplies(child)[0].body, body);
  const offline = new ConversationCache(
    dir,
    "owner",
    () => assert.fail("offline must not call any command"),
    workspace,
  );
  const hidden = (value) => {
    assert.match(value, /Retain \[docs\]\(https:\/\/example.test\/guide\)/);
    assert.doesNotMatch(value, /Classified|Staff|Closed|Restricted|meeting/);
    for (const id of [threadTarget, channelTarget])
      assert.ok(!value.includes(id));
  };
  hidden(texts(await offline.history(child)).join("\n"));
  const raw = await readFile(file, "utf8");
  await writeFile(file, raw.replace("Classified", "OtherClassified"));
  hidden(texts(await cache.history(child)).join("\n"));
  const masked =
    "Retain [docs](https://example.test/guide). Private conversation and Private conversation.";
  state.changes.upsertPosts = [
    { ...line, post: { ...line.post, body: masked } },
  ];
  await cache.refresh();
  assert.deepEqual(store.remoteReplies(child), []);
  hidden(await readFile(file, "utf8"));
  await mirrorAiThreads(store, cache, call);
  assert.equal(store.remoteReplies(child)[0].body, masked);
  await read();
  await mirrorAiThreads(store, cache, call);
  assert.equal(store.remoteReplies(child)[0].body, body);
  line.post.body = masked;
  await read();
  assert.deepEqual(store.remoteReplies(child), []);
  assert.ok(store.hasThread(child));
  state.unsupported = true;
  state.requested = { ...root(child), body };
  const restored = await read();
  hidden(restored.root.body);
  hidden(texts(restored.messages).join("\n"));
  hidden(await readFile(file, "utf8"));
});

test("only a live complete owner pair can move two reply slots across pages", async (t) => {
  const { state, read, cache, file } = await fixture(t);
  const key = "d".repeat(64);
  const at = "2026-12-21T01:01:00Z";
  const answer = {
    ...entry("01a221ac-53c4-7001-bd6b-45ef88f3bbf3", child, "Answer", child, {
      agent: "Assistant",
      posted_at: at,
    }),
    agentPostKind: "answer",
    replayPromptKey: key,
  };
  const question = {
    ...entry("03f04a99-9782-4b15-828d-10b83c61bd69", child, "Question", child, {
      posted_at: at,
    }),
    agentPostKind: "prompt",
    replayPromptKey: key,
  };
  const middle = entry(
    "02a221ac-53c4-4000-a123-111111111111",
    child,
    "Middle",
    child,
    { posted_at: at },
  );
  const raw = ["Prompt", "Answer", "Middle", "Question"];
  state.posts = [
    answer,
    middle,
    question,
    entry(child, child, "Prompt", parent),
  ];
  state.split = true;
  const live = async () => texts((await read()).messages);
  assert.deepEqual(await live(), ["Prompt", "Question", "Middle", "Answer"]);
  assert.deepEqual(texts(await cache.history(child)), raw);
  assert.doesNotMatch(await readFile(file, "utf8"), /replayPromptKey/);

  for (const change of [
    { replayPromptKey: undefined },
    { replayPromptKey: "f".repeat(64) },
    { agentPostKind: null },
    { authorId: undefined, post: { ...answer.post, author: "owner" } },
    { post: { ...answer.post, parent_id: other } },
    { post: { ...answer.post, visibility: "public" } },
  ]) {
    state.changes.upsertPosts = [{ ...answer, ...change }];
    assert.deepEqual(await live(), raw);
  }
  // A third claimant, a field smuggled inside post, and a stale response
  // from a previous download are not confirmation.
  state.changes.upsertPosts = [
    { ...middle, agentPostKind: "prompt", replayPromptKey: key },
  ];
  assert.deepEqual(await live(), raw);
  state.changes.upsertPosts = [];
  state.posts[0] = {
    ...answer,
    replayPromptKey: undefined,
    post: { ...answer.post, replayPromptKey: key },
  };
  assert.deepEqual(await live(), raw);
  state.posts[0] = { ...answer, authorId: "other" };
  await assert.rejects(read, { code: "cache_mismatch" });
  state.posts[0] = answer;
  state.changes.deletedPosts = [
    { id: answer.post.id, channelId, rootId: parent },
  ];
  assert.deepEqual(await live(), ["Prompt", "Middle", "Question"]);
  state.changes.deletedPosts = [
    { id: question.post.id, channelId, rootId: null },
  ];
  assert.deepEqual(await live(), ["Prompt", "Answer", "Middle"]);
});

test("a disk substitution between the live export and side read cannot enter replay", async (t) => {
  const { call, file, dir, state } = await fixture(t);
  const cache = new ConversationCache(
    dir,
    "owner",
    async (name, input) => {
      const result = await call(name, input);
      if (name === "aiThread.getSideHistory") {
        const original = await readFile(file, "utf8");
        await writeFile(
          file,
          original.replace("Only this answer", "Stale substitution"),
        );
      }
      return result;
    },
    workspace,
  );
  state.posts = initial();
  await assert.rejects(remoteConversation(cache, child, channelId), {
    code: "not_found",
  });
});
