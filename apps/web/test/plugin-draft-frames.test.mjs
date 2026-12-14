import assert from "node:assert/strict";
import test from "node:test";
import { beginHistoryCheck } from "../src/history-access.ts";
import { fresh, navigate, newTab } from "../src/layout.ts";
import {
  pluginDraftFrames,
  pluginMessageRequests,
} from "../src/plugin-draft-frames.ts";

const thread = { kind: "thread", id: "public-post" };
const plugin = {
  kind: "plugin",
  id: JSON.stringify({
    source: "installed",
    entrypoint: "thread",
    threadId: thread.id,
    pluginId: "crm-installation",
  }),
};
const draft = {
  plugin: { name: "crm", displayName: "CRM" },
  linkedThreadId: thread.id,
  markdown: "Follow up",
  send: true,
};

test("a connected Thread app delivers to one current receiver in the same main tab", async () => {
  for (const target of ["split", "drawer"]) {
    const state = fresh(thread);
    const destination = state.focus;
    navigate(state, destination, plugin, { target });
    const source = state.focus;
    const frames = pluginDraftFrames();
    const stale = frames.register(destination, thread.id, () =>
      assert.fail("stale receiver"),
    );
    let calls = 0;
    const remove = frames.register(destination, thread.id, async (value) => {
      assert.deepEqual(value, draft);
      calls++;
      return { status: "drafted" };
    });
    stale();
    assert.deepEqual(
      await frames.deliver(state, source, "another-installation", draft),
      { status: "unavailable" },
    );
    assert.deepEqual(
      await frames.deliver(state, source, "crm-installation", {
        ...draft,
        linkedThreadId: "different",
      }),
      { status: "unavailable" },
    );
    assert.deepEqual(
      await frames.deliver(state, source, "crm-installation", draft),
      { status: "drafted" },
    );
    beginHistoryCheck(state);
    assert.deepEqual(
      await frames.deliver(state, source, "crm-installation", draft),
      { status: "unavailable" },
    );
    assert.equal(calls, 1);
    remove();
  }
});

test("an inactive tab, a new visit in the destination, or another workspace cannot receive a draft", async () => {
  const state = fresh(thread);
  const destination = state.focus;
  navigate(state, destination, plugin, { target: "split" });
  const source = state.focus;
  const frames = pluginDraftFrames();
  frames.register(destination, thread.id, () =>
    assert.fail("unexpected delivery"),
  );
  assert.deepEqual(
    await pluginDraftFrames().deliver(state, source, "crm-installation", draft),
    { status: "unavailable" },
  );
  navigate(
    state,
    destination,
    { kind: "thread", id: "different" },
    { target: "current" },
  );
  assert.deepEqual(
    await frames.deliver(state, source, "crm-installation", draft),
    { status: "unavailable" },
  );
  navigate(state, destination, thread, { target: "current" });
  newTab(state);
  assert.deepEqual(
    await frames.deliver(state, source, "crm-installation", draft),
    { status: "unavailable" },
  );
});

test("only the authenticated member's live Private AI root selects an original-device receiver", async () => {
  const { linkedDraftFrame } = await import("../src/plugin-draft-frames.ts");
  const root = {
    id: thread.id,
    isPrivate: true,
    deletedAt: null,
    authorId: "member-b",
    agentPostKind: "thread",
  };
  assert.equal(
    linkedDraftFrame(root, thread.id, "member-b"),
    "local-agent-thread",
  );
  for (const change of [
    { authorId: "member-a" },
    { agentPostKind: "answer" },
    { agentPostKind: "prompt" },
    { agentPostKind: null },
    { deletedAt: "now" },
    { id: "other" },
  ])
    assert.equal(
      linkedDraftFrame({ ...root, ...change }, thread.id, "member-b"),
      undefined,
    );
  assert.equal(
    linkedDraftFrame({ ...root, isPrivate: false }, thread.id, "member-b"),
    "thread",
  );
  const state = fresh({ kind: "local-agent-thread", id: thread.id });
  const destination = state.focus;
  navigate(state, destination, plugin, { target: "split" });
  const frames = pluginDraftFrames();
  const calls = [];
  const remove = frames.register(
    destination,
    thread.id,
    async (value, lifetime) => {
      calls.push({ value, lifetime });
      return { status: value.send ? "sent" : "drafted" };
    },
    "local-agent-thread",
  );
  const caller = new AbortController();
  const route = { kind: "local-agent-thread", signal: caller.signal };
  const reference = pluginMessageRequests("server-bound-grant")(
    route.kind,
    true,
    "guest-request",
  );
  const direct = { ...draft, pluginMessage: reference };
  const deliver = (options, message = direct) =>
    frames.deliver(state, state.focus, "crm-installation", message, options);
  assert.deepEqual(await deliver({ ...route, kind: "thread" }), {
    status: "unavailable",
  });
  assert.deepEqual(await deliver(route), { status: "sent" });
  assert.deepEqual(calls[0].value.pluginMessage, reference);
  assert.deepEqual(await deliver(route, draft), { status: "drafted" });
  assert.equal(calls[1].value.send, false);
  assert.equal(calls[1].value.pluginMessage, undefined);
  caller.abort();
  assert.equal(calls[0].lifetime.aborted, true);
  assert.deepEqual(await deliver(route), { status: "unavailable" });
  const next = { ...route, signal: new AbortController().signal };
  assert.deepEqual(await deliver(next), { status: "sent" });
  navigate(
    state,
    destination,
    { kind: "local-agent-cached", id: thread.id },
    { target: "current" },
  );
  assert.deepEqual(await deliver(next), { status: "unavailable" });
  remove();
  assert.equal(calls[2].lifetime.aborted, true);
  assert.equal(calls.length, 3);
});

