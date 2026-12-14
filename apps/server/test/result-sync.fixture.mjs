import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import {
  pluginReleases,
  plugins,
  pluginToolResults,
  runResultSync,
} from "@work-system/db/schema/plugins";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import { eq } from "drizzle-orm";

export async function exerciseResultSync({
  get,
  owner,
  second,
  anotherDevice,
  db,
  origin,
}) {
  const key = () => randomBytes(32).toString("hex");
  const sha = (value) => createHash("sha256").update(value).digest("hex");
  const v7 = () =>
    randomUUID().replace(/^(.{14})./, (_, prefix) => prefix + "7");
  assert.equal(
    canonicalJson({ 2: 0, 10: [-0, 1e30], "😀": "é" }),
    '{"10":[0,1e+30],"2":0,"😀":"é"}',
  );
  assert.throws(() => canonicalJson("\uD800"));
  const { workspace, member } = await get(owner, "me.get");
  const pluginId = randomUUID(),
    releaseId = randomUUID();
  const pluginName = "offline-widget",
    toolName = "answer",
    resource = "ui://widget/result";
  await db.insert(plugins).values({
    id: pluginId,
    name: pluginName,
    sourceType: "package",
    workspaceId: workspace.id,
    path: pluginName,
    addedBy: member.id,
    activeReleaseId: releaseId,
    latestReleaseId: releaseId,
    encryptedEnv: "{}",
  });
  await db.insert(pluginReleases).values({
    id: releaseId,
    pluginId,
    createdBy: member.id,
    commitSha: "fixture",
    treeSha: "fixture",
    files: {},
    catalog: {
      skills: [],
      tools: [
        {
          name: toolName,
          inputSchema: { type: "object" },
          _meta: { ui: { resourceUri: resource } },
        },
      ],
      metadata: {
        name: pluginName,
        version: "1",
        displayName: "Offline",
        description: "",
        runOn: "device",
        csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
        envKeys: [],
        fileTypes: [],
        menu: [],
        entrypoints: [],
        skillCount: 0,
        icon: null,
      },
    },
  });
  const deviceKey = key(),
    device = { deviceId: sha(deviceKey), deviceKey };
  const { toolCatalogId } = await get(owner, "plugin.getToolCatalog", device);
  const catalog = { ...device, toolCatalogId },
    tools = [{ pluginId, releaseId, toolName }],
    agentId = "offline";
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Offline widgets",
  });
  const bearer = (token) => ({
    call: async (name, input) => {
      const response = await fetch(origin + "/api/commands/" + name, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + token,
        },
        body: JSON.stringify(input),
      });
      return { status: response.status, value: await response.json() };
    },
  });
  const result = (name = toolName) => ({
    id: v7(),
    pluginId,
    toolName: name,
    input: { 2: 0, 10: [1, true] },
    result: { content: [{ type: "text", text: "done" }] },
  });
  const block = (r) =>
    `{% ws_widget plugin="${pluginName}" resource="${resource}" result="${r.id}" /%}`;
  const refused = async (client, name, data, ...codes) => {
    const { value, status } = await client.call(name, data);
    assert.ok(
      status >= 400 && codes.includes(value.error?.code),
      `Unexpected ${name} status ${status}: ${value.error?.code}`,
    );
  };
  const start = async () => {
    const runId = randomUUID(),
      answerId = randomUUID(),
      threadId = randomUUID(),
      runKey = key();
    await get(owner, "thread.syncPrivate", {
      id: threadId,
      channelId,
      kind: "thread",
      revision: 1,
      body: "Run",
    });
    const source = {
      runId,
      deviceKey: runKey,
      threadId,
      answerId,
      harness: "codex",
      deviceName: "Original",
      startedAt: new Date().toISOString(),
      delegation: { agentId, tools, catalog },
    };
    await get(owner, "agentRun.bind", source);
    const request = {
      agentId,
      deviceKey: runKey,
      run: { id: runId, answerId, threadId, catalog, tools },
    };
    const ordinary = await get(owner, "auth.delegate", request);
    const rows = [result(), result(), result("unavailable")];
    const pendingResults = rows.map(
      ({ id, pluginId, toolName, input, result }) => ({
        id,
        pluginId,
        toolName,
        payloadHash: sha(canonicalJson([input, result])),
      }),
    );
    const terminal = {
      runId,
      deviceKey: runKey,
      updateSeq: 1,
      state: "interrupted",
      body: "Initial",
      usage: { inputTokens: 3, outputTokens: 5 },
      catalog,
      pendingResults,
      pendingUpdateSeq: 4,
      workLog: [
        {
          seq: 1,
          at: source.startedAt,
          itemId: "subagent:" + runId,
          method: "item/completed",
          kind: "subagent",
          detail: { agentThreadId: runId, status: "running" },
        },
      ],
    };
    const grants = await Promise.all([
      get(owner, "agentRun.update", terminal),
      get(owner, "agentRun.update", terminal),
    ]);
    assert.equal(grants[0].resultSyncToken === grants[1].resultSyncToken, true);
    await refused(owner, "auth.delegate", request, "forbidden");
    await refused(
      bearer(ordinary.token),
      "pluginToolResult.create",
      rows[0],
      "unauthenticated",
    );
    return {
      source,
      terminal,
      rows,
      token: grants[0].resultSyncToken,
      body: {
        runId,
        updateSeq: 4,
        body: rows.slice(0, 2).map(block).join("\n\n"),
      },
    };
  };
  const first = await start(),
    { source, terminal, rows, body } = first;
  let client = bearer(first.token);
  const late = {
    runId: source.runId,
    deviceKey: source.deviceKey,
    workLog: [
      {
        ...terminal.workLog[0],
        revision: 2,
        detail: {
          agentThreadId: source.runId,
          status: "completed",
          result: "Child done",
        },
      },
    ],
  };
  await refused(client, "agentRun.syncChildLog", late, "forbidden");
  const logged = await get(owner, "agentRun.syncChildLog", late);
  assert.equal(logged.updateSeq, terminal.updateSeq);
  assert.equal(logged.state, "interrupted");
  await refused(client, "member.list", {}, "forbidden");
  await refused(second, "agentRun.update", terminal, "not_found", "forbidden");
  await refused(
    anotherDevice,
    "agentRun.update",
    { ...terminal, catalog: { ...catalog, deviceKey: key() } },
    "forbidden",
  );
  await refused(
    owner,
    "agentRun.update",
    { ...terminal, pendingResults: [] },
    "forbidden",
  );
  await refused(
    owner,
    "agentRun.update",
    { ...terminal, pendingUpdateSeq: 9 },
    "forbidden",
  );
  await refused(
    client,
    "pluginToolResult.create",
    { ...rows[0], input: {} },
    "forbidden",
  );
  await refused(
    client,
    "pluginToolResult.create",
    { ...rows[0], id: v7() },
    "forbidden",
  );
  await refused(client, "pluginToolResult.create", rows[2], "invalid_input");
  await refused(
    client,
    "agentRun.update",
    { ...body, usage: { inputTokens: 0, outputTokens: 0 } },
    "forbidden",
  );
  await refused(
    client,
    "agentRun.update",
    { ...body, updateSeq: 7 },
    "forbidden",
  );
  await refused(
    client,
    "agentRun.update",
    { ...body, runId: randomUUID() },
    "forbidden",
  );
  await db
    .update(runResultSync)
    .set({ expiresAt: new Date(0) })
    .where(eq(runResultSync.runId, source.runId));
  await refused(client, "pluginToolResult.create", rows[0], "forbidden");
  const renewed = await get(owner, "agentRun.update", terminal);
  assert.notEqual(renewed.resultSyncToken === first.token, true);
  client = bearer(renewed.resultSyncToken);
  await db
    .update(plugins)
    .set({ enabled: false })
    .where(eq(plugins.id, pluginId));
  await refused(
    client,
    "pluginToolResult.create",
    rows[0],
    "forbidden",
    "invalid_input",
  );
  await db
    .update(plugins)
    .set({ enabled: true })
    .where(eq(plugins.id, pluginId));
  const saved = await Promise.all([
    get(client, "pluginToolResult.create", rows[0]),
    get(client, "pluginToolResult.create", rows[0]),
  ]);
  assert.deepEqual(saved, [{ id: rows[0].id }, { id: rows[0].id }]);
  await refused(client, "agentRun.update", body, "invalid_widget");
  const read = async () => ({
    run: (
      await db.select().from(agentRuns).where(eq(agentRuns.id, source.runId))
    )[0],
    answer: (
      await db.select().from(threads).where(eq(threads.id, source.answerId))
    )[0],
    results: await db
      .select()
      .from(pluginToolResults)
      .where(eq(pluginToolResults.runId, source.runId)),
  });
  const before = await read();
  assert.deepEqual(
    [before.answer.body, before.run.updateSeq, before.results[0].postId],
    ["Initial", 1, null],
  );
  await get(client, "pluginToolResult.create", rows[1]);
  const [a, b] = await Promise.all([
    get(client, "agentRun.update", body),
    get(client, "agentRun.update", body),
  ]);
  assert.equal(a.cursor, b.cursor);
  const replay = await get(client, "agentRun.update", {
    ...body,
    body: "Late",
    updateSeq: 2,
  });
  assert.equal(replay.currentAnswer.body, body.body);
  assert.equal(replay.cursor, a.cursor);
  const after = await read();
  assert.deepEqual(
    [
      after.answer.body,
      after.run.updateSeq,
      after.run.usage,
      after.run.finishedAt,
    ],
    [body.body, 4, before.run.usage, before.run.finishedAt],
  );
  assert.deepEqual(
    after.results.map((r) => r.postId),
    [source.answerId, source.answerId],
  );
  assert.deepEqual(await get(client, "pluginToolResult.create", rows[0]), {
    id: rows[0].id,
  });
  assert.equal(
    (await get(owner, "agentRun.update", terminal)).currentAnswer.body,
    body.body,
  );
  const changed = await start(),
    staleClient = bearer(changed.token);
  await refused(
    owner,
    "agentRun.syncChildLog",
    {
      ...late,
      runId: changed.source.runId,
      deviceKey: changed.source.deviceKey,
    },
    "conflict",
  );
  await get(anotherDevice, "thread.update", {
    threadId: changed.source.answerId,
    body: "Edited on another device",
  });
  await get(anotherDevice, "thread.update", {
    threadId: changed.source.answerId,
    body: "Initial",
  });
  await refused(
    staleClient,
    "pluginToolResult.create",
    changed.rows[0],
    "conflict",
  );
  assert.deepEqual(
    (await get(staleClient, "agentRun.update", changed.body)).currentAnswer,
    { id: changed.source.answerId, body: "Initial" },
  );
  assert.equal(
    (await get(owner, "agentRun.update", changed.terminal)).resultSyncToken,
    undefined,
  );
  await get(owner, "agentRun.retry", {
    runId: source.runId,
    deviceKey: source.deviceKey,
    requestId: randomUUID(),
    newRunId: randomUUID(),
    newDeviceKey: key(),
    startedAt: new Date().toISOString(),
    delegation: source.delegation,
  });
  await refused(owner, "agentRun.syncChildLog", late, "not_found");
  await refused(client, "agentRun.update", body, "forbidden", "not_found");
  await get(owner, "thread.delete", { threadId: changed.source.answerId });
  await refused(
    staleClient,
    "agentRun.update",
    changed.body,
    "forbidden",
    "not_found",
  );
}
