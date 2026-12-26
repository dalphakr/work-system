import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

const entry = {
  name: "slides",
  displayName: "Slides",
  description: "Edit presentations",
  extensions: ["deck", "pptx", "svg", "pdf", "png", "jpg"],
  editable: ["deck"],
  conditional: ["pptx"],
  category: "Documents",
  size: 65536,
  version: "1.0.0",
  sha256: "a".repeat(64),
};
const metadata = {
  name: entry.name,
  displayName: entry.displayName,
  version: entry.version,
  source: "package",
  packageHash: entry.sha256,
  runOn: null,
  entrypoints: [{ type: "global", extensions: [] }],
  menu: [],
  csp: {},
  fileTypes: entry.extensions.map((extension) => ({
    extension,
    name: extension,
  })),
  envKeys: [],
  skillCount: 1,
};

const get = (selector) => document.querySelector(selector);
const dialog = () => get('[role="dialog"]');
const search = () => get('[aria-label="Search plugins or file types"]');
const install = () => get('[aria-label="Install Slides"]');
const controls = (selector) =>
  Array.from(document.querySelectorAll(selector)).filter(
    (node) => !node.closest("[hidden]"),
  );
const button = (label) =>
  controls("button").find((node) => node.textContent === label);
const tabs = () => controls('[role="tab"]');
const projectValue = () =>
  get('[role="tabpanel"]:not([hidden]) [data-slot="select-value"]');
const active = () => get('[role="tab"][aria-selected="true"]')?.textContent;
async function until(condition) {
  const end = Date.now() + 3000;
  while (!condition()) {
    assert.ok(
      Date.now() < end,
      `Waiting for ${condition}: ${document.body.textContent}`,
    );
    await delay(10);
  }
}

