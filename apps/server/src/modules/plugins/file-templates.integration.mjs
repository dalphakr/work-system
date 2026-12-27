import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { register } from "./index.ts";
import {
  addRelease,
  listActiveFileTypes,
  stageProjectRelease,
} from "./releases.ts";

test("file templates follow activation and explicit defaults and require current project write access", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-templates-"));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const [ws] = await db
    .insert(workspaces)
    .values({ name: "Templates" })
    .returning();
  const memberId = randomUUID(),
    projectId = randomUUID(),
    workspaceId = ws.id;
  const actor = { role: "owner", memberId, workspaceId };
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "owner@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, role: actor.role, workspaceId });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    visibility: "public",
    name: "Drawings",
    identifier: "CAD",
    repositoryId: "cad",
    repository: "fixture/documents",
    defaultBranch: "main",
  });
  const registry = new Registry();
  register(registry);
  const tx = (fn, who = actor) => db.transaction((db) => fn(context(db, who)));
  const call = (name, input, who) =>
    tx((ctx) => registry.commands.get(name).run(input, ctx), who);
  const type = { kind: "file", extension: "dxf" };
  const template = "templates/Blank.dxf";
  const bytes = Buffer.from(
    "  0\nSECTION\n  2\nENTITIES\n  0\nENDSEC\n  0\nEOF\n",
  );
  function source(name, preferred, version = "1") {
    const settings = {
      fileTypes: [
        { ...type, name: "Drawing", template, preferred },
        { kind: "file", extension: "jpg", name: "Image" },
      ],
      screens: [
        { type: "file", extensions: ["dxf", "jpg"], resource: "view.html" },
      ],
    };
    const manifest = { name, version, extensions: { "work-system": settings } };
    return {
      projectId,
      path: `plugins/${name}`,
      treeSha: version.repeat(40),
      commitSha: version.repeat(40),
      files: [
        { path: "plugin.json", bytes: Buffer.from(JSON.stringify(manifest)) },
        { path: "view.html", bytes: Buffer.from("<main>Document</main>") },
        { path: template, bytes },
        { path: `${template}.bak`, bytes: Buffer.from("unrelated") },
      ],
    };
  }
  const install = (...args) =>
    tx((ctx) => addRelease(ctx, source(...args), {}));
  const first = await install("viewer", false);
  const second = await install("writer", true);
  const third = await install("another", true);
  const selected = async (extension = "dxf") =>
    (await tx(listActiveFileTypes))
      .filter((t) => t.extension === extension && t.isDefault)
      .map((t) => t.pluginId);
  assert.deepEqual(await selected("jpg"), [first.id]);
  assert.deepEqual(await selected(), [second.id]);
  const get = (extra = {}, who) =>
    call("plugin.getTemplate", { ...type, projectId, ...extra }, who);
  await assert.rejects(get(), { code: "forbidden" });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: memberId, role: "owner" });
  await assert.rejects(get(), { code: "repository_access_pending" });
  await db
    .insert(repositoryGrants)
    .values({ projectId, memberId, login: "owner", state: "granted" });
  await assert.rejects(get({}, { ...actor, agentId: randomUUID() }), {
    code: "forbidden",
  });
  const result = await get();
  assert.equal(result.pluginId, second.id);
  assert.deepEqual(result.files, [
    { path: template, data: bytes.toString("base64") },
  ]);
  await assert.rejects(get({ releaseId: first.activeReleaseId }), {
    code: "revision_changed",
  });
  const update = await tx((ctx) =>
    stageProjectRelease(ctx, second.id, source("writer", false, "2")),
  );
  assert.deepEqual(await selected(), [second.id]);
  const activate = (releaseId) =>
    call("plugin.setActiveRelease", { pluginId: second.id, releaseId });
  await activate(update.releaseId);
  assert.deepEqual(await selected(), [third.id]);
  await assert.rejects(
    get({ pluginId: second.id, releaseId: second.activeReleaseId }),
    { code: "revision_changed" },
  );
  await call("plugin.setDefaultForExtension", { ...type, pluginId: first.id });
  await activate(second.activeReleaseId);
  assert.deepEqual(await selected(), [first.id]);
  const enable = (enabled) =>
    call("plugin.setEnabled", { pluginId: first.id, enabled });
  await enable(false);
  assert.deepEqual(await selected(), [second.id]);
  await enable(true);
  assert.deepEqual(await selected(), [first.id]);
  await call("plugin.remove", { pluginId: first.id });
  assert.deepEqual(await selected(), [second.id]);
  await call("plugin.remove", { pluginId: second.id });
  assert.deepEqual(await selected(), [third.id]);
});
