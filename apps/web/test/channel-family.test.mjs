import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("the mounted channel details show the reader's current descendants after a main channel change", async (t) => {
  const dom = new JSDOM('<!doctype html><main id="root"></main>', {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "HTMLElement",
    "Element",
    "Node",
    "ShadowRoot",
    "getComputedStyle",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  const client = new QueryClient();
  const root = createRoot(document.getElementById("root"));
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const { ChannelDetails, channelFamily } = await vite.ssrLoadModule(
    "/src/features/conversations/channel-dialogs.tsx",
  );
  const room = {
    id: "r",
    projectId: "p",
    type: "project",
    name: "Docs",
    folderPath: "docs",
    description: "Test",
    isMain: true,
  };
  const api = { id: "a", name: "API" },
    deep = { id: "b", name: "Nested docs" },
    parent = { id: "c", name: "General" };
  const render = (children) => {
    const current = { ...room, projectFamily: { parents: [parent], children } };
    root.render(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(ChannelDetails, {
          session: { member: { id: "m" }, workspace: { id: "w" } },
          room: current,
          onOpenChange() {},
          info: {
            ...channelFamily(current, []),
            createdBy: "Owner",
            createdAt: "Today",
          },
        }),
      ),
    );
  };
  const dialog = () => document.querySelector('[role="dialog"]');
  async function until(check) {
    const end = Date.now() + 3500;
    while (!check()) {
      assert.ok(Date.now() < end);
      await delay(10);
    }
  }
  render([api, deep]);
  await until(() => dialog()?.textContent.includes("API, Nested docs"));
  assert.match(dialog().textContent, /General/);
  render([]);
  await until(() => dialog() && !dialog().textContent.includes("Nested docs"));
  assert.doesNotMatch(dialog().textContent, /Sub-channels/);
  assert.deepEqual(
    channelFamily(room, [
      room,
      { ...room, id: "a", name: "API", folderPath: "docs/api" },
      { ...room, id: "b", name: "Nested docs", folderPath: "docs/api/v1" },
    ]).subChannels,
    ["API", "Nested docs"],
  );
});
