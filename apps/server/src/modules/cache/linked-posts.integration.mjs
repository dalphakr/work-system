import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { ConversationCache } from "../../../../local/src/conversation-cache.ts";
import { offlineContext } from "../../../../local/src/offline-context.ts";
import { remoteConversation } from "../../../../local/src/side-conversation.ts";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";

async function files(dir) {
  const values = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, item.name);
    values.push(
      item.isDirectory() ? await files(file) : await readFile(file, "utf8"),
    );
  }
  return values.join("\n");
}

test("conversation links in cache, channel notes and imported history follow the reader, even on an idle poll", {
  timeout: 120000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "session-link-access-"));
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
  const outsider = await signup(host, "NeverJoined", workspaceId, secret);
  const witness = await signup(host, "GroupWitness", workspaceId, secret);
  const { id: group } = await call("dm.createGroup", {
    name: "ConfidentialQuorum",
    memberIds: [peer.id, witness.id],
  });
  const { id: room } = await call("channel.create", { name: "ordinary" });
  await call("channel.addMembers", {
    channelId: room,
    memberIds: [peer.id, outsider.id],
  });
  const { id: source } = await call("thread.create", {
    channelId: group,
    body: "Unpublished project title.",
  });
  const references = `[CustodianAlpha](thread://${source} "Unpublished project title.") and [QuorumBeta](channel://${group} "ConfidentialQuorum")`;
  const body = `Visible member text. ${references}. Keep this sentence.`;
  const { id: holder } = await call("thread.create", { channelId: room, body });
  const publicLink = `[Discussion](thread://${holder})`;
  const linkedText = `${publicLink} and [QuorumBeta][room].\n\n[room]: /#/channel/${group} "ConfidentialQuorum"`;
  const mixed = await call("thread.create", {
    channelId: room,
    body: linkedText,
  });
  const { id: card } = await call("thread.share", {
    threadId: source,
    channelId: room,
    body: "Independent card.",
  });
  await call("context.editChannel", {
    channelId: room,
    summary: `Public note. ${references}.`,
  });
  const root = randomUUID(),
    answer = randomUUID();
  for (const [id, kind, text] of [
    [root, "thread", `Public question. ${references}`],
    [answer, "answer", `Agent text. ${references}`],
  ]) {
    await invoke(peer, "thread.syncPrivate", {
      id,
      channelId: room,
      revision: 1,
      kind,
      body: text,
      ...(kind === "thread"
        ? {}
        : { parentThreadId: root, aiThreadId: root, agentName: "Synthetic" }),
    });
  }
  const seen = [];
  const api = (who) => (name, input) => {
    seen.push({ name, channelId: input.channelId });
    return invoke(who, name, input);
  };
  const make = (who) =>
    new ConversationCache(join(dir, who.id), who.id, api(who), workspaceId);
  const device = make(peer),
    never = make(outsider);
  const get = (who) => invoke(who, "cache.exportChannel", { channelId: room });
  const leaks = [];
  function verify(stage, value, visible = false) {
    const content = JSON.stringify(value) ?? "";
    const terms = [
      "CustodianAlpha",
      "QuorumBeta",
      group,
      source,
      "Unpublished project title.",
      "ConfidentialQuorum",
    ];
    const hits = terms.filter((s) => content.includes(s)).length;
    t.diagnostic(
      `${stage}: ${hits}/${terms.length} visible markers (expected ${visible ? terms.length : 0})`,
    );
    if (hits !== (visible ? terms.length : 0)) leaks.push(stage);
  }
  const offline = async (stage) => {
    const cache = new ConversationCache(
      device.baseDir,
      peer.id,
      () => assert.fail("offline must not call the server"),
      workspaceId,
    );
    const channel = await offlineContext(cache, room, null);
    const thread = await offlineContext(cache, room, holder);
    assert.match(thread, /Visible member text/);
    assert.match(thread, /Keep this sentence/);
    assert.match(channel, /Public note/);
    verify(`${stage} offline channel`, channel);
    verify(`${stage} offline thread`, thread);
    verify(`${stage} offline history`, await cache.history(root));
    verify(`${stage} offline roots`, await cache.roots());
  };
  const imported = () => remoteConversation(device, root, room);
  await never.refresh();
  const outsiderPage = await get(outsider);
  verify("never member export", outsiderPage);
  assert.equal(
    outsiderPage.posts.find((e) => e.post.id === holder).post.body,
    "Visible member text. Private conversation and Private conversation. Keep this sentence.",
  );
  assert.equal(
    outsiderPage.context.summary,
    "Public note. Private conversation and Private conversation.",
  );
  verify("never member disk", await files(never.dir));
  const initial = await get(peer);
  verify("authorized export", initial, true);
  assert.equal(initial.posts.find((e) => e.post.id === holder).post.body, body);
  assert.equal(initial.context.summary, `Public note. ${references}.`);
  assert.equal(
    initial.posts.find((e) => e.post.id === card).post.shared_from,
    source,
  );
  await device.refresh();
  verify("authorized JSONL", await readFile(device.file(holder), "utf8"), true);
  verify(
    "authorized assistant",
    (await imported()).messages.find((m) => m.role === "assistant"),
    true,
  );
  await offline("fresh profile");
  const cachedNote = join(await device.channelDirPath(room), "context.md");
  const versions = async () =>
    Promise.all(
      [device.file(holder), cachedNote].map(
        async (path) => (await stat(path)).ino,
      ),
    );
  const unchanged = await versions();
  await device.refresh();
  assert.deepEqual(
    await versions(),
    unchanged,
    "unchanged poll should not replace JSONL or the note",
  );
  const cursor = device.getCursor();
  const poll = async (eligible) => {
    const changes = await invoke(peer, "cache.listChanges", {
      channelIds: [room],
      cursor,
    });
    assert.equal(changes.cursor, cursor);
    assert.deepEqual(changes.resyncChannelIds, []);
    const changed = changes.upsertPosts.find((e) => e.post.id === holder);
    const note = changes.contexts.find((e) => e.channelId === room)?.context;
    verify("change projection", changed, eligible);
    verify("note projection", note, eligible);
    assert.ok(changed && note);
    assert.match(changed.post.body, /Visible member text/);
    assert.match(note.summary, /Public note/);
    const mixedBody = changes.upsertPosts.find((e) => e.post.id === mixed.id)
      ?.post.body;
    assert.equal(
      mixedBody,
      eligible ? linkedText : `${publicLink} and Private conversation.\n\n`,
    );
    assert.ok(!changes.upsertPosts.some((entry) => entry.post.id === card));
    assert.equal(
      changes.sharedChanges.find((sc) => sc.id === card).sharedFrom,
      eligible ? source : null,
    );
    seen.length = 0;
    await device.refresh();
    assert.equal(
      seen.filter(
        (r) => r.name === "cache.exportChannel" && r.channelId === room,
      ).length,
      0,
    );
    verify("refreshed disk", await files(device.dir), eligible);
    verify(
      "refreshed JSONL",
      await readFile(device.file(holder), "utf8"),
      eligible,
    );
    verify(
      "refreshed note",
      await readFile(
        join(await device.channelDirPath(room), "context.md"),
        "utf8",
      ),
      eligible,
    );
    verify(
      "refreshed assistant",
      (await device.history(root)).find((m) => m.role === "assistant"),
      eligible,
    );
    verify("refetched export", await get(peer), eligible);
    const replay = await imported();
    verify(
      "imported assistant",
      replay.messages.find((m) => m.role === "assistant"),
      eligible,
    );
    assert.match(
      replay.messages.find((m) => m.role === "assistant").content[0].text,
      /Agent text/,
    );
    verify("imported question", replay.root.body, eligible);
    assert.equal(
      (await device.history(card))[0].metadata.shared_from,
      eligible ? source : null,
    );
  };
  // Change just the underlying ACL. No workspace sequence or holder edit.
  const [membership] = await db
    .delete(channelMembers)
    .where(
      and(
        eq(channelMembers.userId, peer.id),
        eq(channelMembers.channelId, group),
      ),
    )
    .returning();
  await poll(false);
  await offline("revoked");
  assert.equal(
    (await invoke(outsider, "thread.get", { threadId: holder })).thread.body,
    body,
  );
  await db.insert(channelMembers).values(membership);
  await poll(true);
  await invoke(peer, "channel.leave", { channelId: group });
  await device.refresh();
  verify("ordinary leave", await files(device.dir));
  await call("channel.addMembers", { channelId: group, memberIds: [peer.id] });
  await device.refresh();
  verify("ordinary join", await readFile(device.file(holder), "utf8"), true);
  assert.equal(
    (await call("thread.get", { threadId: holder })).thread.body,
    body,
  );
  assert.deepEqual(leaks, []);

  // A poll rechecks link holders across distinct targets in a batch. A timing
  // sample is diagnostic only. The count excludes no HTTP or account queries.
  const { id: bulk } = await call("channel.create", { name: "linked-letters" });
  const firstPage = await call("cache.exportChannel", { channelId: bulk });
  const createRow = (channelId, body) => {
    const id = randomUUID();
    return {
      id,
      rootId: id,
      channelId,
      body,
      authorId: owner.id,
      isPrivate: false,
      path: [],
    };
  };
  await db
    .insert(threads)
    .values(
      Array.from({ length: 500 }, (_, i) =>
        createRow(bulk, `Independent history ${i}`),
      ),
    );
  async function addHolders(number) {
    const targets = Array.from({ length: number }, () => ({
      id: randomUUID(),
      workspaceId,
      name: randomUUID(),
      type: "group_dm",
      creatorId: owner.id,
    }));
    await db.insert(channels).values(targets);
    await db
      .insert(channelMembers)
      .values(targets.map((ch) => ({ channelId: ch.id, userId: owner.id })));
    const originals = targets.map((ch) => createRow(ch.id, "Discussion"));
    await db.insert(threads).values(originals);
    await db
      .insert(threads)
      .values(
        originals.map((row) =>
          createRow(
            bulk,
            `[Meeting](channel://${row.channelId}) [Discussion](thread://${row.id})`,
          ),
        ),
      );
  }
  const pollBulk = () =>
    call("cache.listChanges", { channelIds: [bulk], cursor: firstPage.cursor });
  async function measured(expected) {
    const options = db.$client.options,
      previous = options.debug;
    let count = 0;
    options.debug = () => {
      count++;
    };
    const start = performance.now();
    try {
      const page = await pollBulk();
      assert.equal(page.cursor, firstPage.cursor);
      assert.deepEqual(page.resyncChannelIds, []);
      assert.equal(page.upsertPosts.length, expected);
      assert.ok(
        page.upsertPosts.every(
          (row) =>
            row.post.body.includes("[Meeting]") &&
            row.post.body.includes("[Discussion]"),
        ),
      );
      assert.ok(count > 0);
      t.diagnostic(
        `${expected} linked holders plus 500 ordinary posts, idle poll: ${count} SQL statements, ${(performance.now() - start).toFixed(1)} ms`,
      );
      return count;
    } finally {
      options.debug = previous;
    }
  }
  await addHolders(1);
  await pollBulk();
  const single = await measured(1);
  await addHolders(99);
  const many = await measured(100);
  assert.ok(many <= single + 2, `per-link checks: ${single} -> ${many}`);
});