test("window.openai.sendFollowUpMessage sends one active ui/message and awaits its own reply", async () => {
  const { readFile } = await import("node:fs/promises");
  const { runInNewContext } = await import("node:vm");
  const source = await readFile(
    new URL("../src/features/plugins/openai-compat.js", import.meta.url),
    "utf8",
  );
  const window = new EventTarget(),
    requests = [];
  const parent = {
    postMessage: (message) => requests.push(structuredClone(message)),
  };
  runInNewContext(source, {
    window,
    parent,
    document: { currentScript: null },
    navigator: { language: "en-US" },
    CustomEvent,
  });
  const answer = window.openai.sendFollowUpMessage({
    prompt: "Continue the CRM lookup",
  });
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.method, "ui/message");
  assert.deepEqual(request.params, {
    role: "user",
    content: [{ type: "text", text: "Continue the CRM lookup" }],
    target: "active",
    send: true,
  });
  const respond = (sender, id, status) => {
    const event = Object.assign(new Event("message"), {
      source: sender,
      origin: "null",
      data: { jsonrpc: "2.0", id, result: { status } },
    });
    window.dispatchEvent(event);
  };
  respond({}, request.id, "wrong peer");
  respond(parent, "other", "wrong request");
  respond(parent, request.id, "sent");
  assert.equal((await answer).status, "sent");
  const pending = window.openai.sendFollowUpMessage({
    prompt: "Another message",
  });
  window.dispatchEvent(new Event("pagehide"));
  assert.equal((await pending).status, "unavailable");
  assert.equal(
    (await window.openai.sendFollowUpMessage({ prompt: " " })).status,
    "unavailable",
  );
  assert.equal(requests.length, 2);
});

test("a direct prompt retry keeps its host request UUID only within its originating guest", () => {
  const first = pluginMessageRequests("view-a");
  const request = first("local-agent-thread", true, 0);
  assert.equal(request.viewId, "view-a");
  assert.match(
    request.requestId,
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  assert.deepEqual(first("local-agent-thread", true, 0), request);
  assert.notEqual(
    first("local-agent-thread", true, "0").requestId,
    request.requestId,
  );
  assert.notEqual(
    first("local-agent-thread", true, 1).requestId,
    request.requestId,
  );
  const other = pluginMessageRequests("view-b")("local-agent-thread", true, 0);
  assert.equal(other.viewId, "view-b");
  assert.notEqual(other.requestId, request.requestId);
  assert.equal(first("thread", true, 0), undefined);
  assert.equal(first("local-agent-thread", false, 0), undefined);
});

const globalApp = {
  kind: "plugin",
  id: JSON.stringify({
    source: "installed",
    entrypoint: "global",
    pluginId: "crm-installation",
  }),
};
const unlinked = {
  plugin: { name: "crm", displayName: "CRM" },
  markdown: "Summarize Hanbit",
  pluginMessage: { viewId: "view", requestId: "request" },
  send: true,
};

test("07 AG-06: an unconnected app drafts into the conversation beside it and never sends", async () => {
  for (const placement of ["split", "drawer"]) {
    const channel = { kind: "channel", id: "general" };
    const state = fresh(channel);
    const destination = state.focus;
    navigate(state, destination, globalApp, { target: placement });
    const source = state.focus;
    const frames = pluginDraftFrames();
    const received = [];
    const remove = frames.register(
      destination,
      channel.id,
      async (value) => {
        received.push(value);
        return { status: "drafted" };
      },
      "conversation",
    );
    const active = { target: "active", signal: new AbortController().signal };
    assert.deepEqual(
      await frames.deliver(state, source, "crm-installation", unlinked, active),
      { status: "drafted" },
    );
    assert.deepEqual(received, [
      { ...unlinked, send: false, pluginMessage: undefined },
    ]);
    // target: new skips the conversation and falls back to the self chat.
    assert.equal(
      await frames.deliver(state, source, "crm-installation", unlinked, {
        ...active,
        target: "new",
      }),
      undefined,
    );
    assert.deepEqual(
      await frames.deliver(state, source, "another-installation", unlinked),
      { status: "unavailable" },
    );
    remove();
    // A channel without a composer shows a notice bar instead (01 I-20).
    assert.deepEqual(
      await frames.deliver(state, source, "crm-installation", unlinked, active),
      { status: "unavailable" },
    );
    assert.equal(received.length, 1);
  }
});

test("07 AG-06: with no conversation in the main tab, the draft waits for the self chat the host opens", async () => {
  const state = fresh({ kind: "project-files", id: "project" });
  navigate(state, state.focus, globalApp, { target: "split" });
  const source = state.focus;
  const frames = pluginDraftFrames();
  const signal = new AbortController().signal;
  assert.equal(
    await frames.deliver(state, source, "crm-installation", unlinked, {
      target: "active",
      signal,
    }),
    undefined,
  );
  const pending = frames.deliverWhenOpen("self-room", unlinked, signal);
  frames.register("other", "different-room", () =>
    assert.fail("another conversation"),
  );
  let value;
  frames.register(
    "self-frame",
    "self-room",
    async (draft) => {
      value = draft;
      return { status: "drafted" };
    },
    "conversation",
  );
  assert.deepEqual(await pending, { status: "drafted" });
  assert.equal(value.send, false);
  const cancelled = new AbortController();
  const late = frames.deliverWhenOpen(
    "missing-room",
    unlinked,
    cancelled.signal,
  );
  cancelled.abort();
  assert.deepEqual(await late, { status: "unavailable" });
});