test("Add plugin", async (t) => {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "location",
    "localStorage",
    "Element",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLButtonElement",
    "Node",
    "ShadowRoot",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "getComputedStyle",
    "customElements",
    "AbortController",
    "DOMRect",
    "PointerEvent",
    "NodeFilter",
    "Event",
  ])
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  const { createElement: h } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider, onlineManager } = await import(
    "@tanstack/react-query"
  );
  const { userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup({ document });
  async function chooseOption(label) {
    // The select mounts its options before positioning the popup for clicks.
    const option = () =>
      controls('[role="option"]').find((node) => node.textContent === label);
    await until(
      () => option() && getComputedStyle(option()).pointerEvents !== "none",
    );
    await user.click(option());
  }
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  t.after(async () => {
    await vite.close();
    dom.window.close();
  });
  const { InstallPlugin } = await vite.ssrLoadModule(
    "/src/features/plugins/install-dialog.tsx",
  );
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "/api/commands/plugin.list");
    return Response.json({
      plugins: [],
      serverPlugins: { available: false, reason: "Device only" },
    });
  });

  async function open(t, overrides = {}, installed = []) {
    const client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Infinity, retry: false },
        mutations: { gcTime: Infinity },
      },
    });
    const key = ["plugins", "workspace", "member"];
    client.setQueryData([...key, "installed"], installed);
    const root = createRoot(get("main"));
    t.after(() => {
      root.unmount();
      client.clear();
      onlineManager.setOnline(true);
    });
    const calls = [];
    const onAdded = t.mock.fn();
    const onViewPlugin = t.mock.fn();
    const close = t.mock.fn(() => root.render(null));
    const handlers = {
      "plugin.browse": () => ({ plugins: [entry] }),
      "projects.browse": () => ({
        projects: [{ id: "one", name: "Project A" }],
      }),
      "plugin.listCandidates": () => ({ paths: ["", "apps/slides"] }),
      "plugin.inspect": () => metadata,
      "plugin.add": () => ({ ...metadata, id: "added" }),
      ...overrides,
    };
    const command = async ({ name }, input, signal) => {
      calls.push({ name, input, signal });
      assert.ok(handlers[name], `Unexpected command ${name}`);
      return handlers[name](input, signal);
    };
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(InstallPlugin, {
          session: {
            workspace: { id: "workspace", name: "Workspace" },
            member: { id: "member" },
          },
          command,
          close,
          onAdded,
          onViewPlugin,
        }),
      ),
    );
    await until(dialog);
    return { calls, onAdded, onViewPlugin, close, client, key };
  }

  await t.test(
    "one dialog keeps search, category, package and MCP drafts across source changes and Back",
    async (t) => {
      const { calls, onAdded } = await open(t);
      const original = dialog();
      const field = search();
      await until(() => install() && document.activeElement === field);
      assert.equal(get("h2").textContent, "Add plugin");
      const header = get('[data-slot="dialog-header"]');
      const list = header.querySelector('[role="tablist"]');
      assert.equal(list.dataset.variant, "line");
      assert.deepEqual(
        tabs().map((tab) => tab.textContent),
        ["Browse plugins", "Project folder", "Package", "MCP server"],
      );
      assert.equal(active(), "Browse plugins");
      assert.equal(button("Continue"), undefined);
      assert.deepEqual(
        calls.map((c) => c.name),
        ["plugin.browse"],
      );
      await user.type(field, ".pptx");
      assert.match(dialog().textContent, /Conditional editing .pptx/);
      await user.click(get('[aria-label="Category"]'));
      await chooseOption("Documents");
      await until(() =>
        get('[aria-label="Category"]').textContent.includes("Documents"),
      );
      await user.click(button("Package"));
      const file = new File(["data"], "slides.zip");
      const drop = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });
      get('[aria-label="Package file"]').dispatchEvent(drop);
      await until(() => !button("Continue").disabled);
      await user.click(button("MCP server"));
      const url = "https://calendar.example/mcp";
      await user.type(get('input[type="url"]'), url);
      await user.click(button("Package"));
      assert.match(dialog().textContent, /slides.zip/);
      await user.click(button("MCP server"));
      assert.equal(get('input[type="url"]').value, url);
      await user.click(button("Browse plugins"));
      assert.equal(search(), field);
      assert.equal(field.value, ".pptx");
      assert.match(get('[aria-label="Category"]').textContent, /Documents/);
      assert.equal(dialog(), original);
      assert.equal(get('[role="tablist"]'), list);
      const trigger = install();
      await user.click(trigger);
      await until(() => button("Back"));
      assert.equal(tabs().length, 0);
      assert.equal(document.activeElement, get("h2"));
      assert.equal(get("h2").textContent, "Add Slides");
      assert.match(
        get("summary").textContent,
        /6 formats including read-only imports/,
      );
      assert.equal(button("Add").disabled, false);
      assert.equal(
        calls.some((c) => c.name === "plugin.add"),
        false,
      );
      await user.click(button("Back"));
      await until(() => document.activeElement === trigger);
      assert.equal(active(), "Browse plugins");
      assert.equal(search(), field);
      assert.equal(dialog(), original);
      assert.equal(
        document.querySelectorAll('[data-slot="dialog-overlay"]').length,
        1,
      );
      await user.click(trigger);
      await until(() => button("Add"));
      await user.click(button("Add"));
      await until(() => onAdded.mock.callCount() === 1);
      assert.deepEqual(
        calls
          .filter((call) => call.name === "plugin.add")
          .map((call) => call.input),
        [
          {
            source: "directory",
            name: entry.name,
            packageHash: entry.sha256,
            env: {},
          },
        ],
      );
    },
  );

  await t.test(
    "arrow keys, End and Home activate the focused tab without replacing the header",
    async (t) => {
      await open(t);
      await until(() => document.activeElement === search());
      const browse = button("Browse plugins");
      await user.tab({ shift: true });
      assert.equal(document.activeElement, browse);
      await user.keyboard("{ArrowRight}");
      await until(() => active() === "Project folder");
      assert.equal(projectValue().textContent, "Select a project");
      await user.keyboard("{End}");
      await until(() => active() === "MCP server");
      await user.keyboard("{Home}");
      await until(() => active() === "Browse plugins");
      assert.equal(document.activeElement, browse);
      await user.keyboard("{Enter}{Enter}");
      assert.equal(controls('[role="dialog"]').length, 1);
    },
  );

  await t.test(
    "a denied directory leaves the project picker usable and preserves its choice",
    async (t) => {
      await open(t, {
        "plugin.browse": () => {
          throw new CommandError("forbidden", "Directory access denied.", 403);
        },
      });
      await until(
        () =>
          active() === "Project folder" &&
          document.activeElement === button("Project folder"),
      );
      assert.deepEqual(
        tabs().map((tab) => tab.textContent),
        ["Project folder", "Package", "MCP server"],
      );
      assert.equal(projectValue().textContent, "Select a project");
      assert.ok(get('[placeholder="Search folders"]').disabled);
      await user.click(projectValue());
      await chooseOption("Project A");
      await until(() => projectValue().textContent === "Project A");
      await user.click(button("Package"));
      await user.click(button("Project folder"));
      assert.equal(projectValue().textContent, "Project A");
      assert.equal(get('[placeholder="Search folders"]').disabled, false);
      assert.ok(button("Continue").disabled);
    },
  );

  await t.test(
    "Escape returns focus to a remounted Add plugin button or the Apps rail",
    async (t) => {
      const main = get("main");
      const sidebar = document.createElement("aside");
      sidebar.className = "ws-side";
      const rail = document.createElement("button");
      rail.dataset.appId = "custom-apps";
      main.before(sidebar);
      sidebar.append(rail, main);
      t.after(() => {
        sidebar.after(main);
        sidebar.remove();
      });
      for (const restored of [true, false]) {
        await t.test(restored ? "remounted" : "collapsed", async (t) => {
          const original = document.createElement("button");
          original.dataset.addPlugin = "";
          sidebar.append(original);
          original.focus();
          await open(t);
          await until(() => document.activeElement === search());
          original.remove();
          const current = original.cloneNode();
          if (restored) {
            sidebar.append(current);
            t.mock.method(current, "getClientRects", () => [
              new DOMRect(0, 0, 100, 28),
            ]);
          }
          await user.click(button("MCP server"));
          await user.keyboard("{Escape}");
          await until(
            () =>
              !dialog() &&
              document.activeElement === (restored ? current : rail),
          );
          current.remove();
        });
      }
    },
  );

  await t.test(
    "inspection locks all sources, Escape aborts it and a late response cannot add",
    async (t) => {
      const response = Promise.withResolvers();
      const { calls, close } = await open(t, {
        "plugin.inspect": () => response.promise,
      });
      await until(install);
      await user.click(install());
      await until(() => install().disabled);
      assert.equal(tabs().length, 4);
      assert.ok(
        tabs().every((tab) => tab.getAttribute("aria-disabled") === "true"),
      );
      await user.click(button("Package"));
      assert.equal(active(), "Browse plugins");
      const signal = calls.at(-1).signal;
      await user.keyboard("{Escape}");
      await until(() => signal.aborted && !dialog());
      response.resolve(metadata);
      await delay(10);
      assert.equal(close.mock.callCount(), 1);
      assert.equal(
        calls.some((c) => c.name === "plugin.add"),
        false,
      );
    },
  );
});
