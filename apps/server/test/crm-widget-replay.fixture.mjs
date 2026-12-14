import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { events } from "@work-system/db/schema/account";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import { pluginToolResults } from "@work-system/db/schema/plugins";
import { and, eq, sql } from "drizzle-orm";
import { catalogDevice } from "../src/modules/plugins/tool-catalog.fixture.mjs";

export async function exerciseCrmWidgetReplay({ crm, db, owner, get }) {
  const device = catalogDevice();
  const catalog = await get(owner, "plugin.getToolCatalog", device);
  const toolName = "search_companies";
  const offer = catalog.tools.find(
    (t) => t.pluginId === crm.id && t.toolName === toolName,
  );
  assert.equal(offer?.resource, "ui://crm/company-card");
  assert.equal(offer.runOn, "server");
  const grant = {
    catalog: { ...device, toolCatalogId: catalog.toolCatalogId },
    tools: [{ pluginId: crm.id, toolName, releaseId: offer.releaseId }],
  };
  const { id: channelId } = await get(owner, "channel.create", {
    name: "CRM results",
  });
  async function startRun() {
    const source = {
      threadId: randomUUID(),
      answerId: randomUUID(),
      runId: randomUUID(),
      deviceKey: randomBytes(32).toString("hex"),
    };
    await get(owner, "thread.syncPrivate", {
      id: source.threadId,
      channelId,
      kind: "thread",
      revision: 1,
      body: "Find a customer",
    });
    const agentId = "crm-agent";
    const startedAt = new Date().toISOString();
    const bind = () =>
      get(owner, "agentRun.bind", {
        ...source,
        harness: "codex",
        deviceName: "CRM device",
        startedAt,
        delegation: { ...grant, agentId },
      });
    await Promise.all([bind(), bind()]);
    const { token } = await get(owner, "auth.delegate", {
      agentId,
      deviceKey: source.deviceKey,
      run: {
        ...grant,
        id: source.runId,
        threadId: source.threadId,
        answerId: source.answerId,
      },
    });
    return {
      ...source,
      client: {
        call: (name, input) =>
          owner.call(name, input, { authorization: "Bearer " + token }),
      },
    };
  }

  const run = await startRun();
  const company = {
    name: "한빛",
    status: "Lead",
    owner: "Jinsu Choi",
    resourceUri: new URL("ws-file://CRM/거래처/한빛.company").href,
  };
  const input = { query: "한빛", companies: [company] };
  const result = await get(run.client, "plugin.callRunTool", {
    pluginId: crm.id,
    toolName,
    input,
    callId: randomUUID(),
  });
  assert.deepEqual(result.structuredContent.companies, [company]);

  const [{ id }] = await db.execute(sql`select uuidv7() as id`);
  const capture = { id, pluginId: crm.id, toolName, input, result };
  const record = () => get(run.client, "pluginToolResult.create", capture);
  assert.deepEqual(await Promise.all([record(), record()]), [{ id }, { id }]);
  assert.deepEqual(await record(), { id });

  const other = await startRun();
  for (const [client, change] of [
    [other.client, {}],
    [run.client, { input: { ...input, query: "other" } }],
    [run.client, { result: { content: [] } }],
  ]) {
    const r = await client.call("pluginToolResult.create", {
      ...capture,
      ...change,
    });
    assert.equal(r.status, 400);
    assert.equal(r.value.error.code, "invalid_input");
    assert.deepEqual(Object.keys(r.value), ["error"]);
  }
  const ref = {
    plugin: offer.pluginName,
    resource: offer.resource,
    result: id,
  };
  const block = (resultId) =>
    `{% ws_widget plugin="${ref.plugin}" resource="${ref.resource}" result="${resultId}" /%}`;
  const update = {
    runId: run.runId,
    deviceKey: run.deviceKey,
    updateSeq: 1,
    body: block(id),
  };
  async function checkStored(body, postId, updateSeq) {
    const rows = await db
      .select({
        id: pluginToolResults.id,
        pluginId: pluginToolResults.pluginId,
        releaseId: pluginToolResults.releaseId,
        toolName: pluginToolResults.toolName,
        resource: pluginToolResults.resource,
        input: pluginToolResults.input,
        result: pluginToolResults.result,
        postId: pluginToolResults.postId,
      })
      .from(pluginToolResults)
      .where(eq(pluginToolResults.runId, run.runId));
    assert.deepEqual(rows, [
      {
        ...capture,
        releaseId: offer.releaseId,
        resource: ref.resource,
        postId,
      },
    ]);
    assert.deepEqual(
      await db
        .select({ id: threads.id, body: threads.body })
        .from(threads)
        .where(
          and(
            eq(threads.parentThreadId, run.threadId),
            eq(threads.agentPostKind, "answer"),
          ),
        ),
      [{ id: run.answerId, body }],
    );
    assert.deepEqual(
      await db
        .select({ seq: agentRuns.updateSeq })
        .from(agentRuns)
        .where(eq(agentRuns.id, run.runId)),
      [{ seq: updateSeq }],
    );
    const updates = await db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.type, "thread.updated"),
          sql`${events.payload}->>'runId' = ${run.runId}`,
        ),
      );
    assert.deepEqual(
      updates.map((e) => e.payload),
      updateSeq === 0
        ? []
        : [{ threadId: run.answerId, runId: run.runId, updateSeq }],
    );
  }
  const invalid = await owner.call("agentRun.update", {
    ...update,
    body: update.body + "\n\n" + block(randomUUID()),
  });
  assert.equal(invalid.status, 409);
  assert.equal(invalid.value.error.code, "invalid_widget");
  await checkStored("", null, 0);
  const publish = () => get(owner, "agentRun.update", update);
  const [first, second] = await Promise.all([publish(), publish()]);
  assert.equal(second.cursor, first.cursor);
  assert.equal((await publish()).cursor, first.cursor);
  assert.deepEqual(await record(), { id });
  await checkStored(update.body, run.answerId, 1);
  const card = await get(owner, "plugin.openWidget", ref);
  assert.equal(card.releaseId, offer.releaseId);
  assert.deepEqual(card.result, result);
}
