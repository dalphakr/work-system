import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { contextBindings } from "@work-system/db/schema/agent-context-access";
import {
  attachments,
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("delegated raw reads, snippets, previews and lookups respect live answer dependencies", {
  timeout: 120000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "raw delegated reads "));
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
    .values({ id: workspaceId, name: "Delegated reads" });
  const owner = await signup(host, "Reader", workspaceId, secret);
  const peer = await signup(host, "Colleague", workspaceId, secret);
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
  async function channel(name, type = "workspace") {
    const id = randomUUID();
    await db
      .insert(channels)
      .values({ id, workspaceId, name, type, creatorId: owner.id });
    await db
      .insert(channelMembers)
      .values([owner, peer].map((who) => ({ channelId: id, userId: who.id })));
    return id;
  }
  const first = await channel("private-origin", "group_dm"),
    middle = await channel("bridge"),
    last = await channel("destination");
  const post = (channelId, body, parentThreadId) =>
    call("thread.create", { channelId, body, parentThreadId });
  const share = (threadId, channelId, body) =>
    call("thread.share", { threadId, channelId, body });
  const src = await post(first, "Source discussion.");
  const bridge = await share(src.id, middle, "Forwarded discussion.");
  const card = await share(bridge.id, last, "Visible third-party card.");
  const marker = "QuoteZebra427";
  const tag = "AgentFixture427";
  const signal = "LinkFixture427";
  const makeRun = async (channelId, threadId, question) => {
    const { cursor } = await call("context.assemble", { channelId, threadId });
    const root = randomUUID(),
      answerId = randomUUID();
    await call("thread.syncPrivate", {
      id: root,
      channelId,
      kind: "thread",
      parentThreadId: threadId,
      revision: 1,
      body: question,
    });
    const binding = {
      runId: randomUUID(),
      deviceKey: randomBytes(32).toString("hex"),
    };
    await call("agentRun.bind", {
      ...binding,
      threadId: root,
      answerId,
      harness: "codex",
      agentName: tag,
      startedAt: new Date().toISOString(),
      deviceName: "Isolated",
    });
    await call("agentRun.update", {
      ...binding,
      updateSeq: 1,
      contextAccessId: cursor.accessId,
    });
    return {
      root,
      answerId,
      binding,
      complete: (body) =>
        call("agentRun.update", {
          ...binding,
          contextAccessId: cursor.accessId,
          updateSeq: 2,
          body,
          state: "completed",
        }),
    };
  };
  const { root, answerId, complete } = await makeRun(
    last,
    card.id,
    "What changed?",
  );
  await complete(marker);
  await call("thread.publish", { threadId: root, scope: "with_replies" });
  const sibling = await post(last, "Unaffected reply.", root);
  const child = await post(last, "Separate member note.", answerId);
  const link = await post(
    last,
    `Ordinary comment [${signal}](thread://${answerId})`,
  );
  const destination = await channel("public-discussion");
  const copy = await share(answerId, destination, "Reader annotations.");
  const dm = await call("dm.open", { memberId: peer.id });
  const dmCopy = await share(answerId, dm.id, "");
  await call("later.save", { threadId: answerId });
  const fileId = randomUUID();
  await db.insert(attachments).values({
    id: fileId,
    workspaceId,
    uploaderId: owner.id,
    threadId: answerId,
    name: "Proof427.txt",
    size: 1,
    received: 1,
    ready: true,
  });
  const { token } = await call("auth.delegate", { agentId: "fixture-raw" });
  async function tool(name, args = {}, credential = token) {
    const response = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${credential}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    assert.equal(response.status, 200, name);
    const { result } = await response.json();
    const value = JSON.parse(result.content[0].text);
    if (result.isError)
      assert.equal(
        value.error.code,
        "not_found",
        `${name} ${JSON.stringify(value)}`,
      );
    return value;
  }
  const get = (threadId) => tool("get_thread", { threadId });
  const replies = () => tool("thread_listReplies", { threadId: root });
  const timeline = () =>
    tool("thread_listInChannel", { channelId: destination });
  const find = (query) => tool("search_threads", { query });
  const shares = () => tool("thread_listShares", { threadId: answerId });
  const recent = () => tool("agentRun_list", { state: "recent" });
  const latest = async () =>
    (await tool("dm_list")).find((row) => row.id === dm.id).latestPost;
  async function visible() {
    assert.equal((await get(answerId)).thread.body, marker);
    assert.equal(
      (await tool("attachment_get", { id: fileId })).name,
      "Proof427.txt",
    );
    assert.ok((await replies()).threads.some((row) => row.body === marker));
    assert.equal((await get(copy.id)).thread.source.body, marker);
    assert.equal((await timeline()).threads[0].source.body, marker);
    assert.equal((await find(marker)).count, 1);
    assert.equal((await latest()).preview, marker);
    assert.ok((await shares()).some((row) => row.id === dmCopy.id));
    assert.ok((await recent()).runs.some((row) => row.answerId === answerId));
    assert.ok((await get(link.id)).thread.body.includes(signal));
  }
  await visible();
  // An actual run outside the assembled chain reads the quote. Its answer
  // must depend on the same source without publishing any tracking data.
  const another = await channel("independent");
  const anchor = await post(another, "New assignment.");
  const run = await makeRun(another, anchor.id, "Look up this quote.");
  const active = await call("auth.delegate", {
    agentId: "raw-live",
    deviceKey: run.binding.deviceKey,
    run: {
      id: run.binding.runId,
      threadId: run.root,
      answerId: run.answerId,
      tools: [],
    },
  });
  assert.equal(
    (await tool("get_thread", { threadId: answerId }, active.token)).thread
      .body,
    marker,
  );
  // This second returned link is independent of the quoted answer. Only
  // its real target and the displayed post belong in the live binding.
  const linked = await post(another, "Approved source");
  const unrelated = await post(another, "Unrelated sibling");
  const reference = await post(
    another,
    `Read [Approved source](thread://${linked.id})`,
  );
  assert.match(
    (await tool("get_thread", { threadId: reference.id }, active.token)).thread
      .body,
    /Approved source/,
  );
  const [binding] = await db
    .select()
    .from(contextBindings)
    .where(eq(contextBindings.runId, run.binding.runId));
  for (const target of [src.id, linked.id, reference.id])
    assert.ok(binding.toolVersions.some(([id]) => id === target));
  assert.ok(!binding.toolVersions.some(([id]) => id === unrelated.id));
  assert.ok(!JSON.stringify(binding).includes(marker));
  await run.complete("TransitiveQuote427");
  assert.equal((await get(run.answerId)).thread.body, "TransitiveQuote427");
  await db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, first),
        eq(channelMembers.userId, owner.id),
      ),
    );
  async function hidden() {
    for (const response of [
      await get(answerId),
      await get(run.answerId),
      await tool("attachment_get", { id: fileId }),
      await tool("attachment_read", { id: fileId, offset: 0 }),
      await tool("reaction_list", { threadId: answerId }),
      await tool("thread_get", { threadId: answerId }),
      await shares(),
      await tool("thread_listReplies", { threadId: answerId }),
    ])
      assert.equal(response.error?.code, "not_found");
    const direct = await fetch(`${origin}/api/commands/thread.get`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ threadId: answerId }),
    });
    assert.equal(direct.status, 404);
    assert.doesNotMatch(await direct.text(), /QuoteZebra427|AgentFixture427/);
    const thread = await get(root);
    const rows = await replies();
    const found = await find(marker);
    const childHit = await find("Separate");
    const page = await timeline();
    const list = await latest();
    assert.deepEqual(
      rows.threads.map((r) => r.id),
      [sibling.id],
    );
    assert.equal(thread.thread.replyCount, 1);
    assert.equal(found.count, 0);
    assert.deepEqual(found.results, []);
    assert.equal(childHit.results[0].parent, null);
    assert.equal(page.threads[0].body, "Reader annotations.");
    assert.equal(page.threads[0].source, null);
    assert.equal(list.preview, "Shared a thread");
    assert.equal((await get(child.id)).thread.body, "Separate member note.");
    assert.ok((await get(link.id)).thread.body.includes("Ordinary comment"));
    const results = [
      thread,
      rows,
      found,
      childHit,
      page,
      list,
      await get(child.id),
      await get(link.id),
      await recent(),
      await get(copy.id),
      await tool("later_list"),
      await tool("thread_listInChannel", { channelId: last }),
      await tool("thread_listSent"),
      await tool("thread_listFollowed"),
      await tool("notification_list"),
    ];
    for (const [index, result] of results.entries()) {
      assert.ok(!result.error, `projection ${index}`);
      for (const secret of [
        answerId,
        tag,
        marker,
        signal,
        "TransitiveQuote427",
      ])
        assert.ok(
          !JSON.stringify(result).includes(secret),
          `projection ${index} leaked ${secret}`,
        );
    }
    // The member-facing commands still return the original published post.
    assert.equal(
      (await call("thread.get", { threadId: answerId })).thread.body,
      marker,
    );
    assert.equal((await call("search.threads", { query: marker })).count, 1);
  }
  await hidden();
  await db
    .insert(channelMembers)
    .values({ channelId: first, userId: owner.id });
  await visible();
  // Sharing a page must not add one provenance check per displayed card.
  const bulk = await channel("cards");
  await db.insert(threads).values(
    Array.from({ length: 100 }, (_, index) => {
      const id = randomUUID();
      return {
        id,
        rootId: id,
        channelId: bulk,
        authorId: owner.id,
        body: `Public discussion ${index}`,
        path: [],
        isPrivate: false,
        sourceThreadId: answerId,
      };
    }),
  );
  const cards = (limit) =>
    tool("thread_listInChannel", { channelId: bulk, limit });
  async function measure(limit) {
    const options = db.$client.options,
      old = options.debug;
    let statements = 0;
    options.debug = () => {
      statements++;
    };
    const start = performance.now();
    try {
      const page = await cards(limit);
      assert.equal(page.threads.length, limit);
      assert.ok(page.threads.every((r) => r.source?.body === marker));
      assert.ok(statements > 0);
      t.diagnostic(
        `${limit} cards: ${statements} SQL statements, ${(performance.now() - start).toFixed(1)} ms`,
      );
      return statements;
    } finally {
      options.debug = old;
    }
  }
  await cards(1);
  const small = await measure(1),
    large = await measure(100);
  assert.ok(large <= small + 2, `per-card queries: ${small} -> ${large}`);
  await call("thread.update", { threadId: src.id, body: "Updated source." });
  assert.ok((await cards(100)).threads.every((row) => row.source === null));
  await hidden();
  assert.equal(
    (await db.select().from(threads).where(eq(threads.id, answerId)))[0].body,
    marker,
  );
  // No text matching or retroactive removal of an independent member post.
  const authored = await post(last, marker);
  assert.equal((await get(authored.id)).thread.body, marker);
  assert.deepEqual(
    (await find(marker)).results.map((r) => r.id),
    [authored.id],
  );

  // The destination is independent. The only group-DM evidence used by this
  // answer comes from a channel link in a raw, run-bound MCP tool result.
  const readRoom = await channel("work-queue");
  const sourceRoom = await channel("instructions");
  const ticket = await post(readRoom, "Current request.");
  const label = "QuorumLabel827";
  const labelPost = await post(
    sourceRoom,
    `See [${label}](channel://${first} "QuorumTitle827").`,
  );
  const threadPost = await post(
    sourceRoom,
    `See [ThreadLabel827](thread://${src.id} "ThreadTitle827").`,
  );
  const linkedRun = async () => {
    const task = await makeRun(readRoom, ticket.id, "Read the instructions.");
    const delegated = await call("auth.delegate", {
      agentId: "linked-live",
      deviceKey: task.binding.deviceKey,
      run: {
        id: task.binding.runId,
        threadId: task.root,
        answerId: task.answerId,
        tools: [],
      },
    });
    return {
      ...task,
      get: async (id) =>
        (await tool("get_thread", { threadId: id }, delegated.token)).thread
          .body,
    };
  };
  const reader = await linkedRun();
  assert.ok((await reader.get(labelPost.id)).includes(label));
  await reader.complete("DependentQuote827");
  const channelCache = async () =>
    (await call("cache.exportChannel", { channelId: readRoom })).posts.find(
      (row) => row.post.id === reader.answerId,
    )?.post.body;
  assert.equal(await channelCache(), "DependentQuote827");
  await db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, first),
        eq(channelMembers.userId, owner.id),
      ),
    );
  const blocked = await linkedRun();
  const denied = [
    await blocked.get(labelPost.id),
    await blocked.get(threadPost.id),
  ];
  t.diagnostic(
    `Revoked channel-only MCP answer still cached: ${!!(await channelCache())}. Hidden IDs visible: ${denied.some((text) => text.includes(first) || text.includes(src.id))}.`,
  );
  assert.equal(await channelCache(), undefined);
  assert.deepEqual(denied, [
    "See Private conversation.",
    "See Private conversation.",
  ]);
  assert.ok(
    (await call("thread.get", { threadId: labelPost.id })).thread.body.includes(
      label,
    ),
  );
  assert.equal((await find(label)).count, 0);
  await db
    .insert(channelMembers)
    .values({ channelId: first, userId: owner.id });
  assert.equal(await channelCache(), "DependentQuote827");
  assert.ok((await blocked.get(labelPost.id)).includes(label));
  assert.ok((await blocked.get(threadPost.id)).includes("ThreadLabel827"));
});
