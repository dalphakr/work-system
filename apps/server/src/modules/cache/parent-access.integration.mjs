import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { mirrorAiThreads } from "../../../../local/src/ai-thread-mirror.ts";
import { ConversationCache } from "../../../../local/src/conversation-cache.ts";
import { offlineContext } from "../../../../local/src/offline-context.ts";
import { PrivateStore } from "../../../../local/src/private-store.ts";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";

test("a public reply keeps its position without revealing a protected parent across pages and idle membership changes", {
  timeout: 120000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "parent visibility "));
  const host = await openDatabase(join(dir, "db"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Isolated cache" });
  const owner = await signup(host, "CacheOwner", workspaceId, secret);
  const peer = await signup(host, "CachePeer", workspaceId, secret);
  const registry = makeRegistry();
  const { invoke, origin } = await listenToCommands(t, db, registry, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: owner.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: origin,
    secret: "",
    keyLast4: "",
  });
  const call = (name, input) => invoke(owner, name, input);

  const stranger = await signup(host, "Guest", workspaceId, secret);
  const witness = await signup(host, "Witness", workspaceId, secret);
  const { id: group } = await call("dm.createGroup", {
    name: "Cast list",
    memberIds: [peer.id, witness.id],
  });
  const { id: room } = await call("channel.create", { name: "rehearsal" });
  await call("channel.addMembers", {
    channelId: room,
    memberIds: [peer.id, stranger.id],
  });
  const source = await call("thread.create", {
    channelId: group,
    body: "Secret stage instructions.",
  });
  const card = await call("thread.share", {
    channelId: room,
    threadId: source.id,
    body: "Rehearsal process.",
  });
  const {
    cursor: { accessId },
  } = await call("context.assemble", { channelId: room, threadId: card.id });
  assert.ok(accessId);
  const root = randomUUID(),
    answerId = randomUUID();
  const binding = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
  };
  await call("thread.syncPrivate", {
    channelId: room,
    id: root,
    kind: "thread",
    revision: 1,
    parentThreadId: card.id,
    body: "What is the plan?",
  });
  await call("agentRun.bind", {
    ...binding,
    threadId: root,
    answerId,
    harness: "codex",
    agentName: "LocalPreview",
    deviceName: "Synthetic",
    startedAt: new Date().toISOString(),
  });
  const send = (updateSeq, fields) =>
    call("agentRun.update", {
      ...binding,
      contextAccessId: accessId,
      updateSeq,
      ...fields,
    });
  await send(1, {});
  const marker = "Restricted stage code.";
  await send(2, { body: marker, state: "completed" });
  await call("thread.publish", {
    threadId: root,
    scope: "with_replies",
    includeWorkLogs: false,
  });
  const text = "IndependentRoom is booked.";
  const child = await invoke(peer, "thread.create", {
    channelId: room,
    body: text,
    parentThreadId: answerId,
  });
  const ref = await invoke(peer, "thread.create", {
    channelId: room,
    body: `See [Dress code](thread://${answerId}).`,
    parentThreadId: child.id,
  });
  const safe = await call("thread.create", {
    channelId: room,
    body: "Ordinary top level.",
  });
  const api = (name, input) => invoke(peer, name, input);
  const store = new PrivateStore(join(dir, "reader"));
  t.after(() => store.db.close());
  const device = new ConversationCache(
    join(dir, "reader"),
    peer.id,
    api,
    workspaceId,
    store.db,
  );
  const initial = await api("cache.exportChannel", { channelId: room });
  const entry = (rows, id) => rows.find((row) => row.post.id === id)?.post;
  assert.equal(entry(initial.posts, child.id).parent_id, answerId);
  assert.equal(entry(initial.posts, ref.id).parent_id, child.id);
  await device.refresh();
  const cursor = device.getCursor();
  store.saveThread(
    {
      id: root,
      channelId: room,
      projectId: null,
      parentThreadId: card.id,
      body: "What is the plan?",
      createdAt: entry(initial.posts, root).posted_at,
      imported: true,
      cwd: dir,
      sessionId: null,
      harness: "codex",
      connectionId: "fixture",
      model: "test",
    },
    false,
  );
  await mirrorAiThreads(store, device, api);
  const sqliteParent = () =>
    store.remoteReplies(root).find((r) => r.id === child.id)?.parentId;
  assert.equal(sqliteParent(), answerId);
  const { token } = await api("auth.delegate", { agentId: "parent-cache" });
  async function tool(name, args) {
    const response = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    assert.equal(response.status, 200);
    const { result } = await response.json();
    assert.ok(!result.isError, name);
    return JSON.parse(result.content[0].text);
  }
  const failures = [];
  function expect(stage, value, expected) {
    if (value !== expected) failures.push(stage);
    t.diagnostic(`${stage}: ${value === expected ? "pass" : "FAIL"}`);
  }
  const get = (who, extra = {}) =>
    invoke(who, "cache.exportChannel", { channelId: room, ...extra });
  const outsider = await get(stranger);
  expect(
    "never-member child parent",
    entry(outsider.posts, child.id)?.parent_id,
    null,
  );
  assert.equal(entry(outsider.posts, child.id)?.body, text);
  const [membership] = await db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.userId, peer.id),
        eq(channelMembers.channelId, group),
      ),
    )
    .returning();
  const check = async (allowed) => {
    const stage = allowed ? "restored" : "revoked",
      expected = allowed ? answerId : null;
    const page = await get(peer);
    expect(
      `${stage} export parent`,
      entry(page.posts, child.id)?.parent_id,
      expected,
    );
    assert.equal(entry(page.posts, child.id)?.body, text);
    assert.equal(entry(page.posts, child.id)?.ai_thread_id, root);
    assert.equal(entry(page.posts, ref.id)?.parent_id, child.id);
    assert.equal(entry(page.posts, root)?.parent_id, card.id);
    assert.equal(!!entry(page.posts, answerId), allowed);
    let one;
    for (let i = 0; i < initial.posts.length; i++) {
      one = await get(peer, { limit: 1, cursor: one?.nextCursor });
      if (entry(one.posts, child.id) || !one.nextCursor) break;
    }
    expect(
      `${stage} parent on a different page`,
      entry(one.posts, child.id)?.parent_id,
      expected,
    );
    const changes = await api("cache.listChanges", {
      channelIds: [room],
      cursor,
    });
    assert.equal(changes.cursor, cursor);
    assert.deepEqual(changes.resyncChannelIds, []);
    expect(
      `${stage} idle update parent`,
      entry(changes.upsertPosts, child.id)?.parent_id,
      expected,
    );
    assert.ok(!entry(changes.upsertPosts, safe.id));
    await device.refresh();
    expect(`${stage} downloaded reply parent`, sqliteParent(), expected);
    const file = await readFile(device.file(card.id), "utf8");
    expect(
      `${stage} disk parent`,
      JSON.parse(file.split("\n").find((line) => line.includes(text)))
        .parent_id,
      expected,
    );
    expect(`${stage} disk ID`, file.includes(answerId), allowed);
    const local = (await device.history(root)).find(
      (m) => m.metadata.thread_id === child.id,
    );
    expect(
      `${stage} imported history parent`,
      local?.metadata.parent_id,
      expected,
    );
    const current = await device.cacheThread(child.id);
    expect(
      `${stage} direct cacheThread parent`,
      current.parentThreadId,
      expected,
    );
    expect(`${stage} direct SQLite parent`, sqliteParent(), expected);
    await mirrorAiThreads(store, device, api);
    expect(`${stage} mirrored reply parent`, sqliteParent(), expected);
    const offline = await offlineContext(device, room, null);
    assert.match(offline, /Ordinary top level/);
    assert.ok(!offline.includes(text));
    const direct = await tool("get_thread", { threadId: child.id });
    const nested = await tool("get_thread", { threadId: ref.id });
    const search = await tool("search_threads", { query: "IndependentRoom" });
    assert.equal(direct.thread.body, text);
    assert.equal(nested.thread.parentThreadId, child.id);
    assert.ok(nested.ancestors.some((p) => p.id === child.id));
    expect(`${stage} delegated parent`, direct.thread.parentThreadId, expected);
    expect(
      `${stage} delegated ancestor`,
      nested.ancestors.find((p) => p.id === child.id)?.parentThreadId,
      expected,
    );
    expect(
      `${stage} delegated search parent`,
      search.results.find((p) => p.id === child.id)?.parent?.id ?? null,
      expected,
    );
    assert.equal(
      (await api("thread.get", { threadId: child.id })).thread.parentThreadId,
      answerId,
    );
  };
  await check(false);
  await db.insert(channelMembers).values(membership);
  await check(true);
  // Measure authenticated idle polls independently of the destination size.
  async function measure(count) {
    const options = db.$client.options,
      prior = options.debug;
    let statements = 0;
    options.debug = () => {
      statements++;
    };
    const started = performance.now();
    try {
      const page = await api("cache.listChanges", {
        channelIds: [room],
        cursor,
      });
      const retained = page.upsertPosts.filter(
        (e) => e.post.parent_id === answerId,
      );
      assert.equal(retained.length, count);
      assert.ok(statements > 0);
      t.diagnostic(
        `${count} independent replies: ${statements} SQL statements, ${(performance.now() - started).toFixed(1)} ms`,
      );
      return statements;
    } finally {
      options.debug = prior;
    }
  }
  const single = await measure(1);
  await db.insert(threads).values(
    Array.from({ length: 99 }, (_, i) => ({
      id: randomUUID(),
      rootId: card.id,
      channelId: room,
      parentThreadId: answerId,
      path: [card.id, root, answerId],
      authorId: peer.id,
      isPrivate: false,
      body: `Ordinary follow-up ${i}`,
    })),
  );
  const many = await measure(100);
  assert.ok(
    many <= single + 1,
    `unexpected per-reply lookups: ${single} to ${many}`,
  );
  // Untagged Cloud replies have no enclosing AI root to keep their children
  // out of the offline channel timeline. Only a real outer root belongs there.
  const { agent, connection } = await call("cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  async function command(name, input, bearer) {
    const response = await fetch(`${origin}/api/commands/${name}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 200, name);
    return response.json();
  }
  const { credential } = await command("cloudAgent.connect", {
    code: connection.code,
  });
  const mention = await call("thread.create", {
    channelId: room,
    parentThreadId: safe.id,
    body: `[@Dot](agent://${agent.id}) Confirm today's date.`,
  });
  const { mentions } = await command("cloudAgent.listMentions", {}, credential);
  const requestId = mentions.find((m) => m.threadId === mention.id).requestId;
  await command("cloudAgent.getMentionContext", { requestId }, credential);
  const cloud = await command(
    "thread.replyToAgentMention",
    { requestId, body: "Current date confirmed." },
    credential,
  );
  const ordinary = await api("thread.create", {
    channelId: room,
    parentThreadId: cloud.id,
    body: "Visible cloud follow-up.",
  });
  await device.refresh();
  const prev = entry((await get(peer)).posts, ordinary.id);
  assert.equal(prev.parent_id, cloud.id);
  assert.equal(prev.ai_thread_id, null);
  await call("thread.update", {
    threadId: safe.id,
    body: "Revised top level.",
  });
  const current = await get(peer);
  assert.ok(!entry(current.posts, cloud.id));
  expect(
    "untagged child parent",
    entry(current.posts, ordinary.id)?.parent_id,
    null,
  );
  await device.refresh();
  const jsonl = await readFile(device.file(safe.id), "utf8");
  assert.ok(jsonl.includes(ordinary.body));
  expect("untagged disk ID", jsonl.includes(cloud.id), false);
  const latest = await offlineContext(device, room, null);
  assert.match(latest, /Revised top level/);
  expect(
    "orphan is not an offline root",
    latest.includes(ordinary.body),
    false,
  );
  assert.deepEqual(failures, []);
});
