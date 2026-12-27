import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@work-system/db/connection";
import {
  invitations,
  models as storedModels,
} from "@work-system/db/schema/account";
import { threads as storedThreads } from "@work-system/db/schema/conversations";
import { pluginDataRemovals } from "@work-system/db/schema/plugins";
import { accountCommands, releaseIdentity } from "@work-system/protocol";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";
import { context } from "../src/context.ts";
import { callWorkspaceModel } from "../src/modules/account/model.ts";
import { exerciseChildChannelFeed } from "./child-channel-feed.fixture.mjs";
import { exerciseRdbRefresh } from "./rdb-refresh.fixture.mjs";
import { exerciseRdbStructure } from "./rdb-structure.fixture.mjs";
import { exerciseFileMentions } from "./file-mentions.fixture.mjs";
import { exerciseImageJournal } from "./image-journal.fixture.mjs";
import { exerciseIssueActions } from "./issue-action.fixture.mjs";
import { exerciseAgentCommandPolicy } from "./agent-command-policy.fixture.mjs";
import { exerciseSubscriptionMigration } from "./subscription-migration.fixture.mjs";
import { exerciseReferenceCleanup } from "./reference-cleanup.fixture.mjs";
import { exerciseNavigation } from "./navigation.fixture.mjs";
import { exerciseSubscriptions } from "./subscription-isolation.fixture.mjs";
import { exerciseCrmWidgetReplay } from "./crm-widget-replay.fixture.mjs";
import { exerciseCrmFileActivity, installCrm } from "./crm-file-activity.fixture.mjs";
import { exerciseFirstAgentSubscription } from "./first-agent-subscription.fixture.mjs";
import { exerciseLocalDocumentReferences } from "./local-document-reference.fixture.mjs";
import { exerciseDeviceRuntime } from "./device-runtime.fixture.mjs";
import {exerciseModelHealth} from "./model-health.fixture.mjs";
import { exerciseModelFallback } from "./model-fallback.fixture.mjs";
import {exerciseResultSync} from "./result-sync.fixture.mjs";
import {exerciseRetry} from "./agent-retry.fixture.mjs";
import { runReadHeaders } from "@work-system/protocol/agent-run-read";
import { exerciseQueue } from "./agent-queue.fixture.mjs";
import {
  exercisePublishedJournal,
  exerciseRunJournal,
} from "./agent-run.fixture.mjs";
import { exerciseSessionRequests } from "./session-requests.fixture.mjs";
import { exerciseAgentModelUsage } from "./agent-model-usage.fixture.mjs";
import { exerciseSideHistory } from "./side-history.fixture.mjs";
import { exerciseSharedAddress } from "./shared-address.fixture.mjs";
import { smtpFixture } from "./smtp-fixture.mjs";
import {
  exerciseSetupCodeLimit,
  exerciseSignInLimits,
} from "./auth-limits.fixture.mjs";
import { exerciseModelRoles } from "./model-roles.fixture.mjs";

