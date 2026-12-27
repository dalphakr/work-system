import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands as chat } from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import { getEntity } from "@work-system/protocol/entities";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { fileCommands } from "@work-system/protocol/projects";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { publicReader } from "./public-database";
import { test } from "./samples";

test("a discussion never edits the linked GitHub file or the original row", async ({
  scenario,
}) => {
  const { owner, projectId, database } = scenario;
  const file = { projectId, path: "README.md" };
  const table = { rdb: database, schema: "sales", table: "orders" };
  const scope = { excludePrivateThreads: true };
  const readFile = async () =>
    fileCommands.read.output.parse(await owner(fileCommands.read.name, file));
  const rows = async () =>
    tableCommands.rows.output.parse(
      await owner(tableCommands.rows.name, { ...table, ...scope }),
    );
  const entity = async (filtered: boolean) =>
    getEntity.output.parse(
      await owner(getEntity.name, {
        rdb: database,
        entity: "customers",
        key: ["1001"],
        ...(filtered && scope),
      }),
    );
  const countFile = async (filtered: boolean) =>
    fileCommentCommands.get.output.parse(
      await owner(fileCommentCommands.get.name, {
        ...file,
        ...(filtered && scope),
      }),
    );
  const countData = async (filtered: boolean) =>
    dataChannelCommands.get.output.parse(
      await owner(dataChannelCommands.get.name, {
        ...table,
        ...(filtered && scope),
      }),
    );
  const original = await readFile();
  const initial = await rows();
  const anchor = initial.rows.find(
    (row) => row.values.id === "1001",
  )?.row_anchor;
  if (!anchor) throw Error("Missing row address");
  for (const get of [countFile, countData]) {
    expect(await get(true)).toMatchObject({
      channelId: null,
      threadCount: 0,
      canPost: true,
    });
    expect((await get(false)).channelId).toBeNull();
  }
  const { channelId } = fileCommentCommands.ensure.output.parse(
    await owner(fileCommentCommands.ensure.name, file),
  );
  // A resolved address alone does not create a conversation.
  expect((await countFile(true)).channelId).toBeNull();
  const write = async (body: string, destination: object) => {
    const message = {
      id: randomUUID(),
      body,
      visibility: "public",
      ...destination,
    };
    const post = chat.createThread.output.parse(
      await owner(chat.createThread.name, message),
    );
    const retry = chat.createThread.output.parse(
      await owner(chat.createThread.name, message),
    );
    expect(retry.id).toBe(post.id);
    return post;
  };
  const fileTarget = {
    channelId,
    file,
    fileAnchor: { quote: "June campaign", prefix: "# ", suffix: "", line: 1 },
  };
  const rowTarget = { data_channel: table, row_anchor: anchor };
  await write("Private editorial note", {
    ...fileTarget,
    visibility: "private",
  });
  await write("Private order note", { ...rowTarget, visibility: "private" });
  const a = await write("Can we review these notes?", fileTarget);
  const b = await write("Please confirm this order.", rowTarget);
  for (const [get, post] of [
    [countFile, a],
    [countData, b],
  ] as const) {
    expect((await get(false)).threadCount).toBe(2);
    expect(await get(true)).toMatchObject({
      channelId: post.channelId,
      threadCount: 1,
    });
    const feed = chat.listThreads.output.parse(
      await owner(chat.listThreads.name, {
        channelId: post.channelId,
        ...scope,
      }),
    );
    expect(feed.threads.map((v) => v.id)).toEqual([post.id]);
    const reply = await write("Confirmed.", {
      parentThreadId: post.id,
      channelId: post.channelId,
    });
    expect(reply.parentThreadId).toBe(post.id);
  }
  expect((await countFile(true)).anchors.map((v) => v.threadId)).toEqual([
    a.id,
  ]);
  expect((await entity(false)).threads).toHaveLength(2);
  expect((await entity(true)).threads.map((v) => v.id)).toEqual([b.id]);
  const current = await rows();
  expect(current.rows.map((v) => v.values)).toEqual(
    initial.rows.map((v) => v.values),
  );
  expect(
    current.rows.find((row) => row.values.id === "1001")?.thread_count,
  ).toBe(1);
  expect((await readFile()).revision).toBe(original.revision);

  // A deleted comment stays navigable while another member can read a reply.
  // It must never bring the deleted quote back into the document.
  await owner(chat.deleteThread.name, { threadId: a.id });
  const remaining = await countFile(true);
  expect(remaining.channelId).toBe(a.channelId);
  expect(remaining.threadCount).toBe(0);
  expect(remaining.anchors).toEqual([]);
  const peerFile = () =>
    scenario.guest(fileCommentCommands.get.name, { ...file, ...scope });
  expect(await peerFile()).toMatchObject({
    channelId: a.channelId,
    threadCount: 0,
    anchors: [],
  });
  const sharedFeed = chat.listThreads.output.parse(
    await scenario.guest(chat.listThreads.name, {
      channelId: remaining.channelId,
      ...scope,
    }),
  );
  expect(sharedFeed.threads.map((v) => v.id)).toEqual([a.id]);
  expect(sharedFeed.threads[0]?.deletedAt).toBeTruthy();
  const replies = chat.listReplies.output.parse(
    await scenario.guest(chat.listReplies.name, { threadId: a.id, ...scope }),
  );
  expect(replies.threads.map((v) => v.body)).toEqual(["Confirmed."]);
  await owner(chat.deleteThread.name, { threadId: replies.threads[0]?.id });
  expect((await countFile(true)).channelId).toBeNull();
  expect(await peerFile()).toMatchObject({ channelId: null, threadCount: 0 });
  expect((await countFile(false)).threadCount).toBe(1);
});

