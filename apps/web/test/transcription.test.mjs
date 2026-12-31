import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import {
  firstFollowUp,
  originalDestination,
  recordingRoot,
  topicPost,
} from "../src/features/conversations/transcription/native.ts";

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

async function setup(t, mode = "test") {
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
    "HTMLSelectElement",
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
    mode,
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
    topicThreadId: "schedule",
    speaker: unknown,
    topic: 0,
    startMs: 1000,
    endMs: 2400,
    text: "Should we start on Friday?",
  },
  {
    id: "b",
    threadId: "b",
    topicThreadId: "customer",
    speaker: { name: "Alex", id: "guest" },
    topic: 8,
    startMs: 4800,
    endMs: 6100,
    text: "Do we have a draft?",
  },
  {
    id: "c",
    threadId: "c",
    topicThreadId: "schedule",
    speaker: unknown,
    topic: 0,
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
  id: turn.threadId,
  parentThreadId: turn.topicThreadId,
  body: turn.text,
  transcription: { ...meeting, turn },
});
const topicRow = (id, topic, body) => ({
  ...rootPost,
  id,
  body,
  parentThreadId: rootPost.id,
  transcription: { ...meeting, topic },
});
const schedule = topicRow("schedule", 0, "Release schedule");
const customer = topicRow("customer", 8, "Customer notice");
const session = { workspace: { id: "ws", name: "North" }, member: members[0] };
const findLabel = (part) =>
  [...document.querySelectorAll("label")].find((label) =>
    label.textContent.includes(part),
  );

test("An approved source is explicit, private and bound to its original destination", async (t) => {
  const { h, show, feature, user } = await setup(t);
  const { Setup } = await feature("transcription/setup.tsx");
  let input;
  const client = {
    models: async (channelId) => {
      assert.equal(channelId, "room");
      return { workspace: { name: "Editor" }, personal: [] };
    },
    devices: async () => ({
      microphones: [{ id: "input", name: "USB microphone" }],
      apps: [{ id: "tab", name: "Choose a tab with audio" }],
      permission: "unknown",
    }),
  };
  show(
    h(Setup, {
      client,
      workspaceName: session.workspace.name,
      channel: { id: "room", name: "planning", project: "Launch" },
      initialPrivate: true,
      size: "compact",
      onStart: (value) => {
        input = value;
      },
    }),
  );
  await until(() => document.querySelector("select")?.value === "input");
  assert.equal(document.querySelectorAll('[role="checkbox"]').length, 1);
  assert.doesNotMatch(
    document.body.textContent,
    /Everyone with|Only you can|Before you start|Thread model|marked as transcribed/,
  );
  await user.click(button("Model and privacy", document));
  await until(() => text().includes("Only you can read them"));
  assert.match(text(), /EditorNorth workspace/);
  assert.match(text(), /Stays on this device/);
  assert.doesNotMatch(text(), /another workspace model/);
  assert.equal(dialog().querySelector('[role="combobox"]'), null);
  await user.keyboard("{Escape}");
  await until(() => !dialog());
  await user.click(findLabel("On a call"));
  await until(
    () =>
      document.querySelector('select[aria-label="Meeting app"]')?.value ===
      "tab",
  );
  assert.equal(input, undefined);
  await user.click(button("Start transcribing", document));
  const confirmation = () => document.querySelector('[role="alertdialog"]');
  await until(confirmation);
  assert.match(
    confirmation().textContent,
    /A model in North workspace gets this recording’s text/,
  );
  assert.doesNotMatch(confirmation().textContent, /Editor|fallback/);
  assert.equal(input, undefined);
  await user.click(button("Cancel", confirmation()));
  await until(() => !confirmation());
  assert.equal(input, undefined);
  await user.click(button("Start transcribing", document));
  await until(confirmation);
  await user.click(button("Allow for this recording", confirmation()));
  await until(() => !confirmation());
  assert.deepEqual(input, {
    model: { scope: "workspace", allowPrivate: true },
    channelId: "room",
    source: "call",
    microphoneId: "input",
    appId: "tab",
    isPrivate: true,
  });
  await user.click(findLabel("An audio file"));
  assert.equal(button("Transcribe and post", document).disabled, true);
  assert.equal(document.querySelectorAll("input[type=file]").length, 1);
  const file = new window.File(["sample"], "sample.wav", { type: "audio/wav" });
  t.mock.method(URL, "createObjectURL", () => "blob:sample");
  t.mock.method(window.HTMLMediaElement.prototype, "load", () => {});
  await user.upload(document.querySelector("input[type=file]"), file);
  input = undefined;
  await user.click(button("Transcribe and post", document));
  await until(confirmation);
  assert.equal(input, undefined);
  await user.click(button("Allow for this recording", confirmation()));
  assert.deepEqual(input, {
    channelId: "room",
    source: "file",
    isPrivate: true,
    model: { scope: "workspace", allowPrivate: true },
    file,
  });
});

