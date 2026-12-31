import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

const dialog = () => document.querySelector('[role="dialog"]');
const buttons = (name, root = dialog()) =>
  [...(root?.querySelectorAll("button") ?? [])].filter(
    (node) =>
      node.textContent.trim() === name ||
      node.getAttribute("aria-label") === name,
  );
const button = (name, root) => buttons(name, root)[0];
const text = () => dialog()?.textContent ?? "";
async function until(condition) {
  const end = Date.now() + 3500;
  while (!condition()) {
    assert.ok(
      Date.now() < end,
      `Waiting for ${condition}. Active: ${document.activeElement?.outerHTML.slice(0, 240)}. Dialog: ${text()}`,
    );
    await delay(10);
  }
}

async function setup(t) {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "https://workspace.example.test",
    pretendToBeVisual: true,
  });
  for (const name of [
    "window",
    "document",
    "location",
    "localStorage",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "Element",
    "Node",
    "NodeFilter",
    "ShadowRoot",
    "MutationObserver",
    "DOMRect",
    "Event",
    "CustomEvent",
    "PointerEvent",
    "KeyboardEvent",
    "getComputedStyle",
    "customElements",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "AbortController",
    "AbortSignal",
  ])
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: dom.window[name],
    });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  const { createElement: h } = await import("react");
  const { flushSync } = await import("react-dom");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const { userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup({ document });
  // Use Vite's in-process TSX/CSS loader only. No HTTP, WebSocket or watcher.
  const loader = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  assert.equal(loader.httpServer, null);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRoot(document.querySelector("main"));
  t.after(async () => {
    root.unmount();
    client.clear();
    await loader.close();
    dom.window.close();
  });
  function show(node) {
    flushSync(() => root.render(h(QueryClientProvider, { client }, node)));
  }
  const feature = (name) =>
    loader.ssrLoadModule(`/src/features/conversations/${name}`);
  return { loader, feature, show, user, h, client };
}

const members = [
  { id: "owner", name: "Recorder", avatar: "recorder.png", active: true },
  { id: "member", name: "Teammate", avatar: "teammate.png", active: true },
  { id: "former", name: "Former", active: false },
];
const unknown = { name: "Speaker 2", id: "local-speaker" };
const original = [
  {
    id: "a",
    threadId: "a",
    speaker: unknown,
    topic: 6,
    startMs: 1000,
    endMs: 2400,
    text: "Should we start on Friday?",
  },
  {
    id: "b",
    threadId: "b",
    speaker: { name: "Alex", id: "guest" },
    topic: 8,
    startMs: 4800,
    endMs: 6100,
    text: "Do we have a draft?",
  },
  {
    id: "c",
    threadId: "c",
    speaker: unknown,
    topic: 6,
    startMs: 370000,
    endMs: 373000,
    text: "Friday is still tentative. [$20]",
    uncertain: true,
  },
];
const meeting = {
  rootId: "meeting",
  revision: 7,
  source: "room",
  status: "ready",
  durationMs: 380000,
  speakerCount: 2,
  canManage: true,
};
const rootPost = {
  id: "meeting",
  channelId: "room",
  authorId: "owner",
  createdAt: "2026-12-31T00:00:00.000Z",
  body: "Scheduling",
  transcription: meeting,
};
const turnPost = (turn) => ({
  ...rootPost,
  id: turn.id,
  body: turn.text,
  transcription: { ...meeting, turn },
});
const session = { workspace: { id: "ws" }, member: members[0] };
const findLabel = (part) =>
  [...document.querySelectorAll("label")].find((label) =>
    label.textContent.includes(part),
  );

test("An approved source is explicit, private and bound to its original destination", async (t) => {
  const { h, show, feature, user } = await setup(t);
  const { Setup } = await feature("transcription/setup.tsx");
  let input;
  const client = {
    devices: async () => ({
      microphones: [{ id: "input", name: "USB microphone" }],
      apps: [{ id: "tab", name: "Choose a tab with audio" }],
      permission: "unknown",
    }),
  };
  show(
    h(Setup, {
      client,
      channel: { id: "room", name: "planning", project: "Launch" },
      initialPrivate: true,
      size: "compact",
      onStart: (value) => {
        input = value;
      },
    }),
  );
  await until(() => document.querySelector("select")?.value === "input");
  assert.match(document.body.textContent, /Only you can read it/);
  await user.click(findLabel("On a call"));
  await until(
    () =>
      document.querySelector('select[aria-label="Meeting app"]')?.value ===
      "tab",
  );
  assert.equal(input, undefined);
  await user.click(button("Start transcribing", document));
  assert.deepEqual(input, {
    channelId: "room",
    source: "call",
    microphoneId: "input",
    appId: "tab",
    isPrivate: true,
  });
  await user.click(findLabel("An audio file"));
  assert.equal(button("Transcribe and post", document).disabled, true);
  assert.match(document.body.textContent, /Only the transcript is posted/);
  assert.equal(document.querySelectorAll("input[type=file]").length, 1);
});

