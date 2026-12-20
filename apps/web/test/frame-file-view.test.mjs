import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { createElement as h } from "react";
import { createServer } from "vite";
import { fileLoc, fileTargets } from "../src/features/local/file-navigation.ts";
import {
  decodePlugin,
  pluginLocation,
} from "../src/features/plugins/location.ts";
import {
  activeTab,
  current,
  fresh,
  jump,
  navigate,
  restore,
  serialize,
} from "../src/layout.ts";

const session = {
  workspace: { id: "workspace", name: "Workspace" },
  member: { id: "member", name: "Member", active: true },
};
const target = {
  source: "installed",
  pluginId: "chosen",
  entrypoint: "file",
  projectId: "project",
  fileSource: "local",
  filePath: "Docs/서울 Campaign.docx",
};
const fileName = "서울 Campaign.docx";

async function fixture(t) {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "http://localhost",
  });
  dom.window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:43210",
      token: "fixture",
    }),
  };
  for (const key of [
    "window",
    "document",
    "location",
    "Element",
    "HTMLElement",
    "Node",
    "CustomEvent",
    "customElements",
    "getComputedStyle",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    appType: "custom",
    logLevel: "error",
    plugins: [
      {
        name: "capture-file-view-events",
        enforce: "pre",
        load(id) {
          if (id.endsWith("/features/plugins/bridge.ts"))
            return `
          export let events, access;
          export function mountBridge(frame, target, view, callbacks) {
            events = callbacks;
            access = view.access;
            return { dispose() { events = undefined; }, setPath() {} };
          }`;
        },
      },
    ],
  });
  const root = createRoot(document.querySelector("main"));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const { PluginSurface } = await vite.ssrLoadModule(
    "/src/features/plugins/view.tsx",
  );
  const { FrameNavigation } = await vite.ssrLoadModule(
    "/src/location-link.tsx",
  );
  const bridge = await vite.ssrLoadModule("/src/features/plugins/bridge.ts");
  client.setQueryData(["account", "workspace", "member", "me"], session);
  client.setQueryData(
    ["plugins", "workspace", "member", "installed"],
    [
      {
        id: target.pluginId,
        name: "chosen",
        displayName: "Chosen",
        status: "enabled",
        activeReleaseId: "release",
        runOn: null,
        fileTypes: [{ extension: "docx", kind: "file" }],
        entrypoints: [{ type: "file", extensions: ["docx"] }],
      },
    ],
  );
  t.mock.method(globalThis, "fetch", async (address, init) => {
    const url = String(address);
    if (url.endsWith("/local.plugin.listDev"))
      return Response.json({ plugins: [] });
    if (url.endsWith("/local.getStatus"))
      return Response.json({ folderPath: "/fixture", branch: "main" });
    const input = JSON.parse(init.body);
    if (url.endsWith("/plugin.open"))
      return Response.json({
        viewId: "grant",
        pluginId: input.pluginId,
        releaseId: "release",
        entrypoint: input.entrypoint,
        toolName: null,
        input: {},
        result: null,
        resource: { uri: "ui://chosen/file", mimeType: "text/html", text: "" },
        csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
        hostContext: {
          ...session,
          path: input.path,
          file: {
            projectId: input.projectId,
            path: input.filePath,
            name: fileName,
            resourceUri: `ws-file://project/Docs/${encodeURIComponent(fileName)}`,
            writable: input.fileSource === "local",
            ref: input.ref,
          },
        },
      });
    if (url.endsWith("/plugin.viewStatus"))
      return Response.json({
        state: "active",
        writable: true,
        canComment: true,
        attachment: false,
      });
    return Response.json({ ok: true });
  });
  async function render(state, source, address = target) {
    const go = (place, options) =>
      navigate(state, source, place, options, { "main.file": "drawer" });
    flushSync(() =>
      root.render(
        h(
          QueryClientProvider,
          { client },
          h(
            FrameNavigation.Provider,
            {
              value: {
                navigate: go,
                drawer: false,
                pluginContext: { layout: state, frameId: source },
              },
            },
            h(PluginSurface, {
              key: pluginLocation(address).id,
              target: address,
              session,
              navigate: go,
              widget: false,
              frameHasHeader: true,
            }),
          ),
        ),
      ),
    );
    for (let i = 0; i < 100 && !bridge.events; i++) await wait(10);
    assert.ok(bridge.events, document.body.textContent);
    return bridge;
  }
  return render;
}

