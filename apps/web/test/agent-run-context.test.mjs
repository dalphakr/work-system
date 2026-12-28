import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { act, createElement as h } from "react";
import { createRunnableDevEnvironment, resolveConfig } from "vite";
import {
  checkedContext,
  passiveJournal,
  sourceCount,
} from "../src/features/conversations/agent-run-context.ts";

const dom = new JSDOM("<!DOCTYPE html><main></main>", {
  pretendToBeVisual: true,
  url: "http://localhost",
});
const originals = new Map();
function replace(name, value) {
  originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "AbortController",
  "AbortSignal",
  "navigator",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
])
  replace(name, dom.window[name]);
replace("IS_REACT_ACT_ENVIRONMENT", true);
const host = document.querySelector("main");
const { createRoot } = await import("react-dom/client");
// Load the real web and UI modules in one module graph without starting a server.
const environment = createRunnableDevEnvironment(
  "ssr",
  await resolveConfig(
    {
      root: fileURLToPath(new URL("..", import.meta.url)),
      configFile: false,
      envDir: false,
      logLevel: "error",
      server: {
        watch: null,
        hmr: false,
        perEnvironmentStartEndDuringDev: true,
      },
    },
    "serve",
  ),
  { hot: false },
);
await environment.init();
await environment.pluginContainer.buildStart();
after(async () => {
  await environment.close();
  dom.window.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});
const load = (path) =>
  environment.runner.import(`/src/features/conversations/${path}`);
const { AgentRunContext } = await load("agent-run-context-entry.tsx");
const { useConversationEvents, subscribeConversationInvalidation } =
  await load("data.ts");

const session = {
  workspace: { id: randomUUID() },
  member: { id: randomUUID(), active: true, role: "member" },
};
const owner = {
  memberId: session.member.id,
  connectionId: randomUUID(),
  channelId: randomUUID(),
};
const run = {
  threadId: randomUUID(),
  answerId: randomUUID(),
  runId: randomUUID(),
  state: "completed",
  harness: "codex",
  deviceName: "Test device",
  logsVisible: true,
  startedAt: "2026-03-15T00:15:00.000Z",
  finishedAt: "2026-03-15T00:15:30.000Z",
  durationMs: 30000,
  body: "Review pending.",
  error: null,
  updateSeq: 3,
  lastSeq: 4,
  cursor: 8,
  pendingApprovals: 0,
  pendingInputs: 0,
};
const ids = Array.from({ length: 4 }, () => randomUUID());
const original =
  "<context>\n  Keep the draft.\n\n<note>Do not publish.</note>\n</context>\n";
const receipt = {
  state: "available",
  mode: "rebuild",
  threadCount: 4,
  summarizedCount: 2,
  omittedCount: 2,
  leftOutCount: 45,
  sharedOriginals: { included: 1 },
  parts: {
    earlier: {
      asWritten: 1,
      summarized: 1,
      abridged: 1,
      edited: true,
      changesSinceEdit: 1,
    },
    body: { asWritten: 1, summarized: 0 },
  },
};
const row = {
  cursor: 7,
  resolution: null,
  contextReceipt: receipt,
  entry: {
    seq: 1,
    revision: 2,
    itemId: null,
    kind: "context",
    method: "workSystem/context/assembled",
    at: run.startedAt,
    detail: {
      characters: original.length,
      eventCount: 3,
      threadIds: [],
      omitted: [],
    },
  },
};
const journal = { run, items: [row], nextCursor: row.cursor, hasMore: false };
function included() {
  return {
    ...journal,
    run: { ...run },
    items: [
      {
        ...row,
        contextText: original,
        entry: {
          ...row.entry,
          detail: {
            ...row.entry.detail,
            threadIds: ids,
            omitted: ["sensitive omission"],
          },
        },
        contextReceipt: {
          ...receipt,
          state: "included",
          summarizedThreadIds: [ids[0], ids[1]],
          abridgedThreadIds: [ids[1]],
          sources: [
            {
              threadId: ids[2],
              author: "",
              preview: "No author",
              private: false,
            },
            {
              threadId: ids[1],
              author: "Reviewer",
              preview: "Draft changes",
              private: true,
            },
            {
              threadId: ids[0],
              author: "Writer",
              preview: "Keep this text",
              private: false,
            },
          ],
        },
      },
    ],
  };
}

