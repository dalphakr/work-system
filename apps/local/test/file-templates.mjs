import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

test("regular templates publish only the checked file on the selected branch and release", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws document "))),
    root = join(dir, "project");
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const rt = new Runtime();
  t.after(async () => {
    await rt.shutdown();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const projectId = randomUUID(),
    pluginId = randomUUID(),
    releaseId = randomUUID(),
    repository = "fixture/drawings",
    expectedWorkspaceId = randomUUID(),
    expectedMemberId = randomUUID();
  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    `https://github.com/${repository}.git`,
  );
  await rt.parent({
    type: "bind",
    accountId: expectedMemberId,
    workspaceId: expectedWorkspaceId,
    serverOrigin: "http://127.0.0.1",
    sessionCookie: "actor=fixture",
  });
  await rt.projects.command("local.connectFolder", {
    projectId,
    repository,
    method: "existing",
    defaultBranch: "main",
    ...(await rt.projects.grant(root)),
  });
  const bytes = Buffer.from(
    "  0\nSECTION\n  2\nENTITIES\n  0\nENDSEC\n  0\nEOF\n",
  );
  const file = { path: "templates/Blank.dxf", data: bytes.toString("base64") };
  const args = {
    kind: "file",
    extension: "dxf",
    source: "installed",
    pluginId,
    releaseId,
    expectedBranch: "main",
    projectId,
    expectedMemberId,
    expectedWorkspaceId,
    folder: "drawings",
    name: "First",
  };
  await mkdir(join(root, args.folder));
  const create = (overrides = {}) =>
    rt.command("local.customFile.create", { ...args, ...overrides });
  let onRead,
    granted = true;
  rt.sync.post = async (name, input) => {
    if (name === "me.get")
      return {
        member: {
          id: expectedMemberId,
          name: "Test",
          email: "test@example.test",
        },
        workspace: { id: expectedWorkspaceId },
      };
    if (name === "projects.get")
      return {
        id: projectId,
        repository,
        role: granted ? "member" : null,
        archived: false,
        access: "granted",
      };
    assert.equal(name, "plugin.getTemplate");
    assert.equal(input.kind, "file");
    assert.equal(input.projectId, projectId);
    assert.equal(input.extension, "dxf");
    return {
      pluginId,
      releaseId,
      files: [file],
      repository,
      ...(await onRead?.()),
    };
  };
  const [a, b] = await Promise.allSettled([create(), create()]);
  assert.equal(a.status, "fulfilled", a.reason?.message);
  assert.equal(b.reason.code, "already_exists");
  assert.equal(a.value.path, "drawings/First.dxf");
  assert.deepEqual(await readFile(join(root, a.value.path)), bytes);
  const nested = await create({
    name: "Case",
    folder: "pending/inbox",
    extension: "DXF",
    createParents: true,
    expectedHead: null,
    useDefault: true,
  });
  assert.equal(nested.path, "pending/inbox/Case.DXF");
  assert.deepEqual(await readFile(join(root, nested.path)), bytes);
  await assert.rejects(
    create({ name: "Moved", expectedHead: "1".repeat(40) }),
    { code: "conflict" },
  );
  const outside = join(dir, "outside");
  await writeFile(outside, "original");
  await symlink(outside, join(root, "drawings/Existing.dxf"));
  await assert.rejects(create({ name: "Existing" }), {
    code: "already_exists",
  });
  await symlink(dir, join(root, "alias"));
  await assert.rejects(create({ folder: "alias" }));
  await assert.rejects(create({ name: "../outside" }));
  await assert.rejects(create({ expectedMemberId: randomUUID() }), {
    code: "wrong_account",
  });
  await assert.rejects(create({ expectedWorkspaceId: randomUUID() }), {
    code: "wrong_account",
  });
  await assert.rejects(create({ expectedBranch: "other" }), {
    code: "conflict",
  });
  for (const files of [
    [],
    [file, file],
    [{ ...file, path: "script.js" }],
    [{ ...file, data: "" }],
    [{ ...file, data: "YWJj" }],
  ]) {
    onRead = async () => ({ files });
    await assert.rejects(create({ name: "Invalid" }));
  }
  onRead = async () => {
    granted = false;
  };
  await assert.rejects(
    create({ folder: "scratch/denied", createParents: true }),
    { code: "forbidden" },
  );
  assert.equal((await readdir(root)).includes("scratch"), false);
  granted = true;
  let calls = 0;
  onRead = async () => {
    if (++calls !== 2) return;
    const stage = (await readdir(join(root, "drawings"))).find((p) =>
      p.startsWith(".ws-template-"),
    );
    const staged = join(root, "drawings", stage, "document");
    await rm(staged);
    await symlink(outside, staged);
  };
  await assert.rejects(create({ name: "Substitution" }), { code: "conflict" });
  calls = 0;
  onRead = async () => (++calls === 2 ? { releaseId: randomUUID() } : {});
  await assert.rejects(create({ name: "Stale" }), { code: "conflict" });
  calls = 0;
  onRead = async () => {
    if (++calls === 2)
      await writeFile(join(root, "drawings/Race.dxf"), "winner");
  };
  await assert.rejects(create({ name: "Race" }), { code: "already_exists" });
  assert.equal(
    await readFile(join(root, "drawings/Race.dxf"), "utf8"),
    "winner",
  );
  calls = 0;
  onRead = async () => {
    if (++calls === 2) await git(root, "switch", "--orphan", "elsewhere");
  };
  await assert.rejects(create({ name: "Wrong" }), { code: "conflict" });
  assert.equal(await readFile(outside, "utf8"), "original");
  assert.deepEqual((await readdir(join(root, "drawings"))).sort(), [
    "Existing.dxf",
    "First.dxf",
    "Race.dxf",
  ]);
  await git(root, "switch", "--orphan", "main");
  const folder = join(root, "editor");
  await mkdir(folder);
  const ft = {
    kind: "file",
    extension: "dxf",
    name: "Drawing",
    template: "Blank.dxf",
    preferred: true,
  };
  const settings = {
    fileTypes: [ft],
    screens: [{ type: "file", resource: "view.html", extensions: ["dxf"] }],
  };
  await writeFile(
    join(folder, "plugin.json"),
    JSON.stringify({
      name: "authoring",
      version: "1",
      extensions: { "work-system": settings },
    }),
  );
  await writeFile(join(folder, "Blank.dxf"), bytes);
  await writeFile(join(folder, "view.html"), "<main>Editor</main>");
  const dev = await rt.command("local.plugin.loadDev", {
    projectId,
    path: "editor",
  });
  const devArgs = {
    ...args,
    source: "dev",
    pluginId: dev.id,
    releaseId: dev.activeReleaseId,
    name: "Local",
  };
  const devFile = await create(devArgs);
  assert.deepEqual(await readFile(join(root, devFile.path)), bytes);
  await rt.command("local.plugin.unloadDev", { pluginId: dev.id });
  await assert.rejects(create({ ...devArgs, name: "Unloaded" }));
});
