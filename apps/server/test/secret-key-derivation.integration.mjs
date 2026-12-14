import assert from "node:assert/strict";
import {
  createCipheriv,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installationSecret, openDatabase } from "@work-system/db/connection";
import {
  delegatedSessions,
  members,
  models,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { githubWebhookKeys } from "@work-system/db/schema/github-webhooks";
import {
  pluginRunCredentials,
  pluginRuns,
  pluginToolCatalogs,
} from "@work-system/db/schema/plugins";
import { githubApps } from "@work-system/db/schema/projects";
import { setWebhookSecret } from "@work-system/protocol/github-webhooks";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { context } from "../src/context.ts";
import { githubWebhookRoute } from "../src/github-webhook.ts";
import { registerWebhookSecret } from "../src/github-webhook-secret.ts";
import { hash } from "../src/modules/account/auth.ts";
import { registerModels } from "../src/modules/account/model.ts";
import { requests } from "../src/modules/account/request.ts";
import { register as registerAgentRuns } from "../src/modules/agent-runs/index.ts";
import { issueResultSync } from "../src/modules/agent-runs/result-sync.ts";
import { deviceHash } from "../src/modules/agent-runs/device.ts";
import { CommandError, Registry } from "../src/registry.ts";
import { decrypt } from "../src/sealed-value.ts";

function legacyEncrypt(value, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(secret, "hex"), iv);
  const encrypted = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), encrypted]
    .map((v) => v.toString("base64url"))
    .join(".");
}

