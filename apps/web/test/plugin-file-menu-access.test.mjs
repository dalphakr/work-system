import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("a pending file command cannot cross a write grant change", {
  timeout: 15000,
}, async (t) => {
  const dom = new JSDOM("<!doctype html><iframe></iframe>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  for (const key of [
    "customElements",
    "window",
    "document",
    "getComputedStyle",
    "MutationObserver",
    "AbortController",
    "AbortSignal",
    "HTMLElement",
    "Element",
    "Node",
    "location",
  ]) {
    globalThis[key] = dom.window[key];
  }
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  let bridge;
  t.after(async () => {
    bridge?.dispose();
    await vite.close();
    dom.window.close();
  });
  const { mountBridge } = await vite.ssrLoadModule(
    "/src/features/plugins/bridge.ts",
  );
  const { viewAccess } = await vite.ssrLoadModule(
    "/src/features/plugins/view-access.ts",
  );
  const file = {
    resourceUri: "ws-file://p/items.csv",
    projectId: "p",
    path: "items.csv",
    name: "items.csv",
    writable: true,
    canComment: true,
    attachment: false,
  };
  const target = {
    pluginId: "plugin",
    source: "installed",
    entrypoint: "file",
    fileSource: "local",
    projectId: "p",
    filePath: file.path,
  };
  const view = {
    ...target,
    viewId: "grant",
    releaseId: "release",
    toolName: null,
    input: { file },
    result: null,
    resource: { text: "" },
    hostContext: {
      file,
      writable: true,
      member: { id: "member" },
      workspace: { id: "space" },
    },
  };
  const access = viewAccess(view.viewId, file.resourceUri, true);
  const active = {
    state: "active",
    writable: true,
    canComment: true,
    attachment: false,
  };
  const readonly = { ...active, writable: false, canComment: false };
  let status = active;
  const fetchStatus = t.mock.method(globalThis, "fetch", async (path) => {
    assert.equal(path, "/api/commands/plugin.viewStatus");
    return Response.json(await status);
  });
  await access.refresh();
  const frame = document.querySelector("iframe");
  frame.getClientRects = () => [{}];
  const peer = frame.contentWindow;
  const send = (data) =>
    window.dispatchEvent(
      new window.MessageEvent("message", {
        source: peer,
        origin: "null",
        data: { jsonrpc: "2.0", ...data },
      }),
    );
  const calls = [];
  const permissions = [];
  let menu;
  const initialized = Promise.withResolvers();
  let outcome;
  peer.postMessage = (message) => {
    if (message.id === "init") send({ method: "ui/notifications/initialized" });
    if (message.method === "ui/notifications/host-context-changed") {
      const context = message.params["work-system/context"];
      if (context?.file) permissions.push(context.file.writable);
    }
    if (message.method === "work-system/files/action") {
      calls.push(message.params);
      send({ id: message.id, result: { accepted: true } });
      outcome.resolve("sent");
    }
    if (message.method === "ui/resource-teardown")
      send({ id: message.id, result: {} });
  };
  bridge = mountBridge(
    frame,
    target,
    view,
    {
      initialized: initialized.resolve,
      error: initialized.reject,
      fileMenu(next) {
        menu = next;
      },
      actionFailed() {
        outcome.resolve("blocked");
      },
    },
    [],
    access,
  );
  await new Promise((resolve) => setImmediate(resolve));
  send({
    id: "init",
    method: "ui/initialize",
    params: {
      protocolVersion: "2026-01-26",
      appInfo: { name: "test", version: "1" },
      appCapabilities: {},
    },
  });
  await initialized.promise;
  const publish = async (revision, writable) => {
    send({
      id: `menu-${revision}`,
      method: "work-system/files/menu",
      params: {
        revision,
        copy: true,
        save: writable,
        print: false,
        printing: false,
        items: writable
          ? [{ id: "sort", label: "Sort" }]
          : [{ id: "read", label: "Read" }],
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(menu.data.revision, revision);
    return menu;
  };
  function invoke(registration, id) {
    outcome = Promise.withResolvers();
    registration.invoke(id);
    return outcome.promise;
  }
  // The server can still admit reads after the project is archived.
  const original = await publish(1, true);
  const check = Promise.withResolvers();
  status = check.promise;
  const pending = invoke(original, "sort");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetchStatus.mock.callCount(), 2);
  status = readonly;
  check.resolve(readonly);
  assert.equal(await pending, "blocked");
  assert.deepEqual(calls, []);
  assert.deepEqual(access.get(), readonly);
  assert.equal(permissions.at(-1), false);
  assert.equal(fetchStatus.mock.callCount(), 3);
  // The kit has received the new context but has not sent its new menu yet.
  assert.equal(await invoke(original, "sort"), "blocked");
  assert.equal(fetchStatus.mock.callCount(), 3);
  const reduced = await publish(2, false);
  assert.equal(await invoke(reduced, "read"), "sent");
  assert.equal(await invoke(reduced, ":copy"), "sent");
  assert.deepEqual(calls, [
    { id: "read", revision: 2 },
    { id: ":copy", revision: 2 },
  ]);

  // A late writable reply cannot undo a concurrent permission refresh.
  status = active;
  await access.refresh();
  const restored = await publish(3, true);
  assert.equal(await invoke(restored, "sort"), "sent");
  const late = Promise.withResolvers();
  status = late.promise;
  const second = invoke(restored, "sort");
  await new Promise((resolve) => setImmediate(resolve));
  status = readonly;
  await access.refresh();
  const requests = fetchStatus.mock.callCount();
  late.resolve(active);
  assert.equal(await second, "blocked");
  assert.equal(fetchStatus.mock.callCount(), requests);
  assert.equal(calls.length, 3);
  assert.deepEqual(access.get(), readonly);
});
