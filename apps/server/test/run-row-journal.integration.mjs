import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { agentRunItems } from "@work-system/db/schema/agent-runs";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { context } from "../src/context.ts";
import { publishRunLogs } from "../src/modules/agent-runs/index.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

// Three synthetic native events projected by the pre-DA-06 Runtime (3fa38e41).
const at = "2026-12-03T00:00:00.000Z";
const historical = {
  seq: 1,
  revision: 3,
  itemId: "demo-tool",
  nativeThreadId: "demo-thread",
  nativeTurnId: "demo-turn",
  nativeRequestId: null,
  at,
  method: "item/started",
  finishedAt: at,
  status: "completed",
  kind: "tool_call",
  detail: {
    name: "row_insert",
    status: "completed",
    argumentsSummary: '{"name":"example-arguments"}',
    progress: ["example-progress"],
    resultSummary: "example-result",
  },
};

test("DA-06 public journals mask device row payloads on both sides of synchronization", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "row-journal-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const db = host.db;
  const secret = randomBytes(32).toString("hex");
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Journal" });
  const a = await signup(host, "Author", workspaceId, secret);
  const b = await signup(host, "Reader", workspaceId, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const { invoke } = await listenToCommands(
    t,
    db,
    makeRegistry(host.userSql.available),
    secret,
  );
  const room = await invoke(a, "channel.create", { name: "Journal" });
  const { id: threadId } = await invoke(a, "thread.create", {
    channelId: room.id,
    body: "Prompt",
  });
  const answerId = randomUUID();
  const binding = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
  };
  await invoke(a, "agentRun.bind", {
    ...binding,
    answerId,
    threadId,
    startedAt: at,
    harness: "codex",
    deviceName: "Fixture",
  });
  const read = (who, after = 0, limit = 100) =>
    invoke(who, "agentRun.get", { answerId, after, limit });
  const write = (updateSeq, workLog, extra = {}) =>
    invoke(a, "agentRun.update", { ...binding, updateSeq, workLog, ...extra });
  const stored = (seq) =>
    and(eq(agentRunItems.runId, binding.runId), eq(agentRunItems.seq, seq));
  const load = async (seq) =>
    (await db.select().from(agentRunItems).where(stored(seq)))[0];
  const names = [
    "row_insert",
    "mcp__another__row_insert",
    "read_file",
    "mcp__work_system__row_update",
  ];
  const entries = names.map((name, index) => ({
    ...historical,
    seq: index + 1,
    itemId: `demo-tool${index}`,
    detail: { ...historical.detail, name },
  }));
  const approval = {
    ...historical,
    seq: 5,
    itemId: "approval",
    method: "claude/canUseTool",
    nativeRequestId: "approve-1",
    kind: "request",
    detail: {},
    request: {
      id: randomUUID(),
      kind: "tool",
      reason: null,
      permissions: null,
      choices: [{ id: "allow", label: "allow", value: "allow" }],
      scopes: [],
      blocking: true,
      secret: false,
      params: {
        serverName: "Claude Code",
        tool: "mcp__work_system__row_delete",
        argumentsSummary: "example-arguments",
      },
    },
  };
  await write(1, [...entries, approval], { body: "Answer" });
  for (const seq of [1, 4, 5]) {
    assert.ok(!JSON.stringify((await load(seq)).entry).includes("example-"));
  }
  // Simulate rows already on disk before the server upgrade, including approval choices.
  for (const entry of [entries[0], approval]) {
    const current = await load(entry.seq);
    await db
      .update(agentRunItems)
      .set({ entry: { ...current.entry, ...entry } })
      .where(stored(entry.seq));
  }
  const before = await load(1);
  await write(2, [entries[0], approval]);
  assert.deepEqual(await load(1), before);
  await write(3, [], { state: "completed" });
  await invoke(a, "thread.publish", {
    threadId: answerId,
    scope: "thread_only",
    includeWorkLogs: true,
  });
  const pages = await Promise.all([a, b].map((who) => read(who)));
  const expectedPositions = await Promise.all(
    [1, 2, 3, 4, 5].map(async (seq) => [seq, 3, (await load(seq)).cursor]),
  );
  for (const page of pages) {
    assert.equal(page.run.logsVisible, true);
    assert.deepEqual(
      page.items.map((i) => [i.entry.seq, i.entry.revision, i.cursor]),
      expectedPositions,
    );
    for (const i of [0, 3])
      assert.deepEqual(page.items[i].entry.detail, {
        name: names[i],
        status: "completed",
      });
    for (const i of [1, 2])
      assert.deepEqual(page.items[i].entry.detail, entries[i].detail);
    assert.equal(
      page.items[4].entry.request.params.argumentsSummary,
      undefined,
    );
    assert.deepEqual(
      page.items[4].entry.request.choices,
      approval.request.choices,
    );
  }
  assert.deepEqual((await read(b, 2, 1)).items, [pages[1].items[2]]);
  assert.deepEqual(await load(1), before);
  assert.deepEqual((await load(4)).entry.detail, {
    name: names[3],
    status: "completed",
  });

  // Withdraw work-log visibility on the same, still-readable answer.
  await db.transaction((tx) =>
    publishRunLogs(
      context(tx, {
        workspaceId,
        memberId: a.id,
        role: "admin",
      }),
      [answerId],
      false,
    ),
  );
  const hidden = await read(b);
  assert.equal(hidden.run.logsVisible, false);
  assert.deepEqual(hidden.items, []);
  assert.deepEqual((await read(a)).items, pages[0].items);
  await invoke(a, "thread.delete", { threadId: answerId });
  await assert.rejects(read(b), { code: "not_found", status: 404 });
});