test("server commands derive isolated keys and stay compatible with legacy rows", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-hkdf-integration-"));
  const previousDir = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    if (previousDir === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previousDir;
    await close();
    await rm(dir, { recursive: true, force: true });
  });

  const secret = await installationSecret(dir, "auth.secret");
  const workspaceId = randomUUID();
  const memberId = randomUUID();
  const sessionId = randomUUID();
  const channelId = randomUUID();
  const actor = { workspaceId, memberId, role: "owner" };
  const requestState = {
    origin: "http://127.0.0.1:3000",
    headers: new Headers(),
    responseHeaders: new Headers(),
    address: "127.0.0.1",
    secret,
    setupCode: "",
    sessionId,
  };

  await db.insert(workspaces).values({ id: workspaceId, name: "HKDF QA" });
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "owner@example.test" });
  await db.insert(members).values({ id: memberId, workspaceId, role: "owner" });
  await db.insert(session).values({
    id: sessionId,
    token: randomBytes(16).toString("hex"),
    userId: memberId,
    expiresAt: new Date(Date.now() + 3600000),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.insert(githubApps).values({
    workspaceId,
    appId: "901",
    installationId: "902",
    organization: "fixture",
    clientId: "fixture",
    clientSecret: "unused",
    privateKey: "unused",
    callback: "http://localhost/github/callback",
  });
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    type: "channel",
    name: "general",
    creatorId: memberId,
  });
  await db.insert(channelMembers).values({ channelId, userId: memberId });
  await db.insert(models).values({
    id: randomUUID(),
    workspaceId,
    creatorId: memberId,
    scope: "workspace",
    provider: "openai",
    method: "api_key",
    modelId: "gpt-5",
    alias: "Workspace Default",
    choices: [{ modelId: "gpt-5", alias: "Workspace Default", enabled: true }],
    baseUrl: "",
    secret: legacyEncrypt(
      JSON.stringify({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-1" }),
      secret,
    ),
    keyLast4: "sk-1",
    workspaceDefault: true,
  });

  const registry = new Registry();
  registerWebhookSecret(registry);
  registerModels(registry);
  registerAgentRuns(registry);

  const runCommand = (name, input) =>
    db.transaction((tx) =>
      requests.run(requestState, () =>
        registry.commands.get(name).run(input, context(tx, actor)),
      ),
    );

  // 1. Webhook secret: new writes use HKDF v2, legacy 3-part ciphertexts still verify.
  const hookSecret = randomBytes(32).toString("hex");
  await runCommand(setWebhookSecret.name, { secret: hookSecret });
  const [storedHook] = await db.select().from(githubWebhookKeys);
  assert.ok(storedHook.ciphertext.startsWith("v2."));
  assert.throws(() =>
    decrypt(storedHook.ciphertext, secret, "model-credentials"),
  );
  const webhookApp = new Hono();
  webhookApp.onError(
    (error) =>
      new Response(null, {
        status: error instanceof CommandError ? error.status : 500,
      }),
  );
  webhookApp.route(
    "/github",
    githubWebhookRoute(db, secret, async () => {}),
  );
  const deliver = (signingSecret) => {
    const body = JSON.stringify({ zen: "ok" });
    return webhookApp.request("http://localhost/github/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256":
          "sha256=" +
          createHmac("sha256", signingSecret).update(body).digest("hex"),
      },
      body,
    });
  };
  assert.equal((await deliver(hookSecret)).status, 204);

  const legacyHookSecret = randomBytes(32).toString("hex");
  await db
    .update(githubWebhookKeys)
    .set({ ciphertext: legacyEncrypt(legacyHookSecret, secret) })
    .where(eq(githubWebhookKeys.workspaceId, workspaceId));
  assert.equal((await deliver(legacyHookSecret)).status, 204);

  // 2. Personal agent subscription: new rows use HKDF key; legacy rows are matched without duplication.
  const freshEmail = "fresh@example.test";
  const created = await runCommand("aiModel.ensureAgentSubscription", {
    provider: "claude",
    accountEmail: freshEmail,
    model: { modelId: "claude-sonnet", alias: "Fresh" },
  });
  const [freshRow] = await db
    .select()
    .from(models)
    .where(eq(models.id, created.model.id));
  const legacyFreshKey = createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "agent-subscription",
        workspaceId,
        memberId,
        "claude",
        freshEmail,
      ]),
    )
    .digest("hex");
  assert.notEqual(freshRow.personalAccountKey, legacyFreshKey);

  const legacyEmail = "legacy-sub@example.test";
  const legacySubId = randomUUID();
  const legacySubKey = createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "agent-subscription",
        workspaceId,
        memberId,
        "claude",
        legacyEmail,
      ]),
    )
    .digest("hex");
  await db.insert(models).values({
    id: legacySubId,
    workspaceId,
    creatorId: memberId,
    scope: "personal",
    provider: "claude",
    method: "subscription",
    modelId: "claude-sonnet",
    alias: "Legacy Sub",
    choices: [{ modelId: "claude-sonnet", alias: "Legacy Sub", enabled: true }],
    baseUrl: "",
    secret: "",
    keyLast4: "",
    personalAccountKey: legacySubKey,
  });
  const reused = await runCommand("aiModel.ensureAgentSubscription", {
    provider: "claude",
    accountEmail: legacyEmail,
    model: { modelId: "claude-sonnet", alias: "Should Reuse" },
  });
  assert.equal(reused.model.id, legacySubId);

  // 3. Retry delegation token: HKDF-derived for new retries, legacy lookup for in-flight replay.
  const threadId = randomUUID();
  const answerId = randomUUID();
  const oldRunId = randomUUID();
  const oldDeviceKey = randomBytes(32).toString("hex");
  await db.insert(threads).values([
    {
      id: threadId,
      channelId,
      rootId: threadId,
      authorId: memberId,
      body: "Prompt",
      isPrivate: true,
      path: [threadId],
      syncRevision: 1,
    },
    {
      id: answerId,
      channelId,
      parentThreadId: threadId,
      rootId: threadId,
      authorId: memberId,
      body: "Previous",
      isPrivate: true,
      agentPostKind: "answer",
      path: [threadId, answerId],
      syncRevision: 1,
    },
  ]);
  const startedAt = new Date().toISOString();
  await db.insert(agentRuns).values({
    id: oldRunId,
    workspaceId,
    ownerId: memberId,
    threadId,
    answerId,
    deviceHash: deviceHash(oldDeviceKey),
    deviceName: "Device",
    harness: "codex",
    state: "interrupted",
    startedAt,
    finishedAt: startedAt,
    updateSeq: 1,
  });
  const retryInput = {
    runId: oldRunId,
    deviceKey: oldDeviceKey,
    requestId: randomUUID(),
    newRunId: randomUUID(),
    newDeviceKey: randomBytes(32).toString("hex"),
    startedAt: new Date(Date.now() + 1000).toISOString(),
    delegation: { agentId: "retry-agent", tools: [] },
  };
  const retried = await runCommand("agentRun.retry", retryInput);
  const legacyRetryToken = createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "retry",
        sessionId,
        retryInput.newRunId,
        retryInput.newDeviceKey,
        retryInput.requestId,
      ]),
    )
    .digest("base64url");
  assert.ok(retried.delegation?.token);
  assert.notEqual(retried.delegation.token, legacyRetryToken);

  // Replace stored hash with legacy token hash to simulate replay after upgrade.
  const hkdfHash = hash(retried.delegation.token);
  const legacyHash = hash(legacyRetryToken);
  const [grantRow] = await db
    .select()
    .from(delegatedSessions)
    .where(eq(delegatedSessions.tokenHash, hkdfHash));
  await db
    .insert(delegatedSessions)
    .values({ ...grantRow, tokenHash: legacyHash });
  await db
    .update(pluginRunCredentials)
    .set({ tokenHash: legacyHash })
    .where(eq(pluginRunCredentials.tokenHash, hkdfHash));
  await db
    .delete(delegatedSessions)
    .where(eq(delegatedSessions.tokenHash, hkdfHash));
  const replayedLegacy = await runCommand("agentRun.retry", retryInput);
  assert.equal(replayedLegacy.delegation?.token, legacyRetryToken);

  // 4. Result-sync token: HKDF-derived instead of raw master secret HMAC.
  const catalogId = randomUUID();
  const deviceKey = randomBytes(32).toString("hex");
  const finishedRunId = randomUUID();
  const finishedAnswerId = randomUUID();
  await db.insert(threads).values({
    id: finishedAnswerId,
    channelId,
    parentThreadId: threadId,
    rootId: threadId,
    authorId: memberId,
    body: "Final answer",
    isPrivate: true,
    agentPostKind: "answer",
    path: [threadId, finishedAnswerId],
    syncRevision: 1,
  });
  await db.insert(pluginToolCatalogs).values({
    id: catalogId,
    workspaceId,
    memberId,
    deviceId: deviceHash(deviceKey),
    digest: hash("[]"),
    tools: [],
  });
  const [finishedRun] = await db
    .insert(agentRuns)
    .values({
      id: finishedRunId,
      workspaceId,
      ownerId: memberId,
      threadId,
      answerId: finishedAnswerId,
      deviceHash: deviceHash(deviceKey),
      deviceName: "Device",
      harness: "codex",
      state: "completed",
      startedAt,
      finishedAt: startedAt,
      updateSeq: 1,
    })
    .returning();
  await db.insert(pluginRuns).values({
    id: finishedRunId,
    workspaceId,
    memberId,
    agentId: "sync-agent",
    threadId,
    answerId: finishedAnswerId,
    toolCatalogId: catalogId,
    tools: [],
  });
  const syncGrant = await db.transaction((tx) =>
    requests.run(requestState, () =>
      issueResultSync(
        context(tx, actor),
        finishedRun,
        {
          runId: finishedRunId,
          deviceKey,
          updateSeq: 1,
          state: "completed",
          pendingUpdateSeq: 2,
          pendingResults: [
            {
              id: randomUUID(),
              pluginId: randomUUID(),
              toolName: "demo",
              payloadHash: hash("payload"),
            },
          ],
          catalog: {
            toolCatalogId: catalogId,
            deviceId: deviceHash(deviceKey),
            deviceKey,
          },
        },
        true,
      ),
    ),
  );
  assert.ok(syncGrant.resultSyncToken?.startsWith("wsrs_"));
  const legacySyncToken =
    "wsrs_" +
    createHmac("sha256", secret)
      .update(
        JSON.stringify([
          "result-sync",
          finishedRunId,
          sessionId,
          syncGrant.resultSyncExpiresAt,
        ]),
      )
      .digest("base64url");
  assert.notEqual(syncGrant.resultSyncToken, legacySyncToken);
});
