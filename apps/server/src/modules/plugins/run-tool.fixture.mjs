import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { models } from "@work-system/db/schema/account";
import { eq } from "drizzle-orm";
import { execute } from "../../commands.ts";
import { requests } from "../account/request.ts";
import { catalogDevice } from "./tool-catalog.fixture.mjs";

export async function runToolFixture({
  db,
  registry,
  call,
  member,
  guest,
  pluginId,
  toolName,
  sessionId,
}) {
  const [model] = await db
    .insert(models)
    .values({
      workspaceId: member.workspaceId,
      creatorId: member.memberId,
      modelId: "fixture",
      alias: "Tool fixture",
      baseUrl: "",
      secret: "unused",
      keyLast4: "",
    })
    .returning({ id: models.id });
  const identity = catalogDevice(),
    catalog = await call(member, "plugin.getToolCatalog", identity);
  const offer = catalog.tools.find(
    (t) => t.pluginId === pluginId && t.toolName === toolName,
  );
  assert.ok(offer);
  // Only devices that ask for annotations receive them, so older devices
  // keep parsing the catalog strictly.
  assert.equal(offer.annotations, undefined);
  const annotated = (
    await call(member, "plugin.getToolCatalog", {
      ...identity,
      annotations: true,
    })
  ).tools.find((t) => t.pluginId === pluginId && t.toolName === toolName);
  const { id: channelId } = await call(member, "channel.create", {
    name: "Run " + randomUUID(),
  });
  const threadId = randomUUID(),
    runId = randomUUID(),
    answerId = randomUUID(),
    deviceKey = randomBytes(32).toString("hex");
  await call(member, "thread.syncPrivate", {
    id: threadId,
    channelId,
    kind: "thread",
    body: "Tool input",
    revision: 1,
  });
  const agentId = "original-agent";
  const grant = {
    tools: [{ pluginId, releaseId: offer.releaseId, toolName }],
    catalog: { ...identity, toolCatalogId: catalog.toolCatalogId },
  };
  await call(member, "agentRun.bind", {
    runId,
    threadId,
    answerId,
    deviceKey,
    harness: "codex",
    agentName: "Codex Tool fixture",
    deviceName: "Original",
    startedAt: new Date().toISOString(),
    delegation: { agentId, ...grant },
  });
  const { token } = await requests.run({ sessionId }, () =>
    call(member, "auth.delegate", {
      agentId,
      deviceKey,
      run: { id: runId, threadId, answerId, ...grant },
    }),
  );
  const send = (name, input, bearer = token) =>
    execute(db, registry, name, input, {
      headers: new Headers({ authorization: "Bearer " + bearer }),
      responseHeaders: new Headers(),
      origin: "https://workspace.fixture.test",
      address: "127.0.0.1",
      secret: "test-only",
      setupCode: "test-only",
    });
  const input = { pluginId, toolName, input: { question: "fixture" } },
    callId = randomUUID(),
    command = "plugin.callRunTool";
  const invoke = (id = callId) => send(command, { ...input, callId: id });
  const preview = (id = callId) =>
    send("agentRun.previewAction", { runId, command, callId: id, input });
  const approve = async (who, decision, p, id = callId) =>
    call(who, "agentRun.approveAction", {
      runId,
      deviceKey,
      command,
      callId: id,
      inputHash: p.inputHash,
      decision,
    });
  const p = await preview();
  if (p.requiresApproval) {
    await assert.rejects(invoke(), { code: "approval_required" });
    const no = randomUUID();
    await approve(member, "deny", await preview(no), no);
    await assert.rejects(invoke(no), { code: "approval_denied" });
    await assert.rejects(approve(guest, "allow", p));
    await approve(member, "allow", p);
  }
  const first = await invoke();
  assert.deepEqual(await invoke(), first);
  await assert.rejects(
    send(command, { ...input, input: { question: "changed" }, callId }),
    { code: "conflict" },
  );
  await assert.rejects(
    send(command, { ...input, toolName: "app-only", callId: randomUUID() }),
  );
  await assert.rejects(send(command, { ...input, callId }, "wsrs_invalid"), {
    code: "forbidden",
  });
  return {
    first,
    p,
    annotated,
    invoke,
    fault: (id) =>
      send(command, { ...input, callId: id, input: { fault: true } }),
    async close() {
      await call(member, "agentRun.update", {
        runId,
        deviceKey,
        updateSeq: 1,
        state: "completed",
      });
      await assert.rejects(invoke(), { code: "unauthenticated" });
      await db.delete(models).where(eq(models.id, model.id));
    },
  };
}