test("Live captions keep recent speech separate from the draft and expose interrupted capture", async (t) => {
  const { h, show, loader, user } = await setup(t);
  const { LiveCapture } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/transcription/live",
  );
  const { tailStart } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/transcription/format",
  );
  const long = "We have three proposals. Keep the original deadline.";
  assert.equal(
    long.slice(tailStart(long, 0, (at) => long.length - at <= 28)),
    "Keep the original deadline.",
  );
  const state = { isPrivate: true, turns: original, elapsedMs: 380000 };
  const actions = [];
  const props = {
    state,
    size: "floating",
    destination: "# planning",
    onPause: () => actions.push("resume"),
    onWrite: () => actions.push("write"),
    onToggle: () => actions.push("expand"),
    onStop: () => actions.push("stop"),
    paused: true,
    error: "Input interrupted.",
    avatar: () => undefined,
  };
  show(h(LiveCapture, props));
  assert.doesNotMatch(document.body.textContent, /Should we start/);
  assert.match(document.body.textContent, /Do we have a draft/);
  assert.match(document.body.textContent, /still tentative/);
  assert.equal(
    document.querySelector('[role="alert"]').textContent,
    "Input interrupted.",
  );
  for (const name of ["Resume", "Write a message", "Expand transcript"])
    await user.click(button(name, document));
  show(h(LiveCapture, { ...props, expanded: true }));
  assert.match(document.body.textContent, /Should we start/);
  await user.click(button("Stop and post", document));
  assert.deepEqual(actions, ["resume", "write", "expand", "stop"]);
});

test("Speaker attribution does not grant authorship or impersonate a matching member", async (t) => {
  const { feature } = await setup(t);
  const { postAuthor, threadActivities } = await feature("post-author.ts");
  const row = turnPost(original[0]);
  assert.equal(postAuthor(row, members).name, "Speaker 2");
  assert.equal(postAuthor(row, members).avatarSrc, undefined);
  const guest = { ...unknown, name: "Teammate" };
  const linked = { ...guest, id: "another", memberId: "member" };
  const author = (speaker) => ({ speaker, authorId: "owner" });
  const replies = threadActivities(
    { replyCount: 2, replyAuthors: [author(guest), author(linked)] },
    [],
    members,
  ).replies;
  assert.deepEqual(
    replies.people.map((p) => p.avatarSrc),
    [undefined, "teammate.png"],
  );
  assert.equal(row.authorId, "owner");
});

