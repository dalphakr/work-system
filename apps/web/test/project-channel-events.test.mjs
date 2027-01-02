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
  let conversation;
  globalThis.WebSocket = class {
    constructor(url) {
      if (new URL(url, location.href).pathname === "/api/events")
        conversation = this;
    }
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
  const receive = (type, payload) =>
    conversation.onmessage({ data: JSON.stringify({ type, payload }) });
  return { render, client, until, vite, receive };
}

test("an open Members dialog follows member.updated even during the first roster read", async (t) => {
  const { render, until, receive } = await timelineFixture(t);
  const me = { id: "me", name: "Me", active: true, email: "me@example.test" };
  const peer = { id: "peer", name: "Robin", email: "robin@example.test" };
  let active = true;
  const people = () => [me, { ...peer, active }];
  const first = Promise.withResolvers();
  const requests = [];
  const command = async (c, _, signal) => {
    switch (c.name) {
      case "channel.get":
        return {
          id: "parent",
          type: "project",
          projectId: "project",
          name: "Parent",
          joined: true,
          canPost: false,
          folderPath: "",
          notificationLevel: "mentions",
          lastReadAt: null,
          unreadCount: 0,
          // An older server reports both accounts even after deactivation.
          participants: people(),
          memberCount: 2,
        };
      case "channel.listMembers":
        requests.push(signal);
        return requests.length === 1 ? first.promise : people();
      case "member.list":
        return { members: people() };
      case "channel.listAgents":
        return [
          {
            id: "helper",
            alias: "Helper",
            service: "chatgpt_dot",
            status: "connected",
          },
        ];
      case "channel.list":
        return [];
      case "thread.listInChannel":
        return { threads: [], nextBefore: null };
      case "fileChannel.listActivity":
        return { items: [], nextBefore: null };
      case "agentRun.list":
        return { runs: [] };
      case "projects.get":
        return { id: "project", name: "Project", members: [] };
      default:
        return {};
    }
  };
  render({ kind: "channel", id: "parent" }, command, () => {});
  const header = (label) =>
    document.querySelector(`button[aria-label="${label}"]`);
  const list = () => document.querySelector('[data-slot="members-list"]');
  const title = () =>
    document.querySelector('[data-slot="dialog-title"]')?.textContent;
  await until(() => header("2 members"));
  header("2 members").click();
  await until(() => requests.length && list()?.textContent.includes("Robin"));
  const previous = people();
  active = false;
  receive("member.updated", { ...peer, active });
  await until(() => requests.length > 1 && header("1 member"));
  assert.equal(requests[0].aborted, true);
  first.resolve(previous);
  await until(
    () =>
      title() === "Members 1" &&
      list()?.textContent.includes("Me") &&
      list()?.textContent.includes("ChatGPT Dot"),
  );
  assert.doesNotMatch(list().textContent, /Robin|deactivated/);
  active = true;
  receive("member.updated", { ...peer, active });
  await until(
    () =>
      header("2 members") &&
      title() === "Members 2" &&
      list()?.textContent.includes("Robin"),
  );
});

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
  assert.ok(links()[0].classList.contains("pt-4"));
  assert.ok(links()[1].classList.contains("pt-4"));
  const days = document.querySelectorAll('[data-slot="conversation-day"]');
  assert.equal(days.length, 2);
  for (const day of days) {
    assert.ok(
      day.querySelector('[data-slot="date-divider"] [data-slot="separator"]'),
    );
    assert.equal(day.querySelectorAll("button").length, 1);
  }
  assert.notEqual(days[0].textContent, days[1].textContent);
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

