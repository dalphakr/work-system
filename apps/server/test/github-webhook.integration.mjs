import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getRequestListener } from "@hono/node-server";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import {
  githubWebhookDeliveries,
  githubWebhookKeys,
} from "@work-system/db/schema/github-webhooks";
import {
  githubApps,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import { setWebhookSecret } from "@work-system/protocol/github-webhooks";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { context } from "../src/context.ts";
import { githubWebhookRoute } from "../src/github-webhook.ts";
import { registerWebhookSecret } from "../src/github-webhook-secret.ts";
import { requests } from "../src/modules/account/request.ts";
import { CommandError, Registry } from "../src/registry.ts";

test("signed webhook commits its receipt and project changes together, including concurrent redelivery and rotation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-webhook-"));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    memberId = randomUUID(),
    projectId = randomUUID();
  const key = randomBytes(32).toString("hex"),
    original = randomBytes(32).toString("hex"),
    replacement = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Webhook QA" });
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "owner@example.test" });
  await db.insert(members).values({ id: memberId, workspaceId, role: "owner" });
  await db.insert(githubApps).values({
    workspaceId,
    appId: "701",
    installationId: "702",
    organization: "fixture",
    clientId: "fixture",
    clientSecret: "unused",
    privateKey: "unused",
    callback: "http://localhost/github/callback",
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Project",
    identifier: "HOOK",
    repository: "fixture/project",
    repositoryId: "703",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: memberId, role: "owner" });
  const registry = new Registry();
  registerWebhookSecret(registry);
  const configure = (secret, role) =>
    db.transaction((tx) =>
      requests.run({ secret: key }, () =>
        registry.commands
          .get(setWebhookSecret.name)
          .run({ secret }, context(tx, { workspaceId, memberId, role })),
      ),
    );
  await assert.rejects(configure(original, "member"), { code: "forbidden" });
  assert.deepEqual(await configure(original, "owner"), { configured: true });
  const [stored] = await db.select().from(githubWebhookKeys);
  assert.ok(!stored.ciphertext.includes(original));

  let pause,
    fail = false,
    calls = 0;
  let expectedTarget = { projectId, event: "pull_request", pullNumber: 27 };
  const app = new Hono();
  app.onError(
    (error) =>
      new Response(null, {
        status: error instanceof CommandError ? error.status : 500,
      }),
  );
  app.route(
    "/github",
    githubWebhookRoute(db, key, async (ctx, input) => {
      assert.deepEqual(ctx.actor, { workspaceId, memberId, role: "member" });
      assert.deepEqual(input, expectedTarget);
      calls++;
      await ctx.emit(
        "test.pull.updated",
        { projectId },
        { type: "project", id: projectId },
      );
      if (pause) {
        pause.entered.resolve();
        await pause.resume.promise;
      }
      if (fail)
        throw new CommandError(
          "github_unreachable",
          "Fixture remote unavailable.",
          502,
        );
    }),
  );
  const server = createServer(getRequestListener(app.fetch));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = new URL(
    "/github/webhook",
    `http://127.0.0.1:${server.address().port}`,
  );
  const payload = {
    installation: { id: 702 },
    repository: { id: 703 },
    number: 27,
    action: "closed",
    label: "닫힘",
  };
  const body = JSON.stringify(payload, null, 2) + "\n";
  const send = async ({
    secret = original,
    id = randomUUID(),
    event = "pull_request",
    raw = body,
    signed = raw,
    signal,
  } = {}) => {
    const headers = {
      "content-type": "application/json",
      "x-github-delivery": id,
      "x-github-event": event,
    };
    if (secret)
      headers["x-hub-signature-256"] =
        "sha256=" + createHmac("sha256", secret).update(signed).digest("hex");
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: raw,
      signal,
    });
    assert.equal(await response.text(), "");
    return response.status;
  };
  const counts = async () => [
    (await db.select().from(githubWebhookDeliveries)).length,
    (await db.select().from(events)).length,
  ];
  assert.equal(await send({ secret: null }), 401);
  assert.equal(await send({ raw: JSON.stringify(payload), signed: body }), 401);
  assert.equal(
    await send({
      raw: JSON.stringify({ ...payload, installation: { id: 999 } }),
    }),
    401,
  );
  assert.equal(
    await send({
      raw: JSON.stringify({ ...payload, repository: { id: 999 } }),
    }),
    204,
  );
  assert.equal(
    await send({
      event: "issue_comment",
      raw: JSON.stringify({ ...payload, issue: { number: 27 } }),
    }),
    204,
  );
  await db
    .update(projects)
    .set({ archived: true })
    .where(eq(projects.id, projectId));
  assert.equal(await send(), 204);
  await db
    .update(projects)
    .set({ archived: false })
    .where(eq(projects.id, projectId));
  assert.deepEqual(await counts(), [0, 0]);
  assert.equal(calls, 0);

  pause = { entered: Promise.withResolvers(), resume: Promise.withResolvers() };
  const id = randomUUID(),
    first = send({ id });
  await pause.entered.promise;
  const duplicate = send({ id });
  try {
    // A refresh that already owns the Issue row must still be able to
    // check the PR's project foreign key while the delivery waits for it.
    const project = db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId));
    assert.deepEqual(await project.for("key share", { noWait: true }), [
      { id: projectId },
    ]);
    // Conflicting project changes (including archiving) must still wait.
    await assert.rejects(
      project.for("no key update", { noWait: true }).execute(),
      (error) => error.cause?.code === "55P03",
    );
    assert.deepEqual(await counts(), [0, 0]);
  } finally {
    pause.resume.resolve();
  }
  assert.deepEqual(await Promise.all([first, duplicate]), [204, 204]);
  pause = undefined;
  assert.equal(calls, 1);
  assert.deepEqual(await counts(), [1, 1]);
  const retry = randomUUID();
  fail = true;
  assert.equal(await send({ id: retry }), 502);
  assert.deepEqual(await counts(), [1, 1]);
  fail = false;
  assert.equal(await send({ id: retry }), 204);
  assert.equal(await send({ id: retry }), 204);
  assert.deepEqual(await counts(), [2, 2]);
  assert.equal(calls, 3);

  assert.deepEqual(await configure(replacement, "admin"), { configured: true });
  assert.equal(await send({ id }), 401);
  assert.equal(await send({ id, secret: replacement }), 204);
  assert.deepEqual(await counts(), [2, 2]);
  assert.equal(await send({ secret: replacement }), 204);
  assert.deepEqual(await counts(), [3, 3]);

  // The sender times out while the verified delivery is still applying.
  pause = { entered: Promise.withResolvers(), resume: Promise.withResolvers() };
  const timedOutId = randomUUID();
  const controller = new AbortController();
  const lost = send({
    id: timedOutId,
    secret: replacement,
    signal: controller.signal,
  });
  await pause.entered.promise;
  let redelivery;
  try {
    controller.abort();
    await assert.rejects(lost, { name: "AbortError" });
    redelivery = send({ id: timedOutId, secret: replacement });
    assert.deepEqual(await counts(), [3, 3]);
  } finally {
    pause.resume.resolve();
  }
  assert.equal(await redelivery, 204);
  assert.equal(calls, 5);
  assert.deepEqual(await counts(), [4, 4]);

  // A check can include branch and PR hints. Only its event-specific commit reaches sync.
  pause = undefined;
  const suiteHead = "a".repeat(40),
    statusHead = "b".repeat(40);
  const raw = JSON.stringify({
    ...payload,
    sha: statusHead,
    state: "success",
    check_suite: {
      head_sha: suiteHead,
      conclusion: "failure",
      pull_requests: [{ number: 27 }],
    },
  });
  for (const [event, headSha] of [
    ["check_suite", suiteHead],
    ["status", statusHead],
  ]) {
    expectedTarget = { projectId, event, headSha };
    assert.equal(await send({ event, secret: replacement, raw }), 204);
  }
  assert.deepEqual(await counts(), [6, 6]);
  expectedTarget = { projectId, event: "member", githubMemberId: "8502" };
  const memberPayload = {
    ...payload,
    action: "removed",
    member: { id: 8502, login: "outdated" },
    sender: { id: 8501 },
    changes: { permission: { to: "none" } },
  };
  assert.equal(
    await send({
      secret: replacement,
      event: "member",
      raw: JSON.stringify(memberPayload),
    }),
    204,
  );
  assert.deepEqual(await counts(), [7, 7]);
  expectedTarget = { projectId, event: "repository", repositoryId: "703" };
  const repositoryDelivery = randomUUID();
  const sendRepository = (repositoryId, installationId = 702) =>
    send({
      secret: replacement,
      id: repositoryDelivery,
      event: "repository",
      raw: JSON.stringify({
        action: "transferred",
        installation: { id: installationId },
        repository: { id: repositoryId, full_name: "outdated/old-name" },
      }),
    });
  assert.equal(await sendRepository(703, 710), 401);
  assert.equal(await sendRepository(704), 204);
  assert.deepEqual(await counts(), [7, 7]);
  assert.deepEqual(
    await Promise.all([sendRepository(703), sendRepository(703)]),
    [204, 204],
  );
  assert.deepEqual(await counts(), [8, 8]);
});