test("Transcript search, jump, scoped guest correction and Undo use real post IDs and revisions", async (t) => {
  const { feature, h, show, user } = await setup(t);
  const { MeetingReader, useMeetingReader, SpokenTime } = await feature(
    "transcription/reader.tsx",
  );
  const { TopicBranch } = await feature("transcription/branch.tsx");
  globalThis.CSS = { escape: (id) => id };
  let transcript = {
    rootId: "meeting",
    title: "Scheduling",
    revision: 7,
    turns: original,
  };
  const writes = [];
  const p = {
    session,
    location: { kind: "thread", id: "meeting" },
    command: async (def, input) => {
      if (def.name === "transcription.get") return transcript;
      if (def.name === "thread.get") return { thread: rootPost };
      if (def.name === "thread.listReplies") {
        assert.equal(input.threadId, "a");
        return { threads: [turnPost(original[2])], nextBefore: null };
      }
      if (def.name === "transcription.identify") {
        writes.push(input);
        transcript = {
          ...transcript,
          revision: transcript.revision + 1,
          turns: transcript.turns.map((turn) =>
            turn.id === input.turnId
              ? {
                  ...turn,
                  speaker: input.name
                    ? { id: "guest2", name: input.name }
                    : unknown,
                }
              : turn,
          ),
        };
        return transcript;
      }
      return { members };
    },
  };
  function Contents() {
    const reader = useMeetingReader();
    return h(
      "div",
      null,
      h(
        "button",
        { onClick: () => reader.open(rootPost, "search") },
        "Search transcript",
      ),
      h(TopicBranch, {
        p,
        number: 1,
        head: { ...turnPost(original[0]), replyCount: 1 },
        render: (row, part) =>
          h(
            "div",
            { "data-thread-row-focus": row.id, tabIndex: 0 },
            part.gapMinutes && `${part.gapMinutes} min later`,
            h(SpokenTime, { row, recorder: "Recorder" }),
          ),
      }),
    );
  }
  show(h(MeetingReader, { p }, h(Contents)));
  await until(() => document.body.textContent.includes("6 min later"));
  await user.click(button("Topic 1, 2 posts", document));
  assert.equal(document.querySelector('[data-thread-row-focus="c"]'), null);
  await user.click(button("Search transcript", document));
  await until(() => document.querySelector("[data-transcript-search]"));
  const field = document.querySelector("[data-transcript-search]");
  assert.equal(document.activeElement, field);
  await user.type(field, "Friday");
  assert.match(text(), /1 of 2/);
  await user.click(button("Next match"));
  assert.match(text(), /2 of 2/);
  assert.equal(
    dialog().querySelector('[aria-current="true"]').textContent,
    "06:10",
  );
  await user.click(
    button(
      "Go to post",
      dialog().querySelector('[aria-current="true"]').closest("li"),
    ),
  );
  await until(() => document.activeElement.dataset.threadRowFocus === "c");
  const c = document.querySelector('[data-thread-row-focus="c"]');
  await user.click(button("Identify", c));
  await until(() => findLabel("Someone outside the workspace"));
  assert.doesNotMatch(text(), /Former/);
  await user.click(findLabel("Only this post"));
  await user.click(findLabel("Someone outside the workspace"));
  await user.type(
    document.querySelector('[aria-label="Guest name"]'),
    "Guest One",
  );
  await user.click(button("Apply to 1 post"));
  await until(() => button("Undo", document));
  assert.deepEqual(writes[0], {
    rootId: "meeting",
    turnId: "c",
    scope: "turn",
    revision: 7,
    name: "Guest One",
  });
  await user.click(button("Undo", document));
  await until(() => writes.length === 2);
  assert.deepEqual(writes[1], {
    rootId: "meeting",
    turnId: "c",
    scope: "turn",
    revision: 8,
  });
});

test("Undo clears the last speech post and yields to manual scrolling", async (t) => {
  const { feature } = await setup(t);
  const { fitCorrectionNotice } = await feature("transcription/reader.tsx");
  globalThis.CSS = { escape: (id) => id };
  const pane = document.querySelector("main");
  pane.dataset.conversationThread = "meeting";
  pane.innerHTML = `<div data-slot="thread-screen-body">
    <div data-slot="reply-list"><article><button data-transcript-turn="c">08:26</button></article></div>
    </div><div data-correction-turn="c">Undo</div>`;
  const port = pane.firstElementChild;
  const list = port.firstElementChild;
  const post = list.firstElementChild;
  const undo = pane.lastElementChild;
  let height = 42;
  let resize;
  globalThis.ResizeObserver = class {
    constructor(fn) {
      resize = fn;
    }
    observe() {}
    disconnect() {}
  };
  pane.getBoundingClientRect = () => ({ bottom: 861 });
  port.getBoundingClientRect = () => ({ top: 98, bottom: 744, height: 646 });
  post.getBoundingClientRect = () => ({
    top: 683 - port.scrollTop,
    bottom: 819 - port.scrollTop,
    height: 136,
  });
  undo.getBoundingClientRect = () => ({
    top: 861 - parseFloat(undo.style.bottom) - height,
  });
  const release = fitCorrectionNotice(undo);
  assert.equal(
    post.getBoundingClientRect().bottom,
    undo.getBoundingClientRect().top - 8,
  );
  height += 20;
  resize();
  assert.equal(
    post.getBoundingClientRect().bottom,
    undo.getBoundingClientRect().top - 8,
  );
  port.dispatchEvent(new Event("wheel", { bubbles: true }));
  port.scrollTop = 10;
  resize();
  assert.equal(port.scrollTop, 10);
  release();
  assert.equal(list.style.paddingBottom, "");
  assert.equal(port.style.scrollPaddingBottom, "");
});

