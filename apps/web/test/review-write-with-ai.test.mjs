import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

// 04 2-1: Write with AI beside a PR's review actions switches the same
// composer to an Agent composer under the PR thread, and Write returns.
test("Write with AI in a PR review composer switches in place and back", async (t) => {
  const dom = new JSDOM('<!doctype html><main id="root"></main>', {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "customElements",
    "document",
    "location",
    "localStorage",
    "HTMLElement",
    "Element",
    "Node",
    "ShadowRoot",
    "getComputedStyle",
    "AbortController",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "CustomEvent",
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
  globalThis.IntersectionObserver = class {
    observe() {}
    disconnect() {}
  };
  HTMLElement.prototype.scrollIntoView = () => {};
  const React = await import("react"),
    { createRoot } = await import("react-dom/client"),
    { QueryClient, QueryClientProvider } = await import(
      "@tanstack/react-query"
    );
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: "custom",
    logLevel: "error",
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const root = createRoot(document.querySelector("main"));
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const { ReviewComposer } = await vite.ssrLoadModule(
      "/src/features/projects/review-composer.tsx",
    ),
    { TooltipProvider } = await vite.ssrLoadModule(
      "@work-system/ui/components/ui/tooltip",
    );
  const channel = {
    id: "channel",
    name: "general",
    type: "project",
    projectId: "project",
    isMain: true,
    folderPath: "",
    joined: true,
    canPost: true,
    lastReadAt: null,
    unreadCount: 0,
    notificationLevel: "mentions",
    participants: [],
    memberCount: 2,
  };
  const thread = {
    id: "pr",
    channelId: "channel",
    parentThreadId: "issue",
    authorId: "other",
    authorName: "Anna",
    body: "Pull request",
    isPrivate: false,
    replyCount: 0,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    reactions: [],
  };
  const requests = [],
    visits = [];
  const command = async (c) => {
    requests.push(c.name);
    switch (c.name) {
      case "thread.get":
        return { thread, ancestors: [], privateReplyCount: 0 };
      case "channel.get":
        return channel;
      case "member.getSendKey":
        return { sendKey: "enter" };
      default:
        return {};
    }
  };
  const p = {
    location: { kind: "thread", id: "pr" },
    session: {
      member: { id: "me", name: "Me" },
      workspace: { id: "workspace", name: "Workspace" },
    },
    navigate: (where) => visits.push(where),
    setTitle() {},
    command,
  };
  const el = React.createElement;
  root.render(
    el(
      QueryClientProvider,
      { client },
      el(
        TooltipProvider,
        {},
        el(ReviewComposer, {
          p,
          body: "",
          onChange() {},
          verdict: "comment",
          onVerdict() {},
          isPrivate: false,
          onPrivateChange() {},
          canSubmit: false,
          pending: false,
          onSubmit() {},
          channelId: "channel",
        }),
      ),
    ),
  );
  const until = async (condition, what) => {
    const end = Date.now() + 5000;
    while (!condition()) {
      assert.ok(
        Date.now() < end,
        `${what}: ${document.body.textContent.slice(0, 300)}`,
      );
      await delay(15);
    }
  };
  // Narrow context bars name their tabs only by aria-label.
  const tabName = (node) =>
    node.getAttribute("aria-label") ?? node.textContent.trim();
  const tab = (name) =>
    [...document.querySelectorAll('[role="tab"]')].find(
      (node) => tabName(node) === name,
    );
  const reviewActions = () => !!tab("Approve");
  // The context bar with the writing modes opens while the composer has focus.
  // jsdom only focuses elements with a tab index, not a contenteditable.
  const focusEditor = () => {
    const editor = document.querySelector('[contenteditable="true"]');
    editor.tabIndex = 0;
    editor.focus();
  };
  await until(
    () => document.querySelector('[contenteditable="true"]'),
    "editor",
  );
  focusEditor();
  await until(() => tab("Write with AI") && reviewActions(), "review composer");
  tab("Write with AI").click();
  await until(
    () =>
      requests.includes("channel.get") &&
      document.querySelector('[data-slot="composer"]') &&
      document.querySelector('[contenteditable="true"]'),
    "Agent editor",
  );
  focusEditor();
  await until(
    () => tab("Write with AI")?.getAttribute("aria-selected") === "true",
    "Agent composer",
  );
  assert.equal(reviewActions(), false);
  assert.deepEqual(visits, []);
  assert.ok(
    requests.includes("thread.get") && requests.includes("channel.get"),
  );
  tab("Write").click();
  await until(
    () => document.querySelector('[contenteditable="true"]'),
    "editor again",
  );
  focusEditor();
  await until(() => reviewActions(), "back to the review composer");
  assert.equal(tab("Write").getAttribute("aria-selected"), "true");
});
