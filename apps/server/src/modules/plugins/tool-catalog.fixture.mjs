import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { pluginRuns } from "@work-system/db/schema/plugins";
import { eq } from "drizzle-orm";
import { requests } from "../account/request.ts";

export function catalogDevice() {
  const deviceKey = randomBytes(32).toString("hex");
  return {
    deviceKey,
    deviceId: createHash("sha256").update(deviceKey).digest("hex"),
  };
}
export async function exerciseCatalog({
  db,
  call,
  member,
  guest,
  p,
  old,
  device,
  root,
  channelId,
}) {
  const fetchCatalog = (actor, d) => call(actor, "plugin.getToolCatalog", d);
  const [current, same, otherDevice, otherMember] = await Promise.all([
    fetchCatalog(member, device),
    fetchCatalog(member, device),
    fetchCatalog(member, catalogDevice()),
    fetchCatalog(guest, device),
  ]);
  assert.deepEqual(current, same);
  assert.equal(
    new Set([
      old.toolCatalogId,
      current.toolCatalogId,
      otherDevice.toolCatalogId,
      otherMember.toolCatalogId,
    ]).size,
    4,
  );
  assert.ok(
    old.tools.some((t) => t.pluginId === p.id && t.toolName === "removed"),
  );
  assert.ok(
    !current.tools.some(
      (t) =>
        t.pluginId === p.id &&
        ["removed", "open", "check"].includes(t.toolName),
    ),
  );
  const { releaseId } = old.tools.find(
    (t) => t.pluginId === p.id && t.toolName === "agent",
  );
  const tools = [{ pluginId: p.id, releaseId, toolName: "agent" }];
  const proof = { ...device, toolCatalogId: old.toolCatalogId };
  const delegation = { agentId: "catalog-fixture", tools, catalog: proof };
  const source = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
    answerId: randomUUID(),
    threadId: root,
    harness: "codex",
    deviceName: "Original device",
    startedAt: new Date().toISOString(),
    delegation,
  };
  const withProof = (catalog) => ({
    ...source,
    delegation: { ...delegation, catalog },
  });
  await assert.rejects(
    call(
      member,
      "agentRun.bind",
      withProof({ ...proof, deviceKey: catalogDevice().deviceKey }),
    ),
    { code: "forbidden" },
  );
  await assert.rejects(
    call(
      member,
      "agentRun.bind",
      withProof({ ...proof, toolCatalogId: otherMember.toolCatalogId }),
    ),
    { code: "forbidden" },
  );
  await assert.rejects(
    call(
      member,
      "agentRun.bind",
      withProof({ ...proof, toolCatalogId: otherDevice.toolCatalogId }),
    ),
    { code: "forbidden" },
  );
  await assert.rejects(
    call(member, "agentRun.bind", {
      ...source,
      delegation: {
        ...delegation,
        tools: [{ ...tools[0], pluginId: randomUUID() }],
      },
    }),
    { code: "invalid_input" },
  );
  assert.equal(
    (await call(member, "agentRun.bind", source)).runId,
    source.runId,
  );
  const run = {
    id: source.runId,
    answerId: source.answerId,
    threadId: root,
    tools,
    catalog: proof,
  };
  const grant = (r) =>
    requests.run({ sessionId: "session-a" }, () =>
      call(member, "auth.delegate", {
        agentId: delegation.agentId,
        deviceKey: source.deviceKey,
        run: r,
      }),
    );
  assert.ok((await grant(run)).token);
  await assert.rejects(grant({ ...run, catalog: undefined }), {
    code: "forbidden",
  });
  await assert.rejects(grant({ ...run, tools: [] }), {
    code: "invalid_widget",
  });
  const [row] = await db
    .select()
    .from(pluginRuns)
    .where(eq(pluginRuns.id, source.runId));
  assert.equal(row.toolCatalogId, old.toolCatalogId);
  assert.equal(row.tools[0].resource, "ui://crm/main");
  await call(member, "agentRun.update", {
    runId: source.runId,
    deviceKey: source.deviceKey,
    updateSeq: 1,
    state: "interrupted",
  });
  const retry = {
    runId: source.runId,
    deviceKey: source.deviceKey,
    newRunId: randomUUID(),
    newDeviceKey: randomBytes(32).toString("hex"),
    requestId: randomUUID(),
    startedAt: new Date().toISOString(),
    delegation: {
      ...delegation,
      tools: [],
      catalog: { ...proof, toolCatalogId: current.toolCatalogId },
    },
  };
  const send = (i) =>
    requests.run({ sessionId: "session-a", secret: "fixture" }, () =>
      call(member, "agentRun.retry", i),
    );
  await assert.rejects(send({ ...retry, delegation: undefined }), {
    code: "forbidden",
  });
  const ack = await send(retry);
  assert.deepEqual(await send(retry), ack);
  const aiRoot = randomUUID();
  await call(member, "thread.syncPrivate", {
    id: aiRoot,
    channelId,
    kind: "thread",
    body: "Queued catalog",
    revision: 1,
  });
  const queue = {
    ...source,
    threadId: aiRoot,
    runId: randomUUID(),
    answerId: randomUUID(),
    promptId: randomUUID(),
    requestId: randomUUID(),
    queueRevision: 1,
    prompt: "queued",
    settings: {
      harness: "codex",
      model: "fixture",
      effort: "medium",
      permissionMode: "ask",
      planMode: false,
    },
  };
  const q = await call(member, "aiThread.sendPrompt", queue);
  assert.deepEqual(await call(member, "aiThread.sendPrompt", queue), q);
  const [pinned] = await db
    .select()
    .from(pluginRuns)
    .where(eq(pluginRuns.id, queue.runId));
  assert.equal(pinned.toolCatalogId, old.toolCatalogId);
  return async () => {
    assert.ok(
      !(await fetchCatalog(member, device)).tools.some(
        (t) => t.pluginId === p.id,
      ),
    );
    const fresh = {
      ...source,
      threadId: (
        await call(member, "thread.create", {
          body: "Permission recheck",
          channelId,
        })
      ).id,
      runId: randomUUID(),
      answerId: randomUUID(),
    };
    await assert.rejects(call(member, "agentRun.bind", fresh), (e) =>
      ["forbidden", "not_found"].includes(e.code),
    );
  };
}
