import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { installationSecret, openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  githubApps,
  projectIssues,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { registerWebhookSecret } from "../../github-webhook-secret.ts";
import { Registry } from "../../registry.ts";
import { requests } from "../account/request.ts";

const head = "a".repeat(40);
const tree = "b".repeat(40);
const blob = "c".repeat(40);
async function seed(db, name, number, privateKey, singleton) {
  const workspaceId = randomUUID(),
    memberId = randomUUID(),
    projectId = randomUUID(),
    channelId = randomUUID(),
    issueId = randomUUID();
  const repository = `fixture/${name}`;
  await db.insert(workspaces).values({ id: workspaceId, name, singleton });
  await db
    .insert(user)
    .values({ id: memberId, name, email: `${name}@example.test` });
  await db.insert(members).values({ id: memberId, workspaceId, role: "owner" });
  await db.insert(githubApps).values({
    workspaceId,
    appId: String(number),
    installationId: String(number),
    clientId: name,
    clientSecret: name,
    privateKey,
    organization: "fixture",
    callback: "https://test.example/github/callback",
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name,
    identifier: "SYNC",
    repository,
    repositoryId: String(number),
    visibility: "private",
    defaultBranch: "main",
    filesCommitSha: head,
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: memberId, role: "owner" });
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: memberId,
    name: "general",
  });
  await db.insert(threads).values({
    id: issueId,
    channelId,
    authorId: memberId,
    rootId: issueId,
    body: name,
    isPrivate: false,
    path: [],
    publishedAt: new Date().toISOString(),
  });
  await db.insert(projectIssues).values({
    threadId: issueId,
    projectId,
    number: 1,
    title: name,
    branch: "sync-001",
  });
  return { workspaceId, memberId, role: "owner" };
}

