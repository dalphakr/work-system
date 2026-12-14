import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { session } from "@work-system/db/schema/account";
import { projectMembers } from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { requests } from "../account/request.ts";

export async function exerciseFileTypeIcons({
  db,
  call,
  owner,
  member,
  guest,
  publicId,
  privateId,
  crm,
  source,
  useSource,
  paths,
}) {
  const iconPath = "assets/company.svg";
  const original = source.files.find((f) => f.path === iconPath).bytes;
  const image = (bytes) => ({
    mimeType: "image/svg+xml",
    data: Buffer.from(bytes).toString("base64"),
  });
  const selector = (pluginId, releaseId) => ({
    pluginId,
    releaseId,
    extension: "company",
    kind: "folder",
  });
  const read = (actor, input) => call(actor, "plugin.fileTypeIcon", input);
  const first = selector(crm.id, crm.activeReleaseId);
  const missing = { code: "not_found" };
  const appRef = { pluginId: crm.id, releaseId: crm.activeReleaseId };
  const appIcon = (actor, ref) => call(actor, "plugin.installationIcon", ref);
  assert.deepEqual(await appIcon(guest, appRef), image(original));
  await assert.rejects(appIcon(guest, { ...appRef, path: "server.mjs" }), {
    code: "invalid_input",
  });
  await assert.rejects(
    appIcon(guest, { ...appRef, expectedMemberId: member.memberId }),
    { code: "forbidden" },
  );
  await assert.rejects(
    appIcon({ ...guest, workspaceId: randomUUID() }, appRef),
    missing,
  );
  assert.deepEqual(await read(guest, first), image(original));
  await assert.rejects(read(member, { ...first, path: "server.mjs" }), {
    code: "invalid_input",
  });
  await assert.rejects(
    read(member, { ...first, expectedMemberId: guest.memberId }),
    { code: "forbidden" },
  );
  await assert.rejects(read(member, { ...first, extension: "md" }), missing);
  await assert.rejects(read(member, { ...first, kind: "file" }), missing);
  await assert.rejects(
    read({ ...member, workspaceId: randomUUID() }, first),
    missing,
  );

  // A second package uses the plugin icon fallback and a different folder template.
  const manifest = JSON.parse(
    Buffer.from(source.files.find((f) => f.path === "plugin.json").bytes),
  );
  manifest.name = "contracts";
  const type = manifest.extensions["work-system"].fileTypes[0];
  delete type.icon;
  type.required = ["entity.json"];
  const altBytes = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><title>Contract</title></svg>',
  );
  const alternate = {
    ...source,
    path: "plugins/contracts",
    treeSha: "5".repeat(40),
    files: source.files.map((f) => {
      if (f.path === "plugin.json")
        return { ...f, bytes: Buffer.from(JSON.stringify(manifest)) };
      return f.path === iconPath ? { ...f, bytes: altBytes } : f;
    }),
  };
  useSource(alternate);
  const alt = await call(owner, "plugin.add", {
    projectId: publicId,
    path: alternate.path,
    runOn: "server",
  });
  const second = selector(alt.id, alt.activeReleaseId);
  await assert.rejects(
    read(guest, { ...second, releaseId: first.releaseId }),
    missing,
  );
  const hanbit = "거래처/한빛.company",
    contract = "거래처/계약.company";
  paths.push(
    contract + "/entity.json",
    hanbit + "/entity.json",
    "계정/비밀.company/entity.json",
  );
  const resolve = async (actor, path) =>
    (
      await call(actor, "plugin.resolveProjectFile", {
        projectId: publicId,
        filePath: path,
        kind: "folder",
      })
    ).viewer;
  const open = (actor, viewer, projectId, filePath, entrypoint = "file") =>
    call(actor, "plugin.open", {
      pluginId: viewer.pluginId,
      projectId,
      filePath,
      entrypoint,
      fileSource: "remote",
    });
  const checkSelection = async (path, expected, bytes) => {
    const viewer = await resolve(guest, path);
    assert.equal(viewer.pluginId, expected.pluginId);
    for (const entrypoint of ["file", "preview"]) {
      const view = await open(guest, viewer, publicId, path, entrypoint);
      assert.equal(view.releaseId, viewer.releaseId);
      assert.deepEqual(
        await read(guest, { ...expected, viewId: view.viewId }),
        image(bytes),
      );
    }
  };
  await checkSelection(hanbit, first, original);
  await checkSelection(contract, second, altBytes);
  const sessionId = randomUUID();
  await db.insert(session).values({
    id: sessionId,
    userId: guest.memberId,
    token: randomUUID(),
    expiresAt: new Date(Date.now() + 600000),
  });
  const asGuest = (work) => requests.run({ sessionId }, work);
  const old = await asGuest(() => open(guest, first, publicId, hanbit));
  const oldIcon = { ...first, viewId: old.viewId };
  await call(owner, "plugin.setDefaultForExtension", {
    pluginId: alt.id,
    extension: "company",
    kind: "folder",
  });
  await checkSelection(hanbit, second, altBytes);
  assert.deepEqual(await asGuest(() => read(guest, oldIcon)), image(original));

  const updated = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><title>Company v2</title></svg>',
  );
  useSource({
    ...source,
    treeSha: "6".repeat(40),
    files: source.files.map((f) =>
      f.path === iconPath ? { ...f, bytes: updated } : f,
    ),
  });
  const { releaseId } = await call(member, "plugin.checkForUpdates", {
    pluginId: crm.id,
  });
  const next = selector(crm.id, releaseId);
  const nextAppRef = { ...appRef, releaseId };
  await assert.rejects(appIcon(guest, nextAppRef), missing);
  await assert.rejects(read(guest, next), missing);
  await call(member, "plugin.setActiveRelease", {
    pluginId: crm.id,
    releaseId,
  });
  await assert.rejects(appIcon(guest, appRef), missing);
  assert.deepEqual(await appIcon(guest, nextAppRef), image(updated));
  await assert.rejects(read(guest, first), missing);
  assert.deepEqual(await asGuest(() => read(guest, oldIcon)), image(original));
  await assert.rejects(
    asGuest(() => read(guest, { ...next, viewId: old.viewId })),
    missing,
  );
  await assert.rejects(
    asGuest(() => read(guest, { ...second, viewId: old.viewId })),
    missing,
  );
  await assert.rejects(read(member, oldIcon), { code: "forbidden" });
  await assert.rejects(read(guest, oldIcon), { code: "forbidden" });
  await call(owner, "plugin.setDefaultForExtension", {
    pluginId: crm.id,
    extension: "company",
    kind: "folder",
  });
  await checkSelection(hanbit, next, updated);

  await db
    .insert(projectMembers)
    .values({ projectId: privateId, userId: guest.memberId, role: "member" });
  const restricted = await open(guest, next, privateId, "계정/비밀.company");
  const privateIcon = { ...next, viewId: restricted.viewId };
  assert.deepEqual(await read(guest, privateIcon), image(updated));
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, privateId),
        eq(projectMembers.userId, guest.memberId),
      ),
    );
  await assert.rejects(read(guest, privateIcon), missing);
  await asGuest(() => call(guest, "plugin.closeView", { viewId: old.viewId }));
  await assert.rejects(
    asGuest(() => read(guest, oldIcon)),
    { code: "forbidden" },
  );
  await call(owner, "plugin.setEnabled", { pluginId: alt.id, enabled: false });
  await assert.rejects(read(guest, second), missing);
  await assert.rejects(
    appIcon(guest, { pluginId: alt.id, releaseId: alt.activeReleaseId }),
    missing,
  );
}
