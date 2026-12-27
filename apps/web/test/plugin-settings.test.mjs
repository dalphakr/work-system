import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { displayOptions } from "../src/features/plugins/display-options.ts";

const options = [
  {
    key: "grid",
    label: "Grid",
    description: "Show grid lines.",
    default: true,
  },
  {
    key: "axes",
    label: "Axes",
    description: "Label both axes.",
    default: false,
  },
];
const plugin = {
  id: "installation",
  name: "plot",
  displayName: "Plot",
  source: "included",
  builtIn: true,
  status: "enabled",
  runOn: null,
  entrypoints: [{ type: "global", extensions: [] }],
  fileTypes: [],
  skills: [],
  tools: [],
  csp: {},
  releases: [],
  displayOptions: options,
};

test("plugin details and device preferences", async (t) => {
  const dom = new JSDOM("<main></main>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  for (const name of [
    "window",
    "document",
    "location",
    "localStorage",
    "Event",
    "MouseEvent",
    "Element",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "Node",
    "NodeFilter",
    "ShadowRoot",
    "MutationObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "customElements",
  ]) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: dom.window[name],
    });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { act, createElement: h } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  const root = createRoot(document.querySelector("main"));
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Infinity, staleTime: Infinity, retry: false },
    },
  });
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const { CustomAppsMenu, PluginDetails } = await vite.ssrLoadModule(
    "/src/features/plugins/catalog.tsx",
  );
  const render = async (
    overrides = {},
    member = "reader",
    screen = PluginDetails,
  ) => {
    const item = { ...plugin, ...overrides };
    const catalog = ["plugins", "workspace", member];
    const session = {
      workspace: { id: "workspace" },
      member: { id: member, role: "member" },
    };
    const location = {
      kind: "plugin-details",
      id: JSON.stringify(["installed", item.id]),
    };
    client.setQueryData([...catalog, "installed"], [item]);
    client.setQueryData([...catalog, "details", item.id], item);
    client.setQueryData(["account", "workspace", member, "me"], {
      preferences: {},
    });
    await act(async () => {
      root.render(
        h(QueryClientProvider, { client }, h(screen, { session, location })),
      );
    });
  };
  const all = (role) =>
    Array.from(document.querySelectorAll(`[role="${role}"]`));
  const tabs = () => all("tab").map((tab) => tab.textContent);
  const click = (element) => act(async () => element.click());
  const settings = () =>
    click(all("tab").find((tab) => tab.textContent === "Settings"));
  const checked = () =>
    all("switch").map((sw) => sw.getAttribute("aria-checked") === "true");
  const referencedText = (sw, name) =>
    document.getElementById(sw.getAttribute(name)).textContent;

  t.beforeEach(async () => {
    await act(async () => root.render(null));
    localStorage.clear();
  });

  await t.test(
    "the sidebar keeps the installation selected in details",
    async () => {
      await render(plugin, "reader", CustomAppsMenu);
      assert.equal(
        document.querySelector('[aria-current="page"]')?.textContent,
        plugin.displayName,
      );
    },
  );

  await t.test(
    "declared switches follow the same store as an open view",
    async (t) => {
      await render();
      assert.deepEqual(tabs(), ["Overview", "Settings"]);
      await settings();
      const [grid, axes] = all("switch");
      for (const [index, sw] of [grid, axes].entries()) {
        assert.equal(
          referencedText(sw, "aria-labelledby"),
          options[index].label,
        );
        assert.equal(
          referencedText(sw, "aria-describedby"),
          options[index].description,
        );
      }
      assert.deepEqual(checked(), [true, false]);
      const view = displayOptions("workspace", "reader", plugin.id, options);
      const updates = [];
      t.after(view.subscribe(() => updates.push(view.read())));
      await click(axes);
      await click(grid);
      assert.deepEqual(updates, [
        { grid: true, axes: true },
        { grid: false, axes: true },
      ]);
      assert.deepEqual(checked(), [false, true]);
      await click(all("tab")[0]);
      await settings();
      assert.deepEqual(checked(), [false, true]);
      await render({}, "another");
      assert.deepEqual(checked(), [true, false]);
      await render();
      assert.deepEqual(checked(), [false, true]);
      await act(async () => {
        view.set("grid", true);
      });
      assert.deepEqual(checked(), [true, true]);
    },
  );

  await t.test(
    "Text Editor follows another window and restores both defaults on reset",
    async () => {
      const manifest = JSON.parse(
        await readFile(
          new URL("../../../plugins/text-editor/plugin.json", import.meta.url),
          "utf8",
        ),
      );
      await render({
        name: manifest.name,
        displayName: manifest.interface.displayName,
        displayOptions: manifest.extensions["work-system"].displayOptions,
      });
      await settings();
      assert.deepEqual(checked(), [true, true]);
      assert.match(
        document.body.textContent,
        /Applies to your files on this device\./,
      );
      const [numbers, minimap] = all("switch");
      assert.equal(referencedText(numbers, "aria-labelledby"), "Line numbers");
      assert.equal(referencedText(minimap, "aria-labelledby"), "Minimap");
      const { userEvent } = await import("@testing-library/user-event");
      const user = userEvent.setup({ document });
      await act(async () => {
        minimap.focus();
        await user.keyboard("[Space]");
      });
      assert.deepEqual(checked(), [true, false]);
      const key = localStorage.key(0);
      assert.ok(key);
      await act(async () => {
        localStorage.setItem(
          key,
          JSON.stringify({ lineNumbers: false, minimap: true }),
        );
        window.dispatchEvent(new window.StorageEvent("storage", { key }));
      });
      assert.deepEqual(checked(), [false, true]);
      await act(async () => {
        localStorage.clear();
        window.dispatchEvent(new window.StorageEvent("storage", { key: null }));
      });
      assert.deepEqual(checked(), [true, true]);
    },
  );

  await t.test(
    "a failed write keeps the last saved value and reports the failure",
    async (t) => {
      await render({ id: "quota" });
      await settings();
      const storage = t.mock.method(window.Storage.prototype, "setItem", () => {
        throw new Error("Storage full");
      });
      await click(all("switch")[0]);
      assert.deepEqual(checked(), [true, false]);
      assert.match(all("alert")[0].textContent, /Couldn't save this setting/);
      storage.mock.restore();
      await click(all("switch")[0]);
      assert.deepEqual(checked(), [false, false]);
      assert.equal(all("alert").length, 0);
    },
  );

  await t.test(
    "personal switches do not grant management access or replace existing tabs",
    async () => {
      await render({ id: "empty", displayOptions: [] });
      assert.deepEqual(tabs(), ["Overview"]);
      const added = {
        id: "added",
        builtIn: false,
        source: "package",
        runOn: "server",
        envKeys: ["KEY"],
      };
      await render(added);
      assert.deepEqual(tabs(), ["Overview", "Releases", "Settings"]);
      await settings();
      assert.deepEqual(checked(), [true, false]);
      assert.doesNotMatch(
        document.body.textContent,
        /Environment variables|Remove plugin|Disable/,
      );
      await render({ ...added, id: "admin", canManage: true });
      assert.deepEqual(checked(), [true, false]);
      assert.match(document.body.textContent, /Environment variables/);
      assert.match(document.body.textContent, /Remove plugin/);
      await render({ ...added, id: "plain", displayOptions: undefined });
      assert.deepEqual(tabs(), ["Overview", "Releases"]);
      assert.equal(all("switch").length, 0);
      await render({
        ...added,
        id: "device",
        runOn: "device",
        displayOptions: undefined,
      });
      await settings();
      assert.match(document.body.textContent, /Your values/);
      assert.doesNotMatch(
        document.body.textContent,
        /Your settings|Remove plugin/,
      );
    },
  );
});