test("Root original focuses search and Go to post returns to the 19:02 correction in a collapsed topic", async (t) => {
  const { feature, h, show, user } = await setup(t);
  const { MeetingReader, SpokenTime } = await feature(
    "transcription/reader.tsx",
  );
  const { TopicBranch, TurnGap } = await feature("transcription/branch.tsx");
  const { threadLocation } = await feature("data.ts");
  globalThis.CSS = { escape: (id) => id };
  const unassigned = { id: "local-turn", name: "Unknown speaker" };
  const root = {
    replyAuthors: [{ authorId: "owner", speaker: unassigned }],
    ...rootPost,
    transcription: { ...meeting, durationMs: 1150000, postCount: 3 },
  };
  const { isRecordingCount, Recording } = await feature(
    "transcription/posts.tsx",
  );
  assert.equal(isRecordingCount(root), true);
  assert.equal(isRecordingCount({ ...rootPost, replyCount: 0 }), false);
  assert.equal(
    isRecordingCount({ ...turnPost(original[0]), replyCount: 1 }),
    false,
  );
  assert.equal(isRecordingCount({ id: "ordinary", replyCount: 1 }), false);
  assert.equal(threadLocation(root).transcriptionChannelId, root.channelId);
  const turns = original.map((turn, i) => ({
    ...turn,
    speaker: i === 2 ? unassigned : turn.speaker,
    startMs: [138000, 494000, 1142000][i],
    endMs: [140000, 498000, 1145000][i],
    text: i === 1 ? "I can check on Friday." : turn.text,
  }));
  assert.equal(
    threadLocation(turnPost(turns[0])).transcriptionChannelId,
    undefined,
  );
  let correction;
  const p = {
    session,
    location: { kind: "thread", id: root.id },
    command: async (def, input) => {
      if (def.name === "transcription.identify") {
        correction = input;
        return { rootId: root.id, title: "Scheduling", turns, revision: 8 };
      }
      if (def.name === "transcription.get")
        return { rootId: root.id, title: "Scheduling", turns, revision: 7 };
      if (def.name === "thread.get") return { thread: root };
      if (def.name === "thread.listReplies")
        return { threads: [turnPost(turns[2])], nextBefore: null };
      return { members };
    },
  };
  function Contents() {
    return h(
      "div",
      null,
      h(Recording, { p, row: root, members }),
      h(TopicBranch, {
        p,
        head: { ...turnPost(turns[0]), replyCount: 1 },
        number: 1,
        render: (row, part) =>
          h(
            "div",
            { "data-thread-row-focus": row.id, tabIndex: 0 },
            part.gapMinutes &&
              h(TurnGap, { minutes: part.gapMinutes, size: "compact" }),
            h(SpokenTime, { row, recorder: "Recorder" }),
            row.body,
          ),
      }),
    );
  }
  show(h(MeetingReader, { p }, h(Contents)));
  await until(() => document.body.textContent.includes("16 min later"));
  assert.equal(document.querySelector("[data-transcript-highlight]"), null);
  await user.click(button("Topic 1, 2 posts", document));
  assert.ok(
    document.querySelector(
      '[data-slot="avatar-fallback"] svg.lucide-user-round',
    ),
  );
  await user.click(button("Transcript", document));
  await until(() =>
    document.activeElement.hasAttribute("data-transcript-search"),
  );
  await user.type(document.activeElement, "Friday");
  for (const time of ["02:18", "08:14", "19:02"]) {
    if (time !== "02:18") await user.click(button("Next match"));
    assert.equal(
      dialog().querySelector('[aria-current="true"]').textContent,
      time,
    );
  }
  assert.match(text(), /3 of 3/);
  const selected = dialog()
    .querySelector('[aria-current="true"]')
    .closest("li");
  assert.match(selected.textContent, /Unclear speech/);
  assert.doesNotMatch(selected.textContent, /Guest|US/);
  assert.ok(selected.querySelector("svg.lucide-user-round"));
  assert.ok(button("Identify", selected));
  await user.click(button("Go to post", selected));
  await until(() => document.activeElement.dataset.threadRowFocus === "c");
  const marked = document.querySelector("[data-transcript-highlight]");
  assert.equal(marked.dataset.transcriptEntry, "c");
  assert.match(marked.textContent, /16 min later/);
  assert.equal(
    button("Topic 1, 2 posts", document).getAttribute("aria-expanded"),
    "true",
  );
  await until(() => !document.querySelector("[data-transcript-highlight]"));
  assert.equal(document.activeElement.dataset.threadRowFocus, "c");
  assert.doesNotMatch(marked.textContent, /Guest/);
  assert.ok(button("Identify", marked));
  await user.click(button("Transcript", document));
  await until(() => button("Identify"));
  await user.click(button("Identify"));
  await until(() => findLabel("Teammate"));
  assert.match(text(), /Identify speaker/);
  await user.click(findLabel("Teammate"));
  await user.click(button("Apply to 1 post"));
  await until(() => correction);
  assert.equal(correction.turnId, "c");
  assert.equal(correction.scope, "turn");
});

