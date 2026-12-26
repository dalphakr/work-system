import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands as chat } from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import { getEntity } from "@work-system/protocol/entities";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { fileCommands } from "@work-system/protocol/projects";
import { tableCommands } from "@work-system/protocol/rdb-structure";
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
});