test("the connector can jump to an unread Cloud Agent answer", async ({
  scenario,
}) => {
  const { owner, channelId } = scenario;
  const agent = await scenario.connectAgent();
  const question = chat.createThread.output.parse(
    await owner(chat.createThread.name, {
      id: randomUUID(),
      channelId,
      body: `[@Dot](agent://${agent}) Where is the report?`,
    }),
  );
  const filter = { excludePrivateThreads: true, excludeRunEvents: true };
  const request = { threadId: question.id, ...filter };
  const first = async () =>
    chat.getThread.output.parse(await owner(chat.getThread.name, request))
      .firstUnreadReplyId;
  await owner(chat.readThread.name, { ...request, lastVisibleReplyId: null });
  await owner(chat.createThread.name, {
    id: randomUUID(),
    channelId,
    parentThreadId: question.id,
    body: "Notes for myself.",
  });
  expect(await first()).toBeNull();
  const answerId = await scenario.answerMention();
  expect(await first()).toBe(answerId);
  await owner(chat.readThread.name, {
    ...request,
    lastVisibleReplyId: answerId,
  });
  expect(await first()).toBeNull();
});

test("reading a public row and its discussion does not enroll a member or allow writing", async ({
  scenario,
}) => {
  const { guest } = scenario;
  const { membership, post, discussion } = await publicReader(scenario);
  const channelId = post.channelId;
  const feed = chat.listThreads.output.parse(
    await guest(chat.listThreads.name, {
      channelId,
      excludePrivateThreads: true,
    }),
  );
  expect(feed.threads.map((v) => v.id)).toEqual([post.id]);
  await guest(chat.markRead.name, { threadId: post.id, channelId });
  expect((await membership())?.my_role).toBeNull();
  expect((await discussion()).canPost).toBe(false);
  await expect(
    guest(chat.createThread.name, {
      id: randomUUID(),
      channelId,
      parentThreadId: post.id,
      body: "This must not be posted.",
    }),
  ).rejects.toThrow(/403/);
  expect((await membership())?.my_role).toBeNull();
  expect(
    chat.listReplies.output.parse(
      await guest(chat.listReplies.name, { threadId: post.id }),
    ).threads,
  ).toHaveLength(0);
});