test("passive pages retain counts and discard legacy raw text, identifiers, omission labels and projections", () => {
  const data = included();
  const safe = passiveJournal({
    ...data,
    contextSources: data.items[0].contextReceipt.sources,
  });
  assert.equal(safe.items[0].contextReceipt.threadCount, 4);
  assert.equal(safe.items[0].contextReceipt.state, "unavailable");
  for (const value of [
    ...ids,
    "sensitive omission",
    "Draft changes",
    "Do not publish",
    "Reviewer",
    "contextText",
    "contextSources",
  ])
    assert.ok(!JSON.stringify(safe).includes(value));
  assert.deepEqual(
    passiveJournal({ ...data, run: { ...run, logsVisible: false } }).items,
    [],
  );
  assert.equal(
    sourceCount({
      ...row,
      contextReceipt: { ...receipt, state: "pending", threadCount: 0 },
    }),
    undefined,
  );
  assert.equal(
    sourceCount({ ...row, contextReceipt: { ...receipt, threadCount: 0 } }),
    0,
  );
});

test("only a matching, complete receipt can reveal the original", () => {
  for (const change of [
    (p) => (p.run.runId = randomUUID()),
    (p) => (p.run.answerId = randomUUID()),
    (p) => (p.run.threadId = randomUUID()),
    (p) => (p.run.logsVisible = false),
    (p) => (p.run.state = "interrupted"),
    (p) => p.items[0].entry.seq++,
    (p) => p.items[0].cursor++,
    (p) => p.items[0].entry.revision++,
    (p) => (p.items[0].entry.method = "hookPrompt"),
    (p) => (p.items[0].entry.detail.offline = true),
    (p) => (p.items[0].contextText = undefined),
    (p) => (p.items[0].contextText = ""),
    (p) => (p.items[0].contextReceipt = undefined),
    (p) => (p.items[0].contextReceipt.state = "available"),
    (p) => (p.items[0].contextReceipt.sources[0].threadId = randomUUID()),
    (p) => p.items.push(p.items[0]),
  ]) {
    const response = included();
    change(response);
    assert.deepEqual(checkedContext(response, run, row, () => {}).sent, {
      state: "unavailable",
      checked: true,
    });
  }
});

