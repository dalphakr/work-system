import assert from "node:assert/strict";
import test from "node:test";
import { fileWorkspace } from "../src/features/plugins/file-workspace.ts";

function file({
  workspace = "work",
  member = "first",
  plugin = "editor",
  release = "1",
  project = "p",
  path = "scene.fcproj",
  entrypoint = "file",
  ref,
  source = "installed",
  fileSource = "local",
  attachment = false,
} = {}) {
  const original = {
    projectId: project,
    path,
    ref,
    resourceUri: "ws-file://PRJ/" + path,
  };
  return fileWorkspace(
    {
      pluginId: plugin,
      releaseId: release,
      viewId: "guest",
      hostViewId: "verified",
      hostContext: {
        workspace: { id: workspace },
        member: { id: member },
        file: attachment ? { attachment: true } : original,
      },
    },
    { entrypoint, ref, source, pluginId: plugin, fileSource },
  );
}
function storage(t) {
  const entries = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => entries.get(k) ?? null,
      setItem: (k, v) => {
        entries.set(k, v);
      },
      removeItem: (k) => entries.delete(k),
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return entries;
}
test("preferences follow the member while document state stays with this file and release", (t) => {
  storage(t);
  const owner = file();
  owner.write({ scope: "preferences", key: "units", value: "mm" });
  owner.write({ scope: "document", key: "layers", value: "[1]" });
  const units = (record) => record.read({ scope: "preferences" }).values.units;
  const layers = (record) =>
    record.read({ scope: "document", key: "layers" }).values.layers;
  assert.equal(units(file({ release: "2" })), "mm");
  assert.equal(layers(file()), "[1]");
  for (const variant of [
    { workspace: "w2" },
    { member: "other" },
    { plugin: "second" },
  ]) {
    assert.equal(units(file(variant)), undefined);
    assert.equal(layers(file(variant)), undefined);
  }
  for (const variant of [
    { release: "2" },
    { project: "other" },
    { path: "two.fcproj" },
    { fileSource: "remote" },
  ])
    assert.equal(layers(file(variant)), undefined);
  for (const variant of [
    { entrypoint: "preview" },
    { ref: "abcdef" },
    { attachment: true },
    { source: "dev" },
  ])
    assert.equal(file(variant), undefined);
  owner.write({ scope: "preferences", key: null, value: null });
  assert.equal(units(file()), undefined);
  assert.equal(layers(file()), "[1]");
});
test("only a host-selected path can renew a read grant after reopening", async (t) => {
  storage(t);
  const signal = new AbortController().signal;
  const uri = "ws-file://PRJ/clip.mov";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push([String(path), JSON.parse(init.body)]);
    return Response.json({ ok: true, mimeType: "video/quicktime" });
  });
  const picker = file();
  picker.write({ scope: "document", key: uri, value: "selected" });
  assert.throws(() =>
    picker.write({ scope: "selected", key: uri, value: "selected" }),
  );
  await file().restore(uri, signal);
  assert.deepEqual(calls, []);
  picker.selected([uri, "ws-file://OTHER/file.mp4"]);
  for (const variant of [
    { member: "other" },
    { path: "copy.fcproj" },
    { project: "p2" },
    { fileSource: "remote" },
    { release: "3" },
  ])
    await file(variant).restore(uri, signal);
  await file().restore("ws-file://OTHER/file.mp4", signal);
  assert.deepEqual(calls, []);
  await file().restore(uri, signal);
  assert.deepEqual(calls, [
    [
      "/api/commands/plugin.selectFile",
      { viewId: "verified", uri, fileSource: "local" },
    ],
  ]);
});
test("invalid and oversized preferences never replace the last valid setting", (t) => {
  storage(t);
  const settings = file();
  const scope = "preferences";
  settings.write({ scope, key: "key", value: "before" });
  assert.throws(
    () => settings.write({ scope, key: "key", value: "하".repeat(180000) }),
    { code: "too_large" },
  );
  assert.throws(() =>
    settings.write({ scope, key: "__proto__", value: "test" }),
  );
  assert.equal(settings.read({ scope, key: "key" }).values.key, "before");
});
