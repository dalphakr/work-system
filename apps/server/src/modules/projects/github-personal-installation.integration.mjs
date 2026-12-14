import assert from "node:assert/strict";
import {
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  verify,
} from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import {
  githubApps,
  githubRegistrations,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { receiveGithubCallback } from "./callback.ts";

test("GH-02/04 verifies a personal installation, recovers it after callback loss and keeps management private", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-personal-"));
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const wid = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await host.db.insert(workspaces).values({ id: wid, name: "Personal QA" });
  const admin = await signup(host, "Admin", wid, secret),
    member = await signup(host, "Member", wid, secret);
  await host.db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, member.id));
  await host.db.insert(models).values({
    workspaceId: wid,
    creatorId: admin.id,
    modelId: "fixture",
    alias: "Test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const { origin, invoke } = await listenToCommands(
    t,
    host.db,
    makeRegistry(),
    secret,
  );
  const who = "personal-fixture",
    id = 77,
    appId = 88,
    slug = "fixture-personal";
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  let account = { login: who, type: "User", id: 123 },
    remoteApp = appId,
    installed = true;
  let suspended = false;
  const api = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (new URL(url).origin === origin) return api(url, init);
    assert.equal(new URL(url).hostname, "api.github.com");
    const path = new URL(url).pathname;
    if (path === "/app-manifests/code/conversions")
      return Response.json({
        id: appId,
        slug,
        name: "Personal App",
        owner: account,
        pem,
        client_id: "client",
        client_secret: "client-secret",
      });
    const [data, body, sig] = (init.headers.Authorization ?? "")
      .replace(/^Bearer /, "")
      .split(".");
    assert.ok(
      verify(
        "RSA-SHA256",
        Buffer.from(data + "." + body),
        createPublicKey(privateKey),
        Buffer.from(sig, "base64url"),
      ),
    );
    const inst = {
      id,
      app_id: remoteApp,
      account,
      repository_selection: "all",
      suspended_at: suspended ? "2026-11-30T00:00:00Z" : null,
    };
    if (path === "/app")
      return Response.json({
        id: appId,
        name: "Personal App",
        slug,
        owner: { login: who, type: "User" },
      });
    if (path === "/users/" + who + "/installation")
      return installed
        ? Response.json(inst)
        : new Response(null, { status: 404 });
    if (path === "/app/installations/" + id) return Response.json(inst);
    assert.fail(path);
  });
  const c = (name, args = {}) => invoke(admin, "projects.github." + name, args);
  const cb = origin + "/github/callback";
  const manual = {
    organization: who,
    appId: String(appId),
    installationId: String(id),
    clientId: "client",
    clientSecret: "client-secret",
    privateKey: pem,
    callback: cb,
  };
  assert.deepEqual(await c("configure", manual), { ok: true });
  await host.db.delete(githubApps).where(eq(githubApps.workspaceId, wid));
  const { url, manifest } = await c("beginApp", {
    organization: "",
    workspaceName: "Personal QA",
  });
  assert.equal(new URL(url).pathname, "/settings/apps/new");
  const state = new URL(url).searchParams.get("state");
  assert.equal(JSON.parse(manifest).redirect_url, cb);
  await c("finishApp", { state, code: "code" });
  const pending = await c("status");
  assert.equal(pending.configured, false);
  assert.equal(
    pending.management.app.editUrl,
    "https://github.com/settings/apps/" + slug,
  );
  installed = false;
  const first = await c("beginInstallation", { recoverExisting: true });
  assert.equal(first.installationId, undefined);
  const ret = await receiveGithubCallback(
    host.db,
    new Request(cb + "?state=" + first.state + "&installation_id=" + id),
  );
  assert.equal(ret.status, 200);
  assert.equal(
    (await c("callbackResult", { state: first.state })).installationId,
    String(id),
  );
  const finish = (s) =>
    c("installApp", { state: s, installationId: String(id) });
  await finish(first.state);
  const status = await c("status");
  assert.equal(status.configured, true);
  assert.equal(
    status.management.installations[0].configureUrl,
    "https://github.com/settings/installations/" + id,
  );
  assert.equal(status.management.app.editUrl, pending.management.app.editUrl);
  const view = await invoke(member, "projects.github.status", {});
  assert.equal(view.management.installations[0].account.login, who);
  assert.equal(view.management.installations[0].configureUrl, undefined);
  assert.equal(view.management.app.editUrl, undefined);
  assert.equal(view.login, null);
  // Retained manifest registration with no local install row, as after the old decoder failed.
  await host.db.delete(githubApps).where(eq(githubApps.workspaceId, wid));
  installed = true;
  await assert.rejects(
    invoke(member, "projects.github.beginInstallation", {
      recoverExisting: true,
    }),
    { status: 403 },
  );
  assert.equal((await c("beginInstallation")).installationId, undefined);
  suspended = true;
  await assert.rejects(c("beginInstallation", { recoverExisting: true }), {
    code: "invalid_installation",
  });
  suspended = false;
  const recovery = await c("beginInstallation", { recoverExisting: true });
  assert.equal(recovery.installationId, String(id));
  await assert.rejects(
    invoke(member, "projects.github.installApp", {
      state: recovery.state,
      installationId: String(id),
    }),
    { status: 403 },
  );
  account = { ...account, login: "another-account" };
  await assert.rejects(finish(recovery.state), {
    code: "invalid_installation",
  });
  account = { ...account, login: who };
  remoteApp = 89;
  await assert.rejects(finish(recovery.state), {
    code: "invalid_installation",
  });
  assert.equal((await host.db.select().from(githubApps)).length, 0);
  remoteApp = appId;
  await finish(recovery.state);
  assert.equal((await host.db.select().from(githubRegistrations)).length, 1);
  assert.equal((await c("status")).management.installations[0].id, String(id));
});
