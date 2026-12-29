import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  selectedPaneLayout,
  tabletLayout,
  tabletViewport,
} from "../src/ipad/shell.ts";
import { activeTab, focus, fresh, navigate, serialize } from "../src/layout.ts";
import { unreadFrames, visibleFrames } from "../src/unread.ts";

test("the iPad rail folds for a two-column split and releases its space on exit", () => {
  for (const [width, height, split, columns, inset, pane] of [
    [1194, 790, false, false, 300, 890],
    [1194, 790, true, true, 60, 563],
    [1366, 980, true, true, 300, 529],
    [1268, 900, true, true, 300, 480],
    [1267, 900, true, true, 60, 599.5],
    [1028, 744, true, true, 60, 480],
    [1027, 744, true, false, 300, 723],
    [1024, 1366, true, false, 300, 720],
    [834, 1150, true, false, 60, 770],
    [710, 816, true, false, 60, 646],
    [544, 800, false, false, 60, 480],
    [543, 800, false, false, 4, 535],
    [480, 790, true, false, 4, 472],
  ]) {
    const layout = tabletLayout(width, height, split);
    const left = !layout.narrow ? 300 : layout.railFits ? 60 : 4;
    assert.equal(split && layout.columns, columns);
    assert.equal(left, inset);
    assert.equal(columns ? (width - left - 8) / 2 : width - left - 4, pane);
    if (columns && !layout.narrow)
      assert.equal(width - layout.sidebarLimit, 968);
    assert.equal(layout.singlePane, false);
  }
});

test("the keyboard guide and visual viewport only reduce available height once", (t) => {
  const visualViewport = { height: 490, scale: 1 };
  globalThis.window = { innerWidth: 710, innerHeight: 816, visualViewport };
  t.after(() => {
    delete globalThis.window;
  });
  assert.equal(tabletViewport().height, 490);
  window.innerHeight = 490;
  assert.equal(tabletViewport().height, 490);
  visualViewport.height = 816;
  assert.equal(tabletViewport().height, 490);
  visualViewport.height = 245;
  visualViewport.scale = 2;
  assert.equal(tabletViewport().height, 490);
  assert.equal(tabletLayout(710, 490, true).singlePane, true);
  assert.equal(tabletLayout(480, 532, true).singlePane, true);
  assert.equal(tabletLayout(710, 740, true).singlePane, false);
  assert.equal(tabletLayout(1194, 530, true).singlePane, false);
});

test("short stacks hide only the unselected pane and its Drawer from notification delivery", () => {
  const state = fresh({ kind: "channel", id: "launch" });
  const channel = state.focus;
  navigate(state, channel, { kind: "thread", id: "post" }, { target: "split" });
  const reply = state.focus;
  navigate(
    state,
    reply,
    { kind: "thread", id: "context" },
    { target: "drawer" },
  );
  const drawer = state.focus;
  const tab = activeTab(state);
  const before = serialize(state);
  const shown = selectedPaneLayout(state, tab);
  assert.deepEqual([...visibleFrames(shown)], [reply, drawer]);
  assert.deepEqual(
    [...unreadFrames(shown, { unreadChannelIds: ["launch"] })],
    [channel],
  );
  assert.equal(serialize(state), before);
  focus(state, channel);
  assert.deepEqual(
    [...visibleFrames(selectedPaneLayout(state, tab))],
    [channel],
  );
  assert.deepEqual([...visibleFrames(state)], [channel, reply, drawer]);
});

