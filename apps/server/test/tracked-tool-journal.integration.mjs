import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { agentRunItems } from "@work-system/db/schema/agent-runs";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { toolCommandMeta } from "@work-system/protocol/agent-runs";
import {
  isTrackedTool,
  trackContextMeta,
} from "@work-system/protocol/tracked-tools";
import { and, eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("MCP discovery, intake and published legacy journal pages agree on tracked reads", {
  timeout: 120000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-tool-journal-"));
  const host = await openDatabase(join(dir, "db"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Journal" });
  const owner = await signup(host, "Owner", workspaceId, secret);
  const peer = await signup(host, "Reader", workspaceId, secret);
  const { invoke, origin } = await listenToCommands(
    t,
    db,
    makeRegistry(),
    secret,
  );
  await db.insert(models).values({
    workspaceId,
    creatorId: owner.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: origin,
    secret: "",
    keyLast4: "",
  });
  const channelId = randomUUID();
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    type: "workspace",
    name: "journal",
    creatorId: owner.id,
  });
  await db
    .insert(channelMembers)
    .values([owner, peer].map((who) => ({ channelId, userId: who.id })));
  const call = (name, input) => invoke(owner, name, input);
  const { token } = await call("auth.delegate", { agentId: "journal" });
  const response = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });
  assert.equal(response.status, 200);
  const { result } = await response.json();
  const marked = result.tools.filter(
    (tool) => tool._meta?.[trackContextMeta] === true,
  );
  for (const name of [
    "context_get_thread",
    "context_get_channel",
    "get_thread",
    "search_threads",
    "attachment_get",
    "pluginToolResult_get",
  ])
    assert.ok(
      marked.some((tool) => tool.name === name),
      name,
    );
  for (const tool of marked) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.ok(isTrackedTool(tool.name), tool.name);
    assert.ok(isTrackedTool(tool._meta[toolCommandMeta].replaceAll(".", "_")));
  }
  assert.ok(!marked.some((tool) => tool.name === "list_members"));

  const threadId = randomUUID(),
    answerId = randomUUID(),
    runId = randomUUID(),
    deviceKey = randomBytes(32).toString("hex"),
    at = new Date().toISOString();
  await call("thread.syncPrivate", {
    id: threadId,
    kind: "thread",
    channelId,
    revision: 1,
    body: "Question",
  });
  await call("agentRun.bind", {
    runId,
    deviceKey,
    threadId,
    answerId,
    harness: "codex",
    startedAt: at,
    deviceName: "Device",
  });
  const marker = "Tracked input and output";
  const safe = (value) => assert.ok(!JSON.stringify(value).includes(marker));
  const row = (seq, name, text) => ({
    seq,
    at,
    itemId: `tool-${seq}`,
    method: "item/completed",
    kind: "tool_call",
    detail: {
      name,
      status: "failed",
      progress: [text],
      argumentsSummary: text,
      resultSummary: text,
    },
  });
  const entry = row(1, "mcp__work_system__thread_get", marker);
  const ordinary = row(2, "mcp__other__thread_get", "unrelated");
  const request = {
    seq: 3,
    at,
    itemId: "approval",
    kind: "request",
    method: "claude/canUseTool",
    detail: {},
    request: {
      id: "card",
      kind: "tool",
      params: { tool: "context_get_channel", argumentsSummary: marker },
      reason: marker,
      permissions: { input: marker },
      scopes: [],
      choices: [
        { id: "deny", label: "Deny", description: marker, value: "deny" },
      ],
    },
  };
  const body = "Visible published answer";
  await call("agentRun.update", {
    runId,
    deviceKey,
    updateSeq: 1,
    state: "completed",
    body,
    workLog: [entry, ordinary, request],
  });
  const rows = () =>
    db.select().from(agentRunItems).where(eq(agentRunItems.runId, runId));
  safe(await rows());
  await call("thread.publish", {
    threadId,
    scope: "with_replies",
    includeWorkLogs: true,
  });
  const replace = (seq, fields) =>
    db
      .update(agentRunItems)
      .set(fields)
      .where(and(eq(agentRunItems.runId, runId), eq(agentRunItems.seq, seq)));
  // Simulate rows persisted by a server predating the intake filter.
  const resolution = {
    status: "resolved",
    choiceId: "deny",
    responseId: randomUUID(),
    outcome: "denied",
  };
  await replace(1, { entry });
  await replace(3, {
    entry: request,
    resolution: {
      ...resolution,
      feedback: marker,
      answer: marker,
      granted: { data: marker },
    },
  });
  const raw = await rows();
  assert.ok(JSON.stringify(raw).includes(marker));
  for (const reader of [owner, peer]) {
    const items = [];
    let after = 0;
    for (let i = 0; i < 3; i++) {
      const page = await invoke(reader, "agentRun.get", {
        answerId,
        after,
        limit: 1,
      });
      safe(page);
      assert.equal(page.run.body, body);
      assert.equal(page.run.logsVisible, true);
      assert.equal(page.items.length, 1);
      assert.equal(page.hasMore, i < 2);
      items.push(page.items[0]);
      after = page.nextCursor;
    }
    assert.deepEqual(items[0].entry.detail, {
      name: entry.detail.name,
      status: "failed",
    });
    assert.deepEqual(items[1].entry.detail, ordinary.detail);
    assert.deepEqual(items[2].entry.request.params, {
      tool: "context_get_channel",
    });
    assert.deepEqual(items[2].resolution, resolution);
  }
  assert.deepEqual(await rows(), raw);
});
