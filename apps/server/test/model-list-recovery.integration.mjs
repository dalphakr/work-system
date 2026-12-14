import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models } from "@work-system/db/schema/account";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { context } from "../src/context.ts";
import {
  callWorkspaceModel,
  readWorkspaceDefault,
} from "../src/modules/account/model.ts";
import { encrypt } from "../src/modules/account/model-provider.ts";
import { authSecret } from "../src/secret-key.ts";
import { listenToCommands } from "./command-http.fixture.mjs";

test("12-16/23: one unreadable workspace connection is isolated until verified repair", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "qa-model-list-"));
  const previous = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const calls = [];
  const provider = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.headers.authorization !== "Bearer fixture-key")
      return res.writeHead(401).end("{}");
    if (req.url === "/v1/models")
      return res.end(
        JSON.stringify({ data: [{ id: "first" }, { id: "spare" }] }),
      );
    let text = "";
    for await (const chunk of req) text += chunk;
    calls.push(JSON.parse(text).model);
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "OK" } }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }),
    );
  });
  let host;
  const close = [];
  t.after(async () => {
    for (const fn of close.reverse()) await fn();
    await host?.close();
    await new Promise((done) => provider.close(done));
    if (previous === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((done) => provider.listen(0, "127.0.0.1", done));
  host = await openDatabase(dir);
  const { db } = host;
  const secret = await authSecret();
  const { origin } = await listenToCommands(
    { after: (fn) => close.push(fn) },
    db,
    makeRegistry(),
    secret,
  );
  function client(role) {
    let cookie = "";
    return async (name, input = {}, status = 200) => {
      const r = await fetch(`${origin}/api/commands/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(input),
      });
      const body = await r.json();
      const set = r.headers
        .getSetCookie()
        .find((c) => c.includes("session_token="));
      if (set) cookie = set.split(";")[0];
      assert.equal(
        r.status,
        status,
        `${role} ${name} ${body.error?.code ?? ""}`,
      );
      return body;
    };
  }
  const owner = client("owner");
  const password = randomBytes(20).toString("hex");
  const identity = await owner("setup.createOwner", {
    workspaceName: "Recovery",
    name: "Owner",
    email: "owner@example.test",
    password,
  });
  assert.deepEqual((await owner("aiModel.list")).models, []);
  assert.equal((await owner("workspace_model.get")).model, null);
  const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`;
  const settings = { baseUrl, apiKey: "fixture-key" };
  const add = (modelId) =>
    owner("aiModel.create", {
      ...settings,
      provider: "compatible",
      scope: "workspace",
      method: "api_key",
      models: [{ modelId, alias: modelId }],
    });
  const first = await add("first"),
    spare = await add("spare");
  const fallback = { aiModelId: spare.id, modelId: "spare" };
  await owner("aiModel.setWorkspaceFallbackOrder", { order: [fallback] });
  async function joinWorkspace(role) {
    const email = `${role}@example.test`;
    const invitation = await owner("invitation.create", { email, role });
    const post = client(role);
    await post("invitation.accept", {
      token: new URL(invitation.link).pathname.split("/").at(-1),
      name: role,
      password,
    });
    assert.equal((await post("me.get")).member.role, role);
    assert.deepEqual((await post("aiModel.list")).models, [first, spare]);
    const signedIn = client(role);
    await signedIn("auth.signIn", { email, password });
    return signedIn;
  }
  const member = await joinWorkspace("member");
  const admin = await joinWorkspace("admin");
  const privateModel = await member("aiModel.create", {
    scope: "personal",
    provider: "compatible",
    method: "local_llm",
    models: [{ modelId: "private", alias: "Private" }],
  });
  const readers = [owner, admin, member];
  for (const read of readers) {
    const list = await read("aiModel.list");
    assert.deepEqual(
      list.models,
      read === member ? [first, spare, privateModel] : [first, spare],
    );
    assert.equal((await read("workspace_model.get")).model.id, first.id);
  }
  t.diagnostic(
    "Owner before setup model and after registration, newly invited and signed-in Member and Admin returned 200",
  );
  const actor = {
    memberId: identity.member.id,
    workspaceId: identity.workspace.id,
    role: "owner",
  };
  const run = (fn) => db.transaction((tx) => fn(context(tx, actor)));
  const execute = (id) =>
    run((ctx) =>
      callWorkspaceModel(ctx, { purpose: "issue_title", prompt: "Test", id }),
    );
  assert.equal(await execute(), "OK");
  const usage = async () =>
    (await owner("aiModel.listUsage", { aiModelId: first.id })).records;
  const original = await usage();
  assert.equal(original.length, 1);
  const byId = eq(models.id, first.id);
  const partial = { aiModelId: first.id };
  for (const broken of [
    "",
    encrypt(JSON.stringify(settings), randomBytes(32).toString("hex")),
    encrypt("invalid json", secret),
    encrypt(JSON.stringify({ ...settings, baseUrl: "invalid" }), secret),
  ]) {
    await db.update(models).set({ secret: broken }).where(byId);
    const versions = () =>
      db.$client`select xmin::text as version from work_system_internal.ws_model order by id`;
    const before = await versions();
    calls.length = 0;
    for (const read of readers) {
      const list = await read("aiModel.list");
      const [bad, ...remaining] = list.models;
      assert.equal(bad.credentialsUnreadable, true);
      assert.equal(JSON.stringify(list).includes(settings.apiKey), false);
      if (broken) assert.equal(JSON.stringify(list).includes(broken), false);
      assert.equal(bad.id, first.id);
      assert.deepEqual(bad.models, first.models);
      assert.equal(bad.status, "needs_attention");
      assert.equal(bad.reason, "unreachable");
      assert.equal(bad.baseUrl, null);
      assert.equal(bad.keyLast4, "");
      assert.equal(list.default.aiModelId, first.id);
      assert.deepEqual(list.fallbackOrder, [fallback]);
      assert.deepEqual(
        remaining,
        read === member ? [spare, privateModel] : [spare],
      );
      const legacy = await read("workspace_model.get");
      assert.equal(legacy.model.id, spare.id);
      assert.deepEqual(legacy.models, [legacy.model]);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(await versions(), before);
    assert.equal((await run(readWorkspaceDefault)).aiModelId, spare.id);
    await assert.rejects(execute(first.id), { code: "model_needs_attention" });
    assert.equal(await execute(), "OK");
    assert.deepEqual(calls, ["spare"]);
    // A real fallback call updates the healthy model's observation timestamp.
    const afterCall = await versions();
    await owner("aiModel.refreshModels", partial, 409);
    await owner("aiModel.update", partial, 409);
    await member("aiModel.update", { ...partial, ...settings }, 403);
    await owner(
      "aiModel.update",
      { ...partial, ...settings, apiKey: "bad-key" },
      502,
    );
    assert.deepEqual(await versions(), afterCall);
  }
  const spareId = eq(models.id, spare.id);
  const [savedSpare] = await db.select().from(models).where(spareId);
  await db.update(models).set({ secret: "" }).where(spareId);
  assert.equal((await run(readWorkspaceDefault)).status, "needs_attention");
  assert.deepEqual(await owner("workspace_model.get"), {
    model: null,
    models: [],
  });
  await assert.rejects(execute(), { code: "model_needs_attention" });
  await db.update(models).set({ secret: savedSpare.secret }).where(spareId);
  const repaired = await admin("aiModel.update", { ...partial, ...settings });
  assert.deepEqual(repaired, first);
  assert.equal("credentialsUnreadable" in repaired, false);
  await member("aiModel.update", { ...partial, ...settings }, 403);
  assert.deepEqual(await usage(), original);
  assert.equal((await run(readWorkspaceDefault)).aiModelId, first.id);
  assert.equal((await member("workspace_model.get")).model.id, first.id);
  assert.equal((await owner("aiModel.list")).models[0].status, "ready");
  assert.equal(await execute(), "OK");
  assert.equal(calls.at(-1), "first");
  // A healthy default wins even when another configured fallback is unreadable.
  await db.update(models).set({ secret: "" }).where(spareId);
  const listing = await member("aiModel.list");
  assert.deepEqual(listing.models[0], first);
  assert.equal(listing.models[1].credentialsUnreadable, true);
  assert.deepEqual(listing.fallbackOrder, [fallback]);
  assert.equal((await run(readWorkspaceDefault)).aiModelId, first.id);
  // Subscription authorization is independent of the endpoint envelope.
  const [subscription] = await db
    .insert(models)
    .values({
      workspaceId: identity.workspace.id,
      creatorId: identity.member.id,
      method: "subscription",
      provider: "chatgpt",
      serverCodex: true,
      subscriptionBound: false,
      secret: "",
      modelId: "subscription",
      alias: "Subscription",
      baseUrl: "",
      keyLast4: "",
    })
    .returning();
  const savedLogin = async () =>
    (await member("aiModel.list")).models.find((m) => m.id === subscription.id);
  assert.equal((await savedLogin()).reason, "signed_out");
  await db
    .update(models)
    .set({ subscriptionBound: true })
    .where(eq(models.id, subscription.id));
  const active = await savedLogin();
  assert.equal(active.status, "ready");
  assert.equal("credentialsUnreadable" in active, false);
});