async function mount(t) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const root = createRoot(host);
  const reader = { current: null };
  const calls = [];
  const navigation = [];
  let socket;
  class Socket {
    constructor() {
      socket = this;
    }
    close() {}
    receive(type, payload) {
      this.onmessage({ data: JSON.stringify({ type, payload }) });
    }
  }
  t.mock.method(document, "hasFocus", () => true);
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:42001",
      token: "test-only",
    }),
  };
  const previous = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  let reply = included;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({
      path: url.pathname,
      body: JSON.parse(options.body),
      signal: options.signal,
    });
    const page = await reply();
    return { ok: true, json: async () => page };
  });
  const p = {
    session,
    focused: true,
    navigate: (target) => navigation.push(target),
    command: () => assert.fail("Unexpected server request"),
  };
  function View({ props }) {
    useConversationEvents(props.p);
    return h(
      "div",
      { "data-slot": "thread-screen-body" },
      !props.unmounted && h(AgentRunContext, props),
      props.another &&
        h(AgentRunContext, { ...props, run: { ...run, answerId: "another" } }),
    );
  }
  const render = async (patch = {}) =>
    act(async () => {
      const props = { p, row, run, reader, visible: true, owner, ...patch };
      root.render(h(QueryClientProvider, { client }, h(View, { props })));
    });
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    globalThis.WebSocket = previous;
    delete window.workSystemLocal;
  });
  await render();
  const toggle = () =>
    host.querySelector('[data-type="context"]').closest("button");
  const click = async (button) =>
    act(async () => {
      button.focus();
      button.click();
    });
  await click(toggle());
  const action = () =>
    host.querySelector('[data-slot="context-disclosure"] button');
  const detail = () => host.querySelector('[data-slot="sent-detail"]');
  const press = async (key) =>
    act(async () => {
      document.activeElement.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  return {
    p,
    reader,
    calls,
    client,
    render,
    click,
    toggle,
    action,
    detail,
    press,
    navigation,
    respond: (fn) => {
      reply = fn;
    },
    socket: () => socket,
  };
}

test("one explicit owner read, exact text and source order, roving focus and Escape", async (t) => {
  const v = await mount(t);
  assert.equal(v.calls.length, 0);
  assert.equal(v.action().textContent, "Show sent context");
  await v.click(v.action());
  assert.equal(v.calls.length, 1);
  assert.equal(v.calls[0].path, "/api/commands/local.agent.getRun");
  assert.deepEqual(v.calls[0].body, {
    threadId: run.threadId,
    answerId: run.answerId,
    after: 0,
    limit: 1,
    includeContext: true,
    expectedWorkspaceId: session.workspace.id,
    expectedMemberId: session.member.id,
  });
  assert.equal(v.detail().querySelector("pre").textContent, original);
  assert.equal(v.client.getQueryCache().getAll().length, 0);
  const buttons = [...v.detail().querySelectorAll("li button")];
  assert.equal(buttons.length, 3);
  assert.equal(buttons[0].textContent, "WriterSummarizedKeep this text");
  assert.equal(buttons[1].textContent, "ReviewerPrivateShortenedDraft changes");
  assert.equal(buttons[2].textContent, "No author");
  assert.match(v.detail().textContent, /1 source preview unavailable/);
  buttons[0].focus();
  for (const [key, index] of [
    ["ArrowDown", 1],
    ["End", 2],
    ["ArrowUp", 1],
    ["Home", 0],
  ]) {
    await v.press(key);
    assert.equal(document.activeElement, buttons[index]);
    assert.deepEqual(
      buttons.map((b) => b.tabIndex),
      buttons.map((_, i) => (i === index ? 0 : -1)),
    );
  }
  await v.press("Escape");
  assert.equal(v.detail(), null);
  assert.equal(document.activeElement, v.action());
  await v.click(v.action());
  await v.click(v.detail().querySelector("li button"));
  assert.deepEqual(v.navigation, [{ kind: "thread", id: ids[0] }]);
  assert.equal(v.detail(), null);
  assert.equal(v.calls.length, 2);
});

test("opening counts shows every recorded form without counting a change twice", async (t) => {
  const v = await mount(t);
  assert.equal(
    host.querySelector("[data-type=context] [data-slot=trace-description]")
      .textContent,
    `${original.length} characters`,
  );
  const rows = [...host.querySelectorAll("dl>div")].map(
    (line) => line.textContent,
  );
  assert.deepEqual(rows, [
    "Events3",
    "EarlierEdited · 1 as written1 summarized1 shortened1 change since edit",
    "Body1 as written",
    "Shared1 original thread",
    "Left out45 entries",
    "Sources4 posts",
  ]);
  assert.ok(host.textContent.includes("Sent in full again"));
  assert.ok(!host.textContent.includes("Keep this text"));
  await v.render({ row: { ...row, contextReceipt: undefined } });
  assert.ok(
    host.textContent.includes("The sent text is unavailable for this run."),
  );
  assert.equal(v.action(), null);
  await v.render({
    row: {
      ...row,
      contextReceipt: { ...receipt, state: "pending", threadCount: 0 },
    },
  });
  assert.ok(!host.textContent.includes("None"));
  assert.ok(!host.textContent.includes("text is unavailable"));
  await v.render({
    row: {
      ...row,
      entry: { ...row.entry, detail: { ...row.entry.detail, offline: true } },
    },
  });
  assert.ok(host.textContent.includes("Offline"));
  assert.ok(
    host.textContent.includes(
      "The sent context can't be shown on this device.",
    ),
  );
  assert.equal(v.action(), null);
  await v.render({ owner: undefined, elsewhere: "Second device" });
  assert.ok(
    host.textContent.includes("The sent context is only on Second device."),
  );
  for (const patch of [
    { owner: undefined },
    { owner: { ...owner, memberId: "another" } },
    { owner: { ...owner, connectionId: "" } },
    { run: { ...run, logsVisible: false } },
    { run: { ...run, state: "running" } },
    {
      p: {
        ...v.p,
        session: { ...session, member: { ...session.member, active: false } },
      },
    },
    { row: { ...row, entry: { ...row.entry, method: "hookPrompt" } } },
  ]) {
    await v.render(patch);
    assert.equal(v.action(), null);
  }
  assert.equal(v.calls.length, 0);
});

test("empty delta cannot display earlier facts, and an older proof supplies no invented labels", async (t) => {
  const v = await mount(t);
  const empty = {
    ...row,
    contextReceipt: {
      ...receipt,
      threadCount: 0,
      mode: "delta",
      parts: {},
      summarizedCount: 0,
      sharedOriginals: undefined,
      leftOutCount: 0,
      omittedCount: 0,
    },
    entry: {
      ...row.entry,
      detail: { ...row.entry.detail, characters: 0, eventCount: 0 },
    },
  };
  await v.render({ row: empty });
  v.respond(() => ({
    ...journal,
    items: [
      {
        ...empty,
        contextReceipt: { ...empty.contextReceipt, state: "included" },
        contextText: "",
      },
    ],
  }));
  await v.click(v.action());
  assert.equal(v.detail().textContent, "No new context was sent.");
  assert.equal(v.detail().querySelector("pre"), null);
  assert.ok(host.textContent.includes("SourcesNone"));
  await v.click(v.action());
  await v.render();
  v.respond(() => {
    const page = included();
    delete page.items[0].contextReceipt.sources;
    return page;
  });
  await v.click(v.action());
  assert.equal(v.detail().querySelector("pre").textContent, original);
  assert.equal(v.detail().querySelectorAll("li").length, 0);
  assert.ok(v.detail().textContent.includes("4 source previews unavailable"));
  assert.equal(v.calls.length, 2);
});

test("visible trigger cancels pending and completed checks, and collapse or focus loss rejects late replies", async (t) => {
  const v = await mount(t);
  for (const event of [
    "Escape",
    "collapse",
    "parent",
    "frame",
    "visibilitychange",
    "blur",
    "pagehide",
    "offline",
    "work-system:reconnected",
    "work-system:unauthenticated",
    "source",
  ]) {
    const wait = Promise.withResolvers();
    v.respond(() => wait.promise);
    const count = v.calls.length;
    await v.click(v.action());
    assert.equal(v.calls.length, count + 1);
    assert.equal(v.action().getAttribute("aria-busy"), "true");
    assert.equal(document.activeElement === v.action(), true);
    await v.click(v.action());
    assert.equal(v.calls.length, count + 1);
    if (event === "Escape") {
      await v.press("Escape");
      assert.equal(document.activeElement === v.action(), true);
    } else if (event === "collapse") {
      await v.click(v.toggle());
      await v.click(v.toggle());
    } else if (event === "parent" || event === "frame") {
      await v.render(
        event === "parent"
          ? { visible: false }
          : { p: { ...v.p, focused: false } },
      );
      await v.render();
    } else if (event === "source") {
      await act(async () =>
        v.socket().receive("thread.updated", { threadId: ids[2] }),
      );
    } else {
      await act(async () => {
        (event === "visibilitychange" ? document : window).dispatchEvent(
          new Event(event),
        );
      });
    }
    await act(async () => wait.resolve(included()));
    assert.equal(v.calls.at(-1).signal.aborted, true, event);
    assert.equal(v.detail(), null, event);
    assert.equal(v.action().textContent, "Show sent context");
  }
  v.respond(included);
  for (const focus of ["trigger", "original"]) {
    await v.click(v.action());
    if (focus === "original") v.detail().querySelector("pre").focus();
    await v.press("Escape");
    assert.equal(v.detail(), null);
    assert.ok(document.activeElement === v.action());
  }
});

test("access denial, transient refusal and network failures have one retry and no leaked result", async (t) => {
  const v = await mount(t);
  const response = included();
  response.items[0].contextReceipt.state = "unavailable";
  v.respond(() => response);
  await v.click(v.action());
  assert.equal(v.detail(), null);
  assert.match(host.textContent, /can't be shown now/);
  assert.equal(v.action().textContent, "Try again");
  assert.ok(!host.textContent.includes("Draft changes"));
  response.items[0].contextReceipt.retryable = true;
  await v.click(v.action());
  assert.equal(
    host.querySelector("[role=alert]").textContent,
    "Couldn't check access to the context sent for this run.",
  );
  v.respond(() => {
    throw Error("Never display this transport diagnostic");
  });
  await v.click(v.action());
  assert.equal(
    host.querySelectorAll("[data-slot=context-disclosure] button").length,
    1,
  );
  assert.equal(v.action().textContent, "Try again");
  assert.ok(!host.textContent.includes("transport diagnostic"));
  v.respond(included);
  await v.click(v.action());
  assert.equal(v.detail().querySelector("pre").textContent, original);
  assert.equal(v.calls.length, 4);
});

test("real conversation socket routing clears an edited source, permissions and a disconnected receipt only for its reader", async (t) => {
  const v = await mount(t);
  const events = [];
  const other = [];
  const unsubscribe = subscribeConversationInvalidation(session, (event) =>
    events.push(event),
  );
  const stop = subscribeConversationInvalidation(
    { ...session, member: { ...session.member, id: randomUUID() } },
    (event) => other.push(event),
  );
  t.after(() => {
    unsubscribe();
    stop();
  });
  await v.click(v.action());
  const socket = v.socket();
  for (const type of [
    "reaction.changed",
    "agentRun.updated",
    "heartbeat",
    "notification.updated",
    "thread.created",
    "context.channelRefreshing",
    "read.updated",
  ])
    socket.receive(type, { threadId: ids[0] });
  assert.equal(events.length, 0);
  await act(async () =>
    socket.receive("thread.updated", { threadId: randomUUID() }),
  );
  assert.ok(v.detail());
  await act(async () =>
    socket.receive("thread.updated", {
      threadId: ids[0],
      body: "not forwarded",
      channelId: "channel",
    }),
  );
  assert.deepEqual(events.at(-1), {
    type: "thread.updated",
    threadId: ids[0],
    channelId: "channel",
    memberId: undefined,
  });
  assert.equal(v.detail(), null);
  assert.equal(v.calls.length, 1);
  unsubscribe();
  for (const [type, payload] of [
    ["member.updated", { id: session.member.id, role: "admin" }],
    ["thread.deleted", { threadId: ids[3] }],
    ["context.threadUpdated", { threadId: ids[1], part: "preceding" }],
    ["channel.memberLeft", { channelId: randomUUID() }],
    ["projects.membershipChanged", {}],
    ["rdb.accessRevoked", {}],
  ]) {
    await v.click(v.action());
    assert.ok(v.detail());
    await act(async () => socket.receive(type, payload));
    assert.equal(v.detail(), null, type);
    assert.equal(v.action().textContent, "Show sent context");
  }
  await v.click(v.action());
  await act(async () => socket.onclose({ code: 4401 }));
  assert.equal(v.detail(), null);
  const before = v.calls.length;
  await v.click(v.action());
  assert.equal(v.calls.length, before);
  assert.equal(v.action().textContent, "Try again");
  assert.equal(other.length, 0);
  assert.equal(events.length, 2);
});

test("one visible pane owns the detail, never the shell, across scope changes and Escape", async (t) => {
  const v = await mount(t);
  const body = host.querySelector("[data-slot=thread-screen-body]");
  const tabHeight = 32;
  body.style.setProperty("--reply-tabs-height", `${tabHeight}px`);
  body.scrollTop = 20;
  host.scrollTop = 9;
  document.documentElement.scrollTop = 17;
  const box = (top, height) => ({ top, bottom: top + height, height });
  t.mock.method(body, "getBoundingClientRect", () => box(100, 360));
  const action = v.action();
  action.style.scrollMarginBottom = "12px";
  t.mock.method(action, "getBoundingClientRect", () =>
    box(492 - body.scrollTop, 24),
  );
  const anchor = host.querySelector("dl>div:last-child");
  t.mock.method(anchor, "getBoundingClientRect", () =>
    box(404 - body.scrollTop, 20),
  );
  await v.click(action);
  assert.ok(v.detail());
  assert.equal(anchor.getBoundingClientRect().top, 100 + tabHeight);
  v.detail().querySelector("pre").focus();
  body.scrollTop = 470;
  await v.press("Escape");
  assert.ok(document.activeElement === action);
  assert.ok(action.getBoundingClientRect().top >= 100 + tabHeight + 12);
  assert.equal(host.scrollTop, 9);
  assert.equal(document.documentElement.scrollTop, 17);

  for (const next of [
    { owner: { ...owner, connectionId: randomUUID() } },
    { run: { ...run, answerId: randomUUID() } },
    { run: { ...run, runId: randomUUID() } },
    { row: { ...row, cursor: row.cursor + 1 } },
    { p: { ...v.p, session: { ...session, workspace: { id: randomUUID() } } } },
    {
      p: {
        ...v.p,
        session: { ...session, member: { ...session.member, role: "admin" } },
      },
    },
    {
      p: {
        ...v.p,
        session: {
          ...session,
          member: { ...session.member, id: randomUUID() },
        },
      },
    },
    { p: { ...v.p, focused: false } },
    { visible: false },
  ]) {
    await v.click(v.action());
    assert.ok(v.detail());
    const prior = v.calls.length;
    await v.render(next);
    assert.equal(v.detail(), null);
    assert.equal(v.reader.current, null);
    await v.render();
    assert.equal(v.action().textContent, "Show sent context");
    assert.equal(v.calls.length, prior);
  }
  await v.click(v.action());
  await act(async () => v.reader.current.abort());
  assert.equal(v.detail(), null);
  assert.equal(v.reader.current, null);
  document.documentElement.scrollTop = 0;
  host.scrollTop = 0;
});

test("the original query reads paginated safe rows without requesting or retaining a disclosure", async (t) => {
  const { useLocalAgentJournals } = await load("agent-run-data.ts");
  const v = await mount(t);
  const ready = Promise.withResolvers();
  const detail = {
    thread: { id: run.threadId, connectionId: owner.connectionId },
    runs: [{ id: run.runId, answerId: run.answerId, state: run.state }],
  };
  function Journals() {
    const [query] = useLocalAgentJournals(v.p, detail);
    if (query.isSuccess) ready.resolve(query.data);
    if (query.isError) ready.reject(query.error);
    return null;
  }
  const container = document.createElement("section");
  host.append(container);
  const root = createRoot(container);
  try {
    v.respond(() =>
      v.calls.length === 1
        ? { ...included(), hasMore: true }
        : { ...journal, items: [], nextCursor: 8 },
    );
    await act(async () =>
      root.render(h(QueryClientProvider, { client: v.client }, h(Journals))),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const data = await ready.promise;
    assert.equal(data.items.length, 1);
    assert.deepEqual(
      v.calls.map(({ body }) => body.after),
      [0, 7],
    );
    for (const { body } of v.calls) {
      assert.equal(body.includeContext, undefined);
      assert.equal(body.expectedWorkspaceId, session.workspace.id);
      assert.equal(body.expectedMemberId, session.member.id);
    }
    const cached = JSON.stringify(v.client.getQueriesData({}));
    assert.ok(cached.includes("threadCount"));
    assert.ok(!cached.includes("contextText"));
    assert.ok(!cached.includes("Keep this text"));
    assert.ok(!cached.includes(ids[0]));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("opening another context or unmounting releases private text and cancels late delivery", async (t) => {
  const v = await mount(t);
  await v.render({ another: true });
  await v.click(v.action());
  assert.ok(v.detail());
  const second = host
    .querySelectorAll('[data-type="context"]')[1]
    .closest("button");
  await v.click(second);
  assert.equal(v.detail(), null);
  assert.equal(v.reader.current, null);
  const wait = Promise.withResolvers();
  v.respond(() => wait.promise);
  await v.click(v.action());
  await v.render({ unmounted: true });
  assert.equal(v.reader.current, null);
  assert.equal(v.calls.at(-1).signal.aborted, true);
  await act(async () => wait.resolve(included()));
  await v.render();
  await v.click(v.toggle());
  assert.equal(v.detail(), null);
  assert.equal(v.action().textContent, "Show sent context");
  assert.equal(v.calls.length, 2);
});

test("the full source heading fits below long sent text without moving the pinned count or resetting scroll", async (t) => {
  const v = await mount(t);
  const body = host.querySelector('[data-slot="thread-screen-body"]');
  const anchor = body.querySelector("dl>div:last-child");
  body.style.setProperty("--reply-tabs-height", "32px");
  // jsdom has no layout engine. Supply the measured long-text geometry and
  // let the production disclosure respond to wrapping and resize notifications.
  const styles = document.createElement("style");
  styles.textContent =
    "pre { max-height: 320px; line-height: 19.5px; padding-block: 6px 10px; padding-top: 6px; padding-bottom: 10px; }";
  document.head.append(styles);
  const prior = globalThis.ResizeObserver;
  const observers = new Map();
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(target) {
      observers.set(target, this.callback);
    }
    disconnect() {
      for (const [target, callback] of observers)
        if (callback === this.callback) observers.delete(target);
    }
  };
  t.after(() => {
    styles.remove();
    if (prior) globalThis.ResizeObserver = prior;
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  });
  const content = `<context>\n${"unbroken".repeat(600)}\n</context>`;
  const context = {
    ...row,
    entry: {
      ...row.entry,
      detail: { ...row.entry.detail, characters: content.length },
    },
  };
  await v.render({ row: context });
  v.respond(() => {
    const page = included();
    page.items[0].contextText = content;
    page.items[0].entry.detail.characters = content.length;
    return page;
  });
  let height = 540;
  let scopeExtra = 0;
  let headingHeight = 33;
  const box = (top, h) => ({ top, height: h, bottom: top + h });
  const start = () => 502.25 - body.scrollTop;
  const textHeight = () =>
    Number.parseFloat(body.querySelector("pre")?.style.maxHeight) || 320;
  t.mock.method(
    window.HTMLElement.prototype,
    "getBoundingClientRect",
    function () {
      if (this === body) return box(225, height);
      if (this === anchor) return box(start(), 22.75);
      if (this === v.action()) return box(start() + 87 + scopeExtra, 24);
      if (this.tagName === "PRE")
        return box(start() + 155 + scopeExtra, textHeight());
      if (this.dataset.slot === "context-source-heading")
        return box(start() + 168 + scopeExtra + textHeight(), headingHeight);
      return box(0, 0);
    },
  );
  await v.click(v.action());
  const text = v.detail().querySelector("pre");
  const heading = v
    .detail()
    .querySelector('[data-slot="context-source-heading"]');
  assert.equal(text.textContent, content);
  assert.equal(anchor.getBoundingClientRect().top, 257);
  assert.equal(textHeight(), 306);
  assert.ok(
    heading.getBoundingClientRect().bottom <=
      body.getBoundingClientRect().bottom,
  );
  assert.equal(heading.textContent, "Source posts as they appear now4 posts");
  const scrollPosition = body.scrollTop;
  text.scrollTop = 150;
  scopeExtra = 16;
  headingHeight = 53;
  observers.get(heading)();
  assert.equal(textHeight(), 270);
  assert.ok(
    heading.getBoundingClientRect().bottom <=
      body.getBoundingClientRect().bottom,
  );
  assert.equal(body.scrollTop, scrollPosition);
  assert.equal(text.scrollTop, 150);
  body.scrollTop += 82;
  observers.get(body)();
  assert.equal(body.scrollTop, scrollPosition + 82);
  assert.equal(textHeight(), 270);
  height = 760;
  observers.get(body)();
  assert.equal(text.style.maxHeight, "");
  assert.equal(text.scrollTop, 150);
  assert.equal(text.textContent, content);
  text.focus();
  await v.press("Escape");
  assert.ok(document.activeElement === v.action());
  assert.equal(v.detail(), null);
  assert.equal(observers.has(heading), false);
  assert.equal(v.calls.length, 1);
});