test("the running server polls PRs and default heads at the cadence of each workspace's committed receiver state", {
  timeout: 90_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws webhook poll "));
  const { db, close } = await openDatabase(dir);
  let upstream, child, exited, base, publicUrl;
  t.after(async () => {
    await stop();
    if (upstream?.listening)
      await new Promise((resolve) => upstream.close(resolve));
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const pem = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  const actor = await seed(db, "alpha", 701, pem, true);
  // A second fixture workspace shares the poller but has no webhook key.
  await seed(db, "beta", 702, pem, false);
  const serverKey = await installationSecret(dir, "auth.secret");
  const registry = new Registry();
  registerWebhookSecret(registry);
  const rotate = (secret) =>
    requests.run({ secret: serverKey }, () =>
      db.transaction((tx) =>
        registry.commands
          .get("projects.github.setWebhookSecret")
          .run({ secret }, context(tx, actor)),
      ),
    );
  let key = randomBytes(32).toString("hex");
  await rotate(key);
  const reads = [],
    unexpected = [];
  let denied = false;
  upstream = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    let status = 200,
      value;
    if (/^\/app\/installations\/\d+\/access_tokens$/.test(path))
      value = { token: "fixture" };
    else if (path === "/installation/repositories")
      value = {
        total_count: 2,
        repositories: [
          { id: 701, full_name: "fixture/alpha" },
          { id: 702, full_name: "fixture/beta" },
        ],
      };
    else {
      const match = /^\/repos\/fixture\/(alpha|beta)(.*)$/.exec(path);
      if (match && !match[2]) {
        if (denied && match[1] === "alpha") status = 503;
        value = {
          id: match[1] === "alpha" ? 701 : 702,
          default_branch: "main",
        };
      } else if (
        match &&
        ["/pulls", "/git/ref/heads/main"].includes(match[2])
      ) {
        reads.push(match[1] + match[2]);
        value =
          match[2] === "/pulls"
            ? []
            : { object: { type: "commit", sha: head } };
      } else if (match && match[2] === `/git/commits/${head}`) {
        // Push sync indexes the default tree when the project has no paths yet.
        value = { sha: head, tree: { sha: tree }, parents: [] };
      } else if (match && match[2] === `/git/trees/${tree}`) {
        value = {
          sha: tree,
          truncated: false,
          tree: [
            { path: "README.md", mode: "100644", type: "blob", sha: blob },
          ],
        };
      } else {
        unexpected.push(path);
        status = 404;
        value = {};
      }
    }
    res
      .writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(value));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (
    await readFile(join(dir, "postgres/postmaster.pid"), "utf8")
  ).split("\n")[3];
  const password = await readFile(join(dir, "postgres.secret"), "utf8");
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null)
      child.kill("SIGTERM");
    if (exited) {
      const [code] = await exited;
      assert.equal(code, 0);
    }
  }
  async function advance(seconds) {
    const ack = once(child, "message", { signal: AbortSignal.timeout(10_000) });
    child.send(seconds);
    assert.equal((await ack)[0], seconds);
  }
  async function launch(origin) {
    publicUrl = origin;
    child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        "../../tests/e2e/project-flow/github-fetch.mjs",
        "--import",
        "./src/modules/projects/webhook-poll-clock.fixture.mjs",
        "src/start.ts",
      ],
      {
        cwd: new URL("../../../", import.meta.url),
        env: {
          ...process.env,
          WORK_SYSTEM_DATA_DIR: dir,
          DATABASE_URL: `postgres://work_system:${password}@127.0.0.1:${port}/postgres`,
          WORK_SYSTEM_PUBLIC_URL: origin,
          WORK_SYSTEM_E2E_GITHUB_URL: `http://127.0.0.1:${upstream.address().port}`,
          HOST: "127.0.0.1",
          PORT: "0",
          SMTP_URL: "",
        },
        stdio: ["ignore", "pipe", "inherit", "ipc"],
      },
    );
    exited = once(child, "exit");
    for await (const line of createInterface({ input: child.stdout })) {
      if (line.startsWith("WORK_SYSTEM_URL=")) {
        base = line.slice("WORK_SYSTEM_URL=".length);
        await advance(0);
        return;
      }
    }
    assert.fail("Server exited before startup");
  }
  const observations = [];
  async function tick(seconds, alpha, label) {
    reads.length = 0;
    await advance(seconds);
    const expected = (alpha ? ["alpha", "beta"] : ["beta"]).flatMap((repo) => [
      `${repo}/pulls`,
      `${repo}/git/ref/heads/main`,
    ]);
    assert.deepEqual(
      reads.toSorted(),
      expected.toSorted(),
      `${label} at ${seconds}`,
    );
    observations.push({ label, seconds, reads: reads.slice() });
  }
  let installationId = 701;
  async function deliver(status, { secret = key, id = randomUUID() } = {}) {
    const body = JSON.stringify({
      ref: "refs/heads/main",
      installation: { id: installationId },
      repository: { id: 701 },
    });
    const r = await fetch(`${base}/github/webhook`, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-forwarded-host": new URL(publicUrl).host,
        "x-github-event": "push",
        "x-github-delivery": id,
        "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
      },
    });
    await r.body?.cancel();
    assert.equal(r.status, status);
  }

  await launch("https://workspace.example.test");
  await tick(30, true, "configured only");
  await deliver(204);
  for (let second = 60; second <= 330; second += 30)
    await tick(
      second,
      second === 330,
      "committed delivery; beta stays on polling",
    );
  await deliver(401, { secret: "unrelated key" });
  await tick(360, false, "untrusted delivery");
  const retryId = randomUUID();
  denied = true;
  await deliver(502, { id: retryId });
  denied = false;
  await tick(390, true, "authenticated processing failure");
  await deliver(204, { id: retryId });
  await tick(420, false, "successful redelivery");
  const oldKey = key;
  key = randomBytes(32).toString("hex");
  await rotate(key);
  await deliver(401, { secret: oldKey });
  await tick(450, true, "key rotation");
  await deliver(204);
  await tick(480, false, "replacement key verified");
  installationId = 801;
  await db
    .update(githubApps)
    .set({ installationId: String(installationId) })
    .where(eq(githubApps.workspaceId, actor.workspaceId));
  await tick(510, true, "replacement installation");
  await deliver(204);
  await tick(540, false, "replacement installation verified");
  await stop();
  await launch("https://moved.example.test");
  await tick(30, true, "new URL after restart");
  await deliver(204);
  await tick(60, false, "new URL verified");
  assert.deepEqual(unexpected, []);
  t.diagnostic(JSON.stringify(observations));
});
