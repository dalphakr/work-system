import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("project channel renders posted and active events from a mixed page", async (t) => {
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
  globalThis.WebSocket = class {
    close() {}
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
  const { Timeline } = await vite.ssrLoadModule(
      "/src/features/conversations/timeline.tsx",
    ),
    { FrameNavigation } = await vite.ssrLoadModule("/src/location-link.tsx"),
    { TooltipProvider } = await vite.ssrLoadModule(
      "@work-system/ui/components/ui/tooltip",
    );
  const room = {
    id: "parent",
    name: "Parent",
    type: "project",
    projectId: "project",
    isMain: true,
    folderPath: "",
    joined: true,
    canPost: false,
    lastReadAt: null,
    unreadCount: 0,
    notificationLevel: "mentions",
    participants: [],
    memberCount: 2,
    subChannelDisplay: "events",
  };
  const event = {
    id: "event-one",
    threadId: "child-root",
    kind: "thread_posted",
    sourceChannelId: "child",
    sourceChannelName: "Child",
    authorId: "other",
    authorName: "Anna",
    firstLine: "Change notes",
    postedAt: "2026-12-01T12:00:00.000Z",
  };
  const requests = [],
    visits = [];
  let mode = "events",
    canReadChild = true;
  const command = async (c, input) => {
    requests.push({ name: c.name, subChannels: input.subChannels });
    switch (c.name) {
      case "channel.get":
        return { ...room, subChannelDisplay: mode };
      case "channel.list":
        return [room];
      case "member.list":
        return { members: [] };
      case "thread.listInChannel":
        return {
          threads: [],
          nextBefore: null,
          ...(input.subChannels === "events" && {
            events: !canReadChild
              ? []
              : [
                  event,
                  {
                    ...event,
                    id: "event-two",
                    kind: "thread_active",
                    authorId: null,
                    authorName: null,
                    replyCount: 10,
                    postedAt: "2026-12-02T12:00:00.000Z",
                  },
                ],
          }),
        };
      case "fileChannel.listActivity":
        return { items: [], nextBefore: null };
      case "agentRun.list":
        return { runs: [] };
      case "projects.get":
        return {
          id: "project",
          name: "Project",
          access: "granted",
          role: "member",
        };
      default:
        return {};
    }
  };
  const navigate = (where) => visits.push(where.id);
  const el = React.createElement;
  root.render(
    el(
      QueryClientProvider,
      { client },
      el(
        TooltipProvider,
        {},
        el(
          FrameNavigation.Provider,
          { value: { navigate } },
          el(Timeline, {
            location: { kind: "channel", id: room.id },
            session: {
              member: { id: "me", name: "Me" },
              workspace: { id: "workspace", name: "Workspace" },
            },
            navigate,
            setTitle() {},
            command,
          }),
        ),
      ),
    ),
  );
  const links = () =>
    [...document.querySelectorAll("a")].filter((a) =>
      a.textContent.includes("Change notes"),
    );
  for (let i = 0; i < 100 && links().length !== 2; i++) await delay(25);
  assert.equal(
    links().length,
    2,
    JSON.stringify({
      requests,
      screen: document.body.textContent.slice(0, 250),
    }),
  );
  assert.match(links()[0].textContent, /Anna posted a thread in # Child/);
  assert.match(links()[1].textContent, /10 new replies in # Child/);
  assert.ok(links()[0].querySelector('svg.lucide-hash[aria-hidden="true"]'));
  assert.ok(
    links()[1].querySelector('svg.lucide-messages-square[aria-hidden="true"]'),
  );
  assert.ok(links()[0].classList.contains("pt-1"));
  assert.ok(links()[1].classList.contains("pt-4"));
  assert.equal(
    document.querySelectorAll('[data-slot="date-divider"] button').length,
    1,
  );
  links()[1].click();
  assert.deepEqual(visits, ["child-root"]);
  const until = async (condition) => {
    const end = Date.now() + 3500;
    while (!condition()) {
      assert.ok(Date.now() < end);
      await delay(15);
    }
  };
  for (const value of ["hidden", "threads", "events"]) {
    mode = value;
    await client.invalidateQueries({
      predicate: (q) => q.queryKey.includes("channel"),
    });
    if (value === "threads")
      await until(() =>
        requests.some(
          (r) =>
            r.name === "thread.listInChannel" && r.subChannels === "threads",
        ),
      );
    await until(() => links().length === (value === "events" ? 2 : 0));
  }
  canReadChild = false;
  await client.invalidateQueries({
    predicate: (q) => q.queryKey.includes("list"),
  });
  await until(() => links().length === 0);
});
