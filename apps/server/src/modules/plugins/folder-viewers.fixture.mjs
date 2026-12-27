import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { events, session } from "@work-system/db/schema/account";
import { pluginReleases, plugins } from "@work-system/db/schema/plugins";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, desc, eq } from "drizzle-orm";
import { requests } from "../account/request.ts";
import { exerciseFolderReference } from "./folder-reference.fixture.mjs";

export async function exerciseFolderViewers({
  db,
  call,
  owner,
  admin,
  member,
  guest,
  publicId,
  privateId,
  installSource,
  folderSource,
  paths,
}) {
  const shared = "sample/Both.COMPANY",
    agreementOnly = "sample/계약.company",
    clientOnly = "sample/Client.company",
    loose = "sample/Loose.company";
  paths.push(
    shared + "/profile.json",
    shared + "/notes.md",
    shared + "/terms.txt",
    clientOnly + "/profile.json",
    clientOnly + "/notes.md",
    agreementOnly + "/terms.txt",
    loose + "/profile.json",
    "sample/Regular.company",
  );
  const changed = async (payload, audience = { type: "workspace" }) => {
    const [event] = await db
      .select()
      .from(events)
      .where(eq(events.workspaceId, member.workspaceId))
      .orderBy(desc(events.sequence))
      .limit(1);
    assert.equal(event.type, "plugin.changed");
    assert.deepEqual(event.payload, payload);
    assert.deepEqual(event.audience, audience);
  };
  const folder = (path) => ({
    projectId: publicId,
    filePath: path,
    kind: "folder",
  });
  const resolve = async (actor, path, extras = {}) =>
    (
      await call(actor, "plugin.resolveProjectFile", {
        ...folder(path),
        ...extras,
      })
    ).viewer;
  const open = (actor, pluginId, filePath, entrypoint) =>
    call(actor, "plugin.open", {
      pluginId,
      projectId: publicId,
      filePath,
      entrypoint,
    });
  const client = await installSource("z-client", ["profile.json", "notes.md"]);
  await changed({ pluginId: client.id, releaseId: client.activeReleaseId });
  const old = await open(member, client.id, shared, "file");
  const agreement = await installSource("a-agreement", ["terms.txt"], true);
  await changed({
    pluginId: agreement.id,
    releaseId: agreement.activeReleaseId,
  });
  assert.equal(
    (await call(member, "plugin.viewStatus", { viewId: old.viewId })).state,
    "active",
  );
  const setDefault = (actor, pluginId) =>
    call(actor, "plugin.setDefaultForExtension", {
      pluginId,
      extension: "company",
      kind: "folder",
    });
  const flags = async (actor, pluginId) =>
    Object.fromEntries(
      (await call(actor, "plugin.get", { pluginId })).fileTypes.map((t) => [
        t.kind,
        t.isDefault,
      ]),
    );
  // Registration order differs from alphabetical order. File and folder
  // declarations use the same extension and have independent defaults.
  assert.deepEqual(await flags(guest, client.id), { folder: true });
  assert.deepEqual(await flags(guest, agreement.id), {
    folder: false,
    file: true,
  });
  assert.equal((await resolve(guest, shared)).pluginId, client.id);
  assert.equal((await resolve(guest, agreementOnly)).pluginId, agreement.id);
  assert.equal(await resolve(guest, loose), null);
  assert.equal(await resolve(guest, "sample/Regular.company"), null);
  await assert.rejects(open(guest, client.id, agreementOnly, "preview"), {
    code: "not_found",
  });
  await assert.rejects(
    open(guest, client.id, "sample/Regular.company", "file"),
    { code: "not_found" },
  );
  await assert.rejects(
    resolve(guest, agreementOnly, { projectId: privateId }),
    { code: "not_found" },
  );
  await assert.rejects(setDefault(member, agreement.id), { code: "forbidden" });
  await setDefault(admin, agreement.id);
  assert.deepEqual(await flags(guest, client.id), { folder: false });
  assert.deepEqual(await flags(guest, agreement.id), {
    folder: true,
    file: true,
  });
  // At this point the fixture has two projects. Hide both from the workspace member.
  await db
    .update(projects)
    .set({ visibility: "private" })
    .where(eq(projects.id, publicId));
  try {
    for (const projectId of [publicId, privateId])
      await assert.rejects(resolve(guest, shared, { projectId }), {
        code: "not_found",
      });
    assert.deepEqual(await flags(guest, agreement.id), {
      folder: true,
      file: true,
    });
    await assert.rejects(setDefault(guest, client.id), { code: "forbidden" });
  } finally {
    await db
      .update(projects)
      .set({ visibility: "public" })
      .where(eq(projects.id, publicId));
  }
  await changed({
    pluginId: agreement.id,
    defaultForExtension: { extension: "company", kind: "folder" },
  });
  for (const actor of [member, guest]) {
    const viewer = await resolve(actor, shared);
    assert.equal(viewer.pluginId, agreement.id);
    assert.ok(viewer.preview);
    for (const entry of ["file", "preview"]) {
      const opened = await open(actor, viewer.pluginId, shared, entry);
      assert.equal(opened.releaseId, agreement.activeReleaseId);
      assert.match(opened.resource.text, /a-agreement/);
      if (entry === "preview")
        assert.equal(opened.hostContext.file.writable, false);
    }
    assert.equal((await resolve(actor, clientOnly)).pluginId, client.id);
  }
  assert.equal(
    (await call(member, "plugin.viewStatus", { viewId: old.viewId })).state,
    "active",
  );
  const result = await call(member, "plugin.callTool", {
    viewId: old.viewId,
    name: "check",
  });
  assert.equal(result.structuredContent.version, "1");
  assert.match(old.resource.text, /z-client/);
  const retiring = await open(member, agreement.id, agreementOnly, "file");
  await call(owner, "plugin.setEnabled", {
    pluginId: agreement.id,
    enabled: false,
  });
  await changed({ pluginId: agreement.id });
  await assert.rejects(
    call(member, "plugin.viewStatus", { viewId: retiring.viewId }),
    { code: "forbidden" },
  );
  assert.deepEqual(await flags(owner, agreement.id), {
    folder: false,
    file: false,
  });
  assert.deepEqual(await flags(guest, client.id), { folder: true });
  await assert.rejects(setDefault(admin, agreement.id), {
    code: "invalid_input",
  });
  await call(owner, "plugin.setEnabled", {
    pluginId: agreement.id,
    enabled: true,
  });
  assert.deepEqual(await flags(guest, agreement.id), {
    folder: true,
    file: true,
  });

  // Older stored catalogs can declare a type without its File entrypoint.
  const [{ catalog }] = await db
    .select({ catalog: pluginReleases.catalog })
    .from(pluginReleases)
    .where(eq(pluginReleases.id, agreement.activeReleaseId));
  const legacy = {
    ...catalog,
    metadata: {
      ...catalog.metadata,
      entrypoints: catalog.metadata.entrypoints.filter(
        (e) => e.type !== "file",
      ),
    },
  };
  await db
    .update(pluginReleases)
    .set({ catalog: legacy })
    .where(eq(pluginReleases.id, agreement.activeReleaseId));
  try {
    assert.deepEqual(await flags(guest, agreement.id), {
      folder: false,
      file: false,
    });
    assert.deepEqual(await flags(guest, client.id), { folder: true });
    await assert.rejects(setDefault(owner, agreement.id), {
      code: "invalid_input",
    });
  } finally {
    await db
      .update(pluginReleases)
      .set({ catalog })
      .where(eq(pluginReleases.id, agreement.activeReleaseId));
  }
  await setDefault(owner, client.id);
  assert.deepEqual(await flags(guest, agreement.id), {
    folder: false,
    file: true,
  });
  assert.equal((await resolve(guest, shared)).pluginId, client.id);
  await db.insert(session).values({
    id: "folder-viewer-fixture",
    userId: member.memberId,
    token: randomUUID(),
    expiresAt: new Date(Date.now() + 86400000),
  });
  const parentSession = (fn) =>
    requests.run(
      { sessionId: "folder-viewer-fixture", headers: new Headers() },
      fn,
    );
  // An extension can represent a single file and a custom folder in the
  // same release. Their signed views must never exchange write scopes.
  await parentSession(async () => {
    const grant = and(
      eq(repositoryGrants.projectId, publicId),
      eq(repositoryGrants.memberId, member.memberId),
    );
    await db
      .insert(projectMembers)
      .values({ projectId: publicId, userId: member.memberId, role: "member" });
    await db.insert(repositoryGrants).values({
      projectId: publicId,
      memberId: member.memberId,
      login: "folder-member",
      state: "granted",
    });
    const local = (filePath, fileKind, pluginId = agreement.id) =>
      call(member, "plugin.open", {
        pluginId,
        projectId: publicId,
        filePath,
        fileKind,
        entrypoint: "file",
        fileSource: "local",
      });
    const write = (viewId, uri) =>
      call(member, "plugin.verifyView", { viewId, uri, operation: "write" });
    for (const kind of ["file", "folder"]) {
      const filePath = kind === "file" ? "sample/Regular.company" : shared;
      const view = await local(filePath, kind);
      const { resourceUri, kind: openedKind } = view.hostContext.file;
      assert.equal(openedKind, kind);
      const child = `${resourceUri}/terms.txt`;
      const request = kind === "file" ? resourceUri : child;
      assert.deepEqual((await write(view.viewId, request)).writeRoot, {
        uri: resourceUri,
        kind,
      });
      if (kind === "file")
        await assert.rejects(write(view.viewId, child), { code: "forbidden" });
      await assert.rejects(write(view.viewId, `${resourceUri}2/terms.txt`), {
        code: "forbidden",
      });
      await db.update(repositoryGrants).set({ state: "revoke" }).where(grant);
      assert.equal(
        (await call(member, "plugin.viewStatus", { viewId: view.viewId }))
          .writable,
        false,
      );
      await assert.rejects(write(view.viewId, request), { code: "forbidden" });
      await db.update(repositoryGrants).set({ state: "granted" }).where(grant);
      await call(member, "plugin.closeView", { viewId: view.viewId });
      await assert.rejects(write(view.viewId, request), { code: "forbidden" });
    }
    await assert.rejects(local(shared, "file", client.id), {
      code: "not_found",
    });
    const oldClient = await local("sample/Regular.company", undefined);
    assert.equal(oldClient.hostContext.file.kind, "file");
    await call(member, "plugin.closeView", { viewId: oldClient.viewId });
    await db.delete(repositoryGrants).where(grant);
    await db
      .delete(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, publicId),
          eq(projectMembers.userId, member.memberId),
        ),
      );
  });
  const checkRelease = await parentSession(() =>
    exerciseFolderReference({
      call,
      member,
      guest,
      client,
      agreement,
      projectId: publicId,
      path: shared,
    }),
  );
  await parentSession(async () => {
    const parent = await open(member, client.id, shared, "file");
    assert.equal(
      (await resolve(member, clientOnly, { parentViewId: parent.viewId }))
        .pluginId,
      client.id,
    );
    await assert.rejects(
      resolve(member, agreementOnly, { parentViewId: parent.viewId }),
      { code: "not_found" },
    );
    await call(member, "plugin.closeView", { viewId: parent.viewId });
    await assert.rejects(
      resolve(member, clientOnly, { parentViewId: parent.viewId }),
      { code: "forbidden" },
    );
  });
  const checkUpdate = () =>
    call(owner, "plugin.checkForUpdates", { pluginId: client.id });
  const stageOriginalTemplate = () =>
    folderSource("z-client", ["profile.json", "notes.md"], "3");
  stageOriginalTemplate();
  const staged = await checkUpdate();

  folderSource("z-client", ["profile.json"], "2");
  const { releaseId } = await call(owner, "plugin.checkForUpdates", {
    pluginId: client.id,
  });
  await changed(
    { pluginId: client.id },
    { type: "member", id: owner.memberId },
  );
  const offered = async () => {
    const { plugins: rows } = await call(owner, "plugin.list", {});
    const listed = rows.find((row) => row.id === client.id).updateAvailable;
    const detail = await call(owner, "plugin.get", { pluginId: client.id });
    assert.equal(detail.updateAvailable, listed);
    return listed;
  };
  assert.equal(await offered(), true);
  // The source poll records a failed preparation while the earlier candidate stays pending.
  await db
    .update(plugins)
    .set({
      prepareError: {
        commitSha: "0".repeat(40),
        treeSha: "1".repeat(40),
        code: "invalid_plugin",
        message: "An existing file type cannot gain new required paths.",
      },
    })
    .where(eq(plugins.id, client.id));
  assert.equal(await offered(), false);
  const rechecked = await checkUpdate();
  assert.equal(rechecked.changed, false);
  assert.equal(rechecked.releaseId, releaseId);
  assert.equal(await offered(), true);
  assert.equal(await resolve(guest, loose), null);
  const activate = (releaseId) =>
    call(owner, "plugin.setActiveRelease", { pluginId: client.id, releaseId });
  await activate(releaseId);
  await changed({ pluginId: client.id, releaseId });
  await parentSession(() =>
    assert.rejects(checkRelease(), { code: "not_found" }),
  );
  stageOriginalTemplate();
  await assert.rejects(checkUpdate(), { code: "invalid_plugin" });
  await assert.rejects(activate(staged.releaseId), { code: "invalid_plugin" });
  await changed({ pluginId: client.id, releaseId });
  const detail = await call(owner, "plugin.get", { pluginId: client.id });
  assert.equal(detail.activeReleaseId, releaseId);
  assert.equal(detail.latestReleaseId, releaseId);

  // Older databases prove a prior activation through its installation event.
  await db
    .update(pluginReleases)
    .set({ wasActive: false })
    .where(eq(pluginReleases.id, client.activeReleaseId));
  await activate(client.activeReleaseId);
  // A legacy installation can recover a previously activated narrower template from its stored event.
  await db
    .update(plugins)
    .set({ folderRequirements: null })
    .where(eq(plugins.id, client.id));
  assert.equal((await resolve(guest, loose)).pluginId, client.id);
  assert.equal(
    (await open(guest, client.id, loose, "preview")).releaseId,
    client.activeReleaseId,
  );
  await call(owner, "plugin.remove", { pluginId: client.id });
  await call(owner, "plugin.remove", { pluginId: agreement.id });
  paths.splice(0);
}
