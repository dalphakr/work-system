import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

async function timelineFixture(t) {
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
  globalThis.ResizeObserver = globalThis.IntersectionObserver = class {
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
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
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
  const el = React.createElement;
  function render(location, command, navigate) {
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
              location,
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
  }
  const until = async (condition) => {
    const end = Date.now() + 3500;
    while (!condition()) {
      assert.ok(Date.now() < end);
      await delay(15);
    }
  };
  return { render, client, until };
}

test("project channel renders posted and active events from a mixed page", async (t) => {
  const { render, client, until } = await timelineFixture(t);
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
  render({ kind: "channel", id: room.id }, command, navigate);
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

test("direct file threads repeat only the matching quote and show passive, navigable ancestors", async (t) => {
  const { render, client, until } = await timelineFixture(t);
  const room = {
    id: "file-room",
    projectId: "project",
    type: "file",
    name: "notes/Workshop plan.md",
    folderPath: "notes",
    description: "",
    joined: true,
    canPost: false,
    participants: [],
    unreadCount: 0,
    lastReadAt: null,
    notificationLevel: "mentions",
  };
  const post = (id, parentThreadId, body) => ({
    id,
    parentThreadId,
    body,
    channelId: room.id,
    rootId: "first",
    type: "thread",
    authorId: "other",
    createdAt: "2027-01-01T03:30:00Z",
    isPrivate: false,
    reactions: [],
    shareCount: 1,
    replyCount: 1,
    linkCounts: {
      issues: 1,
      draftPullRequests: 0,
      openPullRequests: 0,
      mergedPullRequests: 0,
    },
  });
  const parents = [
    post(
      "first",
      null,
      "Is there room for **eight students**?\n\n- Morning\n- Afternoon",
    ),
    post("second", "first", "Nine seats remain."),
    post("third", "second", "Does that include the teacher?"),
  ];
  const active = post("fourth", "third", "Please reserve all nine seats.");
  const reply = post("fifth", "fourth", "Booked.");
  const visits = [];
  let channelId = room.id;
  let anchor = { quote: "Ink mixing", prefix: "", suffix: "", line: 4 };
  const reads = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.ok(String(url).endsWith("/fileChannel.get"));
    reads.push(JSON.parse(init.body));
    const item = {
      threadId: "first",
      authorId: "other",
      isPrivate: false,
      postedAt: active.createdAt,
      anchor,
    };
    return Response.json({
      channelId,
      canPost: false,
      threadCount: 2,
      parents: [],
      anchors: [
        {
          ...item,
          threadId: "sibling",
          anchor: { quote: "Ticket printing", prefix: "", suffix: "", line: 8 },
        },
        item,
      ],
    });
  });
  const command = async ({ name }, input) => {
    switch (name) {
      case "channel.get":
        return { ...room };
      case "channel.list":
        return [room];
      case "member.list":
        return { members: [] };
      case "agentRun.list":
        return { runs: [] };
      case "projects.get":
        return {
          id: room.projectId,
          name: "Studio",
          access: "granted",
          role: "member",
        };
      case "projects.issue.list":
        return { issues: [], hasMore: false };
      case "thread.listFiles":
        return { files: [] };
      case "thread.get":
        return input.threadId === "first"
          ? { thread: parents[0], ancestors: [] }
          : { thread: active, ancestors: parents };
      case "thread.listReplies":
        return { threads: [reply], nextBefore: null };
      default:
        return {};
    }
  };
  const open = (id) =>
    render({ kind: "thread", id }, command, (where) => visits.push(where.id));
  const quotes = () => [
    ...document.querySelectorAll('[data-slot="file-comment-quote"]'),
  ];
  open(active.id);
  await until(
    () =>
      quotes().length &&
      document.querySelector('[data-slot="thread-row-actions"]'),
  );
  const rows = [...document.querySelectorAll('[data-slot="parent-thread"]')];
  assert.equal(rows.length, 3);
  assert.equal(quotes().length, 1);
  assert.equal(quotes()[0].textContent, anchor.quote);
  assert.deepEqual(reads[0], { projectId: room.projectId, path: room.name });
  const first = rows[0].querySelector('[data-slot="thread-body"]');
  assert.equal(first.firstElementChild, quotes()[0]);
  assert.equal(first.querySelector("strong").textContent, "eight students");
  assert.equal(first.querySelectorAll("li").length, 2);
  assert.match(rows[1].textContent, /Nine seats/);
  assert.match(rows[2].textContent, /teacher/);
  for (const row of rows) {
    assert.equal(
      row.querySelector(
        'button,[data-slot="parent-thread-actions"],[data-slot="parent-thread-attachments"],[contenteditable]',
      ),
      null,
    );
    assert.equal(row.closest('[aria-haspopup="menu"]'), null);
  }
  const link = document.querySelector('[data-thread-row-focus="second"]');
  link.focus();
  assert.equal(document.activeElement, link);
  link.click();
  assert.deepEqual(visits, ["second"]);
  assert.ok(document.querySelector('[data-slot="root-post-reactions"]'));
  assert.ok(document.querySelector('[data-slot="root-post-section-tabs"]'));
  assert.ok(document.querySelector('[data-slot="thread-row-actions"] button'));
  anchor = { plugin: "vector", data: {}, label: "Artboard 2" };
  open("first");
  await until(
    () =>
      document.querySelector(
        '[data-slot="root-post"] [data-slot="file-comment-quote"]',
      )?.textContent === anchor.label,
  );
  assert.equal(quotes().length, 1);
  channelId = "replacement";
  await client.invalidateQueries({ queryKey: ["file-comments"] });
  await until(() => !quotes().length);
  const count = reads.length;
  room.type = "project";
  await client.invalidateQueries({
    predicate: (q) => q.queryKey.includes("channel"),
  });
  open(active.id);
  await until(
    () => document.querySelectorAll('[data-slot="parent-thread"]').length === 3,
  );
  assert.equal(quotes().length, 0);
  assert.equal(reads.length, count);
});
