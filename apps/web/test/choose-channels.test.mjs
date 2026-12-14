import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

async function until(predicate, label = "condition") {
  const end = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < end, `Timed out waiting for ${label}`);
    await delay(15);
  }
}

test("Agents Choose channels dialog lists visible channels, locks automatic ones, and saves chosenChannelIds", async (t) => {
  const dom = new JSDOM('<!doctype html><main id="app"></main>', {
    url: "http://localhost",
  });
  for (const key of [
    "window",
    "document",
    "location",
    "localStorage",
    "Element",
    "HTMLElement",
    "Node",
    "customElements",
    "getComputedStyle",
    "AbortController",
    "ResizeObserver",
    "MutationObserver",
    "DOMRect",
    "PointerEvent",
  ]) {
    if (dom.window[key] !== undefined) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        value: dom.window[key],
      });
    }
  }
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!globalThis.requestAnimationFrame) {
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  }
  if (!globalThis.cancelAnimationFrame) {
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const { userEvent } = await import("@testing-library/user-event");
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  let disposeRoot;
  t.after(async () => {
    disposeRoot?.();
    await vite.close();
    dom.window.close();
  });

  const { AgentSettings } = await vite.ssrLoadModule(
    "/src/features/local/agent-screens.tsx",
  );
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const host = document.getElementById("app");
  const root = createRoot(host);
  disposeRoot = () => {
    root.unmount();
    client.clear();
  };

  let chosen = [];
  const savedPayloads = [];
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:1234",
      token: "test-fixture",
    }),
  };

  t.mock.method(globalThis, "fetch", async (url, init) => {
    const command = new URL(url, location.origin).pathname.split("/").at(-1);
    const body = init?.body ? JSON.parse(init.body) : {};
    switch (command) {
      case "aiModel.list":
        return Response.json({ models: [] });
      case "cloudAgent.list":
        return Response.json({ agents: [], publicUrl: null });
      case "member.list":
        return Response.json({ members: [] });
      case "local.agent.workspaceFolder.get":
        return Response.json({
          path: "/fixture",
          displayPath: "/fixture",
          custom: false,
        });
      case "local.agent.cacheStatus":
        return Response.json({
          bytes: 4096,
          updatedAt: "2026-12-07T00:00:00.000Z",
          channels: ["ch-joined", ...chosen],
          chosenChannelIds: chosen,
          automaticChannelIds: ["ch-joined", "ch-used"],
          syncingChannelIds: [],
        });
      case "local.agent.cacheSetChosenChannels":
        savedPayloads.push(body);
        chosen = body.channelIds;
        return Response.json({
          chosenChannelIds: chosen,
          syncingChannelIds: [],
        });
      case "local.agent.projectStatus":
        return Response.json([]);
      case "local.agent.registrations.get":
        return Response.json({ agents: [], selected: null });
      case "local.agent.inspect":
        return Response.json({
          connectionId: body.harness,
          state: "signed_out",
          path: `/fixture/${body.harness}`,
          models: [],
        });
      case "channel.list":
        return Response.json([
          { id: "ch-joined", name: "general", projectId: null, joined: true },
          { id: "ch-used", name: "used-ai", projectId: null, joined: false },
          {
            id: "ch-open",
            name: "design-open",
            projectId: "proj-1",
            joined: false,
          },
        ]);
      case "projects.browse":
        return Response.json({
          projects: [{ id: "proj-1", name: "Project Alpha" }],
        });
      case "thread.listAgentRoots":
        return Response.json({ threads: [] });
      default:
        assert.fail(`Unexpected request: ${command}`);
    }
  });

  const workspace = { id: randomUUID(), name: "Agents QA" };
  const member = { id: randomUUID() };
  root.render(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AgentSettings, {
          session: { workspace, member },
          command: async (definition, input) =>
            (
              await fetch(`/api/commands/${definition.name}`, {
                method: "POST",
                body: JSON.stringify(input),
              })
            ).json(),
        }),
      ),
    ),
  );

  const findButton = (text) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === text,
    );

  await until(
    () => findButton("Choose channels") && host.textContent.includes("4 KB"),
    "Choose channels button and cacheStatus loaded",
  );
  assert.match(host.textContent, /Joined channels are cached automatically/);

  const user = userEvent.setup({ document });
  await user.click(findButton("Choose channels"));

  await until(
    () => document.querySelector('[data-slot="choose-channels-dialog"]'),
    "choose channels dialog",
  );
  const dialog = document.querySelector('[data-slot="choose-channels-dialog"]');
  await until(
    () => dialog.textContent.includes("design-open"),
    "channel rows loaded",
  );
  assert.match(dialog.textContent, /Channels for agents/);
  assert.match(dialog.textContent, /Project Alpha/);
  assert.match(dialog.textContent, /Workspace/);

  const items = [...dialog.querySelectorAll('[role="option"]')];
  const joinedRow = items.find((el) => el.textContent.includes("general"));
  const usedRow = items.find((el) => el.textContent.includes("used-ai"));
  const openRow = items.find((el) => el.textContent.includes("design-open"));
  assert.ok(joinedRow, "joined row rendered");
  assert.ok(usedRow, "used-ai row rendered");
  assert.ok(openRow, "open row rendered");
  assert.equal(joinedRow.getAttribute("aria-disabled"), "true");
  assert.equal(usedRow.getAttribute("aria-disabled"), "true");
  assert.notEqual(openRow.getAttribute("aria-disabled"), "true");

  await user.click(joinedRow);
  await user.click(usedRow);
  await user.click(openRow);
  await user.click(findButton("Save"));

  await until(() => savedPayloads.length === 1, "save call");
  assert.deepEqual(savedPayloads[0].channelIds, ["ch-open"]);
  await until(
    () => host.textContent.includes("1 more channel added"),
    "updated chosen channel count",
  );
});
