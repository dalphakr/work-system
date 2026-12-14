import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";

// 01 T-31, T-32: reactions keep the order their emoji first appeared, and
// every reader sees who left each one, a cloud Agent under its own alias.
test("01 T-31·T-32: reactions name who left them in first-appearance order", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-reactions-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Reactions" });
  const a = await signup(host, "Author", workspaceId, secret),
    b = await signup(host, "Reader", workspaceId, secret),
    outsider = await signup(host, "Outsider", workspaceId, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const [dot] = await db
    .insert(cloudAgents)
    .values({
      workspaceId,
      memberId: a.id,
      service: "chatgpt_dot",
      alias: "Dot",
      status: "connected",
      credentialHash: randomUUID(),
    })
    .returning();
  const channelId = randomUUID();
  await db.insert(channels).values({
    id: channelId,
    name: "general",
    creatorId: a.id,
    type: "workspace",
    workspaceId,
  });
  await db
    .insert(channelMembers)
    .values([a, b].map((u) => ({ channelId, userId: u.id })));
  const registry = makeRegistry();
  const { invoke } = await listenToCommands(t, db, registry, secret);
  const post = await invoke(a, "thread.create", {
    channelId,
    body: "Ship it?",
  });
  const threadId = post.id;
  // "🚀" comes first even though "👍" sorts before it.
  await invoke(b, "reaction.add", { threadId, emoji: "🚀" });
  await invoke(a, "reaction.add", { threadId, emoji: "👍" });
  await db.transaction((tx) =>
    registry.commands.get("reaction.add").run(
      { threadId, emoji: "🚀" },
      {
        ...context(tx, {
          workspaceId,
          memberId: a.id,
          role: "member",
          agentId: dot.id,
        }),
        authenticatedMentionAgent: {
          workspaceId,
          memberId: a.id,
          agentId: dot.id,
          name: "Dot",
        },
      },
    ),
  );
  await invoke(a, "reaction.add", { threadId, emoji: "🚀" });

  const read = await invoke(b, "thread.get", { threadId });
  assert.deepEqual(
    read.thread.reactions.map((r) => [r.emoji, r.count, r.mine]),
    [
      ["🚀", 3, true],
      ["👍", 1, false],
    ],
  );
  // Most recent first: A, then Dot (connected by A), then B.
  assert.deepEqual(
    read.thread.reactions[0].people.map((p) => [
      p.memberId,
      p.agent,
      p.cloudAgent?.id ?? null,
    ]),
    [
      [a.id, null, null],
      [a.id, "Dot", dot.id],
      [b.id, null, null],
    ],
  );
  const listed = await invoke(b, "reaction.list", { threadId });
  assert.deepEqual(
    listed.map((r) => [r.emoji, r.count, r.people.length]),
    [
      ["🚀", 3, 3],
      ["👍", 1, 1],
    ],
  );
  // The feed row carries the same people.
  const feed = await invoke(b, "thread.listInChannel", { channelId });
  const row = feed.threads.find((r) => r.id === threadId);
  assert.equal(row.reactions[0].people.length, 3);
  // Removing a reaction drops its person; someone outside the channel sees
  // nothing.
  await invoke(b, "reaction.remove", { threadId, emoji: "🚀" });
  // The order follows the earliest reaction still there, so "🚀" now
  // comes after "👍".
  assert.deepEqual(
    (await invoke(a, "reaction.list", { threadId })).map((r) => [
      r.emoji,
      r.people.map((p) => p.agent),
    ]),
    [
      ["👍", [null]],
      ["🚀", [null, "Dot"]],
    ],
  );
  const dm = randomUUID();
  await db.insert(channels).values({
    id: dm,
    name: "dm",
    creatorId: a.id,
    type: "dm",
    workspaceId,
  });
  await db
    .insert(channelMembers)
    .values([a, b].map((u) => ({ channelId: dm, userId: u.id })));
  const hidden = await invoke(a, "thread.create", { channelId: dm, body: "x" });
  await invoke(b, "reaction.add", { threadId: hidden.id, emoji: "👍" });
  await assert.rejects(
    invoke(outsider, "reaction.list", { threadId: hidden.id }),
    { code: "not_found" },
  );
});
