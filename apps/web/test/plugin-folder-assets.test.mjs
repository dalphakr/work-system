import assert from "node:assert/strict";
import test from "node:test";
import { fileWorkspace } from "../src/features/plugins/file-workspace.ts";
import { folderAssetPicker } from "../src/features/plugins/folder-assets.ts";
import { viewGateway } from "../src/features/plugins/gateway.ts";

const root = "ws-file://PR/Design.canvas";
const file = {
  resourceUri: root,
  kind: "folder",
  path: "Design.canvas",
  projectId: "p",
  writable: true,
};
const view = {
  pluginId: "editor",
  entrypoint: "file",
  releaseId: "v1",
  viewId: "frame",
  hostViewId: "ticket",
  hostContext: {
    member: { id: "member" },
    workspace: { id: "workspace" },
    file,
  },
};
const target = {
  pluginId: "editor",
  source: "installed",
  entrypoint: "file",
  fileSource: "local",
  filePath: file.path,
  projectId: "p",
};
const path = "gallery/Dawn 1.png";
const item = {
  kind: "file",
  source: "local",
  path,
  projectName: "Images",
  projectIdentifier: "PR",
  projectId: "p",
  resourceUri: "ws-file://PR/gallery/Dawn%201.png",
  name: "Dawn 1.png",
  modifiedAt: new Date(0).toISOString(),
  location: { type: "file", source: "local", path, projectId: "p" },
};

test("an in-frame selection matches one current row once, never an arbitrary sibling or stale choice", () => {
  let time = 0;
  const picks = folderAssetPicker(() => time);
  picks.list([item]);
  assert.equal(picks.take(item.resourceUri), false);
  for (const label of [
    item.path,
    item.resourceUri,
    `${path} · local`,
    `Images / ${path} · local`,
  ]) {
    picks.click([label]);
    assert.equal(picks.take(item.resourceUri), true);
    assert.equal(picks.take(item.resourceUri), false);
  }
  picks.click([path]);
  assert.equal(picks.take(`${root}/Dawn.png`), false);
  picks.click([path]);
  picks.list([]);
  assert.equal(picks.take(item.resourceUri), false);
  picks.list([item]);
  picks.click([path]);
  time += 1501;
  assert.equal(picks.take(item.resourceUri), false);
  for (const bad of [
    null,
    [],
    [path, path],
    [item.name],
    [`Images / ${path} · remote`],
    [`elsewhere/${item.name}`],
  ]) {
    picks.click(bad);
    assert.equal(picks.take(item.resourceUri), false);
  }
});

test("local folder metadata stays on the host ticket and only a selected path is reauthorized for a new view", async (t) => {
  const previous = ["window", "localStorage"].map((k) => [
    k,
    Object.getOwnPropertyDescriptor(globalThis, k),
  ]);
  t.after(() => {
    for (const [key, prop] of previous) {
      if (prop) Object.defineProperty(globalThis, key, prop);
      else delete globalThis[key];
    }
  });
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:41525",
        token: "test",
      }),
    },
  };
  const entries = new Map();
  globalThis.localStorage = {
    getItem: (k) => entries.get(k) ?? null,
    setItem: (k, v) => entries.set(k, v),
  };
  const signal = new AbortController().signal;
  const calls = [];
  let rows = [item];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const command = String(url).split("/").at(-1);
    calls.push([command, JSON.parse(init.body)]);
    if (command === "plugin.selectFile")
      return Response.json({ ok: true, mimeType: "image/png" });
    assert.equal(command, "local.customFile.listByExtension");
    return Response.json({ items: rows, projectIds: ["p"] });
  });
  const gateway = viewGateway(target, view, signal);
  const query = {
    name: "customFile.list",
    input: { kind: "file", extension: "png" },
  };
  assert.deepEqual((await gateway.command(query)).items, [item]);
  assert.deepEqual(calls.pop(), [
    "local.customFile.listByExtension",
    {
      ...query.input,
      viewId: "ticket",
      folderUri: root,
      expectedMemberId: "member",
    },
  ]);
  const storage = fileWorkspace(view, target);
  await storage.restore(item.resourceUri, signal);
  assert.deepEqual(calls, []);
  gateway.assets.click([path]);
  await storage.restore(
    item.resourceUri,
    signal,
    gateway.assets.take(item.resourceUri),
  );
  assert.deepEqual(calls.pop(), [
    "plugin.selectFile",
    { viewId: "ticket", uri: item.resourceUri, fileSource: "local" },
  ]);
  storage.selected([
    item.resourceUri,
    root,
    `${root}/document.json`,
    `${item.resourceUri}?ref=1`,
    "ws-file://OTHER/secret.png",
  ]);
  const renewed = fileWorkspace({ ...view, hostViewId: "fresh" }, target);
  for (const uri of [
    root,
    `${root}/document.json`,
    `${item.resourceUri}?ref=1`,
    "ws-file://OTHER/secret.png",
  ])
    await renewed.restore(uri, signal);
  await fileWorkspace({ ...view, releaseId: "v2" }, target).restore(
    item.resourceUri,
    signal,
  );
  assert.deepEqual(calls, []);
  await renewed.restore(item.resourceUri, signal);
  assert.deepEqual(calls.pop(), [
    "plugin.selectFile",
    { viewId: "fresh", uri: item.resourceUri, fileSource: "local" },
  ]);
  await assert.rejects(
    gateway.command({
      ...query,
      input: { kind: "folder", extension: "canvas" },
    }),
    { code: "forbidden" },
  );
  assert.deepEqual(calls, []);
  for (const name of [
    "Design.canvas/document.png",
    "Design.canvas/nested/p.png",
  ]) {
    rows = [
      {
        ...item,
        path: name,
        resourceUri: `ws-file://PR/${name}`,
        location: { ...item.location, path: name },
      },
    ];
    await assert.rejects(gateway.command(query), /mismatched file location/);
  }
  for (const change of [
    { source: "dev" },
    { entrypoint: "preview" },
    { fileSource: "remote" },
    { projectId: "other" },
    { filePath: "Copy.canvas" },
    { ref: "a".repeat(40) },
  ])
    assert.equal(
      viewGateway({ ...target, ...change }, view, signal).assets,
      undefined,
    );
});