const personal = {
  name: "Writer",
  aiModelId: "d20fe1f2-b785-44ab-bbe4-3942f7fc262a",
  modelId: "direct",
};
const modelSetup = (models, onStart) => ({
  client: {
    models,
    devices: async () => ({
      microphones: [],
      apps: [],
      permission: "granted",
      macName: "Recording Mac",
    }),
  },
  workspaceName: session.workspace.name,
  channel: { id: "room", name: "planning" },
  initialPrivate: false,
  size: "standard",
  onStart,
});

test("Only the native Mac binds the cancellable local personal model command", async (t) => {
  const { h, show, feature } = await setup(t);
  const { useCaptureClient } = await feature("transcription/client.ts");
  const command = async () => ({ personal: [personal] });
  let client;
  function Capture() {
    client = useCaptureClient({ command, session });
    return null;
  }
  show(h(Capture));
  assert.equal(client.options.personalModel, undefined);
  assert.deepEqual((await client.models("room")).personal, []);
  client.dispose();

  globalThis.workSystemTranscription = {};
  t.after(() => {
    delete globalThis.workSystemTranscription;
    client.dispose();
  });
  const signal = new AbortController().signal;
  const requested = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requested.push({
      path: url.pathname,
      input: JSON.parse(options.body),
      signal: options.signal,
    });
    return Response.json({ text: "organized" });
  });
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:39001",
      token: "fixture",
    }),
  };
  show(h(Capture));
  assert.deepEqual((await client.models("room")).personal, [personal]);
  const input = {
    expectedWorkspaceId: session.workspace.id,
    expectedMemberId: session.member.id,
    rootId: "meeting",
    aiModelId: personal.aiModelId,
    modelId: personal.modelId,
    batch: "opaque test batch",
  };
  assert.deepEqual(await client.options.personalModel(input, signal), {
    text: "organized",
  });
  assert.deepEqual(requested, [
    { path: "/api/commands/local.models.transcription", input, signal },
  ]);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(client.options.personalModel(input, cancelled.signal), {
    name: "AbortError",
  });
  assert.equal(requested.length, 1);
});