test("private reply disclosure keeps focus through paging, retry and folding", async (t) => {
  const { render, until, vite } = await timelineFixture(t);
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const { userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup({ document });
  const room = {
    id: "room",
    type: "workspace",
    name: "Workshop",
    folderPath: "",
    description: "",
    joined: true,
    canPost: false,
    participants: [],
    unreadCount: 0,
    lastReadAt: null,
    notificationLevel: "mentions",
  };
  const post = (id, body, isPrivate = false) => ({
    id,
    body,
    channelId: room.id,
    type: "thread",
    authorId: isPrivate ? "me" : "other",
    isPrivate,
    createdAt: "2027-01-01T03:30:00Z",
    reactions: [],
    shareCount: 0,
    replyCount: 0,
  });
  const reply = { ...post("public", "Public answer"), parentThreadId: "root" };
  const note = {
    ...post("note", "Private note", true),
    parentThreadId: "root",
  };
  const older = Promise.withResolvers();
  let attempts = 0;
  const command = async ({ name }, input) => {
    switch (name) {
      case "channel.get":
        return room;
      case "channel.list":
        return [room];
      case "agentRun.list":
        return { runs: [] };
      case "member.list":
        return { members: [] };
      case "thread.listFiles":
        return { files: [] };
      case "thread.get":
        return {
          thread: {
            ...post(input.threadId, "Question", input.threadId === "private"),
            replyCount: input.threadId === "root" ? 2 : 1,
          },
          ancestors: [],
          visiblePrivateDirectReplies: input.threadId === "root" ? 1 : 0,
        };
      case "thread.listReplies":
        if (input.threadId !== "root") return { threads: [], nextBefore: null };
        if (!input.before) return { threads: [reply], nextBefore: reply.id };
        if (++attempts === 1) return older.promise;
        return { threads: [note], nextBefore: null };
      default:
        return {};
    }
  };
  const open = (id) => render({ kind: "thread", id }, command, () => {});
  const list = () => document.querySelector('[data-slot="reply-list"]');
  const toggle = () => list()?.querySelector("button[aria-expanded]");
  open("root");
  await until(() => toggle() && list().textContent.includes(reply.body));
  const button = toggle();
  assert.equal(button.textContent, "1 private thread");
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.ok(list().firstElementChild.contains(button));
  button.focus();
  await user.keyboard("{Enter}");
  await until(() => button.getAttribute("aria-busy") === "true");
  assert.equal(document.activeElement, button);
  assert.equal(button.disabled, false);
  assert.ok(button.querySelector('[data-slot="spinner"]'));
  await user.keyboard(" ");
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.ok(!button.hasAttribute("aria-busy"));
  await user.keyboard("{Enter}");
  assert.equal(button.getAttribute("aria-busy"), "true");
  assert.equal(attempts, 1);
  older.reject(new CommandError("server_unreachable", "Offline", 503));
  await until(() => list()?.querySelector('[role="alert"] button'));
  assert.equal(toggle(), button);
  assert.equal(document.activeElement, button);
  const retry = list().querySelector('[role="alert"] button');
  await user.tab();
  assert.equal(document.activeElement, retry);
  await user.keyboard("{Enter}");
  await until(() => list().textContent.includes(note.body));
  assert.equal(attempts, 2);
  assert.equal(toggle(), button);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.ok(!button.hasAttribute("aria-busy"));
  assert.ok(
    document.activeElement === button,
    "Retry should restore disclosure focus",
  );
  assert.ok(
    list().textContent.indexOf(note.body) <
      list().textContent.indexOf(reply.body),
  );
  await user.keyboard(" ");
  await until(() => !list().textContent.includes(note.body));
  assert.equal(document.activeElement, button);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.ok(list().textContent.includes(reply.body));
  const tab = (label) =>
    [...document.querySelectorAll('[role="tab"]')].find((node) =>
      node.textContent.startsWith(label),
    );
  assert.equal(tab("Replies").textContent.trim(), "Replies2");
  await user.click(tab("Files"));
  await until(() => !toggle());
  await user.click(tab("Replies"));
  await until(() => toggle());
  assert.equal(toggle().getAttribute("aria-expanded"), "false");
  for (const id of ["empty", "private"]) {
    open(id);
    await until(() =>
      document.querySelector(
        `[data-conversation-thread="${id}"] [data-slot="reply-list"]`,
      ),
    );
    assert.equal(toggle(), null);
  }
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
