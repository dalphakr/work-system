import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { session } from "@work-system/db/schema/account";
import { projectMembers } from "@work-system/db/schema/projects";
import { matchingProjectFileTypes } from "@work-system/protocol/plugins";
import { and, eq } from "drizzle-orm";
import { requests } from "../account/request.ts";

export async function exerciseLocalFileScope({
  db,
  call,
  member,
  guest,
  publicProject,
  privateProject,
  crm,
  source,
  useSource,
}) {
  const sessionId = randomUUID(),
    otherSession = randomUUID();
  await db.insert(session).values(
    [sessionId, otherSession].map((id) => ({
      id,
      userId: guest.memberId,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 600000),
    })),
  );
  const device = (actor, name, input, sid = sessionId) =>
    requests.run({ sessionId: sid }, () => call(actor, name, input));
  const global = await device(guest, "plugin.open", {
    pluginId: crm.id,
    entrypoint: "global",
  });
  const ids = [
    privateProject.id,
    publicProject.id,
    publicProject.id,
    randomUUID(),
  ];
  const scope = (viewId, extra = {}, actor = guest, sid = sessionId) =>
    device(
      actor,
      "plugin.localFileScope",
      { viewId, extension: "company", projectIds: ids, ...extra },
      sid,
    );
  const displayProject = ({ id, identifier, name, repository }) => ({
    id,
    identifier,
    name,
    repository,
  });
  const allowed = await scope(global.viewId);
  assert.deepEqual(allowed.projects, [displayProject(publicProject)]);
  const declared = crm.fileTypes.find(
    (t) => t.extension === "company" && t.kind === "folder",
  );
  assert.deepEqual(allowed.types, [
    {
      extension: declared.extension,
      kind: declared.kind,
      required: declared.required,
    },
  ]);
  assert.equal(allowed.memberId, guest.memberId);
  assert.equal(allowed.workspaceId, guest.workspaceId);
  const empty = { ...allowed, projects: [], types: [] };
  assert.deepEqual(await scope(global.viewId, { extension: "svg" }), empty);
  assert.deepEqual(await scope(global.viewId, { kind: "file" }), empty);
  await assert.rejects(scope(global.viewId, {}, member), { code: "forbidden" });
  await assert.rejects(scope(global.viewId, {}, guest, otherSession), {
    code: "forbidden",
  });
  await assert.rejects(scope(global.viewId, { path: "other.txt" }), {
    code: "invalid_input",
  });

  await db.insert(projectMembers).values({
    projectId: privateProject.id,
    userId: guest.memberId,
    role: "member",
  });
  const privateOnly = { projectIds: [privateProject.id] };
  const atList = await scope(global.viewId, privateOnly);
  assert.deepEqual(atList.projects, [displayProject(privateProject)]);
  // This working-copy path is absent from the remote fixture. The sidecar can
  // recognize it from the issued declaration without a default-branch lookup.
  const unmerged = "신규/미병합.company";
  assert.equal(
    matchingProjectFileTypes(
      atList.types,
      unmerged,
      "folder",
      declared.required.map((child) => unmerged + "/" + child),
    ).length,
    1,
  );
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.userId, guest.memberId),
        eq(projectMembers.projectId, privateProject.id),
      ),
    );
  const atChildRead = await scope(global.viewId, privateOnly);
  assert.deepEqual(atChildRead.projects, []);
  const devTypes = [
    {
      name: "Company",
      extension: "company",
      kind: "folder",
      required: ["local.json"],
    },
    { name: "Flat", extension: "company", kind: "file", required: [] },
  ];
  const dev = await device(guest, "plugin.bindDevView", {
    pluginId: "dev-crm",
    releaseId: "dev-one",
    deviceId: "alpha",
    entrypoint: "global",
    fileTypes: devTypes,
  });
  assert.deepEqual((await scope(dev.viewId)).types, [
    { extension: "company", kind: "folder", required: ["local.json"] },
  ]);
  assert.deepEqual((await scope(dev.viewId, { kind: "file" })).types, [
    { extension: "company", kind: "file", required: [] },
  ]);
  await device(guest, "plugin.closeView", { viewId: dev.viewId });
  await assert.rejects(scope(dev.viewId), { code: "forbidden" });

  // An old Global cannot retain a withdrawn type or pick up a newly installed one.
  const pkg = {
    name: "crm",
    version: "3",
    description: "Controlled replacement",
    extensions: {
      "work-system": {
        fileTypes: [{ name: "Text", extension: "txt", kind: "file" }],
        screens: [
          { type: "global", resource: "app.html" },
          { type: "file", extensions: ["txt"], resource: "app.html" },
        ],
      },
    },
  };
  useSource({
    ...source,
    treeSha: "7".repeat(40),
    files: [
      { path: "plugin.json", bytes: Buffer.from(JSON.stringify(pkg)) },
      { path: "app.html", bytes: Buffer.from("<p>fixture</p>") },
    ],
  });
  const { releaseId } = await call(member, "plugin.checkForUpdates", {
    pluginId: crm.id,
  });
  await call(member, "plugin.setActiveRelease", {
    pluginId: crm.id,
    releaseId,
  });
  assert.deepEqual(await scope(global.viewId), empty);
  assert.deepEqual(await scope(global.viewId, { extension: "txt" }), empty);
  const fresh = await device(guest, "plugin.open", {
    pluginId: crm.id,
    entrypoint: "global",
  });
  assert.deepEqual((await scope(fresh.viewId, { extension: "txt" })).types, [
    { kind: "file", extension: "txt", required: [] },
  ]);
  await call(member, "plugin.setEnabled", { pluginId: crm.id, enabled: false });
  await assert.rejects(scope(fresh.viewId, { extension: "txt" }), {
    code: "forbidden",
  });
}
