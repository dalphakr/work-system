import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { plugins, pluginViews } from "@work-system/db/schema/plugins";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { requests } from "../account/request.ts";
import { register } from "./index.ts";

test("installed local folder assets use exact active project grants", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-folder-assets-"));
  const previous = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Fixture" })
    .returning();
  const workspaceId = workspace.id,
    memberId = randomUUID(),
    sessionId = randomUUID(),
    projectId = randomUUID();
  const actor = { role: "owner", workspaceId, memberId };
  await db
    .insert(user)
    .values({ id: memberId, name: "Member", email: "member@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, role: actor.role, workspaceId });
  await db.insert(session).values({
    id: sessionId,
    userId: memberId,
    token: randomUUID(),
    expiresAt: new Date(Date.now() + 600000),
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Images",
    identifier: "IMG",
    repositoryId: "test",
    repository: "test/photos",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: memberId, role: "owner" });
  await db
    .insert(repositoryGrants)
    .values({ projectId, memberId, login: "fixture", state: "granted" });
  const registry = new Registry();
  const call = (name, input, who = actor, sid = sessionId) =>
    requests.run({ sessionId: sid }, () =>
      db.transaction((tx) =>
        registry.commands.get(name).run(input, context(tx, who)),
      ),
    );
  const otherId = randomUUID();
  await db.insert(projects).values({
    id: otherId,
    workspaceId,
    name: "Other",
    identifier: "EXT",
    repositoryId: "other",
    repository: "test/other",
    defaultBranch: "main",
    visibility: "public",
  });
  const extensions = ["canvas", "png"];
  const fileTypes = [
    {
      extension: "canvas",
      kind: "folder",
      name: "Document",
      required: ["project.json"],
      template: "seed",
    },
    { extension: "png", kind: "file", name: "Image" },
  ];
  const screens = ["file", "preview"].map((type) => ({
    type,
    resource: "view.html",
    extensions,
  }));
  const pkg = {
    name: "asset-editor",
    version: "1",
    extensions: { "work-system": { fileTypes, screens } },
  };
  const source = { projectId, path: "plugins/editor" };
  register(registry, {
    read: async () => ({
      ...source,
      treeSha: "a".repeat(40),
      commitSha: "b".repeat(40),
      files: [
        { path: "plugin.json", bytes: Buffer.from(JSON.stringify(pkg)) },
        { path: "view.html", bytes: Buffer.from("<main></main>") },
        { path: "seed/project.json", bytes: Buffer.from("{}") },
      ],
    }),
  });
  const app = await call("plugin.add", source);
  const binding = {
    projectId,
    entrypoint: "file",
    fileSource: "local",
    filePath: "Design.canvas",
    pluginId: app.id,
  };
  const open = (changes = {}) =>
    call("plugin.open", { ...binding, ...changes });
  const view = await open(),
    viewId = view.viewId,
    folderUri = view.hostContext.file.resourceUri;
  const query = {
    viewId,
    folderUri,
    extension: "png",
    kind: "file",
    projectIds: [projectId, otherId],
  };
  const list = (changes = {}) =>
    call("plugin.localFileScope", { ...query, ...changes });
  const verify = (uri, operation = "read", id = viewId) =>
    call("plugin.verifyView", { viewId: id, uri, operation });
  const select = (uri, id = viewId) =>
    call("plugin.selectFile", { viewId: id, uri, fileSource: "local" });
  const asset = "ws-file://IMG/clip.mov",
    paint = "ws-file://IMG/image.png";
  const denied = { code: "forbidden" };
  assert.equal(view.hostContext.file.kind, "folder");
  const checkPicker = (uri, operation = "read") =>
    call("plugin.verifyView", {
      viewId,
      uri,
      operation,
      purpose: "folderAssets",
    });
  assert.equal((await checkPicker(folderUri)).folderAsset.uri, folderUri);
  await assert.rejects(checkPicker(folderUri, "write"), denied);
  await assert.rejects(checkPicker(paint));
  const rows = await list();
  assert.deepEqual(
    rows.projects.map((row) => row.id),
    [projectId],
  );
  assert.deepEqual(rows.types, [
    { extension: "png", kind: "file", required: [] },
  ]);
  assert.equal(rows.documentUri, folderUri);
  assert.deepEqual((await list({ extension: "mov" })).types, []);
  await assert.rejects(
    list({ folderUri: "ws-file://IMG/Other.canvas" }),
    denied,
  );
  await assert.rejects(list({ folderUri: undefined }), denied);
  await assert.rejects(list({ kind: "folder", extension: "canvas" }), denied);
  await assert.rejects(
    call("plugin.localFileScope", {
      viewId,
      folderUri,
      projectIds: [projectId],
      extensions: "declared",
      kind: "file",
    }),
  );
  await assert.rejects(verify(asset), { code: "not_found" });
  await assert.rejects(verify("ws-file://EXT/other.png"));
  await assert.rejects(select("ws-file://EXT/other.png"));
  await assert.rejects(select("ws-file://IMG/.hidden.mp4"));
  await assert.rejects(select(`${folderUri}/project.json`));
  await assert.rejects(verify(paint), { code: "not_found" });
  await select(paint);
  await select(asset);
  for (const item of [asset, paint]) {
    const grant = await verify(item);
    assert.equal(grant.writable, false);
    assert.equal(grant.writeRoot, undefined);
    assert.equal(grant.folderAsset.uri, folderUri);
    await assert.rejects(verify(item, "write"), denied);
    await assert.rejects(verify(item, "delete"), denied);
  }
  await assert.rejects(verify(`${asset}/part.mp4`));
  const document = await verify(`${folderUri}/project.json`, "write");
  assert.deepEqual(document.writeRoot, { kind: "folder", uri: folderUri });
  assert.equal(document.folderAsset, undefined);
  const preview = await open({ entrypoint: "preview" });
  await assert.rejects(list({ viewId: preview.viewId }), denied);
  await assert.rejects(verify(asset, "read", preview.viewId));
  await assert.rejects(select(asset, preview.viewId), denied);
  const fresh = await open();
  await assert.rejects(verify(asset, "read", fresh.viewId));
  await select(asset, fresh.viewId);
  assert.equal((await verify(asset, "read", fresh.viewId)).writable, false);
  await assert.rejects(
    call("plugin.localFileScope", query, actor, randomUUID()),
    denied,
  );
  await assert.rejects(
    call("plugin.localFileScope", query, { ...actor, agentId: "agent" }),
    denied,
  );
  await db.update(repositoryGrants).set({ state: "pending" });
  for (const op of [() => list(), () => select(asset), () => verify(asset)])
    await assert.rejects(op());
  await db.update(repositoryGrants).set({ state: "granted" });
  await db.update(projects).set({ archived: true });
  await assert.rejects(list());
  await assert.rejects(verify(paint));
  await db.update(projects).set({ archived: false });
  const plugin = eq(plugins.id, app.id);
  await db.update(plugins).set({ activeReleaseId: randomUUID() }).where(plugin);
  for (const op of [() => list(), () => select(asset), () => verify(asset)])
    await assert.rejects(op());
  await db
    .update(plugins)
    .set({ activeReleaseId: app.activeReleaseId })
    .where(plugin);
  await db.update(pluginViews).set({ savingOnly: true });
  await assert.rejects(list());
  await assert.rejects(verify(asset));
  await call("plugin.closeView", { viewId });
  await assert.rejects(list(), denied);
});