test("Mac defaults follow privacy until the recorder makes an explicit choice", async (t) => {
  const { h, show, feature, user } = await setup(t);
  window.workSystemLocal = {};
  const { Setup } = await feature("transcription/setup.tsx");
  const starts = [];
  show(
    h(
      Setup,
      modelSetup(
        async () => ({
          workspace: { name: "Editor", hasFallback: true },
          personal: [personal],
        }),
        (input) => starts.push(input),
      ),
    ),
  );
  const start = () => button("Start transcribing", document);
  const privacy = () => document.querySelector('[role="checkbox"]');
  await until(() => !start().disabled);
  await user.click(start());
  assert.deepEqual(starts.pop().model, { scope: "workspace" });
  await user.click(privacy());
  await user.click(start());
  const chosen = {
    scope: "personal",
    aiModelId: personal.aiModelId,
    modelId: personal.modelId,
  };
  assert.deepEqual(starts.pop().model, chosen);
  const details = () => button("Model and privacy", document);
  await user.click(details());
  await until(() => text().includes("Writer · Personal"));
  assert.match(text(), /Stays on this Mac/);
  assert.doesNotMatch(text(), /another workspace model|confirm before/);
  async function select(label) {
    await user.click(dialog().querySelector('[role="combobox"]'));
    const option = () =>
      Array.from(document.querySelectorAll('[role="option"]')).find(
        (node) => node.textContent === label,
      );
    await until(
      () => option() && getComputedStyle(option()).pointerEvents !== "none",
    );
    await user.click(option());
    await until(() =>
      dialog()
        .querySelector('[role="combobox"][aria-expanded="false"]')
        ?.textContent.includes(label),
    );
  }
  await select("Editor · North workspace");
  assert.match(
    text(),
    /If it isn’t available, another workspace model is used./,
  );
  assert.match(text(), /For a private recording, you confirm/);
  await user.keyboard("{Escape}");
  await until(() => !dialog());
  await user.click(start());
  await until(() => button("Allow for this recording", document));
  assert.equal(starts.length, 0);
  await user.keyboard("{Escape}");
  await until(() => !document.querySelector('[role="alertdialog"]'));
  await user.click(privacy());
  await user.click(details());
  await until(dialog);
  await select("Writer · Personal");
  await user.keyboard("{Escape}");
  await until(() => !dialog());
  await user.click(privacy());
  await user.click(privacy());
  await user.click(start());
  assert.equal(starts[0].isPrivate, false);
  assert.deepEqual(starts[0].model, chosen);
});

test("Unavailable models disable local start, with recovery inside details", async (t) => {
  const { h, show, feature, user } = await setup(t);
  const { Setup } = await feature("transcription/setup.tsx");
  let calls = 0;
  let started;
  const props = modelSetup(
    async () => {
      if (++calls === 1) throw new Error("Offline");
      return { workspace: { name: "Editor" }, personal: [] };
    },
    (input) => {
      started = input;
    },
  );
  show(h(Setup, props));
  await until(() => button("No model available", document));
  const start = () => button("Start transcribing", document);
  assert.equal(start().disabled, true);
  await user.click(button("No model available", document));
  await until(() => button("Try again"));
  assert.doesNotMatch(text(), /personal model on this Mac/);
  await user.click(button("Try again"));
  await until(() => text().includes("Editor") && !start().disabled);
  assert.equal(calls, 2);
  await user.keyboard("{Escape}");
  await until(() => !dialog());
  await user.click(start());
  assert.deepEqual(started.model, { scope: "workspace" });
});

