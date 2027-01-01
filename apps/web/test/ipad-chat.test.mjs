import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { act, createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

async function tablet(t) {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    mode: "ipad",
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  t.after(() => server.close());
  return server;
}

test("the opening New divider follows late issue growth until the reader scrolls or focuses", async (t) => {
  const server = await tablet(t);
  const { useTabletReadingAnchor } =
    await server.ssrLoadModule("/src/ipad/chat.ts");
  const dom = new JSDOM(`<main>
    <div data-slot="thread-list"><div class="thread-posts">
      <div data-slot="unread-boundary"><span>New</span></div><article></article>
    </div></div>
    <div data-ipad-composer><input></div>
  </main><div id="mount"></div>`);
  const { window } = dom;
  const { document } = window;
  const watched = new Map();
  globalThis.window = window;
  globalThis.document = document;
  globalThis.Element = window.Element;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class {
    constructor(resize) {
      this.resize = resize;
    }
    observe(target) {
      watched.set(target, this.resize);
    }
    disconnect() {
      watched.clear();
    }
  };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.querySelector("#mount"));
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.Element;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.ResizeObserver;
  });
  const pane = document.querySelector("main");
  const stack = pane.querySelector(".thread-posts");
  const list = stack.parentElement;
  const marker = stack.firstElementChild;
  const input = pane.querySelector("input");
  Object.defineProperty(list, "clientHeight", { value: 503 });
  Object.defineProperty(marker, "offsetHeight", { value: 24 });
  list.getBoundingClientRect = () => ({ top: 97, bottom: 600 });
  let top = 126;
  marker.getBoundingClientRect = () => ({ top, bottom: top + 24 });
  const scrolls = [];
  marker.scrollIntoView = (options) => scrolls.push(options);
  function Opening() {
    useTabletReadingAnchor({ current: pane }, undefined, { current: marker });
    return null;
  }
  await act(() => root.render(h(Opening)));
  watched.get(stack)();
  assert.deepEqual(scrolls, []);
  // The issue card grows from 0 to 50 px without resizing the scrollport.
  top -= 50;
  watched.get(stack)();
  assert.deepEqual(scrolls, [{ block: "start" }]);
  assert.ok(watched.has(list));
  list.dispatchEvent(new window.Event("touchmove"));
  assert.equal(watched.size, 0);
  await act(() => root.render(h(Opening, { key: "arrival" })));
  stack.append(document.createElement("article"));
  watched.get(stack)();
  assert.equal(watched.size, 0);
  await act(() => root.render(h(Opening, { key: "focus" })));
  assert.ok(watched.has(stack));
  input.focus();
  assert.equal(watched.size, 0);
  assert.equal(document.activeElement, input);
  assert.equal(scrolls.length, 1);
});

test("the tablet uses the desktop composer and server activity without device controls", async (t) => {
  const server = await tablet(t);
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Infinity, staleTime: Infinity, retry: false },
    },
  });
  t.after(() => client.clear());
  const { isIPad } = await server.ssrLoadModule("/src/ipad/platform.ts");
  assert.equal(isIPad(), true);
  const { ComposerContext } = await server.ssrLoadModule(
    "@work-system/ui/patterns/composer/composer-context",
  );
  const context = (props) =>
    renderToStaticMarkup(h(ComposerContext, { context: "thread", ...props }));
  const reason = "Issues can only be created in project channels";
  const draft = context({ tablet: true, issueDisabled: reason });
  const types = JSDOM.fragment(draft).querySelector(
    '[role="tablist"][aria-label="Message type"]',
  );
  assert.ok(types);
  assert.equal(types.textContent, "");
  assert.equal(types.querySelectorAll('[role="tab"] > svg').length, 2);
  const [thread, issue] = types.querySelectorAll('[role="tab"]');
  assert.equal(thread.getAttribute("aria-label"), "Thread");
  assert.equal(thread.getAttribute("aria-selected"), "true");
  assert.equal(issue.getAttribute("aria-label"), "Issue");
  assert.equal(issue.getAttribute("aria-disabled"), "true");
  assert.equal(issue.getAttribute("aria-description"), reason);
  assert.doesNotMatch(draft, /Set up agent|Write with AI|Writing mode/);
  const table = JSDOM.fragment(
    context({ context: "data-channel", tablet: true }),
  );
  const tableIssue = table.querySelector('[role="tab"][aria-label="Issue"]');
  assert.equal(tableIssue.getAttribute("aria-disabled"), "true");
  assert.match(tableIssue.getAttribute("aria-description"), /project channel/);
  assert.match(
    context({ tablet: true, compose: "issue" }),
    /composer-issue-fields/,
  );
  assert.match(context({}), /Write with AI/);

  await t.test(
    "server edits and device connection actions have separate permissions",
    async () => {
      const { ModelsScreen } = await server.ssrLoadModule(
        "@work-system/ui/screens/ai-models/models-screen",
      );
      function controls(permissions) {
        const personal = [
          {
            id: "personal",
            provider: "OpenAI",
            method: "api_key",
            status: { state: "needs_credentials" },
            models: [
              {
                id: "model",
                alias: "Alpha",
                modelId: "model",
                enabled: true,
                efforts: [],
              },
            ],
            limits: [],
            permissions: {
              canEdit: true,
              canRemove: true,
              canChangeScope: false,
              ...permissions,
            },
          },
        ];
        const doc = JSDOM.fragment(
          renderToStaticMarkup(
            h(ModelsScreen, {
              defaultOpenIds: ["personal"],
              content: { state: "ready", personal, workspace: [] },
            }),
          ),
        );
        const toggle = doc.querySelector('[aria-label="Use Alpha"]');
        assert.ok(toggle);
        return {
          credentials: doc.textContent.includes("Enter key"),
          alias: !!doc.querySelector('[aria-label="Alias, Alpha"]'),
          toggle: !toggle.matches(
            ':disabled,[aria-disabled="true"],[data-disabled]',
          ),
        };
      }
      assert.deepEqual(controls({}), {
        credentials: true,
        alias: true,
        toggle: true,
      });
      assert.deepEqual(controls({ canManageConnection: false }), {
        credentials: false,
        alias: true,
        toggle: true,
      });
      assert.deepEqual(
        controls({ canEdit: false, canManageConnection: true }),
        { credentials: false, alias: false, toggle: false },
      );
    },
  );

  const { AgentActivity } = await server.ssrLoadModule(
    "/src/features/local/agent-activity.tsx",
  );
  const render = (memberId) =>
    renderToStaticMarkup(
      h(
        QueryClientProvider,
        { client },
        h(AgentActivity, {
          session: { workspace: { id: "ws" }, member: { id: memberId } },
          placement: "main",
        }),
      ),
    );
  const run = {
    title: "Check new totals",
    promptPreview: "Check the total",
    durationMs: 19000,
    state: "running",
    channelName: "launch",
    threadId: "thread",
    runId: "run",
    harness: "codex",
    deviceName: "Office laptop",
    pendingApprovals: 0,
    pendingInputs: 0,
  };
  const prefix = ["agent-activity", "ws", "owner"];
  client.setQueryData([...prefix, "recent"], { runs: [] });
  for (const deviceName of ["Office laptop", ""]) {
    client.setQueryData([...prefix, "active"], {
      runs: [{ ...run, deviceName }],
    });
    const html = render("owner");
    assert.match(html, /Check new totals/);
    assert.match(html, deviceName ? /Office laptop/ : /another device/);
    assert.doesNotMatch(html, /Stop run|>Stop<|Retry run|Set up agent/);
    assert.doesNotMatch(render("peer"), /Check new totals|Office laptop/);
  }
});
