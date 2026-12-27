import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInContext } from "node:vm";
import { JSDOM } from "jsdom";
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

test("only one exact, current local choice can be consumed once", () => {
  let time = 0;
  const picks = folderAssetPicker(() => time);
  const uri = item.resourceUri;
  picks.begin()([item]);
  assert.equal(picks.take(uri), false);
  picks.click(uri, path);
  assert.equal(picks.take(uri), true);
  assert.equal(picks.take(uri), false);
  picks.click(uri, path);
  assert.equal(picks.take(root), false);
  assert.equal(picks.take(uri), false);
  for (const invalid of [
    undefined,
    null,
    path,
    item.name,
    [uri],
    uri + "?ref=1",
    "ws-file://PR/gallery/Dawn 1.png",
  ]) {
    picks.click(uri, path);
    picks.click(invalid, path);
    assert.equal(picks.take(uri), false);
  }
  picks.click(uri, path);
  time += 1501;
  assert.equal(picks.take(uri), false);
  picks.click(uri, path);
  const earlier = picks.begin();
  assert.equal(picks.take(uri), false);
  picks.begin()([]);
  earlier([item]);
  picks.click(uri, path);
  assert.equal(picks.take(uri), false);
  for (const label of [
    uri,
    path,
    `${path} · local`,
    `Images / ${path} · local`,
  ]) {
    picks.begin()([item]);
    picks.click(uri, label);
    assert.equal(picks.take(uri), true);
  }
  const collision = `${path} · local`;
  const other = {
    ...item,
    path: collision,
    resourceUri: "ws-file://PR/gallery/Dawn%201.png%20%C2%B7%20local",
  };
  picks.begin()([item, other]);
  for (const row of [item, other]) {
    picks.click(row.resourceUri, collision);
    assert.equal(picks.take(row.resourceUri), false);
  }
  picks.click(uri, other.resourceUri);
  assert.equal(picks.take(uri), false);
  for (const rows of [
    [item, item],
    [{ ...item, source: "remote" }],
    [{ ...item, kind: "folder" }],
    [{ ...item, path: ".hidden/file.png" }],
  ]) {
    picks.begin()(rows);
    picks.click(uri, path);
    assert.equal(picks.take(uri), false);
  }
});

