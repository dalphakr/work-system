import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { context } from "../src/context.ts";
import { fileUri } from "../src/modules/plugins/files.ts";
import { provisionWorkspaceBuiltins } from "../src/modules/plugins/provision.ts";
import { catalogDevice } from "../src/modules/plugins/tool-catalog.fixture.mjs";

export async function exerciseLocalDocumentReferences({
  db,
  owner,
  anotherDevice,
  second,
  get,
  fails,
  origin,
}) {
  const identity = await get(owner, "me.get");
  const actor = {
    workspaceId: identity.workspace.id,
    memberId: identity.member.id,
    role: "owner",
  };
  const projectId = randomUUID(),
    identifier = "TQA",
    path = "docs/안내.md";
  await db.insert(projects).values({
    id: projectId,
    workspaceId: actor.workspaceId,
    name: "Reference fixture",
    identifier,
    repositoryId: projectId,
    repository: "fixture/document-references",
    visibility: "private",
    defaultBranch: "main",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: actor.memberId, role: "owner" });
  await db.insert(repositoryGrants).values({
    projectId,
    memberId: actor.memberId,
    login: "fixture",
    state: "granted",
  });
  const pngPath = "docs/assets/flow.png",
    pdfPath = "docs/안내서.pdf",
    linkPath = "README.md";
  const documentUri = fileUri(identifier, path),
    png = fileUri(identifier, pngPath),
    pdf = fileUri(identifier, pdfPath),
    readme = fileUri(identifier, linkPath);
  const lines = [
    "[[README]]",
    "![](assets/flow.png)",
    "![[docs/안내서.pdf#page=3]]",
  ];
  const fixture = process.env.WORK_SYSTEM_REFERENCE_FIXTURE;
  const original = fixture
    ? await readFile(join(fixture, path), "utf8")
    : lines.join("\n");
  for (const line of lines) assert.ok(original.includes(line), line);
  if (fixture)
    for (const target of [pngPath, pdfPath, linkPath])
      assert.ok((await readFile(join(fixture, target))).length > 0);
  const packages = process.env.WORK_SYSTEM_REFERENCE_PACKAGES;
  if (packages)
    await db.transaction((tx) =>
      provisionWorkspaceBuiltins(context(tx, actor), packages),
    );
  const proof = catalogDevice();
  const openCommand = packages ? "plugin.open" : "plugin.bindDevView";
  const openInput = (name, extension, entrypoint, filePath, extra = {}) => {
    const input = {
      pluginId: name,
      entrypoint,
      projectId,
      filePath,
      fileSource: "local",
      ...extra,
    };
    return packages
      ? input
      : {
          ...input,
          deviceId: proof.deviceId,
          releaseId: "1",
          fileTypes: [{ name: extension, extension, kind: "file" }],
        };
  };
  const open = (...args) => get(owner, openCommand, openInput(...args));
  const parent = await open("markdown", "md", "file", path),
    viewId = parent.viewId;
  const check = (client, id, uri, operation = "read") =>
    get(client, "plugin.verifyView", { viewId: id, uri, operation });
  const denyRaw = () =>
    fails(
      owner,
      "plugin.verifyView",
      { viewId, uri: png, operation: "read" },
      "not_found",
    );
  await denyRaw();
  const etag = createHash("sha256").update(original).digest("hex"),
    sourceKey = "1".repeat(64);
  const report = {
    ...proof,
    viewId,
    documentUri,
    sourceKey,
    etag,
    revision: 0,
    generation: 1,
    targets: [
      { uri: readme, embed: false },
      { uri: png, embed: true },
      { uri: pdf, embed: true },
    ],
  };
  const command = "plugin.confirmLocalReferences",
    sync = (input) => get(owner, command, input);
  await fails(second, command, report, "forbidden");
  await fails(anotherDevice, command, report, "forbidden");
  assert.equal(
    (await owner.call(command, report, { origin })).value.error.code,
    "forbidden",
  );
  await fails(
    owner,
    command,
    { ...report, targets: [{ uri: fileUri("OTHER", pngPath), embed: true }] },
    "not_found",
  );
  await fails(
    owner,
    command,
    {
      ...report,
      targets: [{ uri: png + "?ref=" + "f".repeat(40), embed: true }],
    },
    "not_found",
  );
  await fails(owner, command, { ...report, documentUri: png }, "not_found");
  if (!packages) {
    await fails(owner, command, { ...report, ...catalogDevice() }, "forbidden");
  }
  const issued = await sync(report);
  assert.deepEqual(await sync(report), issued);
  assert.deepEqual(
    issued.items.map((i) => [i.projectId, i.filePath, i.resourceUri]),
    [
      [projectId, linkPath, readme],
      [projectId, pngPath, png],
      [projectId, pdfPath, pdf],
    ],
  );
  await fails(owner, command, { ...report, ...catalogDevice() }, "forbidden");
  await denyRaw();
  const childInput = (plugin, extension, filePath, referenceId, extra = {}) =>
    openInput(plugin, extension, "preview", filePath, {
      parentViewId: viewId,
      referenceId,
      ...extra,
    });
  const child = (...args) => get(owner, openCommand, childInput(...args));
  const denyChild = (...args) =>
    fails(owner, openCommand, childInput(...args), "not_found");
  await denyChild("markdown", "md", linkPath, issued.items[0].referenceId);
  await denyChild("media", "png", pngPath, issued.items[2].referenceId);
  await denyChild("media", "png", pngPath, issued.items[1].referenceId, {
    parentViewId: undefined,
  });
  const otherParent = await open("markdown", "md", "file", path);
  const otherRefs = await sync({ ...report, viewId: otherParent.viewId });
  assert.notEqual(otherRefs.items[1].referenceId, issued.items[1].referenceId);
  await denyChild("media", "png", pngPath, issued.items[1].referenceId, {
    parentViewId: otherParent.viewId,
  });
  await get(owner, "plugin.closeView", { viewId: otherParent.viewId });
  await fails(owner, command, { ...report, etag: "different" }, "conflict");
  const picture = await child(
    "media",
    "png",
    pngPath,
    issued.items[1].referenceId,
  );
  const pages = await child(
    "pdf",
    "pdf",
    pdfPath,
    issued.items[2].referenceId,
    { page: 3 },
  );
  assert.equal(pages.hostContext.file.page, 3);
  for (const [item, childView, uri] of [
    [issued.items[1], picture, png],
    [issued.items[2], pages, pdf],
  ]) {
    assert.equal(childView.hostContext.file.canComment, false);
    for (const operation of ["read", "media"]) {
      const grant = await check(owner, childView.viewId, uri, operation);
      assert.equal(grant.writable, false);
      assert.deepEqual(grant.referenceChecks, [
        {
          parentViewId: viewId,
          documentUri,
          targetUri: uri,
          sourceKey,
          etag,
          revision: 0,
          generation: 1,
          referenceId: item.referenceId,
        },
      ]);
    }
    await fails(
      owner,
      "plugin.verifyView",
      { viewId: childView.viewId, uri, operation: "write" },
      "forbidden",
    );
  }
  await fails(
    owner,
    "plugin.verifyView",
    {
      viewId: picture.viewId,
      uri: pdf,
      operation: "media",
    },
    "not_found",
  );
  if (!packages) {
    await fails(
      owner,
      openCommand,
      {
        ...childInput("media", "png", pngPath, issued.items[1].referenceId),
        fileTypes: [
          {
            name: "folder",
            extension: "png",
            kind: "folder",
            required: ["data.json"],
          },
        ],
      },
      "not_found",
    );
  }
  await denyRaw();
  const newer = await sync({
    ...report,
    generation: 2,
    revision: 1,
    targets: [],
  });
  assert.deepEqual(newer.items, []);
  await fails(
    owner,
    "plugin.verifyView",
    { viewId: picture.viewId, uri: png, operation: "media" },
    "not_found",
  );
  await fails(owner, command, report, "conflict");
  await fails(
    owner,
    command,
    { ...report, generation: 3, sourceKey: "2".repeat(64) },
    "conflict",
  );
  const refreshed = (await sync({ ...report, generation: 2, revision: 1 }))
    .items[1];
  assert.notEqual(refreshed.referenceId, issued.items[1].referenceId);
  const current = await child("media", "png", pngPath, refreshed.referenceId);
  await get(owner, "plugin.setEditing", { viewId, dirty: true, revision: 2 });
  await fails(
    owner,
    "plugin.verifyView",
    { viewId: current.viewId, uri: png, operation: "read" },
    "not_found",
  );
  const changed = (await sync({ ...report, generation: 3, revision: 2 }))
    .items[1];
  const final = await child("media", "png", pngPath, changed.referenceId);
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, actor.memberId),
      ),
    );
  await fails(
    owner,
    "plugin.verifyView",
    { viewId: final.viewId, uri: png, operation: "media" },
    "not_found",
  );
  await db
    .insert(projectMembers)
    .values({ projectId, userId: actor.memberId, role: "owner" });
  await get(owner, "plugin.closeView", { viewId });
  await fails(
    owner,
    "plugin.verifyView",
    { viewId: final.viewId, uri: png, operation: "read" },
    "forbidden",
  );
}
