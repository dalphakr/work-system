import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

test("Dev CRM is scoped to its member and device, creates from its own template, reloads and revokes the original view", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws dev CRM ")));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const projectId = randomUUID(),
    workspaceId = randomUUID(),
    repository = "example/dev-crm",
    root = join(dir, "checkout");
  await git(dir, "init", "-b", "qa", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "https://github.com/" + repository + ".git",
  );
  const crm = join(root, "my crm");
  await cp(
    new URL("../skills/work-system-plugin/examples/crm/", import.meta.url),
    crm,
    { recursive: true },
  );
  const template = join(crm, "templates/company", "qa.bin");
  await writeFile(template, Buffer.from([0, 255]));
  const checks = new EventEmitter(),
    tokens = new Map(),
    runtimes = new Set();
  let granted = true,
    holdBind,
    startedBind,
    serverRequests = 0,
    accessReads = 0;
  async function device(device, member) {
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, device);
    const rt = new Runtime();
    await rt.parent({
      type: "bind",
      accountId: member,
      workspaceId,
      serverOrigin: "http://127.0.0.1",
      sessionCookie: "qa=" + member,
    });
    runtimes.add(rt);
    rt.sync.post = async (name, input) => {
      const who = { id: member, name: member, email: member + "@example.test" };
      switch (name) {
        case "me.get":
          accessReads++;
          return { workspace: { id: workspaceId }, member: who };
        case "projects.get":
          accessReads++;
          checks.emit("project");
          return {
            id: projectId,
            role: granted ? "member" : null,
            access: "granted",
            repository,
            archived: false,
          };
        case "plugin.bindDevView": {
          startedBind?.();
          if (holdBind) await holdBind;
          serverRequests++;
          const viewId = randomUUID();
          tokens.set(viewId, member);
          const file = input.filePath && {
            name: input.filePath.split("/").at(-1),
            path: input.filePath,
            projectId,
            resourceUri: "ws-file://QA/" + input.filePath,
            writable: input.entrypoint === "file",
          };
          return {
            viewId,
            hostContext: {
              workspace: { id: workspaceId, name: "Workspace" },
              member: who,
              path: input.path,
              ...(file && { file }),
            },
          };
        }
        case "plugin.viewStatus": {
          if (tokens.get(input.viewId) !== member) throw Error("Closed view");
          return {
            state: "active",
            writable: true,
            canComment: true,
            attachment: false,
          };
        }
        case "plugin.closeView":
          assert.equal(tokens.get(input.viewId), member);
          tokens.delete(input.viewId);
          return { ok: true };
        default:
          throw Error("Unexpected command " + name);
      }
    };
    return rt;
  }
  t.after(async () => {
    for (const rt of runtimes) await rt.shutdown();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  let a = await device("device A", "alice");
  await a.projects.command("local.connectFolder", {
    projectId,
    repository,
    method: "existing",
    defaultBranch: "qa",
    ...(await a.projects.grant(root)),
  });
  const cmd = (rt, n, input = {}) => rt.command("local.plugin." + n, input);
  const { id, activeReleaseId } = await cmd(a, "loadDev", {
    projectId,
    path: "my crm",
  });
  assert.equal((await cmd(a, "loadDev", { projectId, path: "my crm" })).id, id);
  // The web polls this list every 0.5 s. Unchanged registrations answer from
  // the last online check without server reads.
  const readsBeforePolls = accessReads;
  for (let i = 0; i < 5; i++)
    assert.equal((await cmd(a, "listDev")).plugins[0].id, id);
  assert.equal(accessReads, readsBeforePolls);
  await cmd(a, "listDev", { recheck: true });
  assert.equal(accessReads, readsBeforePolls + 2);
  const other = await device("device A", "bob"),
    second = await device("device B", "alice");
  const icon = {
    pluginId: id,
    releaseId: activeReleaseId,
    kind: "folder",
    extension: "company",
  };
  const image = await cmd(a, "fileTypeIcon", icon);
  assert.equal(image.mimeType, "image/svg+xml");
  assert.deepEqual(
    Buffer.from(image.data, "base64"),
    await readFile(join(crm, "assets/company.svg")),
  );
  await assert.rejects(
    cmd(a, "fileTypeIcon", { ...icon, releaseId: randomUUID() }),
    { code: "release_changed" },
  );
  await assert.rejects(
    cmd(a, "fileTypeIcon", { ...icon, extension: "missing" }),
    { code: "not_found" },
  );
  for (const rt of [other, second]) {
    await assert.rejects(cmd(rt, "fileTypeIcon", icon), { code: "not_found" });
    assert.deepEqual((await cmd(rt, "listDev")).plugins, []);
    await assert.rejects(
      cmd(rt, "open", { pluginId: id, entrypoint: "global" }),
    );
    await assert.rejects(cmd(rt, "unloadDev", { pluginId: id }));
  }
  const open = (entrypoint, filePath) =>
    cmd(a, "open", {
      pluginId: id,
      entrypoint,
      ...(filePath && { projectId, filePath, fileSource: "local" }),
    });
  const home = await open("global");
  assert.equal(home.hostViewId, home.viewId);
  assert.equal(home.toolName, "open_workspace");
  assert.match(home.resource.text, /crmBridge/);
  for (const rt of [other, second])
    await assert.rejects(
      cmd(rt, "callTool", { viewId: home.viewId, name: "open_workspace" }),
    );
  const args = {
    projectId,
    source: "dev",
    pluginId: id,
    releaseId: activeReleaseId,
    extension: "company",
    expectedBranch: "qa",
    name: "First",
    folder: "",
  };
  await assert.rejects(
    a.command("local.customFile.create", { ...args, pluginId: randomUUID() }),
  );
  const { path } = await a.command("local.customFile.create", args);
  assert.deepEqual(
    await readFile(join(root, path, "qa.bin")),
    Buffer.from([0, 255]),
  );
  await assert.rejects(a.command("local.customFile.create", args), {
    code: "already_exists",
  });
  const view = await open("file", path);
  assert.equal(view.result.isError, undefined);
  const preview = await open("preview", path);
  await assert.rejects(
    cmd(a, "callTool", { viewId: preview.viewId, name: "set_stage" }),
    { code: "forbidden" },
  );
  assert.equal(
    (await cmd(a, "callTool", { viewId: home.viewId, name: "open_workspace" }))
      .isError,
    undefined,
  );
  await cmd(a, "closeView", { viewId: view.hostViewId });
  await assert.rejects(
    cmd(a, "readResource", { viewId: view.viewId, uri: "ui://crm/company" }),
  );
  // Editors can replace a file with identical bytes. Keep its live view callable.
  await writeFile(template, await readFile(template));
  await delay(175);
  assert.equal(
    (await cmd(a, "listDev")).plugins[0].activeReleaseId,
    activeReleaseId,
  );
  await cmd(a, "callTool", { viewId: home.viewId, name: "open_workspace" });
  await cp(join(root, path), join(root, "company"), { recursive: true });
  await assert.rejects(open("file", "company"), { code: "not_found" });
  // Poll once during the watcher's initial access check. The poll must join
  // that reload, including the final access check before publication.
  const readsBeforeReload = accessReads;
  const start = performance.now();
  await Promise.all([
    once(checks, "project", { signal: AbortSignal.timeout(500) }),
    writeFile(template, "updated"),
  ]);
  const [updated] = (await cmd(a, "listDev")).plugins;
  const elapsed = performance.now() - start;
  // The web polls listDev every 0.5 s and reopens the Global in the rest of the
  // 2 s budget, so the local rebuild keeps to 0.5 s.
  assert.equal(updated.status, "enabled");
  assert.notEqual(updated.activeReleaseId, activeReleaseId);
  assert.ok(elapsed < 500, `reload within 0.5 seconds (took ${elapsed} ms)`);
  assert.equal(accessReads - readsBeforeReload, 4);
  await assert.rejects(
    cmd(a, "callTool", { viewId: home.viewId, name: "open_workspace" }),
  );
  await assert.rejects(
    a.command("local.customFile.create", { ...args, name: "Stale" }),
    { code: "release_changed" },
  );
  await a.shutdown();
  runtimes.delete(a);
  a = await device("device A", "alice");
  assert.equal(
    (await cmd(a, "listDev")).plugins[0].activeReleaseId,
    updated.activeReleaseId,
  );
  const restored = await open("global");
  granted = false;
  // A cached list keeps the row until the web reports an access event; then
  // the recheck hides it and later polls stay hidden.
  assert.equal((await cmd(a, "listDev")).plugins[0].id, id);
  assert.deepEqual((await cmd(a, "listDev", { recheck: true })).plugins, []);
  assert.deepEqual((await cmd(a, "listDev")).plugins, []);
  await assert.rejects(
    cmd(a, "readResource", {
      viewId: restored.viewId,
      uri: "ui://crm/workspace",
    }),
  );
  granted = true;
  const live = await open("global");
  let release;
  holdBind = new Promise((r) => {
    release = r;
  });
  const entered = serverRequests;
  const started = new Promise((r) => {
    startedBind = r;
  });
  const late = open("global");
  const observed = assert.rejects(late);
  await started;
  await cmd(a, "unloadDev", { pluginId: id });
  release();
  await observed;
  assert.equal(serverRequests, entered + 1);
  assert.equal(tokens.size, 0);
  assert.deepEqual((await cmd(a, "listDev")).plugins, []);
  await assert.rejects(
    cmd(a, "callTool", { viewId: live.viewId, name: "open_workspace" }),
  );
  await assert.rejects(
    a.command("local.customFile.create", { ...args, name: "Gone" }),
  );
  await mkdir(join(root, "bad"));
  await symlink(template, join(root, "bad", "escape"));
  await assert.rejects(cmd(a, "loadDev", { projectId, path: "bad" }));
  await assert.rejects(cmd(a, "loadDev", { projectId, path: "../my crm" }));
});
