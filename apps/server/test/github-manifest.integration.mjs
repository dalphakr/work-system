import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  createHmac,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  verify,
} from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { githubWebhookKeys } from "@work-system/db/schema/github-webhooks";
import {
  githubInstallations,
  githubRegistrations,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import { WebSocket } from "ws";
import { exerciseGithubAddressStatus } from "./github-address-status.fixture.mjs";
import {
  completionChecksResponse,
  exerciseCheckUpdates,
} from "./github-checks.fixture.mjs";
import { exerciseInstallationLifecycle } from "./github-installation-lifecycle.fixture.mjs";
import { exerciseInstallationSelection } from "./github-installation-selection.fixture.mjs";
import {
  collaboratorFixture,
  exerciseMemberUpdates,
} from "./github-member.fixture.mjs";
import {
  exerciseRepositoryUpdates,
  repositoryFixture,
} from "./github-repository.fixture.mjs";
import { exerciseUnavailableCommands } from "./github-unavailable-commands.fixture.mjs";
import {
  exercisePostedAliases,
  mentionRepository,
} from "./posted-wiki-aliases.fixture.mjs";

test("manifest conversion survives a deferred installation and verifies only the current public receiver", {
  timeout: 90000,
}, async (t) => {
  const data = await mkdtemp(join(tmpdir(), "ws manifest "));
  const cluster = await openDatabase(data);
  const port = (
    await readFile(join(data, "postgres/postmaster.pid"), "utf8")
  ).split("\n")[3];
  const password = await readFile(join(data, "postgres.secret"), "utf8");
  const databaseUrl = `postgres://work_system:${password}@127.0.0.1:${port}/postgres`;
  const secret = randomBytes(32).toString("hex"),
    replacement = randomBytes(32).toString("hex");
  const pem = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  }).privateKey;
  let conversions = 0,
    denyRepo = false;
  const organization = "fixture-org";
  const remotePulls = new Map();
  const mentionsGit = mentionRepository();
  const publicKey = createPublicKey(pem);
  const checks = new Map();
  const repoWrites = [];
  const collaborators = collaboratorFixture();
  const repository = repositoryFixture();
  const installation = {
    status: 200,
    suspended: false,
    id: 702,
    appId: 701,
    authenticatedAppId: 701,
  };
  const upstream = createServer(async (req, res) => {
    let value;
    let status = 200;
    if (
      req.url.startsWith("/repos/") &&
      ["PATCH", "POST", "PUT", "DELETE"].includes(req.method)
    )
      repoWrites.push(req.method + " " + req.url.split("?")[0]);
    if (req.url === "/app" || req.url === "/app/installations/702") {
      const jwt = /^Bearer ([\w-]+\.[\w-]+)\.([\w-]+)$/.exec(
        req.headers.authorization ?? "",
      );
      if (
        !jwt ||
        !verify(
          "RSA-SHA256",
          Buffer.from(jwt[1]),
          publicKey,
          Buffer.from(jwt[2], "base64url"),
        )
      ) {
        res.writeHead(401, { "content-type": "application/json" }).end("{}");
        return;
      }
    }
    if (req.url.startsWith("/.well-known/work-system/address-check/")) {
      const r = await fetch(base + req.url, {
        headers: { "x-forwarded-host": req.headers["x-forwarded-host"] },
      });
      res.writeHead(r.status, Object.fromEntries(r.headers)).end();
      return;
    }
    switch (req.url) {
      case "/login/oauth/access_token": {
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const input = JSON.parse(Buffer.concat(chunks).toString());
        value =
          input.code === "good"
            ? { access_token: "verified-callback-fixture" }
            : { error: "bad_verification_code" };
        break;
      }
      case "/user":
        if (req.headers.authorization !== "Bearer verified-callback-fixture") {
          status = 401;
          value = {};
        } else
          value = {
            id: 8501,
            login: "fixture-owner",
            avatar_url: "https://example.test/avatar",
          };
        break;
      case "/graphql": {
        const result = await completionChecksResponse(req, remotePulls, checks);
        status = result.status;
        value = result.value;
        break;
      }
      case "/v1/models":
        value = { data: [{ id: "test-model" }] };
        break;
      case "/v1/chat/completions":
        value = { choices: [{ message: { content: "OK" } }] };
        break;
      case "/app-manifests/code/conversions":
        conversions++;
        value = {
          id: 701,
          name: "Fixture App",
          slug: "fixture-app",
          pem,
          client_id: "client",
          client_secret: "client-secret",
          webhook_secret: secret,
          owner: { login: organization },
        };
        break;
      case "/app":
        value = {
          id: installation.authenticatedAppId,
          name: "Fixture App",
          slug: "fixture-app",
        };
        break;
      case "/app/installations/702":
        status = installation.status;
        value = {
          id: installation.id,
          app_id: installation.appId,
          suspended_at: installation.suspended ? "2026-01-01T00:00:00Z" : null,
          account: { login: organization, type: "Organization" },
          repository_selection: "all",
        };
        break;
      case "/app/installations/702/access_tokens":
        status = installation.suspended ? 403 : installation.status;
        value = { token: "test-installation" };
        break;
      case "/repos/fixture-org/repo":
        status = denyRepo ? 503 : collaborators.included ? 200 : 404;
        value = { id: 703, default_branch: "main" };
        break;
      default: {
        const url = new URL(req.url, "http://localhost");
        const result =
          mentionsGit.get(req.url) ??
          repository.response(req.method, url) ??
          collaborators.response(req.method, url.pathname);
        if (result) {
          value = result.value;
          status = result.status ?? 200;
          break;
        }
        value = req.method === "GET" ? remotePulls.get(req.url) : undefined;
        if (!value) {
          status = 404;
          value = {};
        }
        break;
      }
    }
    res
      .writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(value));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const mock = `http://127.0.0.1:${upstream.address().port}`;
  const fixed = "https://workspace.example.test";
  let processHandle,
    exit,
    base,
    logs = "";
  const stop = async () => {
    if (
      processHandle &&
      processHandle.exitCode === null &&
      processHandle.signalCode === null
    )
      processHandle.kill("SIGTERM");
    await exit;
  };
  t.after(async () => {
    await stop();
    await new Promise((resolve) => upstream.close(resolve));
    await cluster.close();
    await rm(data, { recursive: true, force: true });
    assert.ok(
      ![secret, replacement, pem].some((value) => logs.includes(value)),
      "A credential appeared in server output",
    );
  });
  let hostProof;
  const launch = async (publicUrl, integrated = false) => {
    hostProof = integrated ? randomBytes(32).toString("base64url") : undefined;
    const preload = new URL(
      "../../../tests/e2e/project-flow/github-fetch.mjs",
      import.meta.url,
    );
    processHandle = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        preload.href,
        ...(integrated
          ? [
              "--import",
              new URL("./github-address-route.fixture.mjs", import.meta.url)
                .href,
            ]
          : []),
        "src/start.ts",
      ],
      {
        cwd: new URL("../", import.meta.url),
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          WORK_SYSTEM_DATA_DIR: data,
          WORK_SYSTEM_INTEGRATED: integrated ? "1" : "0",
          ...(integrated && { WORK_SYSTEM_HOST_PROOF_FD: "3" }),
          WORK_SYSTEM_TEST_ADDRESS_ROUTER: mock,
          WORK_SYSTEM_PUBLIC_URL: publicUrl,
          WORK_SYSTEM_E2E_GITHUB_URL: mock,
          HOST: "127.0.0.1",
          PORT: "0",
          SMTP_URL: "",
        },
        stdio: ["ignore", "pipe", "pipe", ...(integrated ? ["pipe"] : [])],
      },
    );
    if (hostProof) processHandle.stdio[3].end(hostProof);
    exit = once(processHandle, "exit");
    processHandle.stderr.on("data", (chunk) => {
      logs += chunk;
    });
    for await (const line of createInterface({ input: processHandle.stdout })) {
      logs += line + "\n";
      if (line.startsWith("WORK_SYSTEM_URL=")) {
        base = line.slice("WORK_SYSTEM_URL=".length);
        return;
      }
    }
    throw Error("Isolated server did not start");
  };
  const session = () => {
    let cookie = "";
    const send = async (name, input) => {
      const response = await fetch(base + "/api/commands/" + name, {
        method: "POST",
        headers: {
          cookie,
          "content-type": "application/json",
          ...(hostProof &&
            name === "server.setPublicAddress" && {
              "x-work-system-host-proof": hostProof,
            }),
        },
        body: JSON.stringify(input),
      });
      const next = response.headers
        .getSetCookie()
        .find((item) => item.includes("session_token="));
      if (next) cookie = next.split(";")[0];
      const text = await response.text();
      assert.ok(
        ![secret, replacement, pem].some((value) => text.includes(value)),
        "A credential appeared in a command response",
      );
      return { status: response.status, value: JSON.parse(text) };
    };
    const command = async (name, input, expected = 200) => {
      const response = await send(name, input);
      assert.equal(response.status, expected, name);
      return response.value;
    };
    command.response = send;
    command.openEvents = (after) =>
      new WebSocket(base.replace("http:", "ws:") + "/ws?after=" + after, {
        headers: { cookie },
      });
    command.nextEvent = async (after) => {
      const socket = command.openEvents(after);
      try {
        const [raw] = await once(socket, "message", {
          signal: AbortSignal.timeout(5000),
        });
        return JSON.parse(raw);
      } finally {
        socket.terminate();
      }
    };
    return command;
  };
  const owner = session(),
    member = session();
  await launch("");
  const ownerPassword = randomUUID();
  const identity = await owner("setup.createOwner", {
    name: "Owner",
    workspaceName: "Webhook",
    email: "owner@example.test",
    password: ownerPassword,
  });
  await owner("workspace_model.set", {
    alias: "Test",
    modelId: "test-model",
    baseUrl: mock + "/v1",
    apiKey: "test",
  });
  const begin = () =>
    owner("projects.github.beginApp", {
      organization,
      workspaceName: "Manifest QA",
    });
  const plain = JSON.parse((await begin()).manifest);
  assert.equal(plain.hook_attributes, undefined);
  assert.equal(plain.default_events, undefined);
  await stop();
  await launch(fixed);
  const created = await begin(),
    manifest = JSON.parse(created.manifest),
    state = new URL(created.url).searchParams.get("state");
  assert.deepEqual(manifest.hook_attributes, {
    url: fixed + "/github/webhook",
    active: true,
  });
  assert.deepEqual(manifest.default_events.sort(), [
    "check_suite",
    "member",
    "pull_request",
    "pull_request_review",
    "pull_request_review_comment",
    "push",
    "repository",
    "status",
  ]);
  assert.deepEqual(manifest.default_permissions, {
    administration: "write",
    contents: "write",
    pull_requests: "write",
    checks: "read",
    statuses: "read",
    members: "read",
    metadata: "read",
  });
  assert.equal(manifest.redirect_url, fixed + "/github/callback");
  assert.deepEqual(manifest.callback_urls, [manifest.redirect_url]);
  assert.equal(manifest.setup_url, manifest.redirect_url);
  for (let i = 0; i < 2; i++)
    await owner("projects.github.finishApp", { state, code: "code" });
  assert.equal(conversions, 1);
  const pending = async () =>
    (
      await cluster.db
        .select({ value: githubRegistrations.pendingWebhookKey })
        .from(githubRegistrations)
    )[0]?.value;
  const staged = await pending();
  assert.ok(staged && !staged.includes(secret));
  const active = async () =>
    (
      await cluster.db
        .select({ value: githubWebhookKeys.ciphertext })
        .from(githubWebhookKeys)
    )[0]?.value;
  assert.equal(await active(), undefined);
  const install = async () => {
    const resumed = await owner("projects.github.beginInstallation", {});
    await owner("projects.github.installApp", {
      state: resumed.state,
      installationId: "702",
    });
  };
  await stop();
  await launch(fixed);
  await install();
  assert.ok((await active()) === staged);
  assert.equal(await pending(), null);
  const status = async (
    verified,
    configured = true,
    url = fixed + "/github/webhook",
  ) => {
    const s = await owner("projects.github.status", {});
    assert.deepEqual(s.management.webhook, {
      url,
      secretConfigured: configured,
      verified,
    });
    assert.equal(s.management.delivery, verified ? "webhooks" : "polling");
  };
  await status(false);
  const invite = await owner("invitation.create", {
    email: "member@example.test",
    request_id: randomUUID(),
  });
  const reader = await member("invitation.accept", {
    token: new URL(invite.link).pathname.split("/").at(-1),
    name: "Member",
    password: randomUUID(),
  });
  // 03 github.getStatus: a Member reads the status but none of the App
  // settings, installation settings or webhook receiver details.
  const memberStatus = await member("projects.github.status", {});
  assert.equal(memberStatus.organization, "fixture-org");
  assert.equal(memberStatus.management.app.editUrl, undefined);
  assert.equal(memberStatus.management.webhook, undefined);
  assert.deepEqual(
    memberStatus.management.installations.map((i) => i.configureUrl),
    [undefined],
  );
  await member("projects.github.disableWebhook", {}, 403);
  const projectId = randomUUID();
  await cluster.db.insert(projects).values({
    id: projectId,
    workspaceId: identity.workspace.id,
    name: "Repo",
    identifier: "HOOK",
    repository: "fixture-org/repo",
    repositoryId: "703",
    defaultBranch: "main",
    visibility: "private",
  });
  await cluster.db
    .insert(projectMembers)
    .values({ projectId, userId: identity.member.id, role: "owner" });
  const post = async (
    key,
    expected,
    {
      host = new URL(fixed).host,
      event = "push",
      payload = {
        ref: "refs/heads/main",
        installation: { id: 702 },
        repository: { id: 703 },
      },
      id = randomUUID(),
      form = false,
    } = {},
  ) => {
    const json = JSON.stringify(payload);
    const body = form
      ? new URLSearchParams({ payload: json }).toString()
      : json;
    const response = await fetch(base + "/github/webhook", {
      method: "POST",
      headers: {
        "content-type": form
          ? "application/x-www-form-urlencoded"
          : "application/json",
        "x-forwarded-host": host,
        "x-github-event": event,
        "x-github-delivery": id,
        "x-hub-signature-256":
          "sha256=" + createHmac("sha256", key).update(body).digest("hex"),
      },
      body,
    });
    await response.body?.cancel();
    assert.equal(response.status, expected, event);
  };
  await post(secret, 204, {
    event: "ping",
    payload: {
      zen: "Fixture ping",
      installation: { id: 702 },
      repository: { id: 703 },
    },
  });
  await status(false);
  await post(secret, 204, { host: "localhost" });
  await status(false);
  await post(secret, 204, { form: true });
  await status(true);
  await post(replacement, 401);
  await status(true);
  denyRepo = true;
  const retry = randomUUID();
  await post(secret, 502, { id: retry });
  await status(false);
  denyRepo = false;
  await post(secret, 204, { id: retry });
  await status(true);
  await owner("projects.github.setWebhookSecret", { secret: replacement });
  await status(false);
  await install();
  await post(secret, 401);
  await post(replacement, 204);
  await status(true);
  await stop();
  await launch(fixed);
  await status(true);
  await stop();
  await launch("https://moved.example.test");
  await status(false, true, "https://moved.example.test/github/webhook");
  await stop();
  await launch(fixed);
  await status(false);
  await post(replacement, 204);
  await status(true);
  installation.status = 404;
  await post(replacement, 204, {
    event: "installation",
    payload: { action: "deleted", installation: { id: 702, app_id: 701 } },
  });
  await status(false);
  installation.status = 200;
  await owner("projects.github.disableWebhook", {});
  await status(false, false);
  await post(replacement, 401);
  // A legacy registration has neither a pending conversion key nor an installed key.
  await install();
  await status(false, false);
  await owner("projects.github.setWebhookSecret", { secret: replacement });
  await status(false);
  // Confirm the repository is included again after the earlier installation deletion.
  await post(replacement, 204, {
    event: "installation_repositories",
    payload: {
      action: "added",
      installation: { id: 702, app_id: 701 },
      repository_selection: "selected",
      repositories_added: [{ id: 703 }],
      repositories_removed: [],
    },
  });
  await status(true);
  // 03 GH-04: an installation of the public App that no Owner or Admin
  // started from Work System is not recorded for the workspace.
  const recorded = await cluster.db.$count(githubInstallations);
  await post(replacement, 204, {
    event: "installation",
    payload: {
      action: "created",
      installation: {
        id: 781,
        app_id: 701,
        account: { login: "stranger-org", type: "Organization" },
      },
    },
  });
  assert.equal(await cluster.db.$count(githubInstallations), recorded);
  await t.test(
    "signed check suite and commit status refresh only current matching public PR heads",
    () =>
      exerciseCheckUpdates({
        db: cluster.db,
        workspaceId: identity.workspace.id,
        projectId,
        memberId: identity.member.id,
        remotes: remotePulls,
        checks,
        command: owner,
        deliver: (expected, options) => post(replacement, expected, options),
      }),
  );
  await t.test(
    "signed collaborator changes reconcile only the connected GitHub member in the selected repository",
    () =>
      exerciseMemberUpdates({
        db: cluster.db,
        workspaceId: identity.workspace.id,
        projectId,
        owner: identity.member.id,
        reader: reader.member.id,
        ownerCommand: owner,
        readerCommand: member,
        upstream: collaborators,
        deliver: (expected, input) => post(replacement, expected, input),
      }),
  );
  await t.test(
    "signed repository changes follow the installed repository ID across names",
    () =>
      exerciseRepositoryUpdates({
        db: cluster.db,
        projectId,
        owner,
        member,
        upstream: repository,
        deliver: (expected, input) => post(replacement, expected, input),
      }),
  );
  await t.test(
    "installation selection changes refresh both readers of the project",
    () =>
      exerciseInstallationSelection({
        db: cluster.db,
        projectId,
        workspaceId: identity.workspace.id,
        ownerId: identity.member.id,
        owner,
        member,
        upstream: repository,
        status,
        deliver: (expected, options) => post(replacement, expected, options),
      }),
  );
  await t.test(
    "installation lifecycle checks current App state before notifying readers",
    (t) =>
      exerciseInstallationLifecycle({
        t,
        db: cluster.db,
        projectId,
        owner,
        member,
        installation,
        repositories: repository,
        status,
        deliver: (expected, options) => post(replacement, expected, options),
      }),
  );
  await t.test(
    "unavailable repository rejects GitHub commands for both project members",
    () =>
      exerciseUnavailableCommands({
        db: cluster.db,
        projectId,
        owner,
        member,
        ownerId: identity.member.id,
        readerId: reader.member.id,
        repoWrites,
        installation,
        remotes: remotePulls,
        deliver: (expected, options) => post(replacement, expected, options),
      }),
  );
  await t.test(
    "current callback and signed webhook independently confirm each integrated address generation",
    async () => {
      await stop();
      await launch("", true);
      const parallelOwner = session();
      await parallelOwner("auth.signIn", {
        email: "owner@example.test",
        password: ownerPassword,
      });
      await exerciseGithubAddressStatus({
        parallelOwner,
        sql: cluster.db.$client,
        owner,
        member,
        requestBase: () => base,
        deliver: (options) => post(replacement, 204, options),
      });
    },
  );
  await t.test(
    "FN-09 binds posted aliases across sessions and edits",
    async () => {
      const otherDevice = session();
      await otherDevice("auth.signIn", {
        email: "owner@example.test",
        password: ownerPassword,
      });
      await exercisePostedAliases({
        db: cluster.db,
        owner,
        member,
        otherDevice,
        workspaceId: identity.workspace.id,
        ownerId: identity.member.id,
        memberId: reader.member.id,
        git: mentionsGit,
      });
    },
  );
});
