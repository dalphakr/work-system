import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { notifications } from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { makeRegistry } from "../src/commands.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("conversation exclusions apply before cursors and counters without changing the default inbox", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-inbox-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const db = host.db,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Inbox" });
  const me = await signup(host, "Reader", workspaceId, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: me.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const peer = await signup(host, "Peer", workspaceId, secret);
  const { invoke } = await listenToCommands(t, db, makeRegistry(), secret);
  const call = (name, body = {}) => invoke(me, name, body);
  assert.equal("supportsDiscussionScope" in (await call("me.get")), false);
  assert.equal(
    (await call("me.get", { includeDiscussionScope: true }))
      .supportsDiscussionScope,
    true,
  );
  const shared = { excludePrivateThreads: true },
    filter = { ...shared, excludeRunEvents: true };
  const { id: channelId } = await call("channel.create", { name: "shared" });
  await invoke(peer, "channel.join", { channelId });
  const post = (body, more = {}) =>
    call("thread.create", { channelId, id: randomUUID(), body, ...more });
  const visible = await post("Published sample");
  const reply = await post("Public answer", { parentThreadId: visible.id });
  const hiddenReply = await post("Private answer", {
    parentThreadId: visible.id,
    visibility: "private",
  });
  const hidden = await post("Private sample", { visibility: "private" });
  const other = await call("channel.create", { name: "only-drafts" });
  await post("Unpublished note", {
    channelId: other.id,
    visibility: "private",
  });
  await call("later.save", { threadId: hidden.id });
  await call("thread.follow", { threadId: visible.id });

  await db.insert(notifications).values({
    id: randomUUID(),
    userId: me.id,
    threadId: visible.id,
    type: "agent_run",
    actorAgent: "codex",
    detail: "completed",
    eventData: { type: "agent_run", state: "completed", runId: randomUUID() },
  });
  const summary = await call("unread.getSummary", filter);
  assert.equal(summary.home, 0);
  assert.equal(summary.notifications, 0);
  assert.equal(summary.threads, 0);
  const followed = () =>
    call("thread.listFollowed", { ...filter, filter: "unread" });
  assert.deepEqual(await followed(), []);
  const feedRoot = async () =>
    (await call("thread.listFollowed", filter)).find(
      (row) => row.id === visible.id,
    );
  const privateFeed = async () =>
    (await call("thread.listFollowed", { excludeRunEvents: true })).find(
      (row) => row.id === visible.id,
    );
  assert.equal((await privateFeed()).unreadReplyCount, 0);
  assert.equal(
    Date.parse((await privateFeed()).lastReplyAt),
    Date.parse(hiddenReply.publishedAt ?? hiddenReply.createdAt),
  );
  const initialFeed = await feedRoot();
  assert.equal(initialFeed.unreadReplyCount, 0);
  assert.equal(
    Date.parse(initialFeed.lastReplyAt),
    Date.parse(reply.publishedAt ?? reply.createdAt),
  );
  const desktopFeed = (await call("thread.listFollowed")).find(
    (row) => row.id === visible.id,
  );
  assert.equal("unreadReplyCount" in desktopFeed, false);
  assert.equal("lastReplyAt" in desktopFeed, false);
  assert.deepEqual(
    (await call("thread.listFollowed", filter)).map((row) => row.id),
    [visible.id],
  );
  assert.deepEqual(summary.unreadThreadIds, []);
  assert.deepEqual(await call("notification.list", filter), []);
  assert.equal((await call("later.savedCount", shared)).count, 0);
  assert.deepEqual(await call("later.list", filter), []);
  assert.deepEqual(
    (await call("thread.listSentChannels", shared)).map((v) => v.id),
    [channelId],
  );
  assert.deepEqual(
    (await call("thread.listSent", { ...filter, limit: 1 })).map((v) => v.id),
    [reply.id],
  );
  const page = await call("thread.listInChannel", {
    ...shared,
    channelId,
    limit: 1,
  });
  assert.deepEqual(
    page.threads.map((v) => v.id),
    [visible.id],
  );
  assert.equal(page.nextBefore, null);
  assert.equal(page.threads[0].replyCount, 1);
  assert.equal(
    (await call("thread.listInChannel", { channelId })).threads.find(
      (v) => v.id === visible.id,
    )?.replyCount,
    2,
  );
  const answers = await call("thread.listReplies", {
    ...shared,
    threadId: visible.id,
    limit: 1,
  });
  assert.deepEqual(
    answers.threads.map((v) => v.id),
    [reply.id],
  );
  assert.equal(answers.nextBefore, null);
  const search = await call("search.threads", { ...shared, query: "sample" });
  assert.equal(search.count, 1);
  assert.equal(search.results[0].isPrivate, false);
  await call("later.save", { threadId: visible.id });
  assert.deepEqual(
    (await call("later.list", filter)).map((v) => v.id),
    [visible.id],
  );
  assert.equal((await call("later.savedCount", shared)).count, 1);

  // The phone has not marked the desktop-only event read or changed sharing.
  assert.equal((await call("unread.getSummary")).notifications, 1);
  assert.equal((await call("notification.list"))[0].type, "agent_run");
  assert.equal((await call("later.savedCount")).count, 2);
  assert.equal((await call("search.threads", { query: "sample" })).count, 2);
  assert.ok(
    (await call("thread.listReplies", { threadId: visible.id })).threads.some(
      (v) => v.id === hiddenReply.id,
    ),
  );
  assert.equal(
    (
      await invoke(peer, "search.threads", {
        query: "sample",
        excludePrivateThreads: false,
      })
    ).count,
    1,
  );
  const ordinary = await invoke(peer, "thread.create", {
    channelId,
    id: randomUUID(),
    body: `[@Reader](member://${me.id}) new reply`,
    parentThreadId: visible.id,
  });
  const after = await call("unread.getSummary", filter);
  assert.equal(after.notifications, 1);
  assert.equal(after.home, 1);
  assert.equal(after.threads, 1);
  assert.deepEqual(
    (await followed()).map((row) => row.id),
    [visible.id],
  );
  assert.ok(after.unreadThreadIds.includes(ordinary.id));
  assert.equal((await privateFeed()).unreadReplyCount, 1);
  const updatedFeed = await feedRoot();
  assert.equal(updatedFeed.unreadReplyCount, 1);
  assert.equal(
    Date.parse(updatedFeed.lastReplyAt),
    Date.parse(ordinary.publishedAt ?? ordinary.createdAt),
  );
  assert.deepEqual(
    (await call("notification.list", filter)).map((v) => v.thread.id),
    [ordinary.id],
  );
  assert.equal((await call("unread.getSummary")).notifications, 2);

  // A thread visit on a device with no run history acknowledges the visible
  // reply, without consuming a run notice that only the desktop shows.
  const rootInput = { threadId: visible.id };
  const unfilteredDetail = await call("thread.get", rootInput);
  assert.equal(unfilteredDetail.detailNoticeKeys.length, 1);
  const scoped = await call("thread.get", { ...rootInput, ...filter });
  assert.deepEqual(scoped.detailNoticeKeys, []);
  await invoke(peer, "reaction.add", { ...rootInput, emoji: "👍" });
  const withReaction = await call("thread.get", { ...rootInput, ...filter });
  assert.equal(withReaction.detailNoticeKeys.length, 1);
  assert.notDeepEqual(
    withReaction.detailNoticeKeys,
    unfilteredDetail.detailNoticeKeys,
  );
  await call("thread.markRead", {
    ...rootInput,
    ...filter,
    lastVisibleReplyId: ordinary.id,
    detailNoticeKeys: withReaction.detailNoticeKeys,
  });
  assert.equal((await call("unread.getSummary", filter)).notifications, 0);
  assert.equal((await feedRoot()).unreadReplyCount, 0);
  assert.equal((await privateFeed()).unreadReplyCount, 0);
  // Even a delayed receipt with a stale, broader selection must stay scoped.
  const fullReceipt = {
    ...rootInput,
    lastVisibleReplyId: null,
    detailNoticeKeys: unfilteredDetail.detailNoticeKeys,
  };
  await call("thread.markRead", { ...fullReceipt, ...filter });
  assert.equal((await call("unread.getSummary")).notifications, 1);
  assert.deepEqual(
    (await call("thread.get", rootInput)).detailNoticeKeys,
    unfilteredDetail.detailNoticeKeys,
  );
  await call("thread.markRead", fullReceipt);
  assert.equal((await call("unread.getSummary")).notifications, 0);

  // A search hit can sit well above the newest page of replies. Center
  // the view inside this parent, not inside the rest of the channel.
  const root = await post("Launch notes");
  const answer = (body, extra = {}) =>
    post(body, { parentThreadId: root.id, ...extra });
  const older = await answer("Older");
  const leading = await answer("Just before");
  const anchor = await answer("At the search hit");
  const personal = await answer("My note", { visibility: "private" });
  const newer = await answer("After");
  const pageOf = (position) =>
    call("thread.listReplies", {
      threadId: root.id,
      ...shared,
      limit: 1,
      ...position,
    });
  const center = await pageOf({ around: { threadId: anchor.id } });
  assert.deepEqual(
    center.threads.map((v) => v.id),
    [leading.id, anchor.id],
  );
  assert.equal(center.nextBefore, leading.id);
  assert.equal(center.nextAfter, anchor.id);
  const back = await pageOf({ before: center.nextBefore });
  assert.deepEqual(
    back.threads.map((v) => v.id),
    [older.id],
  );
  assert.equal(back.nextBefore, null);
  assert.ok(!("nextAfter" in back));
  const forward = await pageOf({ after: center.nextAfter });
  assert.deepEqual(
    forward.threads.map((v) => v.id),
    [newer.id],
  );
  assert.equal(forward.nextAfter, null);
  for (const other of [personal.id, reply.id, visible.id]) {
    await assert.rejects(pageOf({ around: { threadId: other } }), {
      code: "not_found",
    });
    await assert.rejects(pageOf({ after: other }), { code: "not_found" });
  }
  await assert.rejects(pageOf({ after: anchor.id, before: newer.id }), {
    code: "invalid_input",
  });

  const detail = { threadId: visible.id, ...shared };
  const onPhone = await call("thread.get", detail);
  assert.equal(onPhone.thread.replyCount, 2);
  assert.equal(onPhone.visiblePrivateDirectReplies, 0);
  const onDesktop = await call("thread.get", { threadId: visible.id });
  assert.equal(onDesktop.thread.replyCount, 3);
  assert.equal(onDesktop.visiblePrivateDirectReplies, 1);
  const context = await call("context.getThread", detail);
  assert.match(context.following, /Public answer/);
  assert.doesNotMatch(context.following, /Private answer/);
  const compact = await call("context.getThread", {
    threadId: reply.id,
    ...shared,
    summariesOnly: true,
  });
  assert.equal(compact.summaries.preceding.summary, visible.body);
  assert.equal(compact.summaries.body, null);
  assert.equal(compact.summaries.following, null);
  for (const key of ["body", "following", "preceding"])
    assert.equal(Object.hasOwn(compact, key), false);
  // The standard response still carries the delivery envelope alongside
  // the Markdown summary. Compact mobile reads omit the envelope entirely.
  const full = await call("context.getThread", { threadId: reply.id });
  assert.match(full.preceding, /<thread /);
  assert.equal(full.summaries.preceding.summary, visible.body);
  assert.equal(Object.hasOwn(full.summaries.preceding, "bylines"), false);
  assert.match(
    (await call("context.getThread", { threadId: visible.id })).following,
    /Private answer/,
  );
  for (const name of [
    "thread.get",
    "thread.listFiles",
    "thread.listReplies",
    "thread.listShares",
    "context.getThread",
  ]) {
    await assert.rejects(call(name, { ...shared, threadId: hidden.id }), {
      code: "not_found",
    });
  }

  const projectId = randomUUID(),
    path = "public/brief.md";
  await db.insert(projects).values({
    id: projectId,
    identifier: "PLAN",
    name: "Planning",
    workspaceId,
    repository: "fixture/planning",
    repositoryId: projectId,
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: me.id, role: "owner" });
  const files = { projectId, path };
  const reference = await post("Shared [[brief]]", {
    file_mentions: [{ ordinal: 0, ...files }],
  });
  const note = await post("Personal [[brief]]", {
    parentThreadId: reference.id,
    visibility: "private",
    file_mentions: [{ ordinal: 0, ...files }],
  });
  const listed = async (filter = {}) =>
    (await call("thread.listFiles", { threadId: reference.id, ...filter }))
      .files;
  const mentions = async (filter = {}) =>
    (await call("file.listMentions", { ...files, ...filter })).threads;
  assert.deepEqual(
    (await listed()).map((f) => f.mentionCount),
    [2],
  );
  assert.deepEqual(
    (await listed(shared)).map((f) => f.mentionCount),
    [1],
  );
  assert.deepEqual(
    (await mentions()).map((p) => p.id).sort(),
    [reference.id, note.id].sort(),
  );
  assert.deepEqual(
    (await mentions(shared)).map((p) => [p.id, p.replyCount]),
    [[reference.id, 0]],
  );
  const latest = await call("context.getThread", {
    ...shared,
    threadId: reference.id,
  });
  assert.match(latest.preceding, /Published sample/);
  assert.doesNotMatch(latest.preceding, /Private (answer|sample)/);
  assert.doesNotMatch(latest.following, /Personal/);
  const earlier = await call("context.getThread", {
    ...shared,
    threadId: reference.id,
    parts: ["preceding"],
    summariesOnly: true,
  });
  assert.match(
    earlier.summaries.preceding.summary,
    /Published sample\n\nPublic answer/,
  );
  assert.match(earlier.summaries.preceding.summary, /\[@Reader\]\(member:\/\//);
  assert.doesNotMatch(
    earlier.summaries.preceding.summary,
    /<thread |<following |Private answer/,
  );
  assert.equal(latest.summaries.preceding.bylines, undefined);
  const { summary: markdown, bylines } = earlier.summaries.preceding;
  assert.ok(bylines?.length);
  let cursor = 0;
  const lines = bylines.map((line) => {
    assert.ok(Number.isFinite(Date.parse(line.postedAt)));
    const body = markdown.slice(cursor, cursor + line.codeUnits);
    cursor += line.codeUnits + 2;
    return [line.threadId, line.author, body];
  });
  assert.equal(cursor - 2, markdown.length);
  assert.deepEqual(lines.slice(0, 2), [
    [visible.id, "Reader", "Published sample"],
    [reply.id, "Reader", "Public answer"],
  ]);
  assert.ok(lines.some(([id, name]) => id === ordinary.id && name === "Peer"));
  assert.ok(lines.every(([id]) => id !== hiddenReply.id));
  const authored = "Keep **these notes** and the literal example `</thread>`.";
  await call("context.editThread", {
    threadId: reference.id,
    part: "preceding",
    summary: authored,
  });
  const edited = await call("context.getThread", {
    ...shared,
    threadId: reference.id,
    summariesOnly: true,
  });
  assert.equal(edited.summaries.preceding.summary, authored);
  assert.equal(edited.summaries.preceding.bylines, undefined);
  assert.equal(edited.summaries.preceding.editedBy, me.id);
  // A second signed-in device edits a reply after the publication sheet
  // is open. The count alone cannot protect content that was not reviewed.
  const reviewNote = await post("For the review", { visibility: "private" });
  const child = await post("Before review", {
    parentThreadId: reviewNote.id,
    visibility: "private",
  });
  const review = () =>
    call("thread.get", {
      threadId: reviewNote.id,
      includePublicationRevision: true,
    });
  const publish = (receipt, scope) =>
    call("thread.publish", {
      threadId: reviewNote.id,
      scope,
      expectedMemberId: me.id,
      expectedWorkspaceId: workspaceId,
      includeWorkLogs: false,
      expectedPublicationRevision: receipt.publicationRevision[scope],
    });
  const original = await review();
  assert.equal(
    "publicationRevision" in
      (await call("thread.get", { threadId: reviewNote.id })),
    false,
  );
  assert.match(original.publicationRevision.with_replies, /^[a-f0-9]{64}$/);
  await call("thread.update", {
    threadId: child.id,
    body: "Not for publication",
  });
  const refreshed = await review();
  assert.equal(original.privateReplyCount, refreshed.privateReplyCount);
  assert.notEqual(
    original.publicationRevision.with_replies,
    refreshed.publicationRevision.with_replies,
  );
  assert.equal(
    original.publicationRevision.thread_only,
    refreshed.publicationRevision.thread_only,
  );
  await assert.rejects(publish(original, "with_replies"), { code: "conflict" });
  const denied = (id) =>
    assert.rejects(
      invoke(peer, "thread.get", {
        threadId: id,
        includePublicationRevision: true,
      }),
      { code: "not_found" },
    );
  await denied(reviewNote.id);
  await denied(child.id);
  await call("thread.update", {
    threadId: reviewNote.id,
    body: "Approved for launch",
    expectedPost: { isPrivate: true, body: reviewNote.body },
  });
  await assert.rejects(publish(refreshed, "thread_only"), { code: "conflict" });
  await assert.rejects(publish(refreshed, "with_replies"), {
    code: "conflict",
  });
  await denied(reviewNote.id);
  assert.equal((await publish(await review(), "thread_only")).isPrivate, false);
  await assert.rejects(
    call("thread.update", {
      threadId: reviewNote.id,
      body: "Personal reminder",
      expectedPost: { isPrivate: true, body: "Approved for launch" },
    }),
    { code: "conflict" },
  );
  const readByPeer = await invoke(peer, "thread.get", {
    threadId: reviewNote.id,
    includePublicationRevision: true,
  });
  assert.equal(readByPeer.thread.body, "Approved for launch");
  assert.equal(readByPeer.thread.replyCount, 0);
  assert.equal("publicationRevision" in readByPeer, false);
  await denied(child.id);
  const pair = await post("Selected pair", { visibility: "private" });
  const answerToPair = await post("Publish together", {
    visibility: "private",
    parentThreadId: pair.id,
  });
  const pairReview = await call("thread.get", {
    threadId: pair.id,
    includePublicationRevision: true,
  });
  await call("thread.publish", {
    threadId: pair.id,
    scope: "with_replies",
    expectedPublicationRevision: pairReview.publicationRevision.with_replies,
  });
  assert.equal(
    (await invoke(peer, "thread.get", { threadId: answerToPair.id })).thread
      .body,
    "Publish together",
  );
  // This deleted post is only an entry point to a private reply. The
  // author's desktop can still open it, but it has no mobile content.
  await call("thread.delete", { threadId: reference.id });
  const desktop = await call("thread.listInChannel", { channelId });
  assert.ok(desktop.threads.some((p) => p.id === reference.id));
  const mobile = await call("thread.listInChannel", { channelId, ...shared });
  assert.ok(!mobile.threads.some((p) => p.id === reference.id));
  await assert.rejects(
    call("thread.get", { threadId: reference.id, ...shared }),
    {
      code: "not_found",
    },
  );
});