async function launch(dir, dbUrl, env = {}, hostProof, entry = ["src/start.ts"]) {
  const child = spawn(process.execPath, ["--import","tsx","--import","./test/github-draft.fixture.mjs",...entry], {
    cwd: new URL("../", import.meta.url),
    env: {
      ...process.env,
      WORK_SYSTEM_SERVER_CODEX_PATH: fileURLToPath(
        new URL("./server-codex.fixture.mjs", import.meta.url),
      ),
      SMTP_URL: "",
      SMTP_FROM: "",
      WORK_SYSTEM_PUBLIC_URL: "",
      WORK_SYSTEM_DATA_DIR: dir,
      HOST: "127.0.0.1",
      PORT: "0",
      ...env,
      ...(hostProof && {WORK_SYSTEM_HOST_PROOF_FD:"3"}),
      DATABASE_URL: dbUrl ?? "",
    },
    stdio: ["ignore", "pipe", "pipe", ...(hostProof ? ["pipe"] : [])],
  });
  if (hostProof) child.stdio[3].end(hostProof);
  let diagnostics = "";
  child.stderr.on("data", (chunk) => {
    diagnostics += chunk
      .toString()
      .replace(/WORK_SYSTEM_SETUP_CODE=.*/g, "[setup code]");
  });
  const exited = once(child, "exit");
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGTERM");
    await exited;
  };
  const timer = setTimeout(() => child.kill("SIGTERM"), 100000);
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line.startsWith("WORK_SYSTEM_URL="))
        return { origin: line.slice("WORK_SYSTEM_URL=".length), stop };
      diagnostics += `${line}\n`;
    }
    throw new Error(`Server exited before readiness: ${diagnostics}`);
  } finally {
    clearTimeout(timer);
  }
}
test("Show threads pages public child roots for each reader (01 C-23 through C-25)", (t) => exerciseChildChannelFeed(t, launch));
test("DB-06 server startup drains and retries anchors with a restricted login and waits on shutdown", { timeout: 100000 }, (t) => exerciseReferenceCleanup(t, launch));
function client(server) {
  let cookie = "";
  return {
    get cookie() {
      return cookie;
    },
    async call(name, body = {}, headers = {}) {
      const response = await fetch(`${server().origin}/api/commands/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, ...headers },
        body: JSON.stringify(body),
      });
      const set = response.headers
        .getSetCookie()
        .find((value) => value.includes("session_token="));
      if (set) cookie = set.split(";")[0];
      return { status: response.status, value: await response.json() };
    },
  };
}
test("A-60 through A-64 integrated address settings and credentialless verification", {timeout:100000}, t=>exerciseSharedAddress(t,launch,client));
test("server.getInfo retains compatibility metadata without serving desktop releases", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Give the real entry point an isolated sibling web/dist, even in a shared checkout.
  const apps = join(dir, "apps");
  const dist = join(apps, "web", "dist");
  const downloads = join(dist, "downloads");
  const build = "cd".repeat(6);
  const installer = "Work-System-macOS-arm64.dmg";
  const release = join(downloads, "releases", build);
  await mkdir(release, { recursive: true });
  await symlink(
    fileURLToPath(new URL("../", import.meta.url)),
    join(apps, "server"),
    "dir",
  );
  await writeFile(join(dist, "index.html"), "browser client");
  const desktop = { version: "0.1.1190", build };
  const desktopFile = join(downloads, "desktop-release.json");
  await writeFile(join(release, "update.json"), "stale signed update");
  await writeFile(join(release, installer), "stale installer");
  await symlink(join(release, installer), join(downloads, installer));
  const releaseFile = join(dir, "server-release.json");
  const packed = {
    version: "0.1.1200",
    build: "ab".repeat(6),
    minClientVersion: "0.1.1100",
  };
  await writeFile(releaseFile, JSON.stringify(packed));
  const previousSchema = accountCommands.getInfo.output.extend({
    desktop: releaseIdentity.nullable().default(null),
  });
  for (const browser of ["0", "1"]) {
    // A damaged desktop metadata file must not prevent workspace login either.
    await writeFile(
      desktopFile,
      browser === "0" ? JSON.stringify(desktop) : "{",
    );
    const server = await launch(
      join(dir, "data"),
      undefined,
      {
        WORK_SYSTEM_RELEASE_FILE: releaseFile,
        WORK_SYSTEM_DESKTOP_RELEASE_FILE: desktopFile,
        WORK_SYSTEM_DESKTOP_DOWNLOAD_URL: "",
        WORK_SYSTEM_BROWSER_CLIENT: browser,
      },
      undefined,
      ["--preserve-symlinks-main", join(apps, "server/src/start.ts")],
    );
    try {
      const home = await (await fetch(server.origin)).text();
      if (browser === "1") assert.equal(home, "browser client");
      else
        assert.ok(
          home.includes(
            'href="https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg"',
          ),
        );
      const { status, value: info } = await client(() => server).call(
        "server.getInfo",
      );
      assert.equal(status, 200);
      assert.deepEqual(
        [info.version, info.build, info.minClientVersion],
        [packed.version, packed.build, packed.minClientVersion],
      );
      assert.ok(!("desktop" in info));
      assert.equal(previousSchema.parse(info).desktop, null);
      for (const old of [desktop, null, { version: "invalid" }]) {
        assert.deepEqual(
          accountCommands.getInfo.output.parse({ ...info, desktop: old }),
          info,
        );
      }
      const legacy = accountCommands.getInfo.output.parse({
        ...info,
        version: "0.1",
        build: undefined,
        minClientVersion: undefined,
      });
      assert.equal(legacy.minClientVersion, "0.1.0");
      assert.equal(legacy.build, null);
      const paths = [
        "/downloads/desktop-release.json",
        `/downloads/${installer}`,
        `/downloads/releases/${build}/update.json`,
        `/downloads/releases/${build}/${installer}`,
      ];
      if (browser === "1") paths.push(`/Downloads/${installer}`);
      for (const path of paths) {
        for (const init of [
          {},
          { method: "HEAD" },
          { headers: { Range: "bytes=0-3" } },
        ]) {
          const response = await fetch(new URL(path, server.origin), {
            ...init,
            redirect: "manual",
          });
          assert.equal(response.status, 404, path);
          await response.body?.cancel();
        }
      }
    } finally {
      await server.stop();
    }
  }
});

test("account setup, model gate, concurrent invitations, replay, delegation and restart", {
  timeout: 240000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws account "));
  let server;
  let listedModels = ["test-model"];
  const fixture = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization !== "Bearer fixture-key") {
      res.writeHead(401).end("{}");
      return;
    }
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: listedModels.map((id) => ({ id })) }));
      return;
    }
    assert.equal(req.url, "/v1/chat/completions");
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "OK" } }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }),
    );
  });
  await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await server?.stop();
    await new Promise((resolve) => fixture.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  server = await launch(dir);
  const url = () => server,
    owner = client(url),
    second = client(url),
    other = client(url);
  const get = async (c, name, input, headers = runReadHeaders(name)) => {
    const r = await c.call(name, input, headers);
    assert.equal(r.status, 200, JSON.stringify(r.value));
    return r.value;
  };
  const fails = async (c, name, input, code) =>
    assert.equal((await c.call(name, input)).value.error?.code, code);
  assert.equal((await fetch(`${server.origin}/healthz`)).status, 200);
  await fails(owner, "member.list", {}, "setup_required");
  const setup = {
    workspaceName: "Example",
    name: "Owner",
    email: "owner@example.test",
    password: "fixture-pass-01234",
  };
  await exerciseSetupCodeLimit(server.origin, setup);
  const outcomes = await Promise.all([
    owner.call("setup.createOwner", setup),
    other.call("setup.createOwner", setup),
  ]);
  assert.deepEqual(outcomes.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    outcomes.find((r) => r.status === 409).value.error.code,
    "setup_already_completed",
  );
  await get(owner, "auth.signIn", {
    email: setup.email,
    password: setup.password,
  });
  await fails(second, "member.list", {}, "unauthenticated");
  await fails(owner, "server.getNetworkSettings", {}, "not_found");
  assert.ok(!("shareOrigin" in await get(owner,"server.getInfo",{includeShareOrigin:true})));
  const deniedStream = await second.call(
    "pullRequest.generateDescription",
    {},
    { accept: "application/x-ndjson" },
  );
  assert.equal(deniedStream.status, 401);
  assert.equal(deniedStream.value.error.code, "unauthenticated");
  await fails(
    owner,
    "invitation.create",
    { email: "member@example.test" },
    "workspace_model_required",
  );
  await fails(
    owner,
    "aiModel.create",
    {
      provider: "chatgpt",
      method: "subscription",
      scope: "workspace",
      grant: { accessToken: "synthetic" },
      models: [{ modelId: "test-model", alias: "Subscription" }],
    },
    "workspace_subscription_pending",
  );
  assert.equal(
    (await get(owner, "server.getInfo")).setup_state,
    "model_required",
  );
  assert.equal((await get(owner, "serverCodex.status")).state, "signed_out");
  const probe = {
    provider: "compatible",
    method: "api_key",
    scope: "workspace",
    baseUrl: `http://127.0.0.1:${fixture.address().port}/v1`,
    apiKey: "fixture-key",
  };
  assert.deepEqual(await get(owner, "aiModel.connect", probe), {
    models: [{ id: "test-model", displayName: "test-model" }],
  });
  assert.deepEqual(
    await get(owner, "aiModel.connect", { ...probe, method: "local_llm" }),
    { models: [{ id: "test-model", displayName: "test-model" }] },
  );
  await fails(
    owner,
    "aiModel.connect",
    { ...probe, apiKey: "invalid" },
    "model_unavailable",
  );
  assert.equal((await get(owner, "aiModel.list")).models.length, 0);
  assert.equal(
    (await get(owner, "server.getInfo")).setup_state,
    "model_required",
  );
  await fails(owner, "serverCodex.login", {}, "invalid_input");
  const attempt = await get(owner, "serverCodex.login", { acceptedRisk: true });
  assert.ok(attempt.installed && attempt.loginId);
  await fails(
    owner,
    "serverCodex.cancel",
    { loginId: "other-login" },
    "not_found",
  );
  assert.equal(
    (await get(owner, "serverCodex.cancel", { loginId: attempt.loginId }))
      .state,
    "signed_out",
  );
  const pendingLogin = await get(owner, "serverCodex.login", { acceptedRisk: true });
  assert.equal(pendingLogin.state, "pending");
  assert.equal(pendingLogin.userCode, "TEST-ONLY");
  assert.deepEqual(await get(owner, "serverCodex.status"), pendingLogin);
  assert.deepEqual(
    await get(owner, "serverCodex.login", { loginId: pendingLogin.loginId }),
    pendingLogin,
  );
  await writeFile(
    join(dir, "server-codex","subscriptions",pendingLogin.loginId, "credentials", "fixture-login"),
    "confirmed",
    { mode: 0o600 },
  );
  const signInEnd = Date.now() + 3000;
  while ((await get(owner, "serverCodex.status")).state !== "signed_in") {
    assert.ok(Date.now() < signInEnd);
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.deepEqual((await get(owner, "serverCodex.listModels")).models, [
    { id: "server-fixture", displayName: "Server test" },
  ]);
  assert.equal(
    (await get(owner, "serverCodex.status")).accountEmail,
    "fixture@example.test",
  );
  const serverModel = await get(owner, "aiModel.create", {
    scope: "workspace",
    method: "subscription",
    provider: "chatgpt",
    acceptedRisk: true,
    models: [{ modelId: "server-fixture", alias: "Server Codex" }],
  });
  assert.equal((await get(owner, "server.getInfo")).setup_state, "ready");
  await fails(
    owner,
    "aiModel.remove",
    { aiModelId: serverModel.id },
    "last_workspace_model",
  );
  await fails(
    owner,
    "aiModel.update",
    { aiModelId: serverModel.id, scope: "personal" },
    "last_workspace_model",
  );
  const model = {
    alias: "Test",
    modelId: "test-model",
    baseUrl: `http://127.0.0.1:${fixture.address().port}/v1`,
    apiKey: "fixture-key",
  };
  await fails(
    owner,
    "workspace_model.set",
    { ...model, apiKey: "invalid" },
    "model_unavailable",
  );
  const saved = await get(owner, "workspace_model.set", model);
  assert.equal(saved.keyLast4, "-key");
  assert.ok(!JSON.stringify(saved).includes(model.apiKey));
  const provider = await get(owner, "aiModel.create", {
    provider: "compatible",
    method: "api_key",
    scope: "workspace",
    apiKey: model.apiKey,
    baseUrl: model.baseUrl,
    models: [{ modelId: model.modelId, alias: "Another" }],
  });
  assert.equal(provider.ownerId, (await get(owner, "me.get")).member.id);
  await get(owner, "aiModel.setWorkspaceDefault", {
    aiModelId: provider.id,
    modelId: model.modelId,
  });
  assert.equal(
    (await get(owner, "aiModel.list")).default.aiModelId,
    provider.id,
  );
  await fails(
    owner,
    "aiModel.remove",
    { aiModelId: provider.id },
    "default_model_in_use",
  );
  await fails(
    owner,
    "aiModel.update",
    { aiModelId: provider.id, scope: "personal" },
    "default_model_in_use",
  );
  await fails(
    owner,
    "aiModel.update",
    {
      aiModelId: provider.id,
      models: [{ modelId: model.modelId, alias: "Another", enabled: false }],
    },
    "default_model_in_use",
  );
  const anotherDevice = client(url);
  await get(anotherDevice, "auth.signIn", {
    email: setup.email,
    password: setup.password,
  });
  assert.equal(
    (await get(owner, "me.get")).preferences.sidebarOpenMode,
    "preview",
  );
  assert.equal(
    (await get(anotherDevice, "me.get")).preferences.diffView,
    "unified",
  );
  await Promise.all([
    get(anotherDevice, "me.updatePreferences", { diffView: "split" }),
    get(owner, "me.updatePreferences", { sidebarOpenMode: "current_tab" }),
    get(anotherDevice, "me.updatePreferences", {
      navigation: { "main.thread": "split" },
    }),
  ]);
  assert.deepEqual((await get(anotherDevice, "me.get")).preferences, {
    sidebarOpenMode: "current_tab",
    diffView: "split",
    navigation: { "main.thread": "split" },
    floatingClickOutside: "keepOpen",
    pinnedPlugins: [],
  });
  // The floating tab setting is stored beside navigation without leaking into it (S-42).
  assert.deepEqual(
    await get(anotherDevice, "me.updatePreferences", {
      floatingClickOutside: "minimize",
    }),
    {
      sidebarOpenMode: "current_tab",
      diffView: "split",
      navigation: { "main.thread": "split" },
      floatingClickOutside: "minimize",
      pinnedPlugins: [],
    },
  );
  assert.equal(
    (await get(owner, "me.get")).preferences.floatingClickOutside,
    "minimize",
  );
  assert.equal(
    (
      await get(anotherDevice, "me.updatePreferences", {
        sidebarOpenMode: "tab_per_item",
      })
    ).sidebarOpenMode,
    "tab_per_item",
  );
  assert.equal(
    (await get(owner, "me.get")).preferences.sidebarOpenMode,
    "tab_per_item",
  );
  assert.deepEqual(await get(owner, "me.updatePreferences", { reset: true }), {
    sidebarOpenMode: "preview",
    diffView: "split",
    pinnedPlugins: [],
    navigation: {},
    floatingClickOutside: "keepOpen",
  });
  const prefsSocket = new WebSocket(
    `${server.origin.replace("http:", "ws:")}/ws?after=0`,
    {
      headers: { cookie: anotherDevice.cookie },
    },
  );
  try {
    await once(prefsSocket, "open");
    const changed = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Missing preference event")),
        5000,
      );
      prefsSocket.on("message", (data) => {
        const e = JSON.parse(data);
        if (
          e.type === "preferences.updated" &&
          e.payload.navigation["drawer.button"] === "floating"
        ) {
          clearTimeout(timer);
          resolve(e.payload);
        }
      });
    });
    const [updated, event] = await Promise.all([
      get(owner, "me.updatePreferences", {
        navigation: { "drawer.button": "floating" },
        diffView: "unified",
      }),
      changed,
    ]);
    assert.deepEqual(event, updated);
    assert.equal(updated.diffView, "unified");
  } finally {
    prefsSocket.terminate();
  }
  const attachmentId = randomUUID(),
    chunk = 96 * 1024;
  const original = Buffer.alloc(chunk + 12, 23);
  Buffer.from("fixture-seek").copy(original, chunk);
  for (let offset = 0; offset < original.length; offset += chunk)
    await get(owner, "attachment.upload", {
      id: attachmentId,
      name: "capture.mp4",
      size: original.length,
      offset,
      data: original.subarray(offset, offset + chunk).toString("base64"),
    });
  const mediaThread = await get(owner, "channel.create", {name:"Media grant fixture"});
  await get(owner, "thread.create", {
    channelId:mediaThread.id, visibility:"private", body:`[Capture](attachment://${attachmentId})`,
  });
  const { viewId } = await get(owner, "plugin.bindDevView", {
    pluginId: "viewer",
    releaseId: "test",
    deviceId: "fixture",
    entrypoint: "preview",
    attachmentId,
  });
  const mediaInput = { viewId, uri: `attachment://${attachmentId}` };
  const grant = await get(owner, "plugin.mediaUrl", mediaInput);
  assert.equal(new URL(grant.url).origin, server.origin);
  assert.ok(Math.abs(Date.parse(grant.expiresAt) - Date.now() - 600000) < 5000);
  const mediaFetch = (url, viewer, method, range) =>
    fetch(url, {
      method,
      headers: { cookie: viewer.cookie, ...(range ? { range } : {}) },
    });
  for (const [method, range] of [["GET"], ["HEAD"], ["GET", "bytes=1-2"]]) {
    const denied = await mediaFetch(grant.url, anotherDevice, method, range);
    assert.equal(denied.status, 403);
  }
  const head = await mediaFetch(grant.url, owner, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(original.length));
  assert.equal(head.headers.get("content-type"), "video/mp4");
  for (const [range, start, end] of [
    ["bytes=-4", original.length - 4, original.length - 1],
    [`bytes=${chunk - 2}-`, chunk - 2, original.length - 1],
    [`bytes=${chunk - 1}-${chunk + 1}`, chunk - 1, chunk + 1],
  ]) {
    const res = await mediaFetch(grant.url, owner, "GET", range);
    assert.equal(res.status, 206);
    assert.equal(
      res.headers.get("content-range"),
      `bytes ${start}-${end}/${original.length}`,
    );
    assert.deepEqual(
      Buffer.from(await res.arrayBuffer()),
      original.subarray(start, end + 1),
    );
  }
  const invalidRange = await mediaFetch(
    grant.url,
    owner,
    "GET",
    "bytes=1000000-",
  );
  assert.equal(invalidRange.status, 416);
  assert.equal(
    invalidRange.headers.get("content-range"),
    `bytes */${original.length}`,
  );
  const renewed = await get(owner, "plugin.mediaUrl", mediaInput);
  const whole = await mediaFetch(renewed.url, owner, "GET");
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), original);
  await get(owner, "plugin.closeView", { viewId });
  for (const url of [grant.url, renewed.url])
    assert.equal((await mediaFetch(url, owner, "HEAD")).status, 403);
  const invites = await Promise.all([
    get(owner, "invitation.create", { email: "member@example.test" }),
    get(owner, "invitation.create", { email: "Member@example.test" }),
  ]);
  const current = (await get(owner, "invitation.list")).invites;
  assert.equal(current.filter((i) => i.status === "pending").length, 1);
  const token = (i) => new URL(i.link).pathname.split("/").at(-1);
  const pending = current.find((i) => i.status === "pending");
  const revoked = invites.find((i) => i.id !== pending.id);
  await fails(
    second,
    "invitation.accept",
    { token: token(revoked), name: "Member", password: setup.password },
    "invitation_revoked",
  );
  const accept = {
    token: token(pending),
    name: "Member",
    password: setup.password,
  };
  const joined = await Promise.all([
    second.call("invitation.accept", accept),
    other.call("invitation.accept", accept),
  ]);
  assert.deepEqual(joined.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    joined.find((r) => r.status === 409).value.error.code,
    "invitation_accepted",
  );
  await get(second, "auth.signIn", {
    email: "MEMBER@example.test",
    password: setup.password,
  });
  await fails(second, "invitation.list", {}, "forbidden");
  assert.ok(current.every((i) => i.inviterName === setup.name));
  const memberIdForInvite = (await get(second, "me.get")).member.id;
  await get(owner, "member.setRole", {
    memberId: memberIdForInvite,
    role: "admin",
  });
  const adminInvite = await get(owner, "invitation.create", {
    email: "admin-role@example.test",
    role: "admin",
  });
  const byAdmin = {
    email: "future-member@example.test",
    request_id: randomUUID(),
  };
  const invitedByAdmin = await get(second, "invitation.create", byAdmin);
  assert.equal(invitedByAdmin.emailStatus, "disabled");
  assert.deepEqual(
    await get(second, "invitation.create", byAdmin),
    invitedByAdmin,
  );
  await fails(
    second,
    "invitation.create",
    {
      email: "admin-role@example.test",
      role: "member",
      request_id: randomUUID(),
    },
    "forbidden",
  );
  const adminList = (await get(second, "invitation.list")).invites;
  assert.equal(adminList.find((i) => i.id === adminInvite.id).link, null);
  assert.equal(
    adminList.find((i) => i.id === invitedByAdmin.id).inviterName,
    "Member",
  );
  assert.equal(adminList.find((i) => i.id === pending.id).status, "accepted");
  await fails(second, "invitation.revoke", { id: adminInvite.id }, "forbidden");
  for (const id of [adminInvite.id, invitedByAdmin.id])
    await get(owner, "invitation.revoke", { id });
  await get(owner, "member.setRole", {
    memberId: memberIdForInvite,
    role: "member",
  });
  await fails(second, "invitation.create", byAdmin, "forbidden");
  const metadata = {
    scope: "personal",
    provider: "compatible",
    method: "api_key",
    models: [{ modelId: "device-only", alias: "Device only" }],
  };
  const deviceModel = await get(second, "aiModel.create", metadata);
  assert.deepEqual([deviceModel.baseUrl, deviceModel.keyLast4], [null, ""]);
  for (const credential of [
    { baseUrl: model.baseUrl },
    { apiKey: "" },
    { grant: { token: "fixture" } },
  ]) {
    await fails(
      second,
      "aiModel.create",
      { ...metadata, ...credential },
      "private_credentials",
    );
    await fails(
      second,
      "aiModel.update",
      { aiModelId: deviceModel.id, ...credential },
      "private_credentials",
    );
  }
  const converted = await get(owner, "aiModel.create", {
    ...model,
    scope: "workspace",
    provider: "compatible",
    method: "api_key",
    models: [{ modelId: model.modelId, alias: "Switch scope" }],
  });
  const convertedPrivate = await get(owner, "aiModel.update", {
    aiModelId: converted.id,
    scope: "personal",
  });
  assert.deepEqual(
    [convertedPrivate.baseUrl, convertedPrivate.keyLast4],
    [null, ""],
  );
  await get(owner, "aiModel.remove", { aiModelId: converted.id });
  await get(second, "aiModel.remove", { aiModelId: deviceModel.id });
  const personal = await get(second, "aiModel.create", {
    provider: "claude",
    method: "subscription",
    scope: "personal",
    models: [{ modelId: "claude", alias: "Personal" }],
  });
  assert.equal(
    (await get(owner, "aiModel.list")).models.some((m) => m.id === personal.id),
    false,
  );
  await fails(owner, "aiModel.remove", { aiModelId: personal.id }, "not_found");
  const list = await get(second, "member.list");
  assert.deepEqual(
    list.members.map((m) => m.role),
    ["member", "owner"],
  );
  const delegate = await get(second, "auth.delegate", {
    agentId: "fixture-agent",
  });
  const rpc = async (token, method, params) => {
    const r = await fetch(`${server.origin}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return { status: r.status, body: await r.json() };
  };
  assert.equal((await rpc("invalid", "tools/list", {})).status, 401);
  const tools = await rpc(delegate.token, "tools/list", {});
  assert.ok(
    tools.body.result.tools.some((tool) => tool.name === "list_members"),
  );
  assert.equal(
    (
      await rpc(delegate.token, "tools/call", {
        name: "list_members",
        arguments: {},
      })
    ).body.result.isError,
    undefined,
  );
  const builtin = (await get(second, "rdb.list")).rdbs[0];
  assert.equal(builtin.my_role, null);
  for (const [name, input, expected] of [
    ["rdb_list", {}, { rdbs: [builtin] }],
    ["rdb_listMembers", { rdbId: builtin.id }, await get(second, "rdb.listMembers", { rdbId: builtin.id })],
    ["rdb_get", { rdbId: builtin.id }, await get(second, "rdb.get", { rdbId: builtin.id })],
  ]) {
    const response = await rpc(delegate.token, "tools/call", { name, arguments: input });
    assert.equal(response.body.result.isError, undefined);
    assert.deepEqual(JSON.parse(response.body.result.content[0].text), expected);
  }
  // 04 9-6: links to conversations the owner can't see, or that don't exist,
  // read as "Private conversation". The stored body and the screen keep them.
  {
    const ownerId = list.members.find((m) => m.role === "owner").id;
    const room = await get(owner, "channel.create", { name: "Links fixture" });
    const self = await get(owner, "dm.open", { memberId: ownerId });
    const selfPost = await get(owner, "thread.create", {
      channelId: self.id,
      body: "Self note",
    });
    const hidden = await get(owner, "thread.create", {
      channelId: room.id,
      body: "Secret plan",
      visibility: "private",
    });
    const shown = await get(owner, "thread.create", {
      channelId: room.id,
      body: "Visible",
    });
    const missing = randomUUID();
    const linkBody = (labels) =>
      [
        `[${labels[0]}](thread://${hidden.id})`,
        `[${labels[1]}](${server.origin}/#/channel/${self.id})`,
        `[${labels[2]}](${server.origin}/threads/${selfPost.id})`,
        `[${labels[3]}](thread://${missing})`,
        `[Visible title](thread://${shown.id})`,
        `[${labels[4]}][ghost]`,
        `[${labels[5]}][dup]`,
        `\`[Code](thread://${missing})\``,
        "",
        `[ghost]: https://example.test/#/thread/${missing}`,
        `[dup]: thread://${hidden.id}`,
        `[dup]: thread://${shown.id}`,
      ].join("\n");
    const stored = linkBody([
      "Secret plan",
      "Owner DM",
      "Self note",
      "Ghost",
      "Ghost ref",
      "Dup secret",
    ]);
    const post = await get(owner, "thread.create", {
      channelId: room.id,
      body: stored,
    });
    const readBody = async (token) => {
      const call = await rpc(token, "tools/call", {
        name: "get_thread",
        arguments: { threadId: post.id },
      });
      assert.equal(call.body.result.isError, undefined);
      return JSON.parse(call.body.result.content[0].text).thread.body;
    };
    const hide = "Private conversation";
    assert.equal(
      await readBody(delegate.token),
      linkBody([hide, hide, hide, hide, hide, hide]),
    );
    const ownerDelegate = await get(owner, "auth.delegate", {
      agentId: "fixture-links",
    });
    assert.equal(
      await readBody(ownerDelegate.token),
      linkBody([
        "Secret plan",
        "Owner DM",
        "Self note",
        hide,
        hide,
        "Dup secret",
      ]),
    );
    assert.equal(
      (await get(second, "thread.get", { threadId: post.id })).thread.body,
      stored,
    );
    // 01 T-10·D-45, 05 SR-03·SR-07: search excludes conversation link labels
    // from matching and hides inaccessible/missing link labels in excerpts and
    // parent first lines, while the owner still finds their own private threads.
    const reply = await get(owner, "thread.create", {
      channelId: room.id,
      parentThreadId: post.id,
      body: "d45-reply-anchor follow-up",
    });
    const summaryPost = await get(owner, "thread.create", {
      channelId: room.id,
      body: `d45-summary-anchor [Secret plan](thread://${hidden.id}) [Owner DM](${server.origin}/#/channel/${self.id}) [Self note](${server.origin}/threads/${selfPost.id}) [Ghost](thread://${missing}) [Visible title](thread://${shown.id})`,
    });
    for (const secretQuery of [
      "Secret plan",
      "Owner DM",
      "Self note",
      "Ghost",
      "Ghost ref",
    ]) {
      const bSearch = await get(second, "search.threads", {
        query: secretQuery,
      });
      assert.deepEqual(
        bSearch.results,
        [],
        `second must not find "${secretQuery}"`,
      );
      assert.equal(bSearch.count, 0);
    }
    const ownerPrivateSearch = await get(owner, "search.threads", {
      query: "Secret plan",
    });
    assert.deepEqual(
      ownerPrivateSearch.results.map((r) => r.id),
      [hidden.id],
    );
    const ownerSelfSearch = await get(owner, "search.threads", {
      query: "Self note",
    });
    assert.deepEqual(
      ownerSelfSearch.results.map((r) => r.id),
      [selfPost.id],
    );
    const secondSummary = await get(second, "search.threads", {
      query: "d45-summary-anchor",
    });
    assert.deepEqual(
      secondSummary.results.map((r) => r.id),
      [summaryPost.id],
    );
    assert.equal(
      secondSummary.results[0].snippet,
      `d45-summary-anchor ${hide} ${hide} ${hide} ${hide} Visible title`,
    );
    const ownerSummary = await get(owner, "search.threads", {
      query: "d45-summary-anchor",
    });
    assert.equal(
      ownerSummary.results[0].snippet,
      `d45-summary-anchor Secret plan Owner DM Self note ${hide} Visible title`,
    );
    const secondReplySearch = await get(second, "search.threads", {
      query: "d45-reply-anchor",
    });
    assert.deepEqual(
      secondReplySearch.results.map((r) => r.id),
      [reply.id],
    );
    assert.equal(secondReplySearch.results[0].parent?.firstLine, hide);
    const ownerReplySearch = await get(owner, "search.threads", {
      query: "d45-reply-anchor",
    });
    assert.equal(ownerReplySearch.results[0].parent?.firstLine, "Secret plan");
    const mcpSearch = await rpc(delegate.token, "tools/call", {
      name: "search_threads",
      arguments: { query: "d45-summary-anchor" },
    });
    assert.equal(mcpSearch.body.result.isError, undefined);
    assert.equal(
      JSON.parse(mcpSearch.body.result.content[0].text).results[0].snippet,
      `d45-summary-anchor ${hide} ${hide} ${hide} ${hide} Visible title`,
    );
  }
  const ws = new WebSocket(
    `${server.origin.replace("http:", "ws:")}/ws?after=0`,
    { headers: { cookie: second.cookie } },
  );
  const visible = [];
  ws.on("message", (data) => visible.push(JSON.parse(data)));
  try {
    await once(ws, "open");
    const membership = { rdbId: builtin.id };
    await get(second, "rdb.join", membership);
    await get(second, "rdb.join", membership);
    await get(second, "rdb.leave", membership);
    await get(owner, "workspace.update", { name: "Updated" });
    const deadline = Date.now() + 5000;
    while (
      !visible.some((e) => e.type === "workspace.updated") &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(visible.some((e) => e.type === "workspace.updated"));
    assert.deepEqual(
      visible.filter(e => e.type === "rdb.memberChanged").map(e => e.payload),
      ["member", null].map(role => ({rdbId: builtin.id, memberId: memberIdForInvite, role})),
    );
    assert.ok(!visible.some((e) => e.type === "invitation.updated"));
    assert.ok(!visible.some((e) => e.type === "preferences.updated"));
  } finally {
    ws.terminate();
  }
  const journalAnswerId = await exerciseRunJournal({
    get,
    fails,
    owner,
    anotherDevice,
    second,
    origin: server.origin,
  });
  const [pidFile, password] = await Promise.all([
    readFile(join(dir, "postgres", "postmaster.pid"), "utf8"),
    readFile(join(dir, "postgres.secret"), "utf8"),
  ]);
  const pgPort = Number(pidFile.split("\n")[3]);
  assert.ok(pgPort > 0);
  const dbUrl = `postgres://work_system:${password}@127.0.0.1:${pgPort}/postgres`;
  const connection = await openDatabase(dir, dbUrl);
  const oldDir = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  try {
    const identity = await get(owner, "me.get");
    const actor = {
      memberId: identity.member.id,
      role: "owner",
      workspaceId: identity.workspace.id,
    };
    await t.test("A-34–36: reissuing an expired invite preserves its reason and history", async () => {
      const email = "expired@example.test";
      const request = { email, request_id: randomUUID() };
      const old = await get(owner, "invitation.create", request);
      const lookup = { token: token(old) };
      const listed = async () =>
        (await get(owner, "invitation.list")).invites.filter((i) => i.email === email);
      const daysAgo = (days) => new Date(Date.now() - days * 86400000);
      await connection.db
        .update(invitations)
        .set({ updatedAt: daysAgo(31), expiresAt: daysAgo(24) })
        .where(eq(invitations.id, old.id));
      const guest = client(url);
      const expired = await get(guest, "invitation.get", lookup);
      assert.equal(expired.status, "expired");
      assert.ok(!("link" in expired));
      assert.deepEqual((await listed()).map((i) => [i.status, i.link]), [["expired", null]]);
      const next = await get(owner, "invitation.create", { email });
      assert.equal(next.status, "pending");
      assert.deepEqual(await get(guest, "invitation.get", lookup), expired);
      await fails(guest, "invitation.accept", { ...accept, ...lookup }, "invitation_expired");
      const replay = await get(owner, "invitation.create", request);
      assert.deepEqual([replay.id, replay.status, replay.link], [old.id, "expired", null]);
      assert.deepEqual((await listed()).map((i) => i.status).sort(), ["expired", "pending"]);
      await connection.db
        .update(invitations)
        .set({ expiresAt: daysAgo(31) })
        .where(eq(invitations.id, old.id));
      assert.deepEqual((await listed()).map((i) => i.id), [next.id]);
      await get(owner, "invitation.revoke", { id: next.id });
      assert.equal((await listed())[0]?.status, "revoked");
    });
    await t.test("confirmed harness subscriptions converge across devices", () =>
      exerciseFirstAgentSubscription({get,fails,owner,member:second,anotherDevice,serverModel,db:connection.db,dbUrl,dir}));
    await t.test("original catalog lists over HTTP and MCP", () => exerciseRdbStructure({db:connection.db,owner,second,get,rpc,actor}));
    await t.test("public and private RDB refresh events reach current readers", () => exerciseRdbRefresh({db:connection.db,owner,second,get,rpc,token:delegate.token,rdbId:actor.workspaceId,origin:server.origin}));
    await exerciseDeviceRuntime({connection:connection.db, anotherDevice,dir,origin:server.origin,owner,member:second,get,fails});
    await exerciseNavigation({ db: connection.db, owner, member: second, get, fails });
    await exerciseModelHealth({db:connection.db,owner,member:second,get,fails,origin:server.origin});
    await exerciseModelFallback({ db: connection.db, owner, member: second, get, fails });
    await exerciseIssueActions({db:connection.db,owner,second,get,rpc});
    await exerciseAgentCommandPolicy({db:connection.db,owner,second,get,fails,rpc});
    const expiringViewer = client(url);
    await get(expiringViewer, "auth.signIn", {
      email: setup.email,
      password: setup.password,
    });
    await exerciseSessionRequests({
      db: connection.db,
      actor,
      get,
      fails,
      owner,
      anotherDevice,
      second,
      expiring: expiringViewer,
      origin: server.origin,
    });
    const channel = await get(owner, "channel.create", {
      name: "Publication timestamps",
    });
    const draft = await get(owner, "thread.create", {
      channelId: channel.id,
      body: "Publication fixture",
      visibility: "private",
    });
    const rawCreated = "2015-06-12T12:00:00.000Z",
      rawEdited = "2016-08-02T15:00:00.000Z";
    const stamp = (values) =>
      connection.db
        .update(storedThreads)
        .set(values)
        .where(eq(storedThreads.id, draft.id));
    const read = (actor) => get(actor, "thread.get", { threadId: draft.id });
    const readTool = () =>
      rpc(delegate.token, "tools/call", {
        name: "get_thread",
        arguments: { threadId: draft.id },
      });
    await stamp({ createdAt: rawCreated, editedAt: rawEdited });
    assert.equal((await read(owner)).thread.editedAt, null);
    assert.equal((await readTool()).body.result.isError, true);
    await get(owner, "thread.publish", {
      threadId: draft.id,
      scope: "thread_only",
    });
    await stamp({ editedAt: rawEdited });
    for (const who of [owner, second]) {
      const row = (await read(who)).thread;
      assert.equal(row.createdAt, row.publishedAt);
      assert.equal(row.editedAt, null);
    }
    const mcpPost = async () =>
      JSON.parse((await readTool()).body.result.content[0].text).thread;
    const shown = await mcpPost();
    assert.equal(shown.createdAt, shown.publishedAt);
    assert.equal(shown.editedAt, null);
    assert.ok(!JSON.stringify(shown).includes("2015-06-12"));
    await get(owner, "thread.update", {
      threadId: draft.id,
      body: "Publication fixture updated",
    });
    const edited = await mcpPost();
    const assembled = await get(second, "context.assemble", {
      threadId: draft.id,
    });
    assert.ok(
      assembled.context.includes(
        `posted_at="${new Date(shown.publishedAt).toISOString()}"`,
      ),
    );
    assert.ok(
      assembled.context.includes(
        `updated_at="${new Date(edited.editedAt).toISOString()}"`,
      ),
    );
    assert.ok(
      !assembled.context.includes("2015-06-12") &&
        !assembled.context.includes("2016-08-02"),
    );
    assert.ok(Date.parse(edited.editedAt) > Date.parse(shown.publishedAt));
    await exerciseSideHistory({ get, fails, owner, anotherDevice, second });
    await exerciseResultSync({get,owner,second,anotherDevice,db:connection.db,origin:server.origin});
    await exerciseRetry({get,fails,owner,anotherDevice,second,db:connection.db,origin:server.origin});
    await exerciseQueue({
      get,
      fails,
      owner,
      anotherDevice,
      second,
      db: connection.db,
    });
    await t.test("image records follow the readable answer and its current attachment references", () =>
      exerciseImageJournal({ db: connection.db, owner, anotherDevice, second, get, fails }));
    await t.test("page fragments on links, images and definitions keep one posted attachment", async () => {
      const id = randomUUID();
      const data = Buffer.from("%PDF-1.7\n");
      await get(owner, "attachment.upload", {
        id, name: "Guide.pdf", offset: 0, size: data.length, data: data.toString("base64"),
      });
      const uri = `attachment://${id}`;
      const invalid = ["#page=0", "#page=-1", "#page=01", "#page=1.5", "#page=9007199254740992", "#page=3#other", "#other"];
      const post = await get(owner, "thread.create", {
        channelId: channel.id,
        body: invalid.map(fragment => `[Guide](${uri}${fragment})`).join("\n\n"),
      });
      await fails(second, "attachment.get", { id }, "not_found");
      for (const body of [
        `![Guide](${uri}#page=3)`,
        `[Guide](${uri}#page=2) and [Original](${uri})`,
        `[Guide][pdf]\n\n[pdf]: ${uri}#page=1`,
      ]) {
        await get(owner, "thread.update", { threadId: post.id, body });
        const original = await get(second, "attachment.read", { id, offset: 0 });
        assert.equal(original.data, data.toString("base64"));
      }
      await get(owner, "thread.update", { threadId: post.id, body: "Removed" });
      await fails(second, "attachment.read", { id, offset: 0 }, "not_found");
    });
    await t.test("same-label file selections survive remote edits and follow current project access", () =>
      exerciseFileMentions({ db: connection.db, owner, anotherDevice, second, get, fails, channelId:channel.id }));
    await exercisePublishedJournal({
      origin: server.origin,
      db: connection.db,
      actor,
      get,
      owner,
      second,
      answerId: journalAnswerId,
    });
    const beforePath = process.env.WORK_SYSTEM_SERVER_CODEX_PATH;
    process.env.WORK_SYSTEM_SERVER_CODEX_PATH = fileURLToPath(
      new URL("./server-codex.fixture.mjs", import.meta.url),
    );
    try {
      assert.equal(
        await connection.db.transaction((tx) =>
          callWorkspaceModel(context(tx, actor), {
            id: serverModel.id,
            purpose: "channel_context",
            prompt: "Controlled server summary.",
          }),
        ),
        "Workspace summary",
      );
      await exerciseSubscriptions({db:connection.db,dir,owner,admin:second,otherSession:anotherDevice,get,fails,actor});
      const deltas = [];
      const description = await connection.db.transaction((tx) =>
        callWorkspaceModel(
          {
            ...context(tx, actor),
            textStream: {
              signal: new AbortController().signal,
              write: async (text) => {
                deltas.push(text);
              },
            },
          },
          {
            id: serverModel.id,
            purpose: "pr_description",
            prompt: "stream fixture",
          },
        ),
      );
      assert.deepEqual(deltas, ["First ", "second."]);
      assert.equal(description, deltas.join(""));
    } finally {
      if (beforePath) process.env.WORK_SYSTEM_SERVER_CODEX_PATH = beforePath;
      else delete process.env.WORK_SYSTEM_SERVER_CODEX_PATH;
    }
    await exerciseModelRoles({
      dir,
      owner,
      member: second,
      get,
      fails,
      model,
      serverModelId: serverModel.id,
    });
    assert.equal((await get(owner, "serverCodex.logout")).state, "signed_out");
    assert.equal((await get(second,"aiModel.list")).models.find(m=>m.id===serverModel.id).reason,"signed_out");
    await fails(owner, "serverCodex.listModels", {}, "server_codex_signed_out");
    await get(owner,"serverCodex.login", { acceptedRisk: true });
    await writeFile(join(dir,"server-codex","subscriptions",serverModel.id,"credentials","fixture-login"),"confirmed",{mode:0o600});
    const reauthEnd=Date.now()+3000;
    while((await get(owner,"serverCodex.status")).state!=="signed_in"){
      assert.ok(Date.now()<reauthEnd);
      await new Promise(r=>setTimeout(r,30));
    }
    assert.equal((await get(second,"aiModel.list")).models.find(m=>m.id===serverModel.id).status,"ready");

    const ch = await get(owner, "channel.create", { name: "Usage fixture" });
    const privatePost = await get(owner, "thread.create", {
      channelId: ch.id,
      body: "Usage target",
      visibility: "private",
    });
    const widgetRun = {
      id: randomUUID(),
      threadId: privatePost.id,
      answerId: randomUUID(),
      tools: [],
    };
    const credential = await get(owner, "auth.delegate", {
      agentId: "fixture-run",
      run: widgetRun,
    });
    const withRun = (name, input) =>
      owner.call(name, input, { authorization: `Bearer ${credential.token}` });
    const answer = {
      channelId: ch.id,
      id: widgetRun.answerId,
      parentThreadId: privatePost.id,
      body: "Answer",
      kind: "answer",
      revision: 1,
    };
    assert.equal((await withRun("thread.syncPrivate", answer)).status, 200);
    assert.equal(
      (await withRun("thread.syncPrivate", { ...answer, id: randomUUID() }))
        .status,
      403,
    );
    const delegateDenied = await withRun("auth.delegate", { agentId: "new" });
    assert.equal(delegateDenied.status, 403);
    assert.equal(delegateDenied.value.error.code, "forbidden");
    assert.equal(
      (
        await withRun("pluginToolResult.create", {
          id: randomUUID(),
          pluginId: randomUUID(),
          toolName: "unlisted",
          input: {},
          result: { content: [] },
        })
      ).value.error.code,
      "invalid_input",
    );
    // Keep the quota test separate from queued jobs using the workspace default.
    const limitedProvider = await get(owner, "aiModel.create", {
      provider: "compatible",
      method: "api_key",
      scope: "workspace",
      apiKey: model.apiKey,
      baseUrl: model.baseUrl,
      models: [{ modelId: model.modelId, alias: "Quota fixture" }],
      monthlyLimit: 3,
    });
    const run = () =>
      connection.db.transaction((tx) =>
        callWorkspaceModel(context(tx, actor), {
          id: limitedProvider.id,
          purpose: "issue_title",
          prompt: "Title",
          targetId: privatePost.id,
        }),
      );
    const calls = await Promise.allSettled([run(), run()]);
    assert.equal(
      calls.filter((r) => r.status === "fulfilled" && r.value === "OK").length,
      1,
    );
    assert.equal(
      calls.find((r) => r.status === "rejected").reason.code,
      "model_limit_reached",
    );
    const usage = await get(owner, "aiModel.listUsage", {
      aiModelId: limitedProvider.id,
    });
    assert.deepEqual(usage.groups, [
      { key: "issue_title", calls: 1, inputTokens: 2, outputTokens: 1, inputMeasuredCalls: 1, outputMeasuredCalls: 1 },
    ]);
    assert.equal(usage.records[0].targetId, privatePost.id);
    const otherUsage = await get(second, "aiModel.listUsage", {
      aiModelId: limitedProvider.id,
    });
    assert.deepEqual(otherUsage.groups, usage.groups);
    assert.equal(otherUsage.records[0].targetId, null);
    await exerciseAgentModelUsage({get, fails, owner, anotherDevice, second, model});
    await get(owner, "aiModel.setWorkspaceDefault", {
      aiModelId: limitedProvider.id,
      modelId: model.modelId,
    });
    listedModels = ["replacement"];
    const missing = await get(owner, "aiModel.refreshModels", {
      aiModelId: limitedProvider.id,
    });
    assert.equal(missing.status, "needs_attention");
    assert.equal(missing.reason, "default_model_unavailable");
    assert.equal(missing.defaultModelId, model.modelId);
    await assert.rejects(
      connection.db.transaction((tx) =>
        callWorkspaceModel(context(tx, actor), {
          purpose: "issue_title",
          prompt: "Unavailable",
        }),
      ),
      (e) => e.code === "default_model_unavailable",
    );
    await get(owner, "aiModel.setWorkspaceDefault", {
      aiModelId: serverModel.id,
      modelId: "server-fixture",
    });
    const fixed = (await get(owner, "aiModel.list")).models.find(
      (m) => m.id === limitedProvider.id,
    );
    assert.equal(fixed.reason, "usage_limit");

    const crm = await installCrm(owner, get);
    await t.test("installed CRM binds a replayed result to exactly one Agent answer", () =>
      exerciseCrmWidgetReplay({crm,db:connection.db,owner,get}));
    await t.test("CRM file comment activity, replay and privacy", () =>
      exerciseCrmFileActivity({crm,db:connection.db,origin:server.origin,owner,member:second,get,fails}));
    await t.test("local document metadata and child reference scope", () =>
      exerciseLocalDocumentReferences({db:connection.db,owner,anotherDevice,second,get,fails,origin:server.origin}));
    listedModels = [model.modelId];
    const stored = await connection.db.select().from(storedModels);
    assert.ok(
      stored.every((row) => !row.baseUrl && !row.secret.includes(model.apiKey)),
    );
  } finally {
    await connection.close();
    if (oldDir === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = oldDir;
  }
  const mail = await smtpFixture();
  const publicOrigin = "https://workspace.example.test";
  const external = await launch(dir, dbUrl, {
    SMTP_URL: mail.url,
    SMTP_FROM: "fixture@example.test",
    WORK_SYSTEM_PUBLIC_URL: publicOrigin,
  });
  try {
    await checkProxySession(external.origin, publicOrigin, {
      email: setup.email,
      password: setup.password,
    });
    await exerciseSignInLimits(external.origin, setup);
    const externalOwner = client(() => external);
    await get(externalOwner, "auth.signIn", {
      email: setup.email,
      password: setup.password,
    });
    assert.equal((await get(externalOwner, "member.list")).members.length, 2);
    const request = { email: "another@example.test", request_id: randomUUID() };
    const [mailed, duplicate] = await Promise.all([
      get(externalOwner, "invitation.create", request),
      get(externalOwner, "invitation.create", request),
    ]);
    assert.deepEqual(mailed, duplicate);
    assert.deepEqual(await get(owner, "invitation.create", request), mailed);
    assert.deepEqual(
      await get(externalOwner, "invitation.create", request),
      mailed,
    );
    await fails(
      externalOwner,
      "invitation.create",
      { ...request, email: "other@example.test" },
      "conflict",
    );
    await fails(
      externalOwner,
      "invitation.create",
      { ...request, role: "admin" },
      "conflict",
    );
    assert.equal(mailed.emailStatus, "sent");
    assert.equal(new URL(mailed.link).origin, publicOrigin);
    assert.equal(mail.messages.length, 1);
    await get(externalOwner, "auth.requestPasswordReset", {
      email: "nobody@example.test",
    });
    assert.equal(mail.messages.length, 1);
    await get(externalOwner, "auth.requestPasswordReset", {
      email: setup.email,
    });
    const end = Date.now() + 4000;
    while (mail.messages.length < 2 && Date.now() < end)
      await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(mail.messages.length, 2);
    const uncertain = { email: "crash@example.test", request_id: randomUUID() };
    const attempted = await get(externalOwner, "invitation.create", uncertain);
    const interrupted = await openDatabase(dir, dbUrl);
    try {
      // SMTP accepted the message and the sender exited before recording its ACK.
      await interrupted.db
        .update(invitations)
        .set({
          emailDelivery: "sending",
          emailAttemptedAt: new Date(Date.now() - 120000),
        })
        .where(eq(invitations.id, attempted.id));
    } finally {
      await interrupted.close();
    }
    const beforeReplay = mail.messages.length;
    const replay = await get(externalOwner, "invitation.create", uncertain);
    assert.deepEqual(
      [replay.emailStatus, replay.id, replay.link],
      ["failed", attempted.id, attempted.link],
    );
    assert.equal(mail.messages.length, beforeReplay);
    await mail.close();
    const failedRequest = {
      email: "failed@example.test",
      request_id: randomUUID(),
    };
    const deliveryFailure = await get(
      externalOwner,
      "invitation.create",
      failedRequest,
    );
    assert.deepEqual(
      await get(externalOwner, "invitation.create", failedRequest),
      deliveryFailure,
    );
    const replacement = await get(externalOwner, "invitation.create", {
      ...request,
      request_id: randomUUID(),
    });
    assert.notEqual(mailed.id, replacement.id);
    const previous = await get(externalOwner, "invitation.create", request);
    assert.equal(previous.id, mailed.id);
    assert.deepEqual(
      [previous.emailStatus, previous.status, previous.link],
      ["sent", "revoked", null],
    );
    assert.equal(deliveryFailure.emailStatus, "failed");
    assert.ok(deliveryFailure.link);
    const devices = await get(externalOwner, "session.list");
    assert.ok(devices.sessions.find((d) => d.current));
    const memberBefore = await get(second, "me.get");
    const id = memberBefore.member.id;
    await get(second, "me.updateProfile", {
      photo:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGP4z8AARwzIHABvqgf5gNwAKAAAAABJRU5ErkJggg==",
    });
    const photo = (await get(second, "me.get")).member.avatar;
    assert.equal((await fetch(server.origin + photo)).status, 401);
    assert.equal(
      (
        await fetch(server.origin + photo, {
          headers: { cookie: second.cookie },
        })
      ).headers.get("content-type"),
      "image/webp",
    );
    await get(second, "me.updateProfile", { photo: null });
    await fails(
      second,
      "me.changeEmail",
      { email: "owner@example.test", currentPassword: setup.password },
      "email_taken",
    );
    await get(second, "me.changeEmail", {
      email: "renamed@example.test",
      currentPassword: setup.password,
    });
    await get(second, "me.changeEmail", {
      email: "member@example.test",
      currentPassword: setup.password,
    });
    await fails(
      externalOwner,
      "workspace.transferOwnership",
      { memberId: id, password: "incorrect" },
      "invalid_credentials",
    );
    await get(externalOwner, "workspace.transferOwnership", {
      memberId: id,
      password: setup.password,
    });
    const builtinId = (await get(second, "rdb.list")).rdbs[0].id;
    const transferred = await get(second, "rdb.get", { rdbId: builtinId });
    assert.equal(transferred.my_role, "owner");
    assert.equal(transferred.member_count, 1);
    assert.equal((await get(externalOwner, "rdb.get", { rdbId: builtinId })).my_role, null);
    for (const viewer of [second, externalOwner]) {
      const { members } = await get(viewer, "rdb.listMembers", { rdbId: builtinId });
      assert.deepEqual(members.map(m => [m.id, m.role]), [[id, "owner"]]);
    }
    await get(second, "workspace.transferOwnership", {
      memberId: saved.ownerId,
      password: setup.password,
    });
    const reset = await get(externalOwner, "auth.createPasswordReset", {
      memberId: id,
    });
    assert.equal(new URL(reset.link).origin, publicOrigin);
    const resetToken = new URL(reset.link).pathname.split("/").at(-1);
    assert.equal(
      (await get(other, "auth.getPasswordReset", { token: resetToken })).email,
      "member@example.test",
    );
    await get(other, "auth.resetPassword", {
      token: resetToken,
      newPassword: setup.password,
    });
    await fails(second, "me.get", {}, "unauthenticated");
    await get(second, "auth.signIn", {
      email: "member@example.test",
      password: setup.password,
      deviceName: "Fixture Mac",
      client: "desktop",
    });
    assert.equal(
      (await get(second, "session.list")).sessions.find((d) => d.current)
        .deviceName,
      "Fixture Mac",
    );
  } finally {
    await external.stop();
  }
  await server.stop();
  server = await launch(dir);
  assert.equal((await get(second, "me.get")).workspace.name, "Updated");
  await get(owner, "member.deactivate", { memberId: list.members[0].id });
  await fails(owner, "workspace.transferOwnership", {
    memberId: list.members[0].id, password: setup.password,
  }, "member_deactivated");
  await fails(second, "me.get", {}, "unauthenticated");
  assert.equal((await rpc(delegate.token, "tools/list", {})).status, 401);
  await fails(
    other,
    "auth.signIn",
    { email: "member@example.test", password: setup.password },
    "member_deactivated",
  );
  const recovery = spawn(
    process.execPath,
    ["--import", "tsx", "src/reset-owner.ts"],
    {
      cwd: new URL("../", import.meta.url),
      env: {
        ...process.env,
        DATABASE_URL: "",
        WORK_SYSTEM_DATA_DIR: dir,
        WORK_SYSTEM_PUBLIC_URL: server.origin,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  recovery.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  const [recoveryExit] = await once(recovery, "exit");
  assert.equal(recoveryExit, 0);
  const recoveryToken = new URL(output.trim()).pathname.split("/").at(-1);
  assert.equal(
    (await get(other, "auth.getPasswordReset", { token: recoveryToken })).email,
    setup.email,
  );
  await get(owner, "auth.signOut", {});
  await fails(owner, "me.get", {}, "unauthenticated");
});

async function checkProxySession(upstream, publicOrigin, login) {
  const forwardedHost = new URL(publicOrigin).host;
  const headers = {
    "content-type": "application/json",
    origin: publicOrigin,
    "x-forwarded-host": forwardedHost,
    "x-forwarded-proto": "https",
  };
  const send = (name, body, extra = {}) =>
    fetch(`${upstream}/api/commands/${name}`, {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  const response = await send("auth.signIn", login);
  assert.equal(response.status, 200);
  const cookie = response.headers
    .getSetCookie()
    .find((value) => value.includes("session_token="));
  assert.ok(cookie && /; Secure(?:;|$)/i.test(cookie));
  assert.ok(/; HttpOnly(?:;|$)/i.test(cookie));
  const sessionCookie = cookie.split(";")[0];
  const registration = await send(
    "projects.github.beginApp",
    {
      organization: "example-org",
      workspaceName: "Manifest check",
    },
    { cookie: sessionCookie },
  );
  assert.equal(registration.status, 200);
  const registrationBody = await registration.json();
  const action = new URL(registrationBody.url);
  assert.equal(action.origin, "https://github.com");
  assert.equal(action.pathname, "/organizations/example-org/settings/apps/new");
  assert.ok(action.searchParams.get("state"));
  const manifest = JSON.parse(registrationBody.manifest);
  assert.equal(manifest.url, publicOrigin);
  assert.deepEqual(manifest.hook_attributes, {
    url: `${publicOrigin}/github/webhook`,
    active: true,
  });
  assert.equal(manifest.redirect_url, `${publicOrigin}/github/callback`);
  assert.equal(manifest.setup_url, manifest.redirect_url);
  assert.deepEqual(manifest.callback_urls, [manifest.redirect_url]);
  assert.equal(
    (await send("me.get", {}, { cookie: sessionCookie })).status,
    200,
  );
  const ws = new WebSocket(`${upstream.replace(/^http/, "ws")}/ws`, {
    origin: publicOrigin,
    headers: { "x-forwarded-host": forwardedHost, cookie: sessionCookie },
  });
  try {
    await once(ws, "open");
  } finally {
    ws.terminate();
  }
  assert.equal(
    (await send("server.getInfo", {}, { origin: "https://elsewhere.example" }))
      .status,
    403,
  );
  assert.equal(
    (await send("auth.signOut", {}, { cookie: sessionCookie })).status,
    200,
  );
}

test("plugin maintenance runs only after listen and drains before shutdown", {
  timeout: 120000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws plugin lifecycle "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pluginId = randomUUID();
  const data = join(dir, "plugin-runtime", "data", pluginId);
  await mkdir(data, { recursive: true });
  const setup = await openDatabase(dir);
  try {
    await setup.db.insert(pluginDataRemovals).values({ pluginId });
  } finally {
    await setup.close();
  }

  const occupied = createServer();
  await new Promise((resolve) => occupied.listen(0, "127.0.0.1", resolve));
  try {
    await assert.rejects(
      launch(dir, undefined, { PORT: String(occupied.address().port) }),
      /EADDRINUSE/,
    );
    await access(data);
    await assert.rejects(access(join(dir, "postgres", "postmaster.pid")), {
      code: "ENOENT",
    });
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
  }

  const server = await launch(dir);
  await server.stop();
  await assert.rejects(access(data), { code: "ENOENT" });
  await assert.rejects(access(join(dir, "postgres", "postmaster.pid")), {
    code: "ENOENT",
  });
});

test("legacy subscription adoption preserves a ready default and generates an Issue title",()=>exerciseSubscriptionMigration({launch,client}));
