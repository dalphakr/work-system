import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  delegatedSessions,
  events,
  members,
  modelUsage,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { threadContexts } from "@work-system/db/schema/context";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { mcpResponse } from "../../mcp.js";
import { postThread } from "../conversations/threads.js";
import { firstLine } from "./first-line.ts";
import { refreshPending, startContextJobs } from "./jobs.js";

test("M-09 reads the first rendered block and caps user-perceived characters", () => {
  for (const [source, expected] of [
    ["# **첫 줄** ~~수정~~\n\n둘째 블록", "첫 줄 수정"],
    ["> - **항목**\n> - 다음 항목", "항목"],
    ["![원본](example.png) 뒤 본문", "Image"],
    ["~~~js\nconsole.log(1)\n~~~", "Code"],
    ["`code` more", "Code"],
    ["가".repeat(80), "가".repeat(80)],
    ["👩‍💻".repeat(81), `${"👩‍💻".repeat(79)}…`],
  ])
    assert.equal(firstLine(source), expected);
});

test("context summaries, incremental handoff and delegated reads respect conversation access", {
  timeout: 300000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws context "));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  let fail = false;
  let duringCall;
  let editedDuringCall = false;
  const prompts = [];
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(req.headers.authorization, "Bearer context-fixture");
    const prompt = JSON.parse(Buffer.concat(chunks).toString()).messages[0]
      .content;
    prompts.push(prompt);
    if (duringCall && prompt.includes("second day")) {
      const hook = duringCall;
      duringCall = undefined;
      editedDuringCall = await Promise.race([
        hook().then(() => true),
        new Promise((resolve) => setTimeout(resolve, 5000, false)),
      ]);
    }
    res.writeHead(fail ? 503 : 200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "Controlled public summary." } }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }),
    );
  });
  await new Promise((done) => provider.listen(0, "127.0.0.1", done));
  const connection = await openDatabase(dir);
  const db = connection.db;
  t.after(async () => {
    await connection.close();
    await new Promise((resolve) => provider.close(resolve));
    await rm(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
  });
  const reg = makeRegistry();
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Context fixture" })
    .returning();
  const actor = (role) => ({
    workspaceId: workspace.id,
    memberId: randomUUID(),
    role,
  });
  const a = actor("owner"),
    b = actor("member"),
    c = actor("member");
  for (const person of [a, b, c]) {
    await db.insert(user).values({
      id: person.memberId,
      name: person.role,
      email: `${person.memberId}@example.test`,
    });
    await db.insert(members).values({
      id: person.memberId,
      workspaceId: workspace.id,
      role: person.role,
    });
  }
  const call = (who, name, input) =>
    db.transaction((tx) => reg.commands.get(name).run(input, context(tx, who)));
  const make = async (name, extra = {}) => {
    const [ch] = await db
      .insert(channels)
      .values({
        id: randomUUID(),
        name,
        type: "workspace",
        creatorId: a.memberId,
        workspaceId: workspace.id,
        ...extra,
      })
      .returning();
    await db
      .insert(channelMembers)
      .values({ channelId: ch.id, userId: a.memberId });
    return ch;
  };
  const chan = await make("Design");
  await call(a, "workspace_model.set", {
    modelId: "fixture",
    alias: "Context",
    apiKey: "context-fixture",
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
  });
  await db
    .insert(channelMembers)
    .values({ channelId: chan.id, userId: b.memberId });
  const post = (who, channelId, body, extra = {}) =>
    db.transaction((tx) =>
      postThread(context(tx, who), { channelId, body, ...extra }),
    );
  const root = await post(a, chan.id, "Decision: ship the draft.");
  const _before = await post(b, chan.id, "An earlier public note.", {
    parentThreadId: root.id,
  });
  const privateA = await post(a, chan.id, "owner-only fixture: draft", {
    parentThreadId: root.id,
    isPrivate: true,
  });
  await post(a, chan.id, "owner-only fixture: answer", {
    parentThreadId: privateA.id,
    isPrivate: true,
    agentPostKind: "answer",
    authorAgent: "tester",
  });
  const privateB = await post(b, chan.id, "member-only fixture: note", {
    parentThreadId: root.id,
    isPrivate: true,
  });
  const assembly = await call(a, "context.assemble", { threadId: privateA.id });
  assert.match(assembly.context, /Decision: ship/);
  assert.match(assembly.context, /earlier public/);
  assert.match(assembly.context, /owner-only fixture: answer/);
  assert.doesNotMatch(assembly.context, /member-only fixture/);
  assert.equal(assembly.composition.characters, assembly.context.length);
  await assert.rejects(
    call(b, "context.getThread", { threadId: privateA.id }),
    (e) => e.code === "not_found",
  );
  const bctx = await call(b, "context.assemble", { threadId: root.id });
  assert.match(bctx.context, /member-only fixture/);
  assert.doesNotMatch(bctx.context, /owner-only fixture/);
  await post(a, chan.id, "Fresh reply", {
    parentThreadId: privateA.id,
    isPrivate: true,
  });
  const diff = await call(a, "context.assemble", {
    threadId: privateA.id,
    since: assembly.asOf,
    cursor: assembly.cursor,
    agentId: "tester",
  });
  assert.match(diff.context, /Fresh reply/);
  assert.doesNotMatch(
    diff.context,
    /Decision: ship|owner-only fixture: answer/,
  );
  await assert.rejects(
    call(c, "context.editChannel", { channelId: chan.id, summary: "guest" }),
    (e) => e.code === "forbidden",
  );
  await call(a, "context.editChannel", {
    channelId: chan.id,
    summary: "Hand-edited context",
  });
  assert.equal(
    (await call(b, "context.getChannel", { channelId: chan.id })).summary,
    "Hand-edited context",
  );
  const res = await call(a, "context.refresh", { channelId: chan.id });
  assert.equal(res.state, "ready");
  assert.ok(
    prompts.some(
      (p) => p.includes("Hand-edited context") && p.includes("Decision: ship"),
    ),
  );
  assert.ok(
    prompts.every(
      (p) =>
        !p.includes("owner-only fixture") && !p.includes("member-only fixture"),
    ),
  );
  const tail = await post(a, chan.id, "Uncovered event.");
  const info = await call(b, "context.getChannel", { channelId: chan.id });
  assert.deepEqual(
    info.events.map((e) => e.threadId),
    [tail.id],
  );
  await call(a, "thread.update", {
    threadId: tail.id,
    body: "**최신 첫 줄**\n\n이벤트에서 숨길 둘째 블록",
  });
  const latest = await call(b, "context.getChannel", { channelId: chan.id });
  assert.equal(
    latest.events.find((e) => e.threadId === tail.id).preview,
    "최신 첫 줄",
  );
  await call(a, "thread.delete", { threadId: tail.id });
  const deleted = (
    await call(b, "context.getChannel", { channelId: chan.id })
  ).events.filter((e) => e.threadId === tail.id);
  assert.deepEqual(
    deleted.map((e) => [e.action, e.preview, e.title]),
    [
      ["posted", "", null],
      ["deleted", "", null],
    ],
  );
  const picture = randomUUID();
  await call(a, "attachment.upload", {
    id: picture,
    name: "image.png",
    size: 8,
    offset: 0,
    data: "iVBORw0KGgo=",
  });
  const imagePost = await post(a, chan.id, `[첨부](attachment://${picture})`);
  assert.equal(
    (await call(b, "context.getChannel", { channelId: chan.id })).events.find(
      (e) => e.threadId === imagePost.id,
    ).preview,
    "Image",
  );
  const attachmentId = randomUUID();
  await call(a, "attachment.upload", {
    id: attachmentId,
    name: "결정.pdf",
    size: 3,
    offset: 0,
    data: "YWJj",
  });
  const filePost = await post(
    a,
    chan.id,
    `[표시 문구](attachment://${attachmentId}) 추가 설명`,
  );
  assert.equal(
    (await call(b, "context.getChannel", { channelId: chan.id })).events.find(
      (e) => e.threadId === filePost.id,
    ).preview,
    "결정.pdf",
  );
  const sharedChannel = await make("Attachment references");
  await db
    .insert(channelMembers)
    .values({ channelId: sharedChannel.id, userId: b.memberId });
  const sharedId = randomUUID(),
    aiRoot = randomUUID(),
    primary = randomUUID(),
    secondary = randomUUID();
  const refBody = `[Document](attachment://${sharedId})`;
  const sync = (id, kind, body, parentThreadId) =>
    call(a, "thread.syncPrivate", {
      id,
      kind,
      body,
      parentThreadId,
      channelId: sharedChannel.id,
      revision: 1,
    });
  await call(a, "attachment.upload", {
    id: sharedId,
    name: "original.pdf",
    data: "YWJj",
    size: 3,
    offset: 0,
  });
  await sync(aiRoot, "thread", "Original session");
  await sync(primary, "prompt", refBody, aiRoot);
  await sync(secondary, "answer", refBody, aiRoot);
  const copied = await post(b, sharedChannel.id, refBody);
  await call(a, "thread.publish", { threadId: aiRoot });
  const activity = async () =>
    (await call(b, "context.getChannel", { channelId: sharedChannel.id }))
      .events;
  assert.equal(
    (await activity()).find((e) => e.threadId === primary),
    undefined,
  );
  assert.equal(
    (await activity()).find((e) => e.threadId === copied.id).preview,
    "Document",
  );
  await call(a, "thread.publish", { threadId: secondary });
  const visibleRefs = await activity();
  assert.equal(
    visibleRefs.find((e) => e.threadId === secondary).preview,
    "original.pdf",
  );
  assert.equal(
    visibleRefs.find((e) => e.threadId === primary),
    undefined,
  );
  assert.equal(
    visibleRefs.find((e) => e.threadId === copied.id).preview,
    "Document",
  );
  await call(a, "thread.delete", { threadId: secondary });
  assert.ok((await activity()).every((e) => e.preview !== "original.pdf"));
  await call(a, "thread.delete", { threadId: root.id });
  assert.equal(
    (await call(b, "context.getChannel", { channelId: chan.id })).summary,
    "",
  );
  const long = await post(a, chan.id, "Long public body. ".repeat(780));
  for (let i = 0; i < 32; i++)
    await post(b, chan.id, `Reply ${i}`, { parentThreadId: long.id });
  await call(a, "context.getThread", { threadId: long.id });
  assert.ok(
    (await db.select().from(threadContexts)).some(
      (t) => t.threadId === long.id && t.bodySummary && t.followingSummary,
    ),
  );
  const manual = await call(b, "context.editThread", {
    threadId: long.id,
    part: "body",
    summary: "Human-edited body summary.",
  });
  assert.equal(manual.editedBy, b.memberId);
  const savedPart = await call(a, "context.getThread", {
    threadId: long.id,
    parts: ["body"],
  });
  assert.equal(savedPart.summaries.body.summary, manual.summary);
  assert.equal(savedPart.following, undefined);
  // A delayed confirmation belongs to one exact edit. A different edit or
  // a retry after a successful reset must never clear another summary.
  for (const reset of [
    { ...manual, summary: "An older version." },
    { ...manual, editedBy: a.memberId },
    { ...manual, updatedAt: new Date(0).toISOString() },
  ]) {
    await assert.rejects(
      call(a, "context.editThread", { threadId: long.id, part: "body", reset }),
      (e) => e.code === "summary_changed" && e.status === 409,
    );
  }
  assert.equal(
    (
      await call(a, "context.getThread", {
        threadId: long.id,
        parts: ["body"],
        summariesOnly: true,
      })
    ).summaries.body.summary,
    manual.summary,
  );
  await assert.rejects(
    call(c, "context.editThread", {
      threadId: long.id,
      part: "body",
      summary: "guest",
    }),
    (e) => e.code === "forbidden",
  );
  // 04 8-14 (2~4), completion 28: the earlier context is saved, edited for one
  // post and the posts below it, reports later source changes, and resets.
  const topic = await post(a, chan.id, "Topic body for edits.");
  const replyX = await post(b, chan.id, "Reply X", {
    parentThreadId: topic.id,
  });
  const replyY = await post(a, chan.id, "Reply Y", {
    parentThreadId: topic.id,
  });
  const underX = await post(a, chan.id, "Under X", {
    parentThreadId: replyX.id,
  });
  const builtEarlier = await call(b, "context.getThread", {
    threadId: replyX.id,
    parts: ["preceding"],
  });
  assert.match(
    builtEarlier.summaries.preceding.summary,
    /Topic body for edits/,
  );
  assert.equal(builtEarlier.summaries.preceding.editedBy, null);
  assert.equal(builtEarlier.summaries.preceding.changesSinceEdit, 0);
  assert.ok(builtEarlier.summaries.preceding.sources.includes(topic.id));
  const [savedEarlier] = await db
    .select()
    .from(threadContexts)
    .where(eq(threadContexts.threadId, replyX.id));
  assert.match(savedEarlier.preceding, /Topic body for edits/);
  assert.ok(savedEarlier.precedingBuiltAt);
  await assert.rejects(
    call(c, "context.editThread", {
      threadId: replyX.id,
      part: "preceding",
      summary: "guest",
    }),
    (e) => e.code === "forbidden",
  );
  const editedEarlier = await call(b, "context.editThread", {
    threadId: replyX.id,
    part: "preceding",
    summary: "Edited earlier: B corrected the topic.",
  });
  assert.equal(editedEarlier.editedBy, b.memberId);
  const xRun = await call(a, "context.assemble", { threadId: replyX.id });
  assert.match(xRun.context, /Edited earlier: B corrected the topic\./);
  // The events list still shows the topic. The edit replaces the earlier part.
  const earlierPart = (context) =>
    context.match(/<preceding>[\s\S]*?<\/preceding>/)?.[0] ?? "";
  assert.doesNotMatch(earlierPart(xRun.context), /Topic body for edits/);
  assert.doesNotMatch(xRun.context, /changed_after_edit/);
  assert.match(
    (await call(a, "context.assemble", { threadId: underX.id })).context,
    /Edited earlier: B corrected the topic\./,
  );
  const yRun = await call(a, "context.assemble", { threadId: replyY.id });
  assert.doesNotMatch(yRun.context, /Edited earlier/);
  assert.match(yRun.context, /Topic body for edits/);
  await call(a, "thread.update", {
    threadId: topic.id,
    body: "Topic body changed after the edit.",
  });
  const afterChange = await call(a, "context.getThread", {
    threadId: replyX.id,
    parts: ["preceding"],
  });
  assert.equal(afterChange.summaries.preceding.changesSinceEdit, 1);
  assert.equal(afterChange.summaries.preceding.editedBy, b.memberId);
  assert.match(
    afterChange.preceding,
    /<changed_after_edit>[\s\S]*Topic body changed after the edit/,
  );
  assert.equal(
    await call(a, "context.editThread", {
      threadId: replyX.id,
      part: "preceding",
      reset: true,
    }),
    null,
  );
  const afterReset = await call(b, "context.getThread", {
    threadId: replyX.id,
    parts: ["preceding"],
  });
  assert.equal(afterReset.summaries.preceding.editedBy, null);
  assert.equal(afterReset.summaries.preceding.changesSinceEdit, 0);
  await assert.rejects(
    call(a, "context.editThread", {
      threadId: replyX.id,
      part: "preceding",
      reset: editedEarlier,
    }),
    (e) => e.code === "summary_changed",
  );
  assert.match(afterReset.preceding, /Topic body changed after the edit/);
  assert.doesNotMatch(afterReset.preceding, /Edited earlier/);
  const privateProject = randomUUID();
  await db.insert(projects).values({
    id: privateProject,
    workspaceId: workspace.id,
    name: "Restricted",
    identifier: "R",
    repository: "fixture",
    repositoryId: "restricted",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId: privateProject, userId: a.memberId, role: "owner" });
  await db.insert(repositoryGrants).values({
    projectId: privateProject,
    memberId: a.memberId,
    state: "granted",
    login: "context-fixture",
  });
  const projectChan = await make("Restricted", {
    type: "project",
    projectId: privateProject,
    isDefault: true,
  });
  const nested = await make("Guide", {
    type: "project",
    projectId: privateProject,
    folderPath: "docs",
  });
  const issuePost = await post(a, nested.id, "Project-limited note.");
  const pullPost = await post(
    a,
    nested.id,
    "PR body preview.\n\nLater paragraph.",
  );
  await db.insert(projectIssues).values({
    projectId: privateProject,
    threadId: issuePost.id,
    number: 1,
    title: "Issue title",
  });
  await db.insert(projectPulls).values({
    projectId: privateProject,
    threadId: pullPost.id,
    issueId: issuePost.id,
    number: 1,
    authorId: a.memberId,
    nodeId: randomUUID(),
    title: "PR title",
    url: "https://example.invalid/pr/1",
    state: "open",
    headSha: "a".repeat(40),
    headBranch: "change",
    baseBranch: "main",
    mergeability: "unknown",
    additions: 0,
    deletions: 0,
    changedFiles: 0,
  });
  const projectEvents = (
    await call(a, "context.getChannel", { channelId: projectChan.id })
  ).events;
  assert.deepEqual(
    projectEvents.map((e) => [e.title, e.preview]),
    [
      ["Issue title", "Project-limited note."],
      ["PR title", "PR body preview."],
    ],
  );
  const assembled = await call(a, "context.assemble", {
    threadId: issuePost.id,
  });
  const eventBlock = assembled.context.match(
    /<events>([\s\S]*?)<\/events>/,
  )?.[1];
  assert.match(eventBlock, /PR title.*PR body preview/);
  assert.doesNotMatch(eventBlock, /Later paragraph/);
  await call(a, "context.refresh", { channelId: nested.id });
  const childUpdate = (
    await call(a, "context.getChannel", { channelId: projectChan.id })
  ).events.find((e) => e.action === "updated context");
  assert.equal(childUpdate.preview, "");
  assert.equal(childUpdate.title, null);
  await call(a, "context.refresh", { channelId: projectChan.id });
  assert.ok(prompts.at(-1).includes("Project-limited note."));
  await assert.rejects(
    call(b, "context.getChannel", { channelId: projectChan.id }),
    (e) => e.code === "not_found",
  );
  const secretOrigin = await post(
    a,
    projectChan.id,
    "Restricted original parent",
  );
  const secretReply = await post(
    a,
    projectChan.id,
    "Restricted original answer",
    { parentThreadId: secretOrigin.id },
  );
  const share = await post(a, chan.id, "Shared note", {
    sourceThreadId: secretReply.id,
  });
  const underShare = await post(a, chan.id, "A public followup", {
    parentThreadId: share.id,
  });
  const sharedA = await call(a, "context.assemble", {
    threadId: underShare.id,
  });
  assert.match(sharedA.context, /<shared_from/);
  assert.match(sharedA.context, /Restricted original parent/);
  const sharedB = await call(b, "context.assemble", {
    threadId: underShare.id,
  });
  assert.doesNotMatch(sharedB.context, /Restricted original|<shared_from/);
  const sourceChange = await post(a, projectChan.id, "Upstream change", {
    parentThreadId: secretReply.id,
  });
  assert.match(
    (
      await call(a, "context.assemble", {
        threadId: underShare.id,
        cursor: sharedA.cursor,
      })
    ).context,
    new RegExp(sourceChange.id),
  );
  const dm = await make("Private DM", { type: "dm" });
  await post(a, dm.id, "DM-only note.");
  await assert.rejects(
    call(b, "context.getChannel", { channelId: dm.id }),
    (e) => e.code === "not_found",
  );
  await call(a, "context.refresh", { channelId: chan.id });
  assert.doesNotMatch(prompts.at(-1), /Project-limited note|DM-only note/);
  const bearer = randomUUID(),
    sid = randomUUID();
  await db.insert(session).values({
    id: sid,
    userId: b.memberId,
    token: randomUUID(),
    expiresAt: new Date(Date.now() + 60000),
  });
  await db.insert(delegatedSessions).values({
    tokenHash: createHash("sha256").update(bearer).digest("hex"),
    sessionId: sid,
    agentId: "tester",
    expiresAt: new Date(Date.now() + 60000),
  });
  async function mcp(method, params) {
    const headers = new Headers({
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    });
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return (
      await mcpResponse(
        request,
        {
          headers,
          origin: "http://localhost",
          address: "127.0.0.1",
          responseHeaders: new Headers(),
          secret: "",
          setupCode: "",
        },
        db,
        reg,
      )
    ).json();
  }
  const tools = (await mcp("tools/list", {})).result.tools.map((t) => t.name);
  assert.ok(tools.includes("context_get_thread"));
  assert.ok(!tools.includes("context_edit_channel"));
  assert.equal(
    (
      await mcp("tools/call", {
        name: "context_get_thread",
        arguments: { threadId: privateA.id },
      })
    ).result.isError,
    true,
  );
  assert.match(
    (
      await mcp("tools/call", {
        name: "context_get_thread",
        arguments: { threadId: privateB.id, parts: ["body"] },
      })
    ).result.content[0].text,
    /member-only fixture/,
  );
  const threshold = await make("Threshold");
  for (let i = 0; i < 50; i++) await post(a, threshold.id, `public ${i}`);
  const stop = startContextJobs(db);
  try {
    const deadline = Date.now() + 10000;
    while (
      (await call(a, "context.getChannel", { channelId: threshold.id }))
        .state !== "ready"
    ) {
      assert.ok(
        Date.now() < deadline,
        "The startup scan did not summarize 50 public events",
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    await stop();
  }
  await call(b, "context.refresh", { threadId: privateB.id });
  const notifications = await db.select().from(events);
  const privateEvent = notifications.find(
    (e) =>
      e.type === "context.threadUpdated" && e.payload.threadId === privateB.id,
  );
  assert.deepEqual(privateEvent.audience, { type: "member", id: b.memberId });
  assert.equal(
    (await call(a, "context.getChannel", { channelId: threshold.id })).events
      .length,
    0,
  );
  const small = await make("Overnight");
  await post(a, small.id, "daily");
  await refreshPending(db, new Date(Date.now() + 86400000));
  assert.equal(
    (await call(a, "context.getChannel", { channelId: small.id })).state,
    "ready",
  );
  const dailyUsage = (await db.select().from(modelUsage)).filter(
    (r) => r.targetId === small.id,
  );
  assert.ok(dailyUsage.length > 0);
  assert.ok(dailyUsage.every((r) => r.memberId === null));
  // The nightly job waits for the model outside the channel transaction, so an edit made meanwhile commits and is kept.
  await post(a, small.id, "second day");
  // 04 8-2: while the job waits, another participant reads the channel as updating.
  let stateDuringCall;
  duringCall = async () => {
    stateDuringCall = (
      await call(b, "context.getChannel", { channelId: small.id })
    ).state;
    await call(a, "context.editChannel", {
      channelId: small.id,
      summary: "Edited while the job waited",
    });
  };
  await refreshPending(db, new Date(Date.now() + 2 * 86400000));
  assert.equal(editedDuringCall, true);
  assert.equal(stateDuringCall, "updating");
  assert.ok(
    (await db.select().from(events)).some(
      (e) =>
        e.type === "context.channelRefreshing" &&
        e.payload.channelId === small.id &&
        e.audience.type === "channel" &&
        e.audience.id === small.id,
    ),
  );
  assert.equal(
    (await call(b, "context.getChannel", { channelId: small.id })).state,
    "ready",
  );
  assert.equal(
    (await call(a, "context.getChannel", { channelId: small.id })).summary,
    "Edited while the job waited",
  );
  const huge = await post(
    a,
    small.id,
    `owner-only fixture: capped root ${"z".repeat(128000)}`,
    { isPrivate: true },
  );
  for (let i = 0; i < 6; i++)
    await post(
      a,
      small.id,
      `owner-only fixture: capped reply ${"a".repeat(23000)}`,
      { parentThreadId: huge.id, isPrivate: true },
    );
  const capped = await call(a, "context.assemble", { threadId: huge.id });
  assert.ok(capped.composition.characters <= 120000);
  assert.ok(capped.composition.omitted.length);
  assert.ok(capped.context.includes(huge.id));
  assert.match(capped.context, /<omitted/);
  assert.ok(
    prompts.every(
      (p) =>
        !p.includes("owner-only fixture") && !p.includes("member-only fixture"),
    ),
  );
  const idle = await call(a, "context.assemble", {
    threadId: huge.id,
    cursor: capped.cursor,
  });
  assert.equal(idle.context, "");
  fail = true;
  await post(a, small.id, "fallback raw content");
  assert.equal(
    (await call(a, "context.refresh", { channelId: small.id })).state,
    "unavailable",
  );
  assert.match(
    (await call(a, "context.assemble", { channelId: small.id })).context,
    /fallback raw content/,
  );
  fail = false;

  await t.test(
    "8-3/10: a failed child refresh never poisons the parent event log",
    async () => {
      const child = await make("Retry", {
        type: "project",
        projectId: privateProject,
        folderPath: "retry",
      });
      await post(a, child.id, "Raw child pending recovery");
      fail = true;
      try {
        assert.equal(
          (await call(a, "context.refresh", { channelId: child.id })).state,
          "unavailable",
        );
        assert.match(
          (await call(a, "context.assemble", { channelId: child.id })).context,
          /Raw child pending recovery/,
        );
      } finally {
        fail = false;
      }
      const parentEvents = async () =>
        (
          await call(a, "context.getChannel", { channelId: projectChan.id })
        ).events.filter((e) => e.channelId === child.id);
      assert.deepEqual(
        (await parentEvents()).map((e) => e.action),
        ["posted"],
      );
      const failures = (await db.select().from(events)).filter(
        (e) =>
          e.type === "context.channelUpdated" &&
          e.payload.channelId === child.id,
      );
      assert.ok(Number.isFinite(Date.parse(failures[0].payload.updatedAt)));
      // A failed event from a pre-upgrade server has no timestamp.
      await db.transaction((tx) =>
        context(tx, a).emit(
          "context.channelUpdated",
          { channelId: child.id, state: "failed" },
          { type: "channel", id: child.id },
        ),
      );
      assert.equal(
        (await call(a, "context.refresh", { channelId: child.id })).state,
        "ready",
      );
      assert.deepEqual(
        (await parentEvents()).map((e) => e.action),
        ["posted", "updated context"],
      );
      assert.match(
        (await call(a, "context.assemble", { channelId: projectChan.id }))
          .context,
        /Raw child pending recovery/,
      );
      assert.equal(
        (await call(a, "context.refresh", { channelId: projectChan.id })).state,
        "ready",
      );
    },
  );

  await t.test(
    "8-8/13-13: restored session, public events and incremental handoff share exclusions",
    async () => {
      const session = randomUUID();
      const answer = randomUUID();
      const side = randomUUID();
      const request = {
        channelId: sharedChannel.id,
        excludeThreadIds: [session],
      };
      await sync(session, "thread", "Replayed session");
      await call(a, "thread.publish", { threadId: session });
      const start = await call(a, "context.assemble", request);
      await sync(randomUUID(), "prompt", "Replayed prompt", session);
      await sync(answer, "answer", "Replayed answer", session);
      await call(a, "thread.publish", { threadId: answer });
      await call(a, "thread.syncPrivate", {
        channelId: sharedChannel.id,
        id: side,
        parentThreadId: answer,
        kind: "thread",
        body: "Side boundary",
        revision: 1,
        side: { parentAiThreadId: session, baseRunId: null, history: [] },
      });
      await sync(randomUUID(), "answer", "Side answer", side);
      await post(a, sharedChannel.id, "Side note", {
        parentThreadId: side,
        isPrivate: true,
      });
      const fresh = await post(b, sharedChannel.id, "Independent reply", {
        parentThreadId: answer,
      });
      const delta = await call(a, "context.assemble", {
        ...request,
        cursor: start.cursor,
      });
      const restore = await call(a, "context.assemble", {
        ...request,
        threadId: session,
      });
      for (const item of [
        delta,
        restore,
        await call(a, "context.assemble", request),
      ]) {
        assert.doesNotMatch(
          item.context,
          /Replayed|Side boundary|Side answer|Side note/,
        );
        assert.match(item.context, /Independent reply/);
        assert.ok(item.composition.threadIds.includes(fresh.id));
        assert.ok(!item.composition.threadIds.includes(answer));
        assert.ok(!item.composition.threadIds.includes(session));
      }
      assert.equal(delta.composition.eventCount, 1);
      await sync(randomUUID(), "answer", "Only a duplicate", session);
      const empty = await call(a, "context.assemble", {
        ...request,
        cursor: delta.cursor,
      });
      assert.equal(empty.context, "");
      assert.ok(empty.cursor.sequence > delta.cursor.sequence);
      assert.match(
        (await call(b, "context.assemble", { threadId: session })).context,
        /Replayed answer/,
      );
      const other = await call(a, "context.assemble", {
        threadId: session,
        excludeThreadIds: [fresh.id],
      });
      assert.doesNotMatch(other.context, /Independent reply/);
      assert.match(other.context, /Replayed answer/);
      // The channel event window is wider than the ten recent roots.
      for (let i = 0; i < 10; i++)
        await post(b, sharedChannel.id, `Other conversation ${i}`);
      const older = await call(a, "context.assemble", request);
      assert.doesNotMatch(older.context, /Replayed answer/);
      assert.match(older.context, /Independent reply/);
    },
  );

  await t.test(
    "8-5/14: private recent replies survive an Earlier edit and inheritance only for their author",
    async () => {
      const room = await make("Earlier");
      await db
        .insert(channelMembers)
        .values({ channelId: room.id, userId: b.memberId });
      const prior = await post(a, room.id, "Prior public");
      const before = await post(a, room.id, "A-only before", {
        parentThreadId: prior.id,
        isPrivate: true,
      });
      await post(b, room.id, "B-only before", {
        parentThreadId: prior.id,
        isPrivate: true,
      });
      const holder = await post(b, room.id, "Holder");
      const child = await post(a, room.id, "Inherited", {
        parentThreadId: holder.id,
      });
      await call(b, "context.editThread", {
        threadId: holder.id,
        part: "preceding",
        summary: "Hand-edited earlier",
      });
      await post(a, room.id, "A-only after", {
        parentThreadId: prior.id,
        isPrivate: true,
      });
      await post(b, room.id, "B-only after", {
        parentThreadId: prior.id,
        isPrivate: true,
      });
      const beforePublic = await call(a, "context.getThread", {
        threadId: holder.id,
      });
      assert.equal(beforePublic.summaries.preceding.changesSinceEdit, 0);
      await post(a, room.id, "Public after", { parentThreadId: prior.id });
      for (const who of [a, b]) {
        for (const threadId of [holder.id, child.id]) {
          const item = await call(who, "context.assemble", { threadId });
          const earlier = earlierPart(item.context);
          assert.match(
            earlier,
            /Hand-edited earlier[\s\S]+<changed_after_edit>[\s\S]+Public after[\s\S]+<\/changed_after_edit>/,
          );
          assert.doesNotMatch(
            earlier.split("</changed_after_edit>")[0],
            /[AB]-only/,
          );
          assert.match(
            earlier,
            who === a
              ? /A-only before[\s\S]*A-only after/
              : /B-only before[\s\S]*B-only after/,
          );
          assert.doesNotMatch(item.context, who === a ? /B-only/ : /A-only/);
          assert.equal(
            item.composition.threadIds.includes(before.id),
            who === a,
          );
        }
      }
      await call(a, "context.refresh", { channelId: room.id });
      const saved = await db
        .select()
        .from(threadContexts)
        .where(eq(threadContexts.threadId, holder.id));
      assert.doesNotMatch(JSON.stringify([saved, prompts]), /[AB]-only/);
      assert.ok(
        !saved[0].precedingSources.flatMap((p) => p.ids).includes(before.id),
      );
    },
  );

  await t.test(
    "8-4/14: valid Body replaces the original below budget, never an incremental change",
    async () => {
      const threadId = long.id;
      assert.ok(savedPart.body.includes(manual.summary));
      assert.ok(savedPart.body.includes('summarized="true"'));
      assert.ok(!savedPart.body.includes("Long public body."));
      assert.equal(savedPart.summaries.body.editedBy, b.memberId);
      const full = await call(a, "context.assemble", { threadId });
      assert.ok(full.context.includes(manual.summary));
      assert.ok(full.context.includes(`id="${threadId}"`));
      assert.ok(!full.context.includes("Long public body. ".repeat(10)));
      assert.equal(
        (await call(b, "thread.get", { threadId })).thread.body,
        "Long public body. ".repeat(780),
      );
      const replacement = "New public body. ".repeat(800).trim();
      await call(a, "thread.update", { threadId, body: replacement });
      const delta = await call(a, "context.assemble", {
        threadId,
        cursor: full.cursor,
      });
      assert.ok(delta.context.includes(replacement));
      assert.ok(!delta.context.includes(manual.summary));
      assert.equal(
        (await call(a, "context.getThread", { threadId })).summaries.body
          .editedBy,
        null,
      );
      // A changed source must not feed an obsolete human edit back to the
      // workspace model. Its provenance stays recoverable on the saved row.
      const [revised] = await db
        .select()
        .from(threadContexts)
        .where(eq(threadContexts.threadId, threadId));
      assert.equal(revised.bodyManual.text, manual.summary);
      assert.equal(revised.bodyManual.by, b.memberId);
      assert.equal(delta.composition.mode, "rebuild");
      assert.ok(prompts.some((p) => p.includes("New public body.")));
      assert.ok(prompts.every((p) => !p.includes(manual.summary)));
      fail = true;
      try {
        await call(a, "context.editThread", {
          threadId,
          part: "body",
          reset: true,
        });
        const raw = await call(b, "context.getThread", {
          threadId,
          parts: ["body"],
        });
        assert.equal(raw.summaries.body, null);
        assert.ok(raw.body.includes(replacement));
      } finally {
        fail = false;
      }
    },
  );
});