test("guest activation binds a localized affirmative button to one visible modal selection", async (t) => {
  const dom = new JSDOM(
    `<!doctype html><dialog open>
    <select data-work-system-file>
      <option data-work-system-uri="${item.resourceUri}" selected>Unrelated display text</option>
      <option>Other</option>
    </select>
    <button data-work-system-confirm-file><span>選択する</span></button>
    <button>Cancel</button>
  </dialog>`,
    { runScripts: "outside-only", pretendToBeVisual: true },
  );
  const w = dom.window;
  t.after(() => w.close());
  const d = w.document;
  const dialog = d.querySelector("dialog");
  const select = d.querySelector("select");
  const option = d.querySelector("option");
  const [button, cancel] = d.querySelectorAll("button");
  const label = button.firstElementChild;
  const script = d.createElement("script");
  script.dataset.binding = "frame";
  script.dataset.assetPicker = "true";
  Object.defineProperty(d, "currentScript", { value: script });
  // Supply the layout, modal state and native input APIs absent in jsdom.
  w.DataTransfer = class {
    getData() {}
    setData() {}
  };
  w.DragEvent = class extends w.Event {};
  w.Range.prototype.getBoundingClientRect = () => ({});
  w.Range.prototype.getClientRects = () => [];
  const matches = w.Element.prototype.matches;
  let modal = true;
  w.Element.prototype.matches = function (selector) {
    if (selector === "dialog[open]:modal")
      return this === dialog && modal && this.open;
    return matches.call(this, selector);
  };
  w.Element.prototype.getBoundingClientRect = function () {
    const left = this === select ? 10 : 80;
    return new w.DOMRect(left, 10, 20, 20);
  };
  w.Element.prototype.checkVisibility = function () {
    return this.style.opacity !== "0";
  };
  let covered = false;
  d.elementFromPoint = (x) => (covered ? dialog : x < 50 ? select : label);
  const picks = folderAssetPicker(() => 0);
  picks.begin()([item]);
  w.postMessage = (message) => {
    if (message.customFileActivation === "frame")
      picks.click(message.assetChoice?.uri, message.assetChoice?.label);
    if (message.assetDismiss === "frame") picks.click(undefined);
  };
  const handlers = new Map();
  w.addEventListener = (kind, fn) => {
    if (!handlers.has(kind)) handlers.set(kind, []);
    handlers.get(kind).push(fn);
  };
  runInContext(
    await readFile(
      new URL("../src/features/plugins/guest-input.js", import.meta.url),
      "utf8",
    ),
    dom.getInternalVMContext(),
  );
  const fire = (kind, target = label, isTrusted = true) => {
    for (const listener of handlers.get(kind))
      listener({ target, isTrusted, detail: 0, button: 0 });
  };
  const uri = item.resourceUri;
  fire("click");
  assert.equal(picks.take(uri), false, "unrelated display text");
  option.label = path;
  fire("click");
  assert.equal(picks.take(uri), false, "label cannot conceal unrelated text");
  option.removeAttribute("label");
  option.text = path;
  fire("click");
  assert.equal(picks.take(uri), true);
  assert.equal(picks.take(uri), false);
  fire("click", label, false);
  assert.equal(picks.take(uri), false);
  for (const kind of ["click", "cancel", "close", "change", "blur"]) {
    fire("click");
    fire(kind, cancel);
    assert.equal(picks.take(uri), false, kind);
  }
  const denied = () => {
    fire("click");
    assert.equal(picks.take(uri), false);
  };
  for (const [control, name, value] of [
    [dialog, "hidden", ""],
    [select, "disabled", ""],
    [select, "multiple", ""],
    [select, "data-work-system-file", "false"],
    [option, "hidden", ""],
    [option, "label", "Unrelated display text"],
    [option, "style", "display:none"],
    [select, "style", "color:transparent"],
    [option, "disabled", ""],
    [option, "data-work-system-uri", path],
    [button, "disabled", ""],
    [button, "data-work-system-confirm-file", "false"],
    [cancel, "data-work-system-confirm-file", ""],
  ]) {
    const before = control.getAttribute(name);
    control.setAttribute(name, value);
    denied();
    if (before === null) control.removeAttribute(name);
    else control.setAttribute(name, before);
  }
  const duplicate = select.options[1];
  duplicate.dataset.workSystemUri = uri;
  denied();
  delete duplicate.dataset.workSystemUri;
  duplicate.text = path;
  denied();
  duplicate.text = "Other";
  select.selectedIndex = 1;
  denied();
  select.selectedIndex = 0;
  const second = select.cloneNode(true);
  dialog.append(second);
  denied();
  second.remove();
  d.body.append(select);
  denied();
  dialog.prepend(select);
  select.style.opacity = "0";
  denied();
  select.style.opacity = "";
  modal = false;
  denied();
  modal = true;
  covered = true;
  denied();
  covered = false;
  fire("click");
  assert.equal(picks.take(uri), true);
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
  let visible = true;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const command = String(url).split("/").at(-1);
    if (command === "local.plugin.filterFolderAssets") {
      const input = JSON.parse(init.body);
      assert.equal(input.uri, root);
      assert.equal(input.expectedMemberId, "member");
      assert.equal(input.expectedWorkspaceId, "workspace");
      assert.deepEqual(input.uris, [item.resourceUri]);
      return Response.json({ uris: visible ? input.uris : [] });
    }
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
  gateway.assets.click(undefined);
  await storage.restore(
    item.resourceUri,
    signal,
    gateway.assets.take(item.resourceUri),
  );
  assert.deepEqual(calls, []);
  visible = false;
  await assert.rejects(storage.restore(item.resourceUri, signal, true), {
    code: "not_found",
  });
  assert.deepEqual(calls, []);
  visible = true;
  gateway.assets.click(item.resourceUri, path);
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
  await renewed.restore(item.resourceUri, signal);
  assert.deepEqual(calls, [], "a picker grant alone must not persist");
  storage.readSelected(item.resourceUri);
  visible = false;
  await assert.rejects(renewed.restore(item.resourceUri, signal), {
    code: "not_found",
  });
  assert.deepEqual(calls, []);
  visible = true;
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
