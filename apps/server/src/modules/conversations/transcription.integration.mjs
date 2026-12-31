import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  models,
  session as sessions,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelMembers,
  channels,
  notifications,
  threadFollows,
  threadMentions,
  threadReactions,
  threads,
  threadTeamMentions,
  transcriptCorrections,
  transcriptPosts,
  transcriptTopics,
  transcriptTurns,
} from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { pushDeliveries, pushDevices } from "@work-system/db/schema/push";
import { and, eq, inArray, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { beginDelegatedRead } from "../../delegated-posts.ts";
import { encrypt } from "../../sealed-value.ts";
import { requests } from "../account/request.ts";
import { scopedCommand } from "../plugins/reads.ts";
import { deliverDuePush } from "../push/worker.ts";
import {
  checkPersonal,
  personalModel,
} from "../transcription/model.fixture.mjs";

const notFound = { code: "not_found" };
const forbidden = { code: "forbidden" };
const conflict = { code: "conflict" };
function line(speaker, startMs, text, topic = 0) {
  return { speaker, startMs, endMs: startMs + 500, text, topic };
}

test("native transcription threads", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "transcript-posts-"));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Meeting fixture" });
  const registry = makeRegistry();
  const resolved = [];
  async function member(name) {
    const id = randomUUID();
    const actor = { workspaceId, memberId: id, role: "member" };
    await db.insert(user).values({ id, name, email: `${id}@example.test` });
    await db.insert(members).values({ id, role: actor.role, workspaceId });
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      userId: id,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 600000),
    });
    const transaction = (work) =>
      requests.run({ sessionId }, () =>
        db.transaction((tx) =>
          work({
            ...context(tx, actor),
            resolveAgentMentions: async (post) => {
              resolved.push(post.id);
              return [];
            },
          }),
        ),
      );
    const run = (name, input = {}) =>
      transaction((ctx) => registry.commands.get(name).run(input, ctx));
    return {
      id,
      sessionId,
      run,
      transaction,
      get: (threadId) => run("thread.get", { threadId }),
      read: (rootId) => run("transcription.get", { rootId }),
      replies: async (threadId) =>
        (await run("thread.listReplies", { threadId })).threads,
    };
  }
  const owner = await member("Recorder");
  const reader = await member("Alex");
  const visitor = await member("Alex");
  const { id: channelId } = await owner.run("channel.create", {
    name: "Weekly call",
  });
  await reader.run("channel.join", { channelId });
  await reader.run("channel.setNotificationLevel", { channelId, level: "all" });
  const model = await personalModel(db, workspaceId, owner.id);
  const spec = (options = {}) => ({
    model,
    rootId: randomUUID(),
    channelId,
    isPrivate: false,
    source: "room",
    durationMs: 1200000,
    ...options,
  });
  const session = { workspaceId, memberId: owner.id };
  const authorized = new Set();
  const create = async (input) => {
    const receipt = await owner.run("transcription.create", {
      ...session,
      ...input,
    });
    if (receipt.status === "receiving" && !authorized.has(input.rootId)) {
      authorized.add(input.rootId);
      await checkPersonal(
        owner.run,
        { ...session, rootId: input.rootId },
        model,
      );
    }
    return receipt;
  };
  const complete = (rootId, result) =>
    owner.run("transcription.complete", { ...session, rootId, result });
  const status = (rootId, status, reason) =>
    owner.run("transcription.advance", { ...session, rootId, status, reason });
  const post = (body, parentThreadId, visibility) =>
    reader.run("thread.create", { body, parentThreadId, visibility });
  const [agent] = await db
    .insert(cloudAgents)
    .values({
      workspaceId,
      memberId: owner.id,
      service: "chatgpt_dot",
      alias: "Dot",
      status: "connected",
      credentialHash: randomUUID(),
    })
    .returning();
  const instruction = `[@Dot](agent://${agent.id}) @org/team [@Alex](member://${reader.id}) [notes](attachment://${randomUUID()})`;
  const result = {
    title: "Release timing",
    turns: [
      {
        ...line("a", 130000, "Um, could we launch Tuesday?"),
        body: "Could we launch Tuesday?",
        topicTitle: "Release schedule",
      },
      line("b", 138000, "Accessibility is incomplete. How about Friday?"),
      line("a", 155000, "I can share results on Thursday."),
      {
        ...line("b", 494000, "Should I send the email on Friday?", 2),
        topicTitle: "Customer announcement",
      },
      { ...line("c", 506000, instruction, 2), uncertain: true },
      line(
        "b",
        1142000,
        "Friday is tentative. Do not deploy without approval.",
      ),
    ],
  };
  await t.test(
    "a single processing root, six original spans and two topic branches with a later correction",
    async () => {
      const input = spec({
        incomplete: true,
        recordedAt: "2026-11-27T10:00:00.123Z",
      });
      const { rootId } = input;
      await Promise.all([create(input), create(input)]);
      await assert.rejects(create({ ...input, isPrivate: true }), conflict);
      const pending = (await reader.get(rootId)).thread;
      assert.equal(pending.body, "Transcribed conversation");
      assert.equal(pending.transcription.status, "receiving");
      assert.equal(pending.transcription.recordedAt, input.recordedAt);
      assert.notEqual(pending.createdAt, input.recordedAt);
      await assert.rejects(
        create({ ...input, recordedAt: "2026-11-27T10:00:00.999Z" }),
        conflict,
      );
      assert.equal(pending.transcription.incomplete, true);
      assert.equal(pending.transcription.canManage, false);
      assert.equal(pending.replyCount, 0);
      await assert.rejects(reader.read(rootId), notFound);
      await status(rootId, "separating");
      await status(rootId, "failed", "interrupted");
      assert.match(
        (await owner.get(rootId)).thread.transcription.error,
        /interrupted/,
      );
      await assert.rejects(complete(rootId, result), conflict);
      await owner.run("transcription.retry", { rootId });
      await checkPersonal(owner.run, { ...session, rootId }, model);
      assert.equal(
        (await reader.get(rootId)).thread.transcription.error,
        undefined,
      );
      await status(rootId, "organizing");
      await assert.rejects(complete(rootId, { ...result, turns: [] }), {
        code: "invalid_input",
      });
      await assert.rejects(
        complete(rootId, {
          ...result,
          turns: [...result.turns, line("d", input.durationMs, "Late")],
        }),
        { code: "invalid_input" },
      );
      assert.deepEqual(await reader.replies(rootId), []);
      await Promise.all([complete(rootId, result), complete(rootId, result)]);
      const root = (await owner.get(rootId)).thread;
      assert.equal(root.createdAt, pending.createdAt);
      assert.equal(root.transcription.recordedAt, input.recordedAt);
      assert.equal(root.transcription.status, "ready");
      assert.equal(root.transcription.canManage, true);
      assert.equal(root.transcription.speakerCount, 2);
      assert.equal(root.body, result.title);
      assert.equal(root.replyCount, 2);
      const original = await visitor.read(rootId);
      const turns = original.turns;
      assert.deepEqual(
        turns.map((t) => t.text),
        result.turns.map((t) => t.text),
      );
      assert.equal(root.transcription.rootId, root.id);
      assert.equal(root.transcription.topic, undefined);
      assert.equal(root.transcription.turn, undefined);
      assert.equal("postCount" in root.transcription, false);
      assert.deepEqual(
        root.replyAuthors.map((r) => r.authorId),
        [owner.id],
      );
      assert.equal(root.replyAuthors[0].speaker, undefined);
      const topics = await reader.replies(rootId);
      assert.deepEqual(
        topics.map((t) => t.id),
        [turns[0].topicThreadId, turns[3].topicThreadId],
      );
      assert.deepEqual(
        topics.map((t) => t.transcription.topic),
        [0, 2],
      );
      assert.deepEqual(
        topics.map((t) => t.body),
        ["Release schedule", "Customer announcement"],
      );
      assert.deepEqual(
        topics.map((t) => t.replyCount),
        [4, 2],
      );
      assert.equal(
        new Set([
          root.id,
          ...topics.map((t) => t.id),
          ...turns.map((t) => t.threadId),
        ]).size,
        9,
      );
      for (const topic of topics) {
        assert.equal(topic.parentThreadId, rootId);
        assert.equal(topic.transcription.turn, undefined);
        assert.deepEqual(
          await reader.read(topic.transcription.rootId),
          original,
        );
      }
      const first = await reader.replies(topics[0].id);
      const second = await reader.replies(topics[1].id);
      assert.deepEqual(
        first.map((t) => t.transcription.turn),
        [turns[0], turns[1], turns[2], turns[5]],
      );
      assert.deepEqual(
        second.map((t) => t.transcription.turn),
        [turns[3], turns[4]],
      );
      for (const row of [...first, ...second]) {
        assert.equal(row.transcription.topic, undefined);
        assert.equal(row.transcription.turn.threadId, row.id);
        assert.equal(row.transcription.turn.topicThreadId, row.parentThreadId);
        assert.equal(row.replyCount, 0);
      }
      assert.deepEqual(
        (await reader.get(first[0].id)).ancestors.map((row) => row.id),
        [rootId, topics[0].id],
      );
      assert.deepEqual(
        await reader.read(first[0].transcription.rootId),
        original,
      );
      assert.equal(first[0].body, result.turns[0].body);
      assert.equal(first[0].transcription.turn.text, result.turns[0].text);
      assert.equal(turns.at(-1).startMs, 1142000);
      assert.equal(second[1].transcription.turn.uncertain, true);
      assert.equal(turns[4].speaker.name, "Unknown speaker");
      assert.equal(turns[4].speaker.memberId, undefined);
      for (const row of [...topics, ...first, ...second]) {
        assert.equal(row.authorId, owner.id);
        assert.equal(row.transcription.recordedAt, input.recordedAt);
        assert.equal(row.rootId, rootId);
        assert.equal(row.transcription.rootId, rootId);
        assert.equal(row.sendToChannel, false);
        assert.equal(row.canCreateIssue, false);
        assert.equal(row.attachmentStates, undefined);
      }
      assert.deepEqual(resolved, []);
      for (const table of [threadMentions, threadTeamMentions])
        assert.deepEqual(await db.select().from(table), []);
      assert.deepEqual(
        (await db.select().from(notifications)).map((n) => n.threadId),
        [rootId],
      );
      const eventRows = await db.select().from(events);
      assert.equal(
        eventRows.filter((e) => e.type === "thread.created").length,
        1,
      );
      assert.equal(
        eventRows.some((e) => JSON.stringify(e.payload).includes("Friday")),
        false,
      );
      assert.deepEqual(
        (await reader.run("unread.getSummary")).unreadThreadIds,
        [rootId],
      );
      assert.equal((await reader.get(rootId)).firstUnreadReplyId, null);
      assert.equal((await reader.get(topics[0].id)).firstUnreadReplyId, null);
      assert.deepEqual(
        (await owner.run("thread.listSent")).map((r) => r.id),
        [rootId],
      );
      const target = turns[1];
      const correction = {
        rootId,
        turnId: target.id,
        revision: original.revision,
        scope: "speaker",
        memberId: reader.id,
      };
      await assert.rejects(
        reader.run("transcription.identify", correction),
        forbidden,
      );
      await assert.rejects(
        owner.run("transcription.identify", {
          ...correction,
          memberId: randomUUID(),
        }),
        notFound,
      );
      const linked = await owner.run("transcription.identify", correction);
      assert.equal(linked.turns[5].speaker.memberId, reader.id);
      assert.equal(linked.turns[1].speaker.name, "Alex");
      assert.equal(linked.turns[0].speaker.memberId, undefined);
      assert.deepEqual(
        (await reader.run("thread.listSent")).map((r) => r.id),
        [],
      );
      await assert.rejects(
        owner.run("transcription.identify", correction),
        conflict,
      );
      const guest = await owner.run("transcription.identify", {
        rootId,
        turnId: target.id,
        revision: linked.revision,
        scope: "turn",
        name: "Alex",
      });
      assert.equal(guest.turns[1].speaker.memberId, undefined);
      const byAuthor = async (author, query) =>
        (await visitor.run("search.threads", { author, query })).results.map(
          (r) => r.id,
        );
      assert.deepEqual(await byAuthor(reader.id, "Accessibility"), []);
      assert.deepEqual(await byAuthor(owner.id, "Accessibility"), []);
      assert.deepEqual(await byAuthor(reader.id, "tentative"), [
        turns[5].threadId,
      ]);
      assert.deepEqual(await byAuthor(owner.id, "tentative"), []);
      assert.deepEqual(await byAuthor(visitor.id, "tentative"), []);
      assert.deepEqual(await byAuthor(owner.id, "Release timing"), [rootId]);
      assert.deepEqual(await byAuthor(owner.id, "Customer announcement"), [
        topics[1].id,
      ]);
      const topicHit = (
        await reader.run("search.threads", { query: "Release schedule" })
      ).results[0];
      assert.equal(topicHit.id, topics[0].id);
      assert.equal(topicHit.transcription.topic, 0);
      assert.equal(topicHit.transcription.turn, undefined);
      assert.notEqual(guest.turns[1].speaker.id, guest.turns[5].speaker.id);
      assert.equal(guest.turns[5].speaker.memberId, reader.id);
      const reply = (await reader.get(target.threadId)).thread;
      assert.equal(reply.authorId, owner.id);
      assert.deepEqual(reply.transcription.turn, guest.turns[1]);
      const matches = await visitor.run("search.threads", {
        query: "Accessibility",
      });
      assert.equal(matches.results[0].authorName, "Recorder");
      assert.equal(
        matches.results[0].transcription.recordedAt,
        input.recordedAt,
      );
      assert.deepEqual(matches.results[0].transcription.turn, guest.turns[1]);
      assert.equal(matches.results[0].authorId, owner.id);
      const authors = (await visitor.get(topics[0].id)).thread.replyAuthors;
      assert.equal(authors.length, 3);
      assert.equal(
        authors.find((r) => r.speaker.id === guest.turns[1].speaker.id)
          .authorId,
        null,
      );
      assert.equal(
        authors.find((r) => r.speaker.id === guest.turns[5].speaker.id)
          .authorId,
        reader.id,
      );
      const contextView = await reader.run("context.assemble", {
        threadId: target.threadId,
      });
      assert.match(
        contextView.context,
        /Alex \(transcribed, 138000 ms, recorded by Recorder\)/,
      );
      assert.doesNotMatch(contextView.context, /Um, could we/);
      const unlink = await owner.run("transcription.identify", {
        rootId,
        turnId: turns[5].id,
        revision: guest.revision,
        scope: "speaker",
      });
      assert.equal(unlink.turns[5].speaker.memberId, undefined);
      assert.equal(unlink.turns[5].speaker.name, "Speaker 2");
      assert.equal(unlink.turns[1].speaker.name, "Alex");
      assert.deepEqual(await byAuthor(reader.id, "tentative"), []);
      assert.deepEqual(
        unlink.turns.map((t) => t.text),
        turns.map((t) => t.text),
      );
      await complete(rootId, result);
      assert.deepEqual(await reader.read(rootId), unlink);
      for (const edit of [
        { speaker: "replaced" },
        { body: "Different wording" },
        { startMs: 129000 },
        { topic: 8 },
        { topicTitle: "Other" },
        { uncertain: true },
        { text: "Different original" },
      ]) {
        const turns = result.turns.map((t, i) =>
          i === 0 ? { ...t, ...edit } : t,
        );
        await assert.rejects(complete(rootId, { ...result, turns }), conflict);
      }
      await assert.rejects(
        complete(rootId, { ...result, title: "Conflict" }),
        conflict,
      );
      assert.deepEqual(await reader.read(rootId), unlink);
      assert.equal((await db.select().from(transcriptCorrections)).length, 3);
      for (const threadId of [rootId, target.topicThreadId, target.threadId]) {
        await assert.rejects(
          owner.run("thread.update", { threadId, body: instruction }),
          forbidden,
        );
      }
      for (const threadId of [target.topicThreadId, target.threadId])
        await assert.rejects(
          owner.run("thread.delete", { threadId }),
          forbidden,
        );
      assert.deepEqual(resolved, []);
      const human = await post("What is still open?", target.threadId);
      assert.deepEqual(resolved, [human.id]);
      const follow = (parentThreadId, body) =>
        owner.run("thread.create", { parentThreadId, body });
      const onRoot = await follow(rootId, "Updated agenda");
      const onTopic = await follow(topics[1].id, "I will send the draft.");
      for (const reply of [onRoot, onTopic, human]) {
        assert.equal(reply.transcription, undefined);
        assert.equal(
          (await reader.get(reply.id)).thread.transcription,
          undefined,
        );
      }
      assert.deepEqual(
        (await reader.replies(rootId)).map((r) => r.id),
        [topics[0].id, topics[1].id, onRoot.id],
      );
      assert.deepEqual(
        (await reader.replies(topics[1].id)).map((r) => r.id),
        [second[0].id, second[1].id, onTopic.id],
      );
      assert.equal((await reader.get(rootId)).thread.replyCount, 3);
      assert.equal((await reader.get(topics[1].id)).thread.replyCount, 3);
      assert.equal((await reader.get(target.threadId)).thread.replyCount, 1);
      await owner.run("thread.update", {
        threadId: onTopic.id,
        body: "The draft is ready.",
      });
      await complete(rootId, result);
      assert.deepEqual(await owner.read(rootId), unlink);
      assert.equal(
        (await owner.get(target.threadId)).firstUnreadReplyId,
        human.id,
      );
      await reader.run("thread.update", {
        threadId: human.id,
        body: "Which checks are still open?",
      });
      const reacted = await reader.run("reaction.add", {
        threadId: target.threadId,
        emoji: "👍",
      });
      assert.equal(reacted.reactions[0].count, 1);
      const shared = await owner.run("thread.share", {
        threadId: target.threadId,
        channelId,
        body: "For discussion",
      });
      assert.equal(shared.source.body, target.text);
      assert.equal(shared.source.transcription.recordedAt, input.recordedAt);
      assert.deepEqual(shared.source.transcription.turn, unlink.turns[1]);
      await owner.run("thread.delete", { threadId: rootId });
      await assert.rejects(reader.read(rootId), notFound);
      await assert.rejects(complete(rootId, result), notFound);
      await assert.rejects(create(input), conflict);
      assert.equal(
        (await reader.run("search.threads", { query: "Accessibility" })).count,
        0,
      );
      assert.equal((await reader.get(shared.id)).thread.source, null);
      for (const [reply, body] of [
        [onRoot, onRoot.body],
        [onTopic, "The draft is ready."],
      ]) {
        const saved = await reader.get(reply.id);
        assert.equal(saved.thread.body, body);
        assert.equal(saved.thread.transcription, undefined);
        assert.ok(
          saved.ancestors.every(
            (a) => a.deletedAt && a.body === "" && !a.transcription,
          ),
        );
      }
      const saved = await reader.get(human.id);
      assert.equal(saved.thread.body, "Which checks are still open?");
      assert.ok(
        saved.ancestors.every(
          (a) => a.deletedAt && a.body === "" && !a.transcription,
        ),
      );
      for (const table of [
        transcriptPosts,
        transcriptTopics,
        transcriptTurns,
        transcriptCorrections,
      ])
        assert.deepEqual(await db.select().from(table), []);
    },
  );

  await t.test(
    "topic titles stay inert and group repeated numbers by first speech time",
    async () => {
      const input = spec();
      const { rootId } = input;
      const agentLabel = `[@Dot](agent://${agent.id}) @org/team`;
      const memberLabel = `[@Alex](member://${reader.id})`;
      const attachment = `[notes](attachment://${randomUUID()})`;
      const before = resolved.length;
      await create(input);
      await complete(rootId, {
        title: "Access review",
        turns: [
          { ...line("s1", 3000, "One more point", 9), topicTitle: agentLabel },
          line("s2", 0, "Opening", 9),
          line("s2", 1000, "Next step", 0),
          { ...line("s1", 2000, "Check", 5), topicTitle: memberLabel },
          { ...line("s2", 4000, "Closing", 7), topicTitle: attachment },
        ],
      });
      const topics = await reader.replies(rootId);
      assert.deepEqual(
        topics.map((row) => row.body),
        [agentLabel, "Topic 2", memberLabel, attachment],
      );
      assert.deepEqual(
        topics.map((row) => row.transcription.topic),
        [9, 0, 5, 7],
      );
      assert.deepEqual(
        topics.map((row) => row.replyCount),
        [2, 1, 1, 1],
      );
      assert.equal(topics[3].attachmentStates, undefined);
      const { turns } = await reader.read(rootId);
      assert.deepEqual(
        turns.map((t) => t.startMs),
        [0, 1000, 2000, 3000, 4000],
      );
      assert.equal(turns[0].topicTitle, agentLabel);
      assert.equal(turns[0].topicThreadId, turns[3].topicThreadId);
      const ids = [...topics.map((r) => r.id), ...turns.map((r) => r.threadId)];
      for (const table of [
        threadMentions,
        threadTeamMentions,
        threadFollows,
        notifications,
      ])
        assert.deepEqual(
          await db.select().from(table).where(inArray(table.threadId, ids)),
          [],
        );
      await assert.rejects(
        owner.run("thread.create", {
          id: topics[0].id,
          parentThreadId: rootId,
          body: agentLabel,
        }),
        conflict,
      );
      assert.equal(resolved.length, before);
      await owner.run("thread.delete", { threadId: rootId });
      const hiddenTitle = "[Hidden label](thread://missing-topic-target)";
      const linked = spec();
      await create(linked);
      await complete(linked.rootId, {
        title: "Link preview",
        turns: [
          { ...line("s1", 0, "Preview verification"), topicTitle: hiddenTitle },
        ],
      });
      const preview = (
        await reader.run("search.threads", { query: "Preview verification" })
      ).results[0];
      assert.equal(preview.parent.firstLine, "Private conversation");
      assert.equal(JSON.stringify(preview).includes("Hidden label"), false);
      await owner.run("thread.delete", { threadId: linked.rootId });
    },
  );

  await t.test(
    "delegated and scoped plugin reads return the posted words and speaker without the recognition text",
    async () => {
      const input = spec();
      const { rootId } = input;
      await create(input);
      const spoken = {
        title: "Project estimate",
        turns: [
          { ...line("unknown", 0, "An unclear opening", 0), uncertain: true },
          {
            ...line("s2", 1000, "Private filler. Ready to review?", 1),
            body: "Ready to review?",
            topicTitle: "Estimates",
          },
          line("s1", 2000, "My estimate is Friday.", 1),
          {
            ...line("unknown", 3000, "Another unclear passage", 1),
            uncertain: true,
          },
          line("s2", 4000, "Thank you.", 1),
        ],
      };
      const revised = (edit) => ({
        ...spoken,
        turns: spoken.turns.map((row, i) =>
          i === 2 ? { ...row, ...edit } : row,
        ),
      });
      for (const edit of [
        { topicTitle: "Another title" },
        { topicTitle: "A\nB" },
        { topicTitle: "x".repeat(81) },
        { text: "Invalid\0word" },
        { body: "Bad\0body" },
      ]) {
        await assert.rejects(complete(rootId, revised(edit)), {
          code: "invalid_input",
        });
      }
      assert.deepEqual(await reader.replies(rootId), []);
      await complete(rootId, spoken);
      const original = await reader.read(rootId);
      const [first, target, other, second, last] = original.turns;
      assert.equal(target.speaker.name, "Speaker 2");
      assert.equal(other.speaker.name, "Speaker 1");
      assert.deepEqual(target.speaker, last.speaker);
      assert.notEqual(first.speaker.id, second.speaker.id);
      assert.equal(first.speaker.name, "Unknown speaker");
      assert.equal(second.speaker.name, "Unknown speaker");
      assert.equal(first.topicTitle, "Topic 1");
      assert.equal(target.topicTitle, "Estimates");
      assert.equal(other.topicTitle, "Estimates");
      const threadId = target.threadId;
      const share = await owner.run("thread.share", {
        threadId,
        channelId,
        body: "Next discussion",
      });
      assert.equal(
        (await reader.get(threadId)).thread.transcription.turn.text,
        target.text,
      );
      for (const mode of ["agent", "plugin", "delegated", "cloud"]) {
        const read = (name, data) =>
          reader.transaction((ctx) => {
            if (mode === "plugin")
              return scopedCommand(
                registry,
                ctx,
                { threadId: rootId, channelId, file: false },
                name,
                data,
                [],
              );
            if (mode === "agent")
              ctx.actor = { ...ctx.actor, agentId: agent.id };
            if (mode === "delegated") beginDelegatedRead(ctx, name);
            if (mode === "cloud")
              ctx.onBehalfOfCloudAgent = { id: agent.id, alias: "Dot" };
            return registry.commands.get(name).run(data, ctx);
          });
        const detail = await read("thread.get", { threadId });
        const list = await read("thread.listReplies", {
          threadId: target.topicThreadId,
        });
        const shared = await read("thread.get", { threadId: share.id });
        const search = await read("search.threads", {
          query: "Ready to review",
        });
        const hit = search.results.find((r) => r.id === threadId);
        for (const row of [
          detail.thread,
          list.threads.find((r) => r.id === threadId),
          shared.thread.source,
          hit,
        ]) {
          assert.equal(row.transcription.turn.text, "Ready to review?", mode);
          assert.equal(row.transcription.turn.topicTitle, "Estimates");
          assert.deepEqual(row.transcription.turn.speaker, target.speaker);
          assert.equal(row.transcription.canManage, false);
          assert.equal(
            JSON.stringify(row).includes("Private filler"),
            false,
            mode,
          );
        }
      }
      const changed = await owner.run("transcription.identify", {
        rootId,
        turnId: first.id,
        revision: original.revision,
        scope: "turn",
        name: "Guest",
      });
      assert.equal(changed.turns[0].speaker.name, "Guest");
      assert.deepEqual(changed.turns[3], second);
      const restored = await owner.run("transcription.identify", {
        rootId,
        turnId: first.id,
        revision: changed.revision,
        scope: "turn",
      });
      assert.deepEqual(restored.turns, original.turns);
      assert.equal(
        (await reader.get(rootId)).thread.transcription.speakerCount,
        2,
      );
      await complete(rootId, spoken);
      await assert.rejects(
        complete(rootId, revised({ topicTitle: "Estimates" })),
        conflict,
      );
      assert.deepEqual(await reader.read(rootId), restored);
      await owner.run("thread.delete", { threadId: rootId });
    },
  );

  await t.test(
    "a queued receipt stays neutral when push delivery runs after completion",
    async () => {
      const secret = randomBytes(32).toString("hex");
      const [device] = await db
        .insert(pushDevices)
        .values({
          sessionId: reader.sessionId,
          memberId: reader.id,
          platform: "iphone",
          environment: "production",
          tokenHash: randomUUID(),
          sealedToken: encrypt("synthetic", secret, "push-device-token"),
          binding: randomUUID(),
          preferences: {
            previews: true,
            sound: true,
            pauseUntil: 0,
            quietHours: false,
            quietStart: "22:00",
            quietEnd: "08:00",
            timeZone: "UTC",
          },
        })
        .returning();
      try {
        const input = spec();
        const { rootId } = input;
        await create(input);
        const [job] = await db
          .select()
          .from(pushDeliveries)
          .where(eq(pushDeliveries.deviceId, device.id));
        assert.ok(job);
        const phrase = "The previous offer has expired.";
        await complete(rootId, {
          title: phrase,
          turns: [line("s1", 0, phrase)],
        });
        const note = await reader.run("notification.get", { id: job.noticeId });
        assert.equal(note.thread.body, phrase);
        assert.equal(note.excerpt, "Transcribed conversation");
        const sent = [];
        await deliverDuePush(
          {
            db,
            registry,
            secret,
            transport: {
              status: () => ({ available: true }),
              send: async (message) => {
                sent.push(message);
                return { state: "sent" };
              },
            },
          },
          new AbortController().signal,
        );
        assert.equal(sent.length, 1);
        assert.equal(sent[0].title, "Work System");
        assert.equal(sent[0].body, "You have a new notification.");
        assert.equal(JSON.stringify(sent).includes(phrase), false);
        await owner.run("thread.delete", { threadId: rootId });
      } finally {
        await db.delete(pushDevices).where(eq(pushDevices.id, device.id));
      }
    },
  );

  await t.test(
    "private imports stay author-only, including corrections, links and human replies",
    async () => {
      const input = spec({
        isPrivate: true,
        source: "file",
        recordedAt: "2026-12-10T03:04:05Z",
      });
      const { rootId } = input;
      await create(input);
      await complete(rootId, {
        title: "Private meeting",
        turns: [
          {
            ...line("me", 0, "Confidential forecast"),
            topicTitle: "Restricted topic",
          },
        ],
      });
      const {
        turns: [turn],
        revision,
      } = await owner.read(rootId);
      assert.equal(turn.speaker.memberId, undefined);
      assert.equal(
        (await owner.get(rootId)).thread.transcription.recordedAt,
        undefined,
      );
      assert.equal(
        (await owner.get(turn.threadId)).thread.transcription.recordedAt,
        undefined,
      );
      const narrow = (name, input) =>
        owner.transaction((ctx) =>
          scopedCommand(
            registry,
            ctx,
            { threadId: turn.threadId, channelId, file: false },
            name,
            input,
            [],
          ),
        );
      const detail = await narrow("thread.get", { threadId: turn.threadId });
      const hit = (
        await narrow("search.threads", { query: "Confidential forecast" })
      ).results[0];
      assert.equal(detail.thread.body, turn.text);
      assert.equal(hit.id, turn.threadId);
      for (const view of [detail.thread, hit]) {
        assert.equal(view.transcription, undefined);
        const rendered = JSON.stringify(view);
        for (const hidden of [turn.topicThreadId, rootId, turn.topicTitle])
          assert.equal(rendered.includes(hidden), false);
      }
      const human = await owner.run("thread.create", {
        body: "My notes",
        visibility: "private",
        parentThreadId: turn.threadId,
      });
      await owner.run("thread.update", {
        threadId: human.id,
        body: "My private notes",
      });
      const correction = {
        rootId,
        revision,
        turnId: turn.id,
        scope: "speaker",
        memberId: reader.id,
      };
      const updated = await owner.run("transcription.identify", correction);
      assert.equal(updated.turns[0].speaker.memberId, reader.id);
      assert.equal(
        (await owner.get(turn.topicThreadId)).thread.replyAuthors[0].speaker
          .memberId,
        reader.id,
      );
      assert.equal(
        (await reader.run("thread.listSent")).some((r) => r.rootId === rootId),
        false,
      );
      assert.equal(
        (await reader.run("thread.listInChannel", { channelId })).threads.some(
          (t) => t.id === rootId,
        ),
        false,
      );
      assert.equal(
        (await reader.run("notification.list")).some(
          (n) => n.thread.rootId === rootId,
        ),
        false,
      );
      assert.equal(
        (
          await owner.run("thread.listInChannel", {
            channelId,
            excludePrivateThreads: true,
          })
        ).threads.some((t) => t.id === rootId),
        false,
      );
      await assert.rejects(reader.replies(rootId), notFound);
      await assert.rejects(
        reader.run("context.assemble", { threadId: turn.threadId }),
        notFound,
      );
      await assert.rejects(
        owner.run("thread.publish", {
          threadId: human.id,
          scope: "with_replies",
        }),
        { code: "invalid_input" },
      );
      await assert.rejects(
        owner.run("thread.create", {
          id: turn.threadId,
          parentThreadId: turn.topicThreadId,
          body: turn.text,
          visibility: "private",
        }),
        conflict,
      );
      await assert.rejects(
        owner.run("thread.create", {
          body: "Publish this",
          parentThreadId: turn.threadId,
        }),
        { code: "invalid_input" },
      );
      const privateEvents = (await db.select().from(events)).filter(
        (e) => e.payload.threadId === rootId,
      );
      assert.ok(privateEvents.length > 0);
      for (const event of privateEvents)
        assert.deepEqual(event.audience, { type: "member", id: owner.id });
      await assert.rejects(
        reader.run("transcription.identify", correction),
        notFound,
      );
      await assert.rejects(reader.read(rootId), notFound);
      for (const threadId of [rootId, turn.topicThreadId, turn.threadId]) {
        await assert.rejects(reader.get(threadId), notFound);
        const detail = await owner.run("thread.get", {
          threadId,
          includePublicationRevision: true,
        });
        assert.equal(detail.publicationRevision, undefined);
        assert.equal(detail.thread.transcription.recordedAt, undefined);
        await assert.rejects(
          owner.run("thread.update", { threadId, body: "Updated" }),
          forbidden,
        );
        for (const scope of ["thread_only", "with_replies"])
          await assert.rejects(
            owner.run("thread.publish", { threadId, scope }),
            forbidden,
          );
        await assert.rejects(
          owner.run("thread.share", { threadId, channelId }),
          { code: "invalid_input" },
        );
      }
      assert.equal(
        (
          await visitor.run("search.threads", {
            query: "Confidential forecast",
          })
        ).count,
        0,
      );
      await owner.run("thread.delete", { threadId: rootId });
      assert.equal((await owner.get(human.id)).thread.body, "My private notes");
      await assert.rejects(reader.get(human.id), notFound);
      await assert.rejects(owner.read(rootId), notFound);
    },
  );

  await t.test(
    "a caller's microphone is local to its meeting and speaker changes use optimistic concurrency",
    async () => {
      const recording = spec({ source: "call" });
      const { rootId } = recording;
      await create(recording);
      const speech = {
        title: "Team call",
        turns: [line("other", 450, "Wait."), line("me", 0, "Ready?")],
      };
      await complete(rootId, speech);
      const { turns, revision } = await reader.read(rootId);
      assert.equal(turns[0].speaker.memberId, owner.id);
      assert.equal(turns[1].speaker.memberId, undefined);
      const updates = await Promise.allSettled(
        ["Taylor", "Morgan"].map((name) =>
          owner.run("transcription.identify", {
            rootId,
            turnId: turns[1].id,
            revision,
            scope: "speaker",
            name,
          }),
        ),
      );
      assert.equal(updates.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(
        updates.find((r) => r.status === "rejected").reason.code,
        "conflict",
      );
      const next = spec({ source: "room" });
      await create(next);
      await complete(next.rootId, speech);
      const second = await reader.read(next.rootId);
      assert.notEqual(second.turns[0].speaker.id, turns[0].speaker.id);
      assert.equal(second.turns[0].speaker.memberId, undefined);
      assert.equal(second.turns[1].speaker.name, "Speaker 2");
      await assert.rejects(
        owner.run("transcription.identify", {
          rootId: next.rootId,
          turnId: turns[0].id,
          revision: second.revision,
          scope: "speaker",
          name: "Wrong meeting",
        }),
        notFound,
      );
    },
  );

  await t.test(
    "project write access gates completion, read revocation removes original, share and search",
    async () => {
      const projectId = randomUUID();
      const room = randomUUID();
      await db.insert(projects).values({
        id: projectId,
        workspaceId,
        name: "Design",
        identifier: "DSN",
        repository: "team/design",
        repositoryId: "701",
        defaultBranch: "main",
        visibility: "private",
      });
      await db.insert(projectMembers).values(
        [owner, reader].map((m) => ({
          projectId,
          userId: m.id,
          role: m === owner ? "owner" : "member",
        })),
      );
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: owner.id,
        login: "recorder",
        state: "granted",
      });
      await db.insert(channels).values({
        id: room,
        workspaceId,
        type: "project",
        name: "Project",
        creatorId: owner.id,
        projectId,
      });
      await db
        .insert(channelMembers)
        .values({ channelId: room, userId: owner.id });
      const input = spec({ channelId: room });
      const { rootId } = input;
      await create(input);
      await db
        .delete(repositoryGrants)
        .where(eq(repositoryGrants.projectId, projectId));
      await assert.rejects(complete(rootId, result), {
        code: "repository_access_pending",
      });
      assert.equal(
        (await owner.get(rootId)).thread.transcription.canManage,
        false,
      );
      assert.deepEqual(await owner.replies(rootId), []);
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: owner.id,
        login: "recorder",
        state: "granted",
      });
      await complete(rootId, {
        title: "Design audit",
        turns: [line("me", 0, "Sensitive research")],
      });
      const [turn] = (await reader.read(rootId)).turns;
      for (const threadId of [rootId, turn.topicThreadId, turn.threadId])
        await assert.rejects(
          owner.run("projects.issue.createFromThread", { threadId }),
          { code: "invalid_input" },
        );
      const share = await owner.run("thread.share", {
        threadId: turn.threadId,
        channelId,
        body: "Project reference",
      });
      assert.equal((await reader.get(share.id)).thread.source.body, turn.text);
      assert.equal((await visitor.get(share.id)).thread.source, null);
      assert.equal(
        (await reader.run("search.threads", { query: turn.text })).count,
        1,
      );
      await db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, reader.id),
          ),
        );
      await assert.rejects(reader.read(rootId), notFound);
      await assert.rejects(reader.get(turn.threadId), notFound);
      await assert.rejects(reader.get(turn.topicThreadId), notFound);
      assert.equal((await reader.get(share.id)).thread.source, null);
      assert.equal(
        (await reader.run("search.threads", { query: turn.text })).count,
        0,
      );
      await assert.rejects(
        reader.run("context.assemble", { threadId: turn.threadId }),
        notFound,
      );
    },
  );

  await t.test(
    "unclear words do not split a clean anonymous speaker or merge overlapping voices",
    async () => {
      const recording = spec();
      const { rootId } = recording;
      await create(recording);
      await complete(rootId, {
        title: "Timing",
        turns: [
          { ...line("s1", 0, "Before Friday."), uncertain: true },
          line("s2", 1700, "Is that a deadline?"),
          line("s1", 3300, "It is tentative."),
          { ...line("unknown", 3500, "What?"), uncertain: true },
        ],
      });
      const original = await owner.read(rootId);
      const [first, second, same, overlap] = original.turns;
      assert.deepEqual(first.speaker, same.speaker);
      assert.equal(first.speaker.name, "Speaker 1");
      assert.equal(first.uncertain, true);
      assert.equal(second.speaker.name, "Speaker 2");
      assert.equal(overlap.speaker.name, "Unknown speaker");
      assert.equal(
        (await reader.get(rootId)).thread.transcription.speakerCount,
        2,
      );
      const changed = await owner.run("transcription.identify", {
        rootId,
        turnId: first.id,
        scope: "turn",
        name: "Alex",
        revision: original.revision,
      });
      assert.equal(changed.turns[0].speaker.name, "Alex");
      assert.equal(changed.turns[0].uncertain, true);
      assert.equal(changed.turns[2].speaker.name, "Speaker 1");
      assert.notEqual(changed.turns[0].speaker.id, changed.turns[2].speaker.id);
    },
  );

  await t.test(
    "a single correction can join an identified voice and undo restores the guest group",
    async () => {
      const recording = spec({ source: "call" });
      const { rootId } = recording;
      await create(recording);
      await complete(rootId, {
        title: "Questions",
        turns: [
          line("me", 0, "Ready?"),
          line("other", 1000, "Yes."),
          line("other", 2000, "I have a question."),
          { ...line("me", 2300, "Overlapping speech"), uncertain: true },
          { ...line("unknown", 2400, "Unclear words"), uncertain: true },
        ],
      });
      const original = await owner.read(rootId);
      const [mine, target, other, overlap, unclear] = original.turns;
      assert.equal(mine.speaker.memberId, owner.id);
      assert.equal(overlap.speaker.memberId, undefined);
      assert.equal(unclear.uncertain, true);
      assert.notEqual(unclear.speaker.id, overlap.speaker.id);
      assert.equal(overlap.speaker.name, "Unknown speaker");
      assert.equal(unclear.speaker.name, "Unknown speaker");
      assert.equal(
        (await reader.get(unclear.threadId)).thread.transcription.turn.speaker
          .name,
        "Unknown speaker",
      );
      assert.equal(target.speaker.name, "Speaker 1");
      const card = (await reader.get(rootId)).thread;
      assert.equal(card.transcription.speakerCount, 2);
      assert.equal(card.replyCount, 1);
      assert.deepEqual(
        card.replyAuthors.map((author) => author.authorId),
        [owner.id],
      );
      assert.equal(card.replyAuthors[0].speaker, undefined);
      assert.equal((await reader.get(mine.topicThreadId)).thread.replyCount, 5);
      const change = { rootId, turnId: target.id, scope: "speaker" };
      const guest = await owner.run("transcription.identify", {
        ...change,
        name: "Visitor",
        revision: original.revision,
      });
      const moved = await owner.run("transcription.identify", {
        ...change,
        scope: "turn",
        memberId: owner.id,
        revision: guest.revision,
      });
      assert.deepEqual(moved.turns[1].speaker, mine.speaker);
      assert.equal(moved.turns[2].speaker.id, other.speaker.id);
      const restored = await owner.run("transcription.identify", {
        ...change,
        scope: "turn",
        name: "Visitor",
        revision: moved.revision,
      });
      assert.deepEqual(restored.turns, guest.turns);
      assert.equal(
        (await owner.get(rootId)).thread.transcription.speakerCount,
        2,
      );
      const linked = await owner.run("transcription.identify", {
        ...change,
        memberId: visitor.id,
        revision: restored.revision,
      });
      assert.equal(linked.turns[2].speaker.memberId, visitor.id);
      assert.notEqual(linked.turns[2].speaker.memberId, reader.id);
      const named = await owner.run("transcription.identify", {
        rootId,
        turnId: overlap.id,
        revision: linked.revision,
        scope: "speaker",
        name: "Sam",
      });
      assert.equal(
        (await owner.get(rootId)).thread.transcription.speakerCount,
        3,
      );
      assert.deepEqual(named.turns[4].speaker, unclear.speaker);
      const undone = await owner.run("transcription.identify", {
        rootId,
        turnId: overlap.id,
        revision: named.revision,
        scope: "speaker",
      });
      assert.deepEqual(undone.turns, linked.turns);
      assert.equal(
        (await owner.get(rootId)).thread.transcription.speakerCount,
        2,
      );
      const privateChild = await post(
        "A private response",
        target.threadId,
        "private",
      );
      assert.deepEqual(await owner.replies(target.threadId), []);
      assert.equal((await owner.get(target.threadId)).thread.replyCount, 0);
      assert.equal((await reader.get(target.threadId)).thread.replyCount, 1);
      await reader.run("thread.publish", {
        threadId: privateChild.id,
        scope: "with_replies",
      });
      assert.equal((await owner.get(target.threadId)).thread.replyCount, 1);
      assert.deepEqual(await visitor.read(rootId), undone);
      await owner.run("thread.delete", { threadId: rootId });
      assert.equal(
        (await reader.get(privateChild.id)).thread.body,
        "A private response",
      );
    },
  );

  await t.test(
    "revoked writers, delegated sessions and duplicate submissions cannot publish speech",
    async () => {
      const input = spec();
      const { rootId } = input;
      await assert.rejects(
        visitor.run("transcription.create", { ...session, ...input }),
        forbidden,
      );
      await assert.rejects(
        visitor.run("transcription.create", {
          ...session,
          memberId: visitor.id,
          ...input,
        }),
        forbidden,
      );
      await create(input);
      const delegated = (name, data) =>
        owner.transaction((ctx) =>
          registry.commands
            .get(name)
            .run(data, { ...ctx, actor: { ...ctx.actor, agentId: agent.id } }),
        );
      await assert.rejects(
        delegated("transcription.complete", { ...session, rootId, result }),
        forbidden,
      );
      await assert.rejects(
        reader.run("transcription.complete", {
          workspaceId,
          memberId: reader.id,
          rootId,
          result,
        }),
        forbidden,
      );
      await db
        .delete(channelMembers)
        .where(
          and(
            eq(channelMembers.channelId, channelId),
            eq(channelMembers.userId, owner.id),
          ),
        );
      await assert.rejects(complete(rootId, result), forbidden);
      await db.insert(channelMembers).values({ channelId, userId: owner.id });
      await db
        .update(channels)
        .set({ archived: true })
        .where(eq(channels.id, channelId));
      await assert.rejects(complete(rootId, result), forbidden);
      await db
        .update(channels)
        .set({ archived: false })
        .where(eq(channels.id, channelId));
      await db
        .update(members)
        .set({ active: false })
        .where(eq(members.id, owner.id));
      await assert.rejects(complete(rootId, result), notFound);
      await db
        .update(members)
        .set({ active: true })
        .where(eq(members.id, owner.id));
      await complete(rootId, result);
      await assert.rejects(
        delegated("transcription.get", { rootId }),
        notFound,
      );
      await assert.rejects(
        delegated("thread.delete", { threadId: rootId }),
        forbidden,
      );
      await assert.rejects(
        owner.run("transcription.identify", {
          rootId,
          turnId: randomUUID(),
          revision: 1,
          scope: "speaker",
          name: "Visitor",
        }),
        notFound,
      );
      assert.equal(
        (await owner.read(rootId)).turns.length,
        result.turns.length,
      );
      await owner.run("thread.delete", { threadId: rootId });
    },
  );

  await t.test(
    "a deleted processing root cannot be revived by a late worker",
    async () => {
      const input = spec();
      await create(input);
      const { rootId } = input;
      let finishing;
      await owner.transaction(async (ctx) => {
        await registry.commands
          .get("thread.delete")
          .run({ threadId: rootId }, ctx);
        finishing = complete(rootId, result);
        await ctx.db.execute(sql`select pg_sleep(0.05)`);
      });
      await assert.rejects(finishing, notFound);
      await assert.rejects(owner.read(rootId), notFound);
      assert.equal(
        (await db.select().from(threads).where(eq(threads.rootId, rootId)))
          .length,
        1,
      );
    },
  );

  await t.test(
    "2,000 turns retain timeline order and stable IDs across batches and pages",
    async () => {
      const input = spec({ durationMs: 2000000 });
      const { rootId } = input;
      await create(input);
      const human = await post("While processing", rootId);
      const turns = Array.from({ length: 2000 }, (_, i) =>
        line("one", i * 1000, `Utterance ${i}`, 0),
      );
      await complete(rootId, { title: "Long meeting", turns });
      const original = await reader.read(rootId);
      assert.equal(original.turns.length, 2000);
      assert.equal(new Set(original.turns.map((t) => t.threadId)).size, 2000);
      const openers = await reader.replies(rootId);
      assert.equal(openers.length, 2);
      const threadId = original.turns[0].topicThreadId;
      assert.equal(openers[0].id, threadId);
      assert.equal(openers[0].replyCount, 2000);
      assert.equal(openers[0].body, "Topic 1");
      assert.equal(openers[0].transcription.topic, 0);
      assert.equal(openers[1].id, human.id);
      assert.equal(openers[1].transcription, undefined);
      const pageAround = async (position) =>
        (
          await reader.run("thread.listReplies", {
            threadId: rootId,
            limit: 1,
            ...position,
          })
        ).threads.map((t) => t.id);
      assert.deepEqual(await pageAround({ before: human.id }), [threadId]);
      assert.deepEqual(await pageAround({ after: threadId }), [human.id]);
      assert.deepEqual(await pageAround({ around: { threadId: human.id } }), [
        threadId,
        human.id,
      ]);
      assert.deepEqual(await pageAround({ around: { threadId } }), [threadId]);
      assert.equal((await owner.get(rootId)).firstUnreadReplyId, human.id);
      await owner.run("thread.markRead", {
        threadId: rootId,
        lastVisibleReplyId: threadId,
      });
      assert.equal((await owner.get(rootId)).firstUnreadReplyId, human.id);
      await owner.run("thread.markRead", {
        threadId: rootId,
        lastVisibleReplyId: human.id,
      });
      assert.equal((await owner.get(rootId)).firstUnreadReplyId, null);
      const ids = [];
      let before;
      do {
        const page = await reader.run("thread.listReplies", {
          threadId,
          limit: 100,
          before,
        });
        ids.unshift(...page.threads.map((r) => r.id));
        before = page.nextBefore;
      } while (before);
      assert.deepEqual(
        ids,
        original.turns.map((t) => t.threadId),
      );
      const changed = await owner.run("transcription.identify", {
        rootId,
        turnId: original.turns[0].id,
        scope: "speaker",
        name: "Host",
        revision: original.revision,
      });
      assert.equal(
        changed.turns.filter((t) => t.speaker.name === "Host").length,
        2000,
      );
      assert.equal(
        (await reader.get(ids.at(-1))).thread.transcription.turn.speaker.name,
        "Host",
      );
      await owner.run("thread.delete", { threadId: rootId });
      assert.equal(
        (await reader.get(human.id)).thread.body,
        "While processing",
      );
      await assert.rejects(reader.read(rootId), notFound);
      await assert.rejects(reader.get(threadId), notFound);
    },
  );

  await t.test(
    "a failed model alias belongs only to the recorder's signed-in direct view",
    async () => {
      const input = spec();
      const { rootId } = input;
      const detail = async () => (await owner.get(rootId)).thread.transcription;
      const hidden = (value) =>
        assert.doesNotMatch(
          JSON.stringify(value),
          /Voice editor|Private alias|modelFailure/,
        );
      await create(input);
      await status(rootId, "failed", "model");
      assert.deepEqual((await detail()).modelFailure, {
        scope: "personal",
        name: "Voice editor",
      });
      const share = await owner.run("thread.share", {
        threadId: rootId,
        channelId,
        body: "Discussion",
      });
      hidden(share.source);
      hidden(await owner.get(share.id));
      hidden(await reader.get(rootId));
      hidden(await reader.get(share.id));
      const sent = await owner.run("thread.listSent");
      assert.equal(
        sent.find((r) => r.id === rootId).transcription.modelFailure.name,
        "Voice editor",
      );
      hidden(sent.find((r) => r.id === share.id).source);
      hidden(
        await owner.run("search.threads", {
          query: "Transcribed conversation",
        }),
      );
      hidden(await db.select().from(events));
      for (const mode of [
        "agent",
        "delegated",
        "plugin",
        "cloud",
        "other session",
        "no session",
      ]) {
        const result = await owner.transaction((ctx) => {
          const name = "thread.get",
            query = { threadId: rootId };
          const run = () => registry.commands.get(name).run(query, ctx);
          if (mode === "plugin")
            return scopedCommand(
              registry,
              ctx,
              { threadId: rootId, channelId, file: false },
              name,
              query,
              [],
            );
          if (mode === "delegated") beginDelegatedRead(ctx, name);
          if (mode === "agent") ctx.actor = { ...ctx.actor, agentId: agent.id };
          if (mode === "cloud")
            ctx.onBehalfOfCloudAgent = { id: agent.id, alias: "Dot" };
          if (mode === "other session")
            return requests.run({ sessionId: reader.sessionId }, run);
          if (mode === "no session") return requests.exit(run);
          return run();
        });
        hidden(result);
      }
      const change = (values) =>
        db.update(models).set(values).where(eq(models.id, model.aiModelId));
      await change({
        choices: [
          { modelId: model.modelId, enabled: false, alias: "Private alias" },
        ],
      });
      assert.deepEqual((await detail()).modelFailure, {
        scope: "personal",
        name: "Private alias",
      });
      await change({
        choices: [
          { modelId: "another", enabled: true, alias: "Private alias" },
        ],
      });
      hidden(await detail());
      assert.match((await detail()).error, /selected model/);
      await change({ choices: [] });
      await owner.run("transcription.retry", { rootId });
      hidden(await detail());
      await status(rootId, "failed", "storage");
      hidden(await detail());
      await owner.run("thread.delete", { threadId: rootId });
    },
  );

  await t.test(
    "a channel read crossing completion returns the ready title, topics and visible human replies together",
    async () => {
      const privatePost = spec({ isPrivate: true });
      const publicPost = spec();
      await create(privatePost);
      await create(publicPost);
      await post("While processing", publicPost.rootId);
      await post("A private follow-up", publicPost.rootId, "private");
      const shared = await owner.run("thread.share", {
        threadId: publicPost.rootId,
        channelId,
        body: "Meeting notes",
      });
      const plan = {
        title: "Browser Viewer",
        turns: Array.from({ length: 7 }, (_, i) =>
          line("s1", i * 1000, `Viewer note ${i}`),
        ),
      };
      let pending;
      await db.transaction(async (tx) => {
        // Pause the actual command after its initial direct-reply counts
        // and before the transcript lookup. Publication never uses reactions.
        await tx.execute(
          sql`lock table ${threadReactions} in access exclusive mode`,
        );
        pending = Promise.all([
          owner.run("thread.listInChannel", { channelId }),
          reader.transaction((ctx) =>
            scopedCommand(
              registry,
              ctx,
              { file: false },
              "thread.get",
              { threadId: publicPost.rootId },
              [],
            ),
          ),
        ]);
        for (let i = 0; i < 250; i++) {
          const [waiting] = await tx.execute(sql`
            select count(distinct pid)::int as readers from pg_locks where not granted
              and pg_backend_pid() = any(pg_blocking_pids(pid))
          `);
          if (waiting.readers === 2) break;
          if (i === 249)
            assert.fail("Channel view did not reach the reaction lookup");
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await complete(privatePost.rootId, plan);
        await complete(publicPost.rootId, result);
      });
      const [{ threads: page }, scoped] = await pending;
      assert.equal(scoped.thread.transcription.status, "ready");
      assert.equal(scoped.thread.body, result.title);
      assert.equal(scoped.thread.replyCount, 3);
      assert.equal(scoped.thread.transcription.canManage, false);
      const root = page.find((row) => row.id === privatePost.rootId);
      assert.equal(root.transcription.status, "ready");
      assert.equal(root.replyCount, 1);
      assert.equal(root.body, plan.title);
      assert.deepEqual(root.replyAuthorIds, [owner.id]);
      assert.deepEqual(
        root.replyAuthors.map((author) => author.authorId),
        [owner.id],
      );
      const [topic] = await owner.replies(root.id);
      assert.equal(topic.replyCount, 7);
      const visible = page.find((row) => row.id === publicPost.rootId);
      assert.equal(visible.transcription.status, "ready");
      assert.equal(visible.replyCount, 3);
      assert.equal(visible.body, result.title);
      assert.deepEqual(
        new Set(visible.replyAuthorIds),
        new Set([owner.id, reader.id]),
      );
      assert.equal(
        page.find((row) => row.id === shared.id).source.body,
        result.title,
      );
      const other = (await reader.run("thread.listInChannel", { channelId }))
        .threads;
      assert.ok(!other.some((row) => row.id === privatePost.rootId));
      assert.equal(
        other.find((row) => row.id === publicPost.rootId).replyCount,
        4,
      );
    },
  );
});