test("an installed File opens a new view in the shell, retaining its source and independent history", async (t) => {
  const render = await fixture(t);
  const state = fresh(pluginLocation(target, fileName));
  const source = state.focus;
  const { events } = await render(state, source);
  const left = current(state.frames[source]);
  left.widgetState = { selection: 2 };
  events.openFileView("split");
  const right = state.focus;
  assert.notEqual(right, source);
  assert.deepEqual(activeTab(state).panes, [source, right]);
  assert.deepEqual(decodePlugin(current(state.frames[right])), target);
  assert.equal(current(state.frames[right]).widgetState, undefined);
  assert.deepEqual(left.widgetState, { selection: 2 });
  await render(state, source);
  events.openFileView("split");
  assert.equal(state.frames[right].entries.length, 1);
  events.openFileView("tab");
  assert.equal(state.tabs.length, 2);
  assert.equal(state.tabs[1].selected, state.focus);
  assert.deepEqual(decodePlugin(current(state.frames[state.focus])), target);
  const saved = restore(serialize(state));
  assert.deepEqual(saved.tabs[0].panes, [source, right]);
  assert.deepEqual(decodePlugin(current(saved.frames[right])), target);

  await t.test(
    "a different file can be compared and its pending editor can veto replacement",
    async () => {
      const other = fileLoc(target.projectId, "Docs/Other.docx");
      navigate(state, state.focus, other, {
        element: "file",
        target: fileTargets.get("open-in-split-view"),
      });
      const otherPane = state.focus;
      const owner = activeTab(state).panes[0];
      await render(state, owner);
      assert.deepEqual(decodePlugin(current(state.frames[owner])), target);
      const guard = (event) => {
        assert.equal(event.detail.frameId, otherPane);
        event.preventDefault();
        event.detail.cancel();
      };
      document.addEventListener("work-system:before-close-frame", guard, {
        once: true,
      });
      events.openFileView("split");
      assert.equal(current(state.frames[otherPane]).id, other.id);
      events.openFileView("split");
      assert.deepEqual(decodePlugin(current(state.frames[otherPane])), target);
      jump(state, otherPane, 0);
      assert.equal(current(state.frames[otherPane]).id, other.id);
      jump(state, otherPane, 1);
      assert.deepEqual(decodePlugin(current(state.frames[otherPane])), target);
    },
  );

  await t.test(
    "a delayed save cannot replace a new destination or its Drawer",
    async () => {
      const view = fresh(pluginLocation(target));
      const from = view.focus;
      const other = fileLoc(target.projectId, "Other.docx");
      navigate(view, from, other, { target: "split" });
      const peer = view.focus;
      navigate(
        view,
        peer,
        { kind: "thread", id: "reply" },
        { target: "drawer" },
      );
      const drawer = view.focus;
      const stopped = [];
      let approve;
      function guard(event) {
        stopped.push(event.detail.frameId);
        if (event.detail.frameId === drawer) {
          event.preventDefault();
          approve = event.detail.close;
        }
      }
      document.addEventListener("work-system:before-close-frame", guard);
      await render(view, from);
      events.openFileView("split");
      assert.deepEqual(stopped, [peer, drawer]);
      assert.equal(current(view.frames[peer]).id, other.id);
      const next = structuredClone(view);
      navigate(next, peer, fileLoc(target.projectId, "New.docx"), {
        target: "current",
      });
      await render(next, from);
      approve();
      document.removeEventListener("work-system:before-close-frame", guard);
      assert.equal(current(view.frames[peer]).id, other.id);
      assert.equal(current(next.frames[peer]).title, "New.docx");
    },
  );

  await t.test(
    "Split right never replaces the invoking right frame at a direct File address",
    async () => {
      const view = fresh({ kind: "channel", id: "general" });
      const direct = fileLoc(target.projectId, target.filePath);
      navigate(view, view.focus, direct, { target: "split" });
      const right = await render(view, view.focus);
      assert.equal(right.events.canSplitRight, false);
      events.openFileView("split");
      assert.equal(current(view.frames[view.focus]).id, direct.id);
      assert.equal(view.frames[view.focus].entries.length, 1);
    },
  );

  await t.test(
    "remote views in overlays retain their source and a revoked grant cannot reopen",
    async () => {
      const remote = { ...target, fileSource: "remote" };
      for (const placement of ["floating", "drawer"]) {
        const view = fresh({ kind: "channel", id: "general" });
        navigate(view, view.focus, pluginLocation(remote), {
          target: placement,
        });
        const { events, access } = await render(view, view.focus, remote);
        events.openFileView("split");
        assert.deepEqual(
          decodePlugin(current(view.frames[view.focus])),
          remote,
        );
        if (placement === "drawer") {
          access.revoke();
          events.openFileView("tab");
          assert.equal(view.tabs.length, 1);
        }
      }
    },
  );
});