test("Recording times use capture start, never publication time, with relative-only imports", async (t) => {
  const { loader } = await setup(t);
  const { spokenAt, timeRange } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/transcription/format",
  );
  const start = new Date(2026, 11, 31, 13, 6, 0).toISOString();
  assert.equal(spokenAt(start, 130000), "1:08 PM");
  assert.equal(timeRange(start, 22000), "1:06 PM · 22 s");
  assert.equal(timeRange(start, 391000), "1:06–1:12 PM");
  assert.equal(spokenAt(undefined, 130000), "02:10");
  assert.equal(timeRange(undefined, 391000), "6 min 31 s");
  assert.equal(timeRange("invalid", 22000), "22 s");
});

test("Live UI keeps only a three-word tail provisional and flattens the meter on interruption", async (t) => {
  const { loader, h, show, user } = await setup(t);
  const { LiveCapture } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/transcription/live",
  );
  const state = {
    elapsedMs: 14500,
    level: 0.75,
    isPrivate: false,
    turns: [
      {
        ...original[0],
        speaker: { id: "unknown", name: "Unknown speaker" },
        uncertain: true,
        interim: true,
      },
      {
        ...original[1],
        speaker: { id: "me", name: "Recorder", memberId: "owner" },
        text: "The answer is nearly ready for review.",
        interim: true,
      },
    ],
  };
  const calls = [];
  const props = {
    state,
    paused: false,
    expanded: false,
    tablet: true,
    size: "standard",
    destination: "# planning",
    source: "iPad microphone",
    avatar: (id) => {
      calls.push(id);
      return undefined;
    },
    onStop: () => calls.push("stop"),
  };
  show(h(LiveCapture, props));
  assert.equal(document.querySelectorAll(".ws-interim").length, 1);
  assert.equal(
    document.querySelector(".ws-interim").textContent,
    "ready for review.",
  );
  assert.match(
    document.querySelector(".ws-interim").parentElement.className,
    /text-foreground/,
  );
  show(h(LiveCapture, { ...props, expanded: true }));
  assert.equal(document.querySelectorAll(".ws-interim").length, 1);
  assert.equal(
    document.querySelector(".ws-interim").textContent,
    "ready for review.",
  );
  assert.ok(document.querySelector("svg.lucide-user-round"));
  assert.ok(calls.includes("owner"));
  assert.match(
    document.body.textContent,
    /Unclear speech · 00:01 · Some words may be missing/,
  );
  assert.match(document.body.textContent, /iPad microphone/);
  const meter = () => document.querySelector('[aria-label="Input level"]');
  assert.equal(meter().value, 75);
  show(
    h(LiveCapture, {
      ...props,
      expanded: true,
      paused: true,
      state: { ...state, cannotResume: true },
      error: "The meeting ended.",
    }),
  );
  assert.equal(meter().value, 0);
  assert.equal(document.querySelector(".ws-interim"), null);
  assert.match(document.body.textContent, /Paused at 00:14/);
  assert.ok(button("Resume", document).disabled);
  assert.ok(!button("More options", document).disabled);
  await user.click(button("Stop and post", document));
  assert.equal(calls.at(-1), "stop");
});

