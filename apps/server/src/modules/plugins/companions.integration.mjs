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

test("only an active installed local File can obtain its declared companion policy", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-companions-"));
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
  const extensions = ["cr2", "xmp", "txt"];
  const fileTypes = extensions.map((extension) => ({
    kind: "file",
    name: extension,
    extension,
    ...(extension === "xmp" && { sidecarFor: ["cr2"] }),
  }));
  const screens = ["file", "preview"].map((type) => ({
    type,
    resource: "app.html",
    extensions,
  }));
  const pkg = {
    name: "image-editor",
    version: "1.0.0",
    extensions: { "work-system": { fileTypes, screens } },
  };
  const source = { projectId, path: "plugins/image-editor" };
  register(registry, {
    read: async () => ({
      ...source,
      treeSha: "a".repeat(40),
      commitSha: "b".repeat(40),
      files: [
        { path: "plugin.json", bytes: Buffer.from(JSON.stringify(pkg)) },
        { path: "app.html", bytes: Buffer.from("<p>Fixture</p>") },
      ],
    }),
  });
  const app = await call("plugin.add", source);
  const input = {
    projectId,
    pluginId: app.id,
    entrypoint: "file",
    fileSource: "local",
    filePath: "shots/Dawn.CR2",
  };
  const open = (changes = {}) => call("plugin.open", { ...input, ...changes });
  const {
    viewId,
    hostContext: {
      file: { resourceUri: uri },
    },
  } = await open();
  const verify = (changes = {}, who, sid) =>
    call(
      "plugin.verifyView",
      { viewId, uri, operation: "read", purpose: "companions", ...changes },
      who,
      sid,
    );
  const denied = { code: "forbidden" };
  const xmp = "ws-file://IMG/shots/Dawn.xmp";
  assert.equal(
    (await verify({ uri: xmp, purpose: undefined })).writable,
    false,
  );
  await assert.rejects(
    verify({ operation: "write", uri: xmp, purpose: undefined }),
    denied,
  );
  assert.deepEqual((await verify()).companions, {
    sidecarFor: ["cr2"],
    repository: "test/photos",
  });
  assert.equal((await verify({ operation: "write" })).writeRoot.uri, uri);
  const fromSidecar = await open({ filePath: "shots/Dawn.xmp" });
  assert.deepEqual(
    (await verify({ uri: xmp, viewId: fromSidecar.viewId })).companions
      .sidecarFor,
    ["cr2"],
  );
  for (const changes of [
    { uri: xmp },
    { uri: "ws-file://IMG/shots/%44awn.CR2" },
    { operation: "delete" },
    { operation: "media" },
    { viewId: (await open({ entrypoint: "preview" })).viewId },
    {
      uri: "ws-file://IMG/shots/Dawn.txt",
      viewId: (await open({ filePath: "shots/Dawn.txt" })).viewId,
    },
  ])
    await assert.rejects(verify(changes), denied);
  await assert.rejects(verify({}, actor, randomUUID()), denied);
  await assert.rejects(verify({}, { ...actor, agentId: randomUUID() }), denied);
  const dev = await call("plugin.bindDevView", {
    ...input,
    pluginId: "editor",
    deviceId: "device",
    releaseId: "dev",
    fileTypes,
  });
  await assert.rejects(verify({ viewId: dev.viewId }), denied);
  await db.update(repositoryGrants).set({ state: "pending" });
  await assert.rejects(verify(), denied);
  await assert.rejects(verify({ operation: "write" }), denied);
  await db.update(repositoryGrants).set({ state: "granted" });
  await db.update(projects).set({ archived: true });
  await assert.rejects(verify(), denied);
  await assert.rejects(verify({ operation: "write" }), denied);
  await db.update(projects).set({ archived: false });
  const plugin = eq(plugins.id, app.id);
  await db.update(plugins).set({ activeReleaseId: randomUUID() }).where(plugin);
  await assert.rejects(verify(), denied);
  await db
    .update(plugins)
    .set({ activeReleaseId: app.activeReleaseId, enabled: false })
    .where(plugin);
  await assert.rejects(verify(), { code: "not_found" });
  await db.update(plugins).set({ enabled: true }).where(plugin);
  await db.update(pluginViews).set({ savingOnly: true });
  await assert.rejects(verify(), { code: "plugin_unavailable" });
  await assert.rejects(verify({ operation: "write" }));
  await call("plugin.closeView", { viewId });
  await assert.rejects(verify(), denied);
});

test("a retained or indirect grant never supplies a companion policy", async () => {
  const { companionPolicy } = await import("./companions.ts");
  const file = {
    projectId: "project",
    name: "image.cr2",
    path: "image.cr2",
    resourceUri: "ws-file://IMG/image.cr2",
  };
  const request = {
    uri: file.resourceUri,
    operation: "read",
    purpose: "companions",
  };
  const project = {
    id: "project",
    repository: "fixture/photos",
    role: "member",
    access: "granted",
    archived: false,
  };
  const scope = {
    activeReleaseId: "release",
    input: {
      instanceId: "instance",
      originSession: "session",
      releaseId: "release",
      entrypoint: "file",
      fileSource: "local",
      filePath: file.path,
      projectId: "project",
    },
    t: { file },
    fileTypes: [
      { kind: "file", extension: "cr2" },
      { kind: "file", extension: "xmp", sidecarFor: ["cr2"] },
    ],
  };
  const policy = (changes = {}, params = {}, access = {}) =>
    companionPolicy(
      { actor: {} },
      { ...scope, ...changes },
      { ...request, ...params },
      { ...project, ...access },
    );
  assert.deepEqual(policy().sidecarFor, ["cr2"]);
  const denied = { code: "forbidden" };
  for (const input of [
    { instanceId: undefined },
    { originSession: undefined },
    { releaseId: "older" },
    { fileSource: "remote" },
    { entrypoint: "global" },
    { entrypoint: "preview" },
    { ref: "a".repeat(40) },
    { refOrigin: { kind: "local-head" } },
    { referenceId: "r" },
    { remoteFileEmbed: {} },
    { remoteFolderEmbed: {} },
    { ancestors: ["parent"] },
    { threadId: "thread" },
    { attachmentId: "attachment" },
    { deviceSession: "dev" },
    { projectId: "other" },
    { filePath: "other/image.cr2" },
  ])
    assert.throws(
      () => policy({ input: { ...scope.input, ...input } }),
      denied,
    );
  for (const change of [
    { t: {} },
    { t: { file: { ...file, folder: true } } },
    { fileTypes: [] },
    { fileTypes: [scope.fileTypes[1]] },
  ])
    assert.throws(() => policy(change), denied);
  for (const params of [
    { documentDevice: {} },
    { asset: {} },
    { save: {} },
    { operation: "media" },
    { operation: "delete" },
  ])
    assert.throws(() => policy({}, params), denied);
  for (const access of [
    { role: null },
    { archived: true },
    { access: "pending" },
    { id: "other" },
  ])
    assert.throws(() => policy({}, {}, access), denied);
});