test("A paired iPad defers choice and private consent to the recording Mac", async (t) => {
  const { h, show, feature, user } = await setup(t, "ipad");
  const { Setup } = await feature("transcription/setup.tsx");
  let started;
  show(
    h(Setup, {
      ...modelSetup(
        async () => ({ personal: [] }),
        (input) => {
          started = input;
        },
      ),
      initialPrivate: true,
    }),
  );
  await until(() => button("No model available", document));
  assert.equal(button("Start transcribing", document).disabled, true);
  await user.click(findLabel("Meeting on my Mac"));
  await until(() => !button("Send request to Mac", document)?.disabled);
  await user.click(button("Model and privacy", document));
  await until(() => text().includes("Chosen on your Mac"));
  assert.match(text(), /Stays on your Mac/);
  await user.keyboard("{Escape}");
  await until(() => !dialog());
  await user.click(button("Send request to Mac", document));
  assert.deepEqual(started, {
    source: "mac",
    channelId: "room",
    isPrivate: true,
  });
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

test("Only the first visible posted response after generated siblings gets a boundary", () => {
  const opening = turnPost(original[0]);
  const answer = turnPost(original[2]);
  const reply = { id: "reply", type: "thread", parentThreadId: schedule.id };
  const later = { ...reply, id: "later" };
  const hidden = { ...reply, id: "secret", isPrivate: true };
  const rootReply = { ...reply, parentThreadId: rootPost.id };
  const activity = { ...reply, id: "event", type: "activity" };
  assert.equal(recordingRoot(rootPost), true);
  assert.equal(recordingRoot(schedule), false);
  assert.equal(topicPost(schedule), true);
  assert.equal(topicPost(opening), false);
  assert.equal(firstFollowUp(rootPost, [schedule, customer]), undefined);
  assert.equal(
    firstFollowUp(rootPost, [schedule, customer, rootReply]),
    reply.id,
  );
  assert.equal(firstFollowUp(schedule, [reply, later]), undefined);
  assert.equal(firstFollowUp(schedule, [opening, answer]), undefined);
  assert.equal(
    firstFollowUp(
      schedule,
      [opening, answer, activity, hidden, reply, later],
      true,
    ),
    reply.id,
  );
  assert.equal(
    firstFollowUp(
      schedule,
      [opening, answer, activity, hidden, reply, later],
      false,
    ),
    hidden.id,
  );
  assert.equal(
    firstFollowUp(schedule, [
      opening,
      { ...reply, deletedAt: "removed" },
      later,
    ]),
    later.id,
  );
  assert.equal(
    firstFollowUp(schedule, [{ ...opening, deletedAt: "removed" }, reply]),
    undefined,
  );
  assert.equal(firstFollowUp(schedule, [opening, rootReply]), undefined);
  assert.equal(
    firstFollowUp(answer, [{ ...reply, parentThreadId: answer.id }]),
    undefined,
  );
  assert.equal(firstFollowUp(schedule, [reply, opening, later]), later.id);
  for (const origin of [
    { authorAgent: "Local", agentPostKind: "answer" },
    { authorCloudAgent: { id: "agent" } },
    { viaPlugin: "Plugin" },
  ]) {
    assert.equal(
      firstFollowUp(schedule, [
        opening,
        answer,
        { ...reply, ...origin },
        later,
      ]),
      reply.id,
    );
  }
});

test("Original jumps use the real topic, including topic zero, and reject inaccessible or unrelated destinations", () => {
  for (const turn of original) {
    const topic = turn.topic === 0 ? schedule : customer;
    const thread = turnPost(turn);
    const source = { thread, ancestors: [rootPost, topic] };
    const target = { kind: "thread", id: topic.id, replyId: thread.id };
    assert.deepEqual(originalDestination(rootPost, turn, source), target);
    assert.deepEqual(
      originalDestination(
        rootPost,
        { ...turn, topicThreadId: undefined },
        source,
      ),
      target,
    );
    assert.equal(
      originalDestination(rootPost, turn, { ...source, ancestors: [rootPost] }),
      undefined,
    );
    for (const changes of [
      { deletedAt: "deleted" },
      { channelId: "elsewhere" },
      { isPrivate: true },
      { parentThreadId: "other" },
      { transcription: undefined },
    ]) {
      assert.equal(
        originalDestination(rootPost, turn, {
          ...source,
          thread: { ...thread, ...changes },
        }),
        undefined,
      );
    }
  }
});

async function openMenu(t, row, overrides = {}) {
  const { feature, h, show, user, loader } = await setup(t);
  const { MeetingReader, TranscriptMenu } = await feature(
    "transcription/reader.tsx",
  );
  const { ThreadMenuItems } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/thread/thread-menu-items",
  );
  const { Menu } = await import("@base-ui/react/menu");
  const writes = [],
    visits = [],
    reads = [];
  let transcript = {
    rootId: rootPost.id,
    title: rootPost.body,
    revision: 7,
    turns: overrides.turns ?? original,
  };
  const root = overrides.root ?? rootPost;
  const p = {
    session,
    location: { kind: "channel", id: root.channelId },
    navigate: (...args) => visits.push(args),
    command: async (def, input) => {
      reads.push(def.name);
      if (def.name === "transcription.get") return transcript;
      if (def.name === "thread.get") {
        if (input.threadId === root.id) return { thread: root, ancestors: [] };
        const turn = transcript.turns.find(
          (t) => t.threadId === input.threadId,
        );
        return {
          thread: turnPost(turn),
          ancestors: [root, turn.topic === 0 ? schedule : customer],
        };
      }
      if (def.name === "transcription.identify") {
        writes.push(input);
        transcript = {
          ...transcript,
          revision: transcript.revision + 1,
          turns: transcript.turns.map((t) =>
            t.id === input.turnId
              ? {
                  ...t,
                  speaker: input.name
                    ? { id: "corrected", name: input.name }
                    : unknown,
                }
              : t,
          ),
        };
        return transcript;
      }
      return { members };
    },
  };
  show(
    h(
      MeetingReader,
      { p },
      h(
        Menu.Root,
        { defaultOpen: true },
        h(Menu.Trigger, null, "More"),
        h(
          Menu.Portal,
          null,
          h(
            Menu.Positioner,
            null,
            h(
              Menu.Popup,
              null,
              h(ThreadMenuItems, {
                frame: "main",
                canReact: true,
                canReply: true,
                canViewContext: true,
                isAuthor: recordingRoot(row),
                generated: !!row.transcription,
                transcriptActions: h(TranscriptMenu, { row }),
              }),
            ),
          ),
        ),
      ),
    ),
  );
  const entries = () => [...document.querySelectorAll('[role="menuitem"]')];
  const item = (name) =>
    entries().find((el) => el.textContent.trim().startsWith(name));
  await until(() => item("View context"));
  const labels = entries().map((el) => el.textContent.trim());
  const actions = labels.slice(labels.indexOf("View context") + 1);
  return { user, item, labels, actions, visits, writes, reads };
}

test("Root search retains position across Back, corrects only one utterance and supports Undo", async (t) => {
  const { user, item, actions, writes, reads } = await openMenu(t, rootPost);
  assert.deepEqual(actions.slice(0, 2), [
    "View original transcript",
    "Search transcript",
  ]);
  assert.ok(item("Delete"));
  assert.equal(item("Edit"), undefined);
  assert.ok(item("Share") && item("Reply") && item("Add reaction"));
  assert.ok(!reads.includes("transcription.get"));
  await user.click(item("Search transcript"));
  await until(() =>
    document.activeElement.hasAttribute("data-transcript-search"),
  );
  await user.type(document.activeElement, "Friday");
  await user.click(button("Next match"));
  assert.match(text(), /2 of 2/);
  const active = () =>
    dialog().querySelector('[aria-current="true"]').closest("li");
  assert.ok(button("Select 06:10", active()));
  await user.click(button("Identify", active()));
  await until(() => button("Back"));
  await user.click(button("Back"));
  await until(() => button("Next match"));
  assert.equal(
    document.querySelector("[data-transcript-search]").value,
    "Friday",
  );
  assert.match(text(), /2 of 2/);
  assert.match(active().textContent, /Unclear speech/);
  await user.click(button("Identify", active()));
  await until(() => findLabel("Only this post"));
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

test("Topic zero opens its first original line and jumps to a later correction on the same native topic", async (t) => {
  const turns = original.map((turn, i) => ({
    ...turn,
    startMs: [138000, 494000, 1142000][i],
    endMs: [140000, 498000, 1145000][i],
    text: i === 1 ? "I can check on Friday." : turn.text,
  }));
  const { user, item, actions, visits, reads } = await openMenu(t, schedule, {
    turns,
  });
  assert.equal(actions[0], "View original transcript");
  assert.equal(item("Search transcript"), undefined);
  assert.equal(item("Identify speaker"), undefined);
  assert.equal(item("Delete"), undefined);
  await user.click(item("View original transcript"));
  await until(() => button("Select 02:18"));
  assert.equal(button("Select 02:18").getAttribute("aria-current"), "true");
  await user.type(document.querySelector("[data-transcript-search]"), "Friday");
  await user.click(button("Next match"));
  await user.click(button("Next match"));
  assert.match(text(), /3 of 3/);
  assert.equal(button("Select 19:02").getAttribute("aria-current"), "true");
  await user.click(button("Go to post"));
  await until(() => visits.length === 1);
  assert.deepEqual(visits[0], [
    { kind: "thread", id: schedule.id, replyId: "c" },
    { element: "thread" },
  ]);
  assert.ok(!reads.includes("thread.listReplies"));
});

test("Unassigned speech is identified in its own menu and original, with no guest or initials", async (t) => {
  const turn = {
    ...original[2],
    speaker: { id: "unassigned", name: "Unknown speaker" },
  };
  const { user, item, actions, writes } = await openMenu(t, turnPost(turn), {
    turns: [turn],
  });
  assert.deepEqual(actions.slice(0, 2), [
    "View original transcript",
    "Identify speaker…",
  ]);
  assert.equal(item("Delete"), undefined);
  await user.click(item("View original transcript"));
  await until(() => button("Identify"));
  assert.match(text(), /Unclear speech/);
  assert.doesNotMatch(text(), /Guest|US/);
  assert.ok(dialog().querySelector("svg.lucide-user-round"));
  await user.click(button("Identify"));
  await until(() => findLabel("Teammate"));
  await user.click(findLabel("Teammate"));
  await user.click(button("Apply to 1 post"));
  await until(() => writes.length === 1);
  assert.equal(writes[0].turnId, turn.id);
  assert.equal(writes[0].scope, "turn");
});

test("Named speech can be unlinked without giving the recorder ordinary edit rights to the turn", async (t) => {
  const { item, user, writes } = await openMenu(t, turnPost(original[1]));
  assert.equal(item("Edit"), undefined);
  assert.equal(item("Delete"), undefined);
  assert.equal(item("Search transcript"), undefined);
  await user.click(item("Change speaker"));
  await until(() => findLabel("Unlink speaker"));
  assert.ok(button("Cancel"));
  assert.equal(button("Back"), undefined);
  await user.click(findLabel("Unlink speaker"));
  await user.click(button("Apply to 1 post"));
  await until(() => writes.length === 1);
  assert.deepEqual(writes[0], {
    rootId: rootPost.id,
    turnId: "b",
    scope: "turn",
    revision: 7,
  });
});

test("Read-only attribution allows opening the original but never correction", async (t) => {
  const root = { ...rootPost, transcription: { ...meeting, canManage: false } };
  const row = turnPost(original[1]);
  row.transcription.canManage = false;
  const { item, user } = await openMenu(t, row, { root });
  assert.equal(item("Change speaker"), undefined);
  await user.click(item("View original transcript"));
  await until(() => button("Go to post"));
  assert.equal(button("Select 00:04").getAttribute("aria-current"), "true");
  assert.equal(button("Change speaker"), undefined);
  assert.equal(button("Identify"), undefined);
  assert.match(text(), /Guest/);
  window.dispatchEvent(new Event("work-system:unauthenticated"));
  await until(() => !dialog());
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
  const titled = { ...original[0], topicTitle: "Launch planning" };
  const { postAuthor, threadActivities } = await feature("post-author.ts");
  const { RecordingProgress } = await feature("transcription/posts.tsx");
  for (const row of [rootPost, schedule, turnPost(titled)]) {
    show(
      h(ThreadRow, {
        author: postAuthor(row, members),
        timestamp: "Dec 31, 26",
        children: row.body,
        attachments: h(RecordingProgress, { p: { session }, row }),
      }),
    );
    assert.match(document.body.textContent, /Dec 31, 26/);
    assert.doesNotMatch(
      document.body.textContent,
      /Transcribed|Guest|Transcript|Identify|Recorded conversation/,
    );
  }
  assert.match(document.body.textContent, /S2/);
  assert.equal(
    threadActivities({ ...rootPost, replyCount: 2 }, [], members).replies.count,
    2,
  );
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
  t.mock.method(client, "models", async () => ({
    workspace: { name: "Editor" },
    personal: [],
  }));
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
  await until(() => button("Allow for this recording", document));
  await user.click(button("Allow for this recording", document));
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
