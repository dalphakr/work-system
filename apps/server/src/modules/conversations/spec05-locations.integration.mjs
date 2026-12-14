import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import {
  channels,
  notifications,
  threads,
} from "@work-system/db/schema/conversations";
import { fileChannels } from "@work-system/db/schema/file-comments";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { tableChannels } from "@work-system/db/schema/table-comments";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { searchCommands } from "@work-system/protocol/search";
import { Registry } from "../../registry.ts";
import { register as registerSearch } from "../search/index.ts";
import { registerHome } from "./home.ts";

test("file and data comment locations omit '#' and use RDB display path across feed, notifications, sentChannels and search (05 용어, UR-11, UR-12, SR-07)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "work-system spec05-loc "));
  let database;
  t.after(async () => {
    try {
      await database?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  database = await openDatabase(dir);
  const { db } = database;
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Sales" });
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.test" },
    { id: "bob", name: "Bob", email: "bob@example.test" },
  ]);
  await db.insert(members).values([
    { id: "alice", workspaceId, role: "owner", active: true },
    { id: "bob", workspaceId, role: "member", active: true },
  ]);
  await db.insert(builtinRdbSettings).values({
    workspaceId,
    displayName: "Sales",
  });
  await db.insert(builtinRdbMembers).values([
    { workspaceId, memberId: "alice", role: "owner" },
    { workspaceId, memberId: "bob", role: "member" },
  ]);
  await db.insert(projects).values({
    id: "proj",
    workspaceId,
    repository: "fixture/proj",
    repositoryId: "1",
    identifier: "PRO",
    name: "Project A",
    visibility: "public",
    defaultBranch: "main",
  });
  await db.insert(projectMembers).values([
    { projectId: "proj", userId: "alice", role: "owner" },
    { projectId: "proj", userId: "bob", role: "member" },
  ]);
  await db.insert(channels).values([
    {
      id: "fc-1",
      workspaceId,
      type: "file",
      name: "docs/spec.md",
      folderPath: "docs",
      creatorId: "alice",
      projectId: "proj",
    },
    {
      id: "dc-rdb",
      workspaceId,
      type: "rdb",
      name: "Sales",
      creatorId: "alice",
    },
    {
      id: "dc-schema",
      workspaceId,
      type: "schema",
      name: "public",
      creatorId: "alice",
    },
    {
      id: "dc-table",
      workspaceId,
      type: "table",
      name: "public.orders",
      creatorId: "alice",
    },
    {
      id: "dc-metric",
      workspaceId,
      type: "metric_view",
      name: "Revenue",
      creatorId: "alice",
    },
  ]);
  await db.insert(fileChannels).values({
    channelId: "fc-1",
    projectId: "proj",
    path: "docs/spec.md",
  });
  await db.insert(tableChannels).values({
    channelId: "dc-table",
    workspaceId,
    rdbId: workspaceId,
    schemaName: "public",
    tableName: "orders",
    relationOid: 16384,
  });

  const now = new Date().toISOString();
  const makePost = (id, channelId, body) => ({
    id,
    channelId,
    authorId: "alice",
    rootId: id,
    path: [],
    body,
    isPrivate: false,
    createdAt: now,
    publishedAt: now,
  });
  await db
    .insert(threads)
    .values([
      makePost("t-file", "fc-1", "locneedle file comment"),
      makePost("t-rdb", "dc-rdb", "locneedle rdb comment"),
      makePost("t-schema", "dc-schema", "locneedle schema comment"),
      makePost("t-table", "dc-table", "locneedle table comment"),
      makePost("t-metric", "dc-metric", "locneedle metric comment"),
    ]);
  await db.insert(notifications).values([
    {
      id: "n-file",
      userId: "bob",
      actorId: "alice",
      threadId: "t-file",
      type: "mention",
    },
    {
      id: "n-table",
      userId: "bob",
      actorId: "alice",
      threadId: "t-table",
      type: "mention",
    },
    {
      id: "n-metric",
      userId: "bob",
      actorId: "alice",
      threadId: "t-metric",
      type: "mention",
    },
  ]);

  const registry = new Registry();
  registerHome(registry);
  registerSearch(registry);
  async function invoke(definition, actor, data) {
    const handler = registry.commands.get(definition.name);
    assert.ok(handler);
    return db.transaction(async (tx) =>
      definition.output.parse(
        await handler.run(definition.input.parse(data), {
          db: tx,
          actor: {
            memberId: actor,
            workspaceId,
            role: actor === "alice" ? "owner" : "member",
          },
          emit: () => {},
        }),
      ),
    );
  }

  const expected = {
    "fc-1": "Project A > docs/spec.md",
    "dc-rdb": "Sales",
    "dc-schema": "Sales > public",
    "dc-table": "Sales > public > orders",
    "dc-metric": "Sales > Metrics > Revenue",
  };

  const sent = await invoke(c.sent, "alice", {});
  assert.deepEqual(
    Object.fromEntries(sent.map((row) => [row.channelId, row.location])),
    expected,
  );

  const sentChannels = await invoke(c.sentChannels, "alice", {});
  assert.deepEqual(
    Object.fromEntries(sentChannels.map((row) => [row.id, row.name])),
    expected,
  );

  const found = await invoke(searchCommands.threads, "alice", {
    query: "locneedle",
  });
  assert.deepEqual(
    Object.fromEntries(
      found.results.map((row) => [row.channelId, row.location]),
    ),
    expected,
  );

  const notes = await invoke(c.notifications, "bob", { filter: "all" });
  assert.deepEqual(
    Object.fromEntries(notes.map((n) => [n.thread.channelId, n.location])),
    {
      "fc-1": "Project A > docs/spec.md",
      "dc-table": "Sales > public > orders",
      "dc-metric": "Sales > Metrics > Revenue",
    },
  );
});
