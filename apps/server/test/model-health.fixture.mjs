import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { events, workspaces } from "@work-system/db/schema/account";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";
import { context } from "../src/context.ts";
import {
  callWorkspaceModel,
  checkModelRecovery,
  readWorkspaceDefault,
} from "../src/modules/account/model.ts";

export async function exerciseModelHealth({
  db,
  owner,
  member,
  get,
  fails,
  origin,
}) {
  const me = await get(owner, "me.get");
  const actor = {
    workspaceId: me.workspace.id,
    memberId: me.member.id,
    role: "owner",
  };
  const memberId = (await get(member, "me.get")).member.id;
  let status = 200,
    denyKey = false;
  let dropConnection = false;
  let requests = 0;
  const provider = createServer((req, res) => {
    requests++;
    if (dropConnection) {
      req.socket.destroy();
      return;
    }
    res.setHeader("content-type", "application/json");
    const code =
      denyKey && req.headers.authorization === "Bearer original-key"
        ? 401
        : status;
    if (code !== 200) {
      if (code === 429) res.setHeader("retry-after", "60");
      res.writeHead(code).end("{}");
      return;
    }
    res.end(
      JSON.stringify(
        req.url === "/v1/models"
          ? { data: [{ id: "health-test" }] }
          : {
              choices: [{ message: { content: "OK" } }],
              usage: { prompt_tokens: 2, completion_tokens: 1 },
            },
      ),
    );
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const sockets = new Set();
  async function socket(client, cursor) {
    const ws = new WebSocket(
      origin.replace("http:", "ws:") + "/ws?after=" + cursor,
      { headers: { cookie: client.cookie } },
    );
    const history = [];
    ws.on("message", (data) => history.push(JSON.parse(data)));
    sockets.add(ws);
    await once(ws, "open");
    return { ws, history };
  }
  const sequence = async () =>
    (
      await db
        .select({ seq: workspaces.sequence })
        .from(workspaces)
        .where(eq(workspaces.id, actor.workspaceId))
    )[0].seq;
  async function event(socket, id, after) {
    const test = (e) =>
      e.sequence > after &&
      e.type === "workspace_model.updated" &&
      e.payload.id === id;
    const signal = AbortSignal.timeout(5000);
    for (;;) {
      const e = socket.history.find(test);
      if (e) {
        assert.deepEqual(e.payload, { id });
        return e.sequence;
      }
      await once(socket.ws, "message", { signal });
    }
  }
  try {
    const prev = (await get(owner, "aiModel.list")).default;
    const added = await get(owner, "aiModel.create", {
      scope: "workspace",
      method: "api_key",
      provider: "compatible",
      apiKey: "original-key",
      baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
      models: [{ modelId: "health-test", alias: "Recovery test" }],
    });
    const id = added.id,
      input = { aiModelId: id };
    await get(owner, "aiModel.setWorkspaceDefault", {
      ...input,
      modelId: "health-test",
    });
    const run = () =>
      db.transaction((tx) =>
        tx.transaction((nested) =>
          callWorkspaceModel(context(nested, actor), {
            purpose: "issue_title",
            prompt: "Fixture",
          }),
        ),
      );
    const row = async (client) =>
      (await get(client, "aiModel.list")).models.find((m) => m.id === id);
    const cursor = await sequence(),
      admins = await socket(owner, cursor),
      members = await socket(member, cursor);
    const read = () =>
      db.transaction((tx) => readWorkspaceDefault(context(tx, actor)));
    const expected = await read();
    assert.deepEqual(expected, {
      ...input,
      modelId: "health-test",
      status: "ready",
      reason: null,
      resumesAt: null,
    });
    const guarded = () =>
      db.transaction((tx) =>
        tx.transaction((nested) =>
          callWorkspaceModel(context(nested, actor), {
            purpose: "issue_title",
            prompt: "Queued issue",
            expectedDefault: expected,
          }),
        ),
      );
    denyKey = true;
    const priorRequests = requests;
    const races = await Promise.allSettled(Array.from({ length: 4 }, guarded));
    assert.deepEqual(races.map((r) => r.reason?.code).sort(), [
      "model_needs_attention",
      "model_needs_attention",
      "model_needs_attention",
      "model_unavailable",
    ]);
    assert.equal(requests, priorRequests + 1);
    assert.equal((await read()).reason, "credentials_rejected");
    const at = await event(admins, id, cursor);
    await event(members, id, cursor);
    assert.equal((await get(owner, "server.getInfo")).setup_state, "ready");
    assert.equal((await get(member, "me.get")).member.role, "member");
    assert.equal((await row(member)).reason, "credentials_rejected");
    assert.equal((await row(owner)).status, "needs_attention");
    await fails(
      member,
      "aiModel.update",
      { ...input, apiKey: "replacement-key" },
      "forbidden",
    );
    await get(owner, "member.setRole", { memberId, role: "admin" });
    await get(member, "aiModel.update", {
      ...input,
      apiKey: "replacement-key",
    });
    const repaired = await event(admins, id, at);
    assert.equal((await row(member)).status, "ready");
    admins.ws.close();
    await once(admins.ws, "close");
    status = 429;
    await assert.rejects(run(), { code: "model_unavailable" });
    const resumed = await socket(owner, repaired);
    await event(resumed, id, repaired);
    const limited = await row(owner);
    assert.equal(limited.reason, "usage_limit");
    assert.ok(Date.parse(limited.resumesAt) > Date.now());
    await assert.rejects(run(), { code: "model_limit_reached" });
    status = 200;
    await checkModelRecovery(db, new Date(Date.parse(limited.resumesAt) + 1));
    assert.equal((await row(owner)).reason, null);
    status = 503;
    await fails(member, "aiModel.refreshModels", input, "model_unavailable");
    assert.equal((await row(owner)).reason, "unreachable");
    status = 200;
    await checkModelRecovery(db, new Date(Date.now() + 301000));
    assert.equal((await row(member)).status, "ready");
    await get(member, "aiModel.update", { ...input, monthlyLimit: 1 });
    await run();
    const capped = await row(member);
    assert.equal(capped.reason, "usage_limit");
    assert.equal(new Date(capped.resumesAt).getUTCDate(), 1);
    await get(member, "aiModel.update", { ...input, monthlyLimit: 1000 });
    assert.equal((await row(owner)).reason, null);
    await fails(member, "aiModel.remove", input, "default_model_in_use");
    await get(member, "aiModel.setWorkspaceDefault", prev);
    const countAtChange = requests;
    await assert.rejects(guarded(), { code: "default_model_changed" });
    assert.equal(requests, countAtChange);
    await get(member, "aiModel.remove", input);
    await get(owner, "member.setRole", { memberId, role: "member" });
    assert.equal(await row(member), undefined);
    const local = await get(member, "aiModel.create", {
      scope: "workspace",
      method: "local_llm",
      provider: "ollama",
      monthlyLimit: 7,
      baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
      models: [{ modelId: "health-test", alias: "Member local" }],
    });
    const localInput = { aiModelId: local.id };
    dropConnection = true;
    await fails(
      member,
      "aiModel.refreshModels",
      localInput,
      "model_unavailable",
    );
    assert.equal(
      (await get(owner, "aiModel.list")).models.find((m) => m.id === local.id)
        .reason,
      "unreachable",
    );
    dropConnection = false;
    assert.equal(
      (await get(member, "aiModel.refreshModels", localInput)).status,
      "ready",
    );
    const localCall = () =>
      db.transaction((tx) =>
        callWorkspaceModel(context(tx, actor), {
          id: local.id,
          purpose: "issue_title",
          prompt: "Title",
        }),
      );
    const warnings = async () =>
      (
        await db
          .select()
          .from(events)
          .where(eq(events.type, "aiModel.limitWarning"))
      ).filter((e) => e.payload.id === local.id);
    await localCall();
    assert.equal((await warnings()).length, 0);
    await localCall();
    assert.deepEqual(
      (await warnings()).map((e) => e.audience),
      [{ type: "member", id: memberId }],
    );
    await localCall();
    const beforeBlockedCall = requests;
    await assert.rejects(localCall(), { code: "model_limit_reached" });
    assert.equal(requests, beforeBlockedCall);
    assert.equal((await warnings()).length, 1);
    const usage = await get(owner, "aiModel.listUsage", localInput);
    assert.equal(usage.groups[0].calls, 3);
    assert.ok(usage.records.every((r) => r.memberId === actor.memberId));
    await get(member, "aiModel.remove", localInput);
  } finally {
    for (const ws of sockets) ws.terminate();
    await new Promise((resolve) => provider.close(resolve));
  }
}
