import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { act, createElement as h, StrictMode } from "react";
import { createRunnableDevEnvironment, resolveConfig } from "vite";

async function mount(t, strict = false) {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "https://workspace.test/",
  });
  const sockets = [];
  class Socket {
    constructor(url) {
      assert.equal(url.pathname, "/api/events");
      sockets.push(this);
    }
    closed = false;
    close() {
      this.closed = true;
      this.onclose({ code: 1000 });
    }
    receive(sequence, type, payload) {
      this.onmessage({ data: JSON.stringify({ sequence, type, payload }) });
    }
  }
  const previous = new Map();
  function install(key, value) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  for (const name of [
    "window",
    "document",
    "Event",
    "CustomEvent",
    "Element",
    "HTMLElement",
    "Node",
    "MutationObserver",
    "AbortController",
    "AbortSignal",
  ])
    install(name, dom.window[name]);
  install("WebSocket", Socket);
  install("IS_REACT_ACT_ENVIRONMENT", true);
  const { createRoot } = await import("react-dom/client");
  const environment = createRunnableDevEnvironment(
    "ssr",
    await resolveConfig(
      {
        root: fileURLToPath(new URL("..", import.meta.url)),
        configFile: false,
        envDir: false,
        server: { watch: null, hmr: false },
      },
      "serve",
    ),
    { hot: false },
  );
  const client = new QueryClient();
  const root = createRoot(document.querySelector("main"));
  t.after(async () => {
    await act(() => root.unmount());
    client.clear();
    await environment.close();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  await environment.init();
  await environment.pluginContainer.buildStart();
  const { withGitHubConnection, useGitHubConnected } =
    await environment.runner.import("/src/features/projects/github-gate.tsx");
  const { subscribeConversationInvalidation, useConversationEvents } =
    await environment.runner.import("/src/features/conversations/data.ts");

  const session = { workspace: { id: "workspace" }, member: { id: "reader" } };
  const events = [];
  const unsubscribe = subscribeConversationInvalidation(session, (event) =>
    events.push(event),
  );
  t.after(unsubscribe);
  let pane;
  const Thread = withGitHubConnection(function Thread(p) {
    useConversationEvents(p);
    pane = { command: p.command, connected: useGitHubConnected() };
    return null;
  });
  const render = (...views) =>
    act(() => {
      const panes = h(
        QueryClientProvider,
        { client },
        ...views.map((view) => h(Thread, { session, ...view })),
      );
      root.render(strict ? h(StrictMode, null, panes) : panes);
    });
  return { render, sockets, events, pane: () => pane, install };
}

test("a GitHub-gated thread keeps its event stream across parent renders", async (t) => {
  const { render, sockets, events, pane } = await mount(t);
  const send = async () => "first";
  await render({ command: send, width: 1424 });
  const first = pane();
  const [socket] = sockets;
  socket.onopen();
  socket.receive(40, "events.ready", {});
  for (const width of [710, 480, 1424]) await render({ command: send, width });
  assert.equal(sockets.length, 1);
  assert.equal(socket.closed, false);
  assert.equal(pane().connected, first.connected);
  assert.equal(pane().command, first.command);
  socket.receive(41, "thread.updated", { threadId: "source" });
  assert.deepEqual(
    events.map((e) => e.threadId),
    ["source"],
  );

  await render({ command: async () => "replacement", width: 1424 });
  assert.equal(await pane().command({}, {}), "replacement");
  assert.equal(socket.closed, true);
  assert.equal(events.length, 1);
  assert.equal(sockets.length, 2);
  sockets[1].onclose({ code: 4401 });
  assert.equal(events.at(-1).type, "connection.closed");
  await render();
  assert.equal(sockets[1].closed, true);
  assert.equal(events.length, 2);
});

function outbox(install, bodies, holdRetry) {
  const posts = bodies.map((body) => ({
    id: randomUUID(),
    channelId: "channel",
    body,
    createdAt: "2026-01-01T00:00:00Z",
    state: holdRetry ? "failed" : "pending",
    error: holdRetry ? "Prior failure" : undefined,
    visibility: "public",
    sendToChannel: false,
  }));
  const rows = new Map(posts.map((post) => [post.id, post]));
  function request(result) {
    const req = { result };
    queueMicrotask(() => req.onsuccess());
    return req;
  }
  install("indexedDB", {
    open: () =>
      request({
        transaction() {
          const tx = {
            objectStore: () => ({
              getAll: () => request([...rows.values()]),
              get: (id) => request(rows.get(id)),
              put(row) {
                rows.set(row.id, row);
                const wait = row.state === "pending" ? holdRetry : undefined;
                Promise.resolve(wait).then(() => tx.oncomplete());
              },
              delete(id) {
                rows.delete(id);
                queueMicrotask(() => tx.oncomplete());
              },
            }),
          };
          return tx;
        },
      }),
  });
  return () => [...rows.values()];
}

test("a shared conversation hands queued posts to the remaining reader without replaying an active send", async (t) => {
  const { render, sockets, install } = await mount(t, true);
  const rows = outbox(install, ["first", "next", "waiting"]);
  const sent = [];
  const first = Promise.withResolvers(),
    next = Promise.withResolvers();
  function reader(key, pending) {
    return {
      key,
      command: async (def, { body }) => {
        sent.push([key, def.name, body]);
        await pending.promise;
      },
    };
  }
  const a = reader("A", first),
    b = reader("B", next);
  await render(a, b);
  const live = () => sockets.filter((s) => !s.closed);
  assert.equal(live().length, 1);
  const [socket] = live();
  await act(async () => socket.onopen());
  assert.deepEqual(sent, [["A", "thread.create", "first"]]);
  await render(b);
  assert.deepEqual(live(), [socket]);
  await act(async () => first.resolve());
  assert.deepEqual(sent, [
    ["A", "thread.create", "first"],
    ["B", "thread.create", "next"],
  ]);
  await render();
  assert.equal(live().length, 0);
  await act(async () => next.resolve());
  assert.equal(sent.length, 2);
  assert.deepEqual(
    rows().map(({ body, state }) => [body, state]),
    [["waiting", "pending"]],
  );
});

for (const transition of ["handoff", "remount", "close"]) {
  test(`retry checks the live reader after the pending write (${transition})`, async (t) => {
    const { render, sockets, install } = await mount(t);
    const pending = Promise.withResolvers();
    const rows = outbox(install, ["retry"], pending.promise);
    const sent = [];
    const first = { key: "first", command: async () => sent.push("retired") };
    const next = {
      key: "next",
      command: async () => {
        sent.push("next");
        if (transition === "handoff")
          throw new Error("Server rejected this post");
      },
    };
    if (transition === "handoff") await render(first, next);
    else await render(first);
    const [socket] = sockets;
    await act(async () => socket.onopen());
    assert.equal(rows()[0].state, "pending");
    if (transition === "close") await render();
    else await render(next);
    if (transition === "remount")
      await act(async () => sockets.at(-1).onopen());
    // An overlapping wake must share the attempt, including a real refusal.
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    assert.equal(socket.closed, transition !== "handoff");
    assert.deepEqual(sent, []);
    await act(async () => pending.resolve());
    assert.deepEqual(sent, transition === "close" ? [] : ["next"]);
    if (transition === "remount") assert.deepEqual(rows(), []);
    else {
      assert.equal(rows()[0].state, "failed");
      assert.equal(
        rows()[0].error,
        transition === "close" ? "Prior failure" : "Server rejected this post",
      );
    }
  });
}
