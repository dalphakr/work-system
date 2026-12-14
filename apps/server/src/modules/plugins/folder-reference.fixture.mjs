import assert from "node:assert/strict";
import { catalogDevice } from "./tool-catalog.fixture.mjs";

export async function exerciseFolderReference({
  call,
  member,
  guest,
  client,
  agreement,
  projectId,
  path,
}) {
  const proof = catalogDevice();
  const parent = await call(member, "plugin.bindDevView", {
    deviceId: proof.deviceId,
    pluginId: "fixture-doc",
    releaseId: "dev",
    entrypoint: "file",
    projectId,
    filePath: "docs/report.md",
    fileSource: "local",
    fileTypes: [
      { name: "Document", extension: "md", kind: "file", required: [] },
    ],
  });
  const root = "ws-file://PRA/" + path;
  const profile = root + "/profile.json";
  const folder = { pluginId: client.id, releaseId: client.activeReleaseId };
  const confirm = (targets, generation = 1) =>
    call(member, "plugin.confirmLocalReferences", {
      ...proof,
      viewId: parent.viewId,
      documentUri: parent.hostContext.file.resourceUri,
      sourceKey: "1".repeat(64),
      etag: "fixture",
      revision: 0,
      generation,
      targets,
    });
  const attested = { uri: root, embed: true, folder };
  await assert.rejects(
    confirm([
      {
        ...attested,
        folder: { ...folder, releaseId: agreement.activeReleaseId },
      },
    ]),
    { code: "not_found" },
  );
  const {
    items: [confirmed, flat, link],
  } = await confirm([
    attested,
    { uri: root, embed: true },
    { ...attested, embed: false },
  ]);
  assert.deepEqual(confirmed.folder, {
    ...folder,
    required: ["profile.json", "notes.md"],
  });
  assert.deepEqual((await confirm([attested])).items, [confirmed]);
  assert.equal(
    new Set([confirmed, flat, link].map((item) => item.referenceId)).size,
    3,
  );
  const input = {
    pluginId: client.id,
    entrypoint: "preview",
    projectId,
    filePath: path,
    fileSource: "local",
    parentViewId: parent.viewId,
    referenceId: confirmed.referenceId,
  };
  for (const overrides of [
    { referenceId: flat.referenceId },
    { referenceId: link.referenceId },
    { pluginId: agreement.id },
    { filePath: "sample/Client.company" },
  ])
    await assert.rejects(
      call(member, "plugin.open", { ...input, ...overrides }),
      { code: "not_found" },
    );
  await assert.rejects(call(guest, "plugin.open", input), {
    code: "forbidden",
  });
  await assert.rejects(
    call(member, "plugin.bindDevView", {
      ...input,
      deviceId: proof.deviceId,
      releaseId: folder.releaseId,
      fileTypes: [
        {
          name: "Company",
          extension: "company",
          kind: "folder",
          required: confirmed.folder.required,
        },
      ],
    }),
    { code: "not_found" },
  );
  const child = await call(member, "plugin.open", input);
  assert.equal(child.hostContext.file.writable, false);
  assert.equal(child.hostContext.file.canComment, false);
  const verify = (uri, operation = "read", viewId = child.viewId) =>
    call(member, "plugin.verifyView", { viewId, uri, operation });
  for (const [uri, operation] of [
    [root, "read"],
    [profile, "read"],
    [profile, "media"],
  ]) {
    const grant = await verify(uri, operation);
    assert.equal(grant.writable, false);
    assert.deepEqual(grant.referenceChecks, [
      {
        parentViewId: parent.viewId,
        documentUri: parent.hostContext.file.resourceUri,
        targetUri: root,
        folder: confirmed.folder,
        referenceId: confirmed.referenceId,
        sourceKey: "1".repeat(64),
        etag: "fixture",
        revision: 0,
        generation: 1,
      },
    ]);
  }
  await assert.rejects(
    verify("ws-file://PRA/sample/Client.company/profile.json"),
    { code: "not_found" },
  );
  await assert.rejects(verify(profile, "read", parent.viewId), {
    code: "not_found",
  });
  await assert.rejects(verify(profile, "write"), { code: "forbidden" });
  await assert.rejects(
    call(member, "plugin.readResource", { viewId: child.viewId, uri: profile }),
    { code: "not_found" },
  );
  for (const name of ["file.read", "file.listTree"])
    await assert.rejects(
      call(member, "plugin.hostCommand", {
        viewId: child.viewId,
        name,
        input: {},
      }),
      { code: "not_found" },
    );
  const next = await confirm([attested], 2);
  await assert.rejects(verify(profile), { code: "not_found" });
  const fresh = await call(member, "plugin.open", {
    ...input,
    referenceId: next.items[0].referenceId,
  });
  return () => verify(profile, "read", fresh.viewId);
}