test("Processing receipt badge follows the native time and topic titles are shared with original lines", async (t) => {
  const { h, show, loader, feature } = await setup(t);
  const { ThreadRow } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/thread/thread-row",
  );
  const { TranscriptBadge } = await feature("transcription/posts.tsx");
  show(
    h(ThreadRow, {
      author: { name: "Recorder" },
      timestamp: "10:15 AM",
      afterTimestamp: h(TranscriptBadge),
    }),
  );
  const header = document.querySelector('[data-slot="thread-header"]');
  assert.equal(header.lastElementChild.textContent, "Transcript");
  assert.equal(
    header.lastElementChild.previousElementSibling.textContent,
    "10:15 AM",
  );
  assert.equal(
    header.lastElementChild.querySelector("svg").getAttribute("stroke-width"),
    "1.5",
  );
  const { TopicBranch } = await feature("transcription/branch.tsx");
  const titled = { ...original[0], topicTitle: "Launch planning" };
  show(
    h(TopicBranch, {
      p: { session, location: {} },
      head: { ...turnPost(titled), replyCount: 0 },
      number: 1,
      render: () => null,
    }),
  );
  assert.ok(button("Launch planning, 1 post", document));
  const { Original } = await feature("transcription/dialogs.tsx");
  const { Dialog, DialogContent } = await loader.ssrLoadModule(
    "@work-system/ui/components/ui/dialog",
  );
  show(
    h(
      Dialog,
      { open: true },
      h(
        DialogContent,
        null,
        h(Original, {
          transcript: { title: "Schedule", turns: [titled, original[1]] },
          recorder: "Recorder",
          members,
          durationMs: 20000,
        }),
      ),
    ),
  );
  await until(() => text().includes("Launch planning"));
  assert.match(text(), /Topic 2/);
});

test("The call footer names the browser meeting tab and a second start tap cannot post", async (t) => {
  const { h, show, feature, loader, user } = await setup(t);
  const { useCaptureComposer } = await feature("transcription/composer.tsx");
  const { transcriptionClient } = await loader.ssrLoadModule(
    "@work-system/protocol/transcription-client",
  );
  const { Menu } = await import("@base-ui/react/menu");
  const command = async () => ({ members });
  const client = transcriptionClient({
    command,
    platform: "web",
    memberId: session.member.id,
    workspaceId: session.workspace.id,
    registrationId: window.location.origin,
  });
  t.after(() => client.dispose());
  const subscribers = new Set();
  let state = client.snapshot();
  let stops = 0;
  t.mock.method(client, "subscribe", (fn) => {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  });
  t.mock.method(client, "snapshot", () => state);
  t.mock.method(client, "devices", async () => ({
    apps: [{ id: "tab", name: "Choose a tab with audio" }],
    microphones: [{ id: "default", name: "Microphone" }],
    permission: "granted",
  }));
  t.mock.method(client, "start", async (input) => {
    state = { ...state, ...input, phase: "recording" };
    for (const fn of subscribers) fn();
  });
  t.mock.method(client, "stop", async () => {
    stops++;
  });
  function Channel() {
    const capture = useCaptureComposer(
      {
        command,
        session,
        channel: { id: "room", name: "planning", type: "workspace" },
        location: { kind: "channel", id: "room" },
      },
      { enabled: true, draft: true, isPrivate: true },
    );
    return (
      capture.panel ??
      h(
        Menu.Root,
        { open: true },
        h(Menu.Trigger, null, "Attach"),
        h(
          Menu.Portal,
          null,
          h(Menu.Positioner, null, h(Menu.Popup, null, capture.menu)),
        ),
      )
    );
  }
  show(h(Channel));
  await until(() => document.querySelector('[role="menuitem"]'));
  const transcribe = [...document.querySelectorAll('[role="menuitem"]')].find(
    (item) => item.textContent.includes("Transcribe conversation"),
  );
  await user.click(transcribe);
  await until(() => findLabel("On a call"));
  await user.click(findLabel("On a call"));
  await until(() => !button("Start transcribing", document).disabled);
  await user.click(button("Start transcribing", document));
  await until(() => button("Stop and post", document));
  await user.click(button("Stop and post", document));
  assert.equal(stops, 0);
  await user.click(button("Expand transcript", document));
  assert.match(document.body.textContent, /Microphone and meeting tab/);
  assert.doesNotMatch(document.body.textContent, /Choose a tab with audio/);
  await delay(625);
  await user.click(button("Stop and post", document));
  assert.equal(stops, 1);
});