test("tablet navigation keeps Agents, Models, Activity and built-ins without installation or local runner controls", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { TabletAgentNavigation } = await vite.ssrLoadModule(
    "/src/ipad/shell-navigation.tsx",
  );
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  t.after(() => client.clear());
  const session = { workspace: { id: "workspace" }, member: { id: "viewer" } };
  client.setQueryData(["agent-activity", "workspace", "viewer", "active"], {
    runs: [
      { state: "waiting_approval", pendingApprovals: 3, pendingInputs: 1 },
      { state: "waiting_input", pendingApprovals: 0, pendingInputs: 2 },
      { state: "running", pendingApprovals: 0, pendingInputs: 0 },
    ],
  });
  client.setQueryData(["account", "workspace", "viewer", "models"], {
    models: [{ status: "needs_attention" }],
  });
  const agentMenu = renderToStaticMarkup(
    h(
      QueryClientProvider,
      { client },
      h(TabletAgentNavigation, {
        session,
        location: { kind: "agent-activity" },
      }),
    ),
  );
  const buttons = Array.from(
    JSDOM.fragment(agentMenu).querySelectorAll("button"),
  );
  assert.deepEqual(
    buttons.map((button) => button.textContent.trim()),
    ["Agents", "Models1", "Activity2"],
  );
  assert.equal(buttons[2].getAttribute("aria-current"), "page");
  assert.doesNotMatch(agentMenu, /Local|Add agent|Agent conversations/);
  const { BuiltInAppsOnly, CustomAppsMenu } = await vite.ssrLoadModule(
    fileURLToPath(
      new URL(
        "../../../packages/ui/src/patterns/plugin/custom-apps-menu.tsx",
        import.meta.url,
      ),
    ),
  );
  const plugin = {
    id: "text",
    name: "text-editor",
    displayName: "Text Editor",
    source: "included",
    status: "enabled",
    description: "Edit text",
    hasHome: true,
    pinned: true,
  };
  function render(value, state, plugins) {
    return renderToStaticMarkup(
      h(
        BuiltInAppsOnly,
        { value },
        h(CustomAppsMenu, {
          state,
          plugins,
          client: "desktop",
          onRetry: () => {},
          onAddPlugin: () => {},
        }),
      ),
    );
  }
  const rows = [
    plugin,
    { ...plugin, id: "other", source: "remote", displayName: "External" },
  ];
  for (const html of [
    render(true, "loading", []),
    render(true, "error", []),
    render(true, "ready", []),
    render(true, "ready", rows),
  ]) {
    assert.doesNotMatch(
      html,
      /Add to Apps|Add plugin|No plugins added|External|data-add-plugin/,
    );
  }
  assert.match(render(true, "ready", rows), /Text Editor/);
  assert.match(
    render(true, "ready", rows),
    /aria-label="Actions for Text Editor"/,
  );
  assert.doesNotMatch(
    render(false, "ready", rows),
    /aria-label="Actions for Text Editor"/,
  );
  assert.match(render(true, "error", []), /Try again/);
  assert.match(render(false, "ready", [plugin]), /Add to Apps/);
  assert.match(render(false, "ready", rows), /External/);
});

test("tablet Files exposes Git and file creation controls without changing desktop actions", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { ProjectFilesMenu } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/files/project-files-menu",
  );
  const project = {
    id: "project",
    name: "Dashboard",
    key: "DSH",
    branch: "main",
    source: "local",
  };
  function menu(tablet) {
    return JSDOM.fragment(
      renderToStaticMarkup(
        h(ProjectFilesMenu, {
          projects: [project],
          projectId: project.id,
          client: "desktop",
          tablet,
          state: "loading",
          filter: "",
          paths: [],
          expandedPaths: [],
          onOpenRepository: () => {},
        }),
      ),
    );
  }
  const mobile = menu(true),
    desktop = menu(false);
  assert.ok(mobile.querySelector('button[aria-label="Folder actions"]'));
  assert.ok(mobile.querySelector('button[aria-label="New file"]'));
  assert.ok(mobile.querySelector('[data-slot="file-tree-skeleton"] > .h-11'));
  assert.ok(!desktop.querySelector('button[aria-label="Folder actions"]'));
  assert.ok(desktop.querySelector('button[aria-label="New folder"]'));
  assert.ok(desktop.querySelector('button[aria-label="Refresh"]'));
  assert.ok(desktop.querySelector('[data-slot="file-tree-skeleton"] > .h-8'));
});
