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
import { isIgnoredScrollTarget } from "../src/frame-scroll.ts";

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
  const requests = [];
  const client = {
    models: async (channelId) => {
      requests.push(channelId);
      return new Promise(() => {});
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
  await until(() => button("USB microphone", document));
  assert.equal(document.querySelectorAll('[role="checkbox"]').length, 1);
  assert.doesNotMatch(
    document.body.textContent,
    /Everyone with|Only you can|Before you start|Thread model|marked as transcribed|Posts to|planning|Launch|Permissions|Allowed|Cancel/,
  );
  assert.equal(button("Model and privacy", document), undefined);
  await user.click(button("Audio and privacy", document));
  await until(() => text().includes("Only you can read the threads"));
  assert.match(text(), /Stays on this device/);
  assert.match(
    text(),
    /Choose a model after you stop\. It gets the text only when you choose Organize\./,
  );
  assert.match(
    text(),
    /Each topic gets its own thread\. Only you can read the threads and the original transcript/,
  );
  assert.match(text(), /Let everyone know/);
  assert.equal(trigger(), null);
  await user.keyboard("{Escape}");
  await until(() => !dialog());
  assert.deepEqual(requests, []);
  await user.click(button("Call", document));
  await until(() => button("Meeting tab", document));
  assert.match(
    document.body.textContent,
    /Share only the meeting tab with tab audio on\./,
  );
  assert.equal(input, undefined);
  await user.click(button("Start transcribing", document));
  assert.equal(confirmation(), null);
  assert.deepEqual(requests, []);
  assert.deepEqual(input, {
    channelId: "room",
    source: "call",
    microphoneId: "input",
    appId: "tab",
    isPrivate: true,
  });
  await user.click(button("Audio file", document));
  await user.click(button("Audio and privacy", document));
  await until(() => text().includes("Choose a model after posting."));
  await user.keyboard("{Escape}");
  await until(() => !dialog());
  assert.equal(button("Transcribe and post", document).disabled, true);
  assert.equal(document.querySelectorAll("input[type=file]").length, 1);
  const file = new window.File(["sample"], "sample.wav", { type: "audio/wav" });
  t.mock.method(URL, "createObjectURL", () => "blob:sample");
  t.mock.method(window.HTMLMediaElement.prototype, "load", () => {});
  await user.upload(document.querySelector("input[type=file]"), file);
  input = undefined;
  await user.click(button("Transcribe and post", document));
  assert.deepEqual(requests, ["room"]);
  assert.equal(confirmation(), null);
  assert.deepEqual(input, {
    channelId: "room",
    source: "file",
    isPrivate: true,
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

test("Setup rechecks the device after the first denial and requires a fresh Start", async (t) => {
  for (const [platform, action] of [
    ["mac", "Open System Settings"],
    ["ipad", "Open Settings"],
    ["web", "Check again"],
  ]) {
    await t.test(platform, async (t) => {
      const { h, show, feature, user } = await setup(t, platform);
      if (platform === "mac") window.workSystemLocal = {};
      const { Setup } = await feature("transcription/setup.tsx");
      let permission = "unknown";
      const onStart = t.mock.fn();
      const props = modelSetup(undefined, onStart);
      props.renderModes = (help) => h("nav", null, help);
      const settings = t.mock.fn(async () => {});
      props.client.settings = settings;
      props.client.devices = async () => ({
        microphones: [{ id: "mic", name: "Room microphone" }],
        apps: [],
        permission,
      });
      const start = () => button("Start transcribing", document);
      const recover = () => button(action, document);
      show(h(Setup, props));
      await until(() => !start().disabled);
      assert.equal(
        button("Audio and privacy", document.querySelector("nav")),
        undefined,
      );
      assert.equal(buttons("Audio and privacy", document).length, 1);
      assert.doesNotMatch(
        document.body.textContent,
        /Permissions|planning|Cancel/,
      );
      await user.click(start());
      permission = "denied";
      show(h(Setup, { ...props, error: "The initial start failed." }));
      await until(() => recover() && !recover().disabled);
      assert.equal(start(), undefined);
      assert.equal(recover().dataset.variant, "default");
      assert.equal(document.querySelectorAll('[role="alert"]').length, 1);
      assert.doesNotMatch(document.body.textContent, /initial start failed/);
      assert.match(
        document.body.textContent,
        platform === "web" ? /site settings/ : /Microphone access is off\./,
      );
      assert.equal(settings.mock.callCount(), 0);
      await user.click(recover());
      assert.equal(settings.mock.callCount(), platform === "web" ? 0 : 1);
      window.dispatchEvent(new Event("focus"));
      await until(() => recover() && !recover().disabled);
      permission = "granted";
      if (platform === "web") await user.click(recover());
      else document.dispatchEvent(new Event("visibilitychange"));
      await until(() => start() && !start().disabled);
      assert.equal(document.querySelector('[role="alert"]'), null);
      assert.equal(recover(), undefined);
      assert.equal(onStart.mock.callCount(), 1);
      await user.click(start());
      assert.equal(onStart.mock.callCount(), 2);
    });
  }
});

test("Setup never derives system capture or microphone off from discovered devices", async (t) => {
  for (const platform of ["mac", "web"]) {
    await t.test(platform, async (t) => {
      const { h, show, feature, user } = await setup(t, platform);
      if (platform === "mac") window.workSystemLocal = {};
      const { Setup } = await feature("transcription/setup.tsx");
      const starts = [];
      const props = modelSetup(undefined, (input) => starts.push(input));
      const normal = platform === "mac" ? "meeting" : "tab";
      props.client.devices = async () => ({
        permission: "granted",
        systemAudio: true,
        apps: [
          { id: "system-audio", name: "Unexpected device" },
          { id: normal, name: "Meeting" },
        ],
        microphones: [
          { id: "off", name: "Unexpected input" },
          { id: "mic", name: "Built-in mic" },
        ],
      });
      show(h(Setup, props));
      const start = () => button("Start transcribing", document);
      await until(() => start() && !start().disabled);
      await user.click(start());
      assert.equal(starts[0].microphoneId, "mic");
      assert.equal(starts[0].appId, undefined);
      await user.click(button("Call", document));
      await until(() => start() && !start().disabled);
      if (platform === "web") {
        await user.click(button("Meeting tab", document));
        await until(() => document.querySelector('[role="menuitemradio"]'));
        assert.doesNotMatch(document.body.textContent, /All system audio/);
        await user.keyboard("{Escape}");
        await until(() => !document.querySelector('[role="menu"]'));
      }
      await user.click(start());
      assert.equal(starts[1].appId, normal);
      assert.equal(starts[1].microphoneId, "mic");
      assert.doesNotMatch(
        document.body.textContent,
        /Unexpected device|Unexpected input/,
      );
    });
  }
});

async function chooseCaptureInput(user, label, option) {
  await user.click(document.querySelector(`[data-picker="${label}"]`));
  const row = () =>
    [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (item) => item.textContent === option,
    );
  await until(row);
  await user.click(row());
  await until(() => !document.querySelector('[role="menu"]'));
}

test("Setup requires an explicit local system choice each time, even with no devices", async (t) => {
  const { h, show, feature, user } = await setup(t);
  window.workSystemLocal = {};
  const { Setup } = await feature("transcription/setup.tsx");
  const starts = [];
  const props = modelSetup(undefined, (input) => starts.push(input));
  props.initialPrivate = true;
  props.client.devices = async () => ({
    apps: [],
    microphones: [],
    permission: "denied",
    systemAudio: true,
  });
  props.client.settings = t.mock.fn(async () => {});
  const render = () => show(h(Setup, props));
  render();
  await until(() => button("Open System Settings", document));
  await user.click(button("Call", document));
  await until(() => button("Choose audio", document));
  await chooseCaptureInput(user, "Call audio", "All system audio");
  assert.ok(button("Open System Settings", document));
  await chooseCaptureInput(user, "Microphone", "Off");
  assert.ok(button("Mic off", document));
  assert.equal(document.querySelector('[role="alert"]'), null);
  await chooseCaptureInput(user, "Microphone", "Default microphone");
  assert.ok(button("Open System Settings", document));
  await chooseCaptureInput(user, "Microphone", "Off");
  await user.click(button("Audio and privacy", document));
  await until(() => text().includes("The microphone is off."));
  assert.match(text(), /Only you can read/);
  await user.keyboard("{Escape}");
  await until(() => !dialog());
  assert.equal(starts.length, 0);
  await user.click(button("Start transcribing", document));
  assert.deepEqual(starts, [
    {
      source: "call",
      channelId: "room",
      appId: "system-audio",
      microphoneId: "off",
      isPrivate: true,
    },
  ]);
  assert.equal(props.client.settings.mock.callCount(), 0);
  await user.click(button("In person", document));
  await until(() => button("Open System Settings", document));
  await user.click(button("Call", document));
  assert.ok(button("Choose audio", document));
  assert.equal(button("Mic off", document), undefined);
  await chooseCaptureInput(user, "Call audio", "All system audio");
  show(null);
  render();
  await user.click(button("Call", document));
  await until(() => button("Choose audio", document));
  assert.equal(starts.length, 1);
});

test("Setup keeps the selected mic for mixed audio and restores it for a focused app", async (t) => {
  const { h, show, feature, user } = await setup(t);
  window.workSystemLocal = {};
  const { Setup } = await feature("transcription/setup.tsx");
  const starts = [];
  const props = modelSetup(undefined, (input) => starts.push(input));
  const list = {
    apps: [{ id: "call", name: "Work call" }],
    microphones: [
      { id: "mic", name: "Built-in" },
      { id: "usb", name: "USB" },
    ],
    permission: "granted",
    systemAudio: true,
  };
  props.client.devices = async () => ({ ...list });
  show(h(Setup, props));
  await user.click(button("Call", document));
  await until(() => button("Work call", document));
  await chooseCaptureInput(user, "Microphone", "USB");
  await chooseCaptureInput(user, "Call audio", "All system audio");
  await user.click(button("Start transcribing", document));
  assert.equal(starts[0].appId, "system-audio");
  assert.equal(starts[0].microphoneId, "usb");
  await chooseCaptureInput(user, "Microphone", "Off");
  await chooseCaptureInput(user, "Call audio", "Work call");
  assert.ok(button("USB", document));
  await user.click(button("USB", document));
  await until(() => document.querySelector('[role="menuitemradio"]'));
  assert.doesNotMatch(
    document.querySelector('[role="menu"]').textContent,
    /Off/,
  );
  await user.keyboard("{Escape}");
  await until(() => !document.querySelector('[role="menu"]'));
  await chooseCaptureInput(user, "Call audio", "All system audio");
  delete list.systemAudio;
  window.dispatchEvent(new Event("focus"));
  await until(() => button("Work call", document));
  assert.equal(document.querySelector('[data-picker="Call audio"]'), null);
  await user.click(button("Work call", document));
  await until(() => document.querySelector('[role="menuitemradio"]'));
  assert.doesNotMatch(document.body.textContent, /All system audio/);
  await user.keyboard("{Escape}");
  await until(() => !document.querySelector('[role="menu"]'));
  list.systemAudio = true;
  window.dispatchEvent(new Event("focus"));
  await until(() => document.querySelector('[data-picker="Call audio"]'));
  assert.ok(button("Work call", document));
  assert.equal(starts.length, 1);
});

test("Setup requires Mac confirmation for a locked system-only request with mic denied", async (t) => {
  const { show, user, owner, controller } = await recordingFixture(t, "mac", {
    phase: "idle",
    rootId: undefined,
    channelId: undefined,
    request: {
      id: "request",
      channelName: "planning",
      channelId: "room",
      isPrivate: true,
    },
  });
  t.mock.method(controller, "devices", async () => ({
    apps: [],
    microphones: [],
    permission: "denied",
    systemAudio: true,
  }));
  const accept = t.mock.method(controller, "accept", async () => {});
  const settings = t.mock.method(controller, "settings", async () => {});
  show(owner);
  const field = (title) =>
    dialog()?.querySelector(`select[aria-label="${title}"]`);
  await until(() => field("Call audio"));
  assert.equal(field("Call audio").value, "");
  assert.ok(button("Start transcribing").disabled);
  await user.selectOptions(field("Call audio"), "system-audio");
  assert.ok(button("Open System Settings"));
  await user.selectOptions(field("Microphone"), "off");
  assert.equal(button("Open System Settings"), undefined);
  assert.equal(dialog().querySelector('[role="checkbox"]'), null);
  assert.match(text(), /Private/);
  assert.equal(accept.mock.callCount(), 0);
  await user.click(button("Start transcribing"));
  assert.deepEqual(accept.mock.calls[0].arguments[0], {
    id: "request",
    appId: "system-audio",
    microphoneId: "off",
    isPrivate: true,
  });
  assert.equal(settings.mock.callCount(), 0);
});

test("Setup uses the live system source for a local or paired Mac through pause and resume", async (t) => {
  const { show, user, channel, controller, update } = await recordingFixture(
    t,
    "mac",
    {
      source: "call",
      systemAudio: true,
      microphoneOff: false,
    },
  );
  t.mock.method(controller, "pause", async () => update({ phase: "paused" }));
  t.mock.method(controller, "resume", async () =>
    update({ phase: "recording" }),
  );
  show(channel);
  for (const [source, off, label] of [
    ["call", false, "All system audio + mic"],
    ["mac", true, "All system audio · Mic off"],
  ]) {
    update({ source, microphoneOff: off });
    await until(() => document.body.textContent.includes(label));
    await user.click(button("Pause", document));
    await until(() => button("Resume", document));
    assert.ok(document.body.textContent.includes(label));
    await user.click(button("Resume", document));
    await until(() => button("Pause", document));
    await user.click(button("Expand transcript", document));
    assert.ok(document.body.textContent.includes(label));
    await user.click(button("Collapse transcript", document));
  }
});

test("Setup ignores stale device reads and recovery clicks never start a call", async (t) => {
  const { h, show, feature, user } = await setup(t);
  window.workSystemLocal = {};
  const { Setup } = await feature("transcription/setup.tsx");
  const onStart = t.mock.fn();
  const props = modelSetup(undefined, onStart);
  const list = {
    apps: [],
    microphones: [{ id: "mic", name: "USB microphone" }],
    permission: "unknown",
  };
  const stale = Promise.withResolvers();
  let reads = 0;
  props.client.devices = async () => {
    reads++;
    if (reads === 1) return stale.promise;
    if (reads === 2) throw new Error("Discovery failed");
    return { ...list };
  };
  show(h(Setup, props));
  await until(() => reads === 1);
  await user.click(button("Call", document));
  await until(() => button("Try again", document));
  assert.match(document.body.textContent, /Couldn’t load audio devices/);
  await user.click(button("Try again", document));
  await until(() => button("Refresh", document));
  stale.resolve({ ...list, permission: "denied" });
  await delay(10);
  assert.equal(button("Open System Settings", document), undefined);
  assert.equal(button("Start transcribing", document), undefined);
  assert.match(document.body.textContent, /Open a meeting app/);
  list.apps = [
    { id: "a", name: "Call A" },
    { id: "b", name: "Call B" },
  ];
  await user.click(button("Refresh", document));
  await until(() => button("Start transcribing", document));
  assert.equal(button("Start transcribing", document).disabled, true);
  await user.click(button("Choose app", document));
  const item = () =>
    [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (entry) => entry.textContent === "Call B",
    );
  await until(item);
  await user.click(item());
  await until(() => button("Call B", document));
  await until(() => !document.querySelector('[role="menu"]'));
  assert.doesNotMatch(document.body.textContent, /Captures your microphone/);
  assert.equal(onStart.mock.callCount(), 0);
  await user.dblClick(button("Start transcribing", document));
  assert.equal(onStart.mock.callCount(), 1);
  assert.equal(onStart.mock.calls[0].arguments[0].appId, "b");
});

test("Setup preserves private Mac requests across local denial, refresh and waiting", async (t) => {
  const { h, show, feature, user } = await setup(t, "ipad");
  const { Setup } = await feature("transcription/setup.tsx");
  let macName;
  const starts = [];
  const props = modelSetup(undefined, (input) => starts.push(input));
  props.initialPrivate = true;
  props.renderModes = (help) => h("nav", null, help);
  props.onDismiss = t.mock.fn();
  props.client.devices = async () => ({
    microphones: [],
    apps: [],
    permission: "denied",
    systemAudio: true,
    macName,
  });
  show(h(Setup, props));
  await until(() => button("Open Settings", document));
  await user.click(button("Meeting on my Mac", document));
  await until(() => button("Refresh", document));
  assert.match(document.body.textContent, /same account/);
  assert.equal(document.querySelector("[data-picker]"), null);
  assert.doesNotMatch(document.body.textContent, /access is off|Open Settings/);
  macName = "Long name ".repeat(8).trim();
  await user.click(button("Refresh", document));
  await until(() => button("Send request to Mac", document));
  assert.equal(starts.length, 0);
  await user.click(button("Send request to Mac", document));
  assert.deepEqual(starts, [
    { source: "mac", channelId: "room", isPrivate: true },
  ]);
  show(h(Setup, { ...props, waiting: true }));
  assert.equal(document.querySelector("nav"), null);
  assert.ok(document.body.textContent.includes(macName));
  assert.match(document.body.textContent, /Waiting for your Mac.*Private/);
  assert.doesNotMatch(
    document.body.textContent,
    /planning|Posts to|Open Settings/,
  );
  await user.click(button("Cancel request", document));
  assert.equal(props.onDismiss.mock.callCount(), 1);
});

test("Setup keeps file recovery and an expanded filename independent of microphone access", async (t) => {
  const { h, show, feature, user } = await setup(t);
  const { Setup } = await feature("transcription/setup.tsx");
  const onStart = t.mock.fn();
  const props = modelSetup(async () => ({ personal: [] }), onStart);
  props.client.devices = t.mock.fn(async () => ({
    microphones: [],
    apps: [],
    permission: "denied",
  }));
  t.mock.method(URL, "createObjectURL", () => "blob:sample");
  show(h(Setup, props));
  await until(() => button("Check again", document));
  await user.click(button("Audio file", document));
  const picker = document.querySelector('input[type="file"]');
  const file = (name, sample) =>
    new window.File([sample], name, { type: "audio/wav" });
  await user.upload(picker, file("empty.wav", ""));
  assert.doesNotMatch(document.body.textContent, /Check again|site settings/);
  assert.match(document.body.textContent, /This file can’t be read/);
  assert.equal(button("Transcribe and post", document), undefined);
  await user.click(button("Choose another file", document));
  const name = `${"Research ".repeat(12)}meeting.wav`;
  await user.upload(picker, file(name, "sample"));
  const filename = button(name, document);
  assert.equal(filename.lastElementChild.textContent, ".wav");
  await user.click(filename);
  assert.equal(filename.getAttribute("aria-expanded"), "true");
  assert.equal(filename.textContent, name);
  await user.click(button("Remove file", document));
  assert.ok(button("Transcribe and post", document).disabled);
  assert.equal(props.client.devices.mock.callCount(), 1);
  assert.equal(onStart.mock.callCount(), 0);
});

test("Setup never confirms an incoming request through recovery or visibility changes", async (t) => {
  const { h, show, feature, user } = await setup(t);
  window.workSystemLocal = {};
  const { Setup } = await feature("transcription/setup.tsx");
  const onStart = t.mock.fn();
  const props = modelSetup(undefined, onStart);
  const request = {
    id: "connection",
    isPrivate: false,
    channelId: "room",
    channelName: "planning".repeat(10),
  };
  let permission = "denied";
  const mic = {
    id: "one",
    name: "Conference room microphone ".repeat(3).trim(),
  };
  let microphones = [mic, { id: "two", name: "USB" }];
  const app = { id: "meeting", name: "Meeting app ".repeat(5).trim() };
  const settings = t.mock.fn(async () => {});
  props.client.settings = settings;
  props.client.devices = async () => ({ microphones, apps: [app], permission });
  show(h(Setup, { ...props, request }));
  await until(() => button("Open System Settings"));
  assert.ok(text().includes(`#${request.channelName}.`));
  assert.equal(
    dialog().querySelector("footer").querySelectorAll("button").length,
    2,
  );
  assert.equal(button("Start transcribing").disabled, true);
  const field = dialog().querySelector('select[aria-label="Microphone"]');
  assert.equal(field.title, mic.name);
  assert.equal(
    dialog().querySelector('select[aria-label="Meeting app"]').title,
    app.name,
  );
  const read = async (phrase) => {
    await user.click(button("Audio and privacy"));
    await until(() => document.body.textContent.includes(phrase));
    await user.keyboard("{Escape}");
    await until(
      () => !document.querySelector('[data-transcription="audio-details"]'),
    );
  };
  await read("Private is off. Everyone with access");
  await user.click(dialog().querySelector('[role="checkbox"]'));
  await read("Private is on. Only you");
  assert.doesNotMatch(text(), /Only you|Everyone with|Posts to/);
  assert.equal(settings.mock.callCount(), 0);
  assert.match(button("Open System Settings").className, /underline/);
  await user.click(button("Open System Settings"));
  assert.equal(settings.mock.callCount(), 1);
  permission = "granted";
  window.dispatchEvent(new Event("focus"));
  await until(() => !button("Start transcribing").disabled);
  await user.selectOptions(field, "two");
  microphones = [mic];
  window.dispatchEvent(new Event("focus"));
  await until(() => text().includes("Microphone disconnected."));
  assert.ok(button("Start transcribing").disabled);
  await user.selectOptions(field, "one");
  assert.equal(onStart.mock.callCount(), 0);
  await user.click(button("Start transcribing"));
  assert.deepEqual(onStart.mock.calls[0].arguments[0], {
    source: "call",
    channelId: "room",
    isPrivate: true,
    microphoneId: "one",
    appId: "meeting",
  });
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

test("Model availability never gates private or public recording on Mac and iPad", async (t) => {
  for (const platform of ["mac", "ipad"]) {
    await t.test(platform, async (t) => {
      const { h, show, feature, user } = await setup(t, platform);
      if (platform === "mac") window.workSystemLocal = {};
      const { Setup } = await feature("transcription/setup.tsx");
      const starts = [];
      const lookup = t.mock.fn(async () => {
        throw new Error("Offline");
      });
      show(
        h(
          Setup,
          modelSetup(lookup, (input) => starts.push(input)),
        ),
      );
      const start = () => button("Start transcribing", document);
      await until(() => !start().disabled);
      await user.click(start());
      await user.click(document.querySelector('[role="checkbox"]'));
      await user.click(start());
      assert.deepEqual(
        starts.map(({ isPrivate }) => isPrivate),
        [false, true],
      );
      assert.ok(starts.every((input) => !("model" in input)));
      assert.equal(lookup.mock.callCount(), 0);
      assert.equal(confirmation(), null);
      assert.doesNotMatch(document.body.textContent, /model/i);
    });
  }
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
  await until(() => !button("Start transcribing", document).disabled);
  await user.click(button("Meeting on my Mac", document));
  await until(() => !button("Send request to Mac", document)?.disabled);
  assert.doesNotMatch(document.body.textContent, /model/i);
  await user.click(button("Audio and privacy", document));
  await until(() =>
    text().includes(
      "Choose a model on your Mac. It gets the text only when you choose Organize there.",
    ),
  );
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

async function recordingFixture(t, platform, initial) {
  const context = await setup(t, platform === "ipad" ? "ipad" : "test");
  const { h, loader, feature } = context;
  if (platform === "mac") window.workSystemLocal = {};
  const { transcriptionClient } = await loader.ssrLoadModule(
    "@work-system/protocol/transcription-client",
  );
  const { CaptureOwner } = await feature("transcription/owner.tsx");
  const { useCaptureComposer } = await feature("transcription/composer.tsx");
  const command = async (def) =>
    def.name === "channel.list"
      ? [{ id: "room", name: "planning", canPost: true }]
      : { members };
  const p = { session, command };
  const controller = transcriptionClient({
    command,
    platform,
    memberId: session.member.id,
    workspaceId: session.workspace.id,
    registrationId: window.location.origin,
  });
  t.after(() => controller.dispose());
  const subscribers = new Set();
  const arrivals = new Set();
  const selections = new Set();
  const local = new Map();
  function select(recording) {
    local.set(recording.rootId, recording);
    for (const notify of selections) notify(recording);
  }
  t.mock.method(controller, "subscribeSelection", (fn) => {
    selections.add(fn);
    return () => selections.delete(fn);
  });
  t.mock.method(controller, "getSelection", async (id) => local.get(id));
  let state = {
    ...controller.snapshot(),
    phase: "recording",
    source: "room",
    rootId: "meeting",
    channelId: "room",
    model: { scope: "workspace" },
    ...initial,
  };
  function update(changes) {
    state = { ...state, ...changes };
    for (const fn of subscribers) fn();
  }
  function posted(rootId = state.rootId, channelId = state.channelId) {
    for (const fn of arrivals) fn(rootId, channelId);
  }
  t.mock.method(controller, "snapshot", () => state);
  t.mock.method(controller, "subscribe", (fn) => {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  });
  t.mock.method(controller, "subscribePosted", (fn) => {
    arrivals.add(fn);
    return () => arrivals.delete(fn);
  });
  t.mock.method(controller, "host", () => () => {});
  const actions = [];
  t.mock.method(controller, "setPrivate", async (...args) => {
    actions.push(["private", ...args]);
    update({
      isPrivate: args[0],
      ...(args[1] && { model: { scope: "workspace", allowPrivate: true } }),
    });
  });
  for (const action of ["discard", "stop", "retry"])
    t.mock.method(controller, action, async (...args) => {
      actions.push([action, ...args]);
    });
  function Channel() {
    return useCaptureComposer(
      {
        ...p,
        focused: true,
        location: { kind: "channel", id: "room" },
        channel: { id: "room", name: "planning", type: "workspace" },
      },
      { enabled: true, draft: false, isPrivate: false },
    ).panel;
  }
  const owner = h(CaptureOwner, {
    ...p,
    visible: () => true,
    onOpen: () => {},
    onError: assert.fail,
  });
  return {
    ...context,
    p,
    controller,
    channel: h(Channel),
    owner,
    actions,
    update,
    posted,
    select,
    local,
  };
}

const confirmation = () => document.querySelector('[role="alertdialog"]');
const approve = () => button("Allow for this recording", confirmation());
test("The Mac accepts a private request without a model lookup or consent", async (t) => {
  const { show, user, owner, controller } = await recordingFixture(t, "mac", {
    phase: "idle",
    model: undefined,
    rootId: undefined,
    channelId: undefined,
    request: {
      id: "link",
      channelName: "planning",
      channelId: "room",
      isPrivate: true,
    },
  });
  t.mock.method(controller, "devices", async () => ({
    apps: [{ id: "call", name: "Meeting app" }],
    microphones: [{ id: "mic", name: "Microphone" }],
    permission: "granted",
  }));
  t.mock.method(controller, "models", async () => ({
    workspace: { name: "Editor" },
    personal: [],
  }));
  const accepted = [];
  t.mock.method(controller, "accept", async (input) => {
    accepted.push(input);
  });
  show(owner);
  await until(
    () =>
      button("Start transcribing") && !button("Start transcribing").disabled,
  );
  assert.equal(dialog().querySelector('[role="checkbox"]'), null);
  assert.match(
    text(),
    /Another device on your account requested a transcript in #planning\./,
  );
  assert.match(text(), /Private/);
  assert.doesNotMatch(text(), /Posts to|Everyone with|Only you|Permissions/);
  await user.click(button("Audio and privacy"));
  await until(() =>
    document.body.textContent.includes("This request is private."),
  );
  await user.keyboard("{Escape}");
  await until(
    () => !document.querySelector('[data-transcription="audio-details"]'),
  );
  assert.doesNotMatch(text(), /marked as transcribed|Make sure|Thread model/);
  await user.click(button("Start transcribing"));
  assert.equal(confirmation(), null);
  assert.equal(controller.models.mock.callCount(), 0);
  assert.deepEqual(accepted, [
    {
      id: "link",
      isPrivate: true,
      appId: "call",
      microphoneId: "mic",
    },
  ]);
});

test("Changing a running audience on a new recording grants no model permission", async (t) => {
  const { show, user, channel, actions } = await recordingFixture(t, "mac", {
    model: undefined,
  });
  show(channel);
  await user.click(document.querySelector('[aria-label="Private"]'));
  assert.deepEqual(actions, [["private", true]]);
  assert.equal(confirmation(), null);
});

test("A legacy workspace recording keeps its private grant for this recording only", async (t) => {
  const { show, user, channel, actions, update } = await recordingFixture(
    t,
    "web",
  );
  show(channel);
  const privacy = () => document.querySelector('[aria-label="Private"]');
  await user.click(privacy());
  await until(approve);
  assert.match(confirmation().textContent, /Audio stays on this device/);
  assert.equal(actions.length, 0);
  await user.click(button("Cancel", confirmation()));
  await until(() => !confirmation());
  assert.equal(privacy().getAttribute("aria-checked"), "false");
  await user.click(privacy());
  await until(approve);
  await user.click(approve());
  await until(
    () => !confirmation() && privacy().getAttribute("aria-checked") === "true",
  );
  assert.deepEqual(actions, [["private", true, true]]);
  await user.click(privacy());
  await user.click(privacy());
  assert.deepEqual(actions.slice(1), [
    ["private", false],
    ["private", true],
  ]);
  update({ rootId: "second", isPrivate: false, model: { scope: "workspace" } });
  await until(() => privacy().getAttribute("aria-checked") === "false");
  await user.click(privacy());
  await until(approve);
  assert.equal(actions.length, 3);
  update({ rootId: "third", model: { ...personal, scope: "personal" } });
  await until(() => !confirmation());
  await user.click(privacy());
  assert.deepEqual(actions.at(-1), ["private", true]);
});

test("Paired narrowing keeps capture live, a frozen Stop finishes only after recorder consent", async (t) => {
  const { show, user, owner, actions, update } = await recordingFixture(
    t,
    "mac",
    { source: "mac", isPrivate: true },
  );
  show(owner);
  await until(approve);
  assert.match(confirmation().textContent, /made private on another device/);
  assert.equal(button("Cancel", confirmation()), undefined);
  await user.keyboard("{Escape}");
  assert.ok(approve());
  assert.deepEqual(actions, []);
  await user.click(approve());
  await until(() => !confirmation());
  assert.deepEqual(actions, [["private", true, true]]);
  update({
    rootId: "held",
    phase: "paused",
    cannotResume: true,
    isPrivate: true,
    model: { scope: "workspace" },
    awaitingMacConsent: true,
  });
  await until(approve);
  await user.click(approve());
  await until(() => actions.some(([action]) => action === "stop"));
  assert.deepEqual(actions.slice(1), [["private", true, true], ["stop"]]);
  update({
    rootId: "detached",
    source: "call",
    incomplete: true,
    awaitingMacConsent: undefined,
    model: { scope: "workspace" },
  });
  await until(approve);
  assert.doesNotMatch(confirmation().textContent, /another device/);
  await user.click(button("Discard transcript", confirmation()));
  assert.deepEqual(actions.at(-1), ["discard"]);
});

test("iPad never grants paired consent and shows the waiting receipt only for a confirmed hold", async (t) => {
  const { h, show, user, feature, p, channel, owner, actions, update, posted } =
    await recordingFixture(t, "ipad", { source: "mac", model: undefined });
  const { PendingRecording, useReceipts } = await feature(
    "transcription/posts.tsx",
  );
  function Feed({ rows = [] }) {
    const {
      receipts: [receipt],
    } = useReceipts(p, "room", rows);
    return receipt
      ? h(PendingRecording, { p, receipt, size: "standard" })
      : null;
  }
  show(channel);
  await user.click(document.querySelector('[aria-label="Private"]'));
  assert.deepEqual(actions, [["private", true]]);
  assert.equal(confirmation(), null);
  show(h(Feed));
  update({ phase: "stopping" });
  const body = () => document.body.textContent;
  await delay(20);
  assert.doesNotMatch(
    body(),
    /Saving transcript|Analyzing|Allow the workspace|Waiting for your Mac/,
  );
  update({ awaitingMacConsent: true });
  await until(() => body().includes("Waiting for your Mac"));
  assert.match(body(), /Allow the workspace model there/);
  assert.match(body(), /PrivateTranscript/);
  assert.doesNotMatch(body(), /Try again|Allow for this recording|1 of 3/);
  const view = h(owner.type, { ...owner.props, visible: () => false });
  show(h("div", null, h(Feed), view));
  await until(() => body().includes("Confirm the model on your Mac."));
  assert.doesNotMatch(body(), /Paused/);
  update({ phase: "idle", rootId: undefined, awaitingMacConsent: undefined });
  await until(() => !document.querySelector('[aria-label="Recording status"]'));
  update({ phase: "stopping", rootId: "posted", isPrivate: false });
  await until(() => !document.querySelector('[aria-label="Recording status"]'));
  posted();
  update({ phase: "idle", rootId: undefined });
  await delay(15);
  assert.doesNotMatch(body(), /Saving transcript|Organize/);
  show(h("div", null, h(Feed, { rows: [{ id: "posted" }] }), view));
  await until(() => !document.querySelector('[aria-label="Recording status"]'));
});

test("Failed receipts expose the pinned alias and retry to the recorder only", async (t) => {
  const { h, show, feature, p, user, actions } = await recordingFixture(
    t,
    "mac",
    { phase: "idle" },
  );
  const { RecordingProgress, hasTranscriptReceipt, inProgress } = await feature(
    "transcription/posts.tsx",
  );
  const modelFailure = { scope: "personal", name: "Private writer" };
  const failed = {
    ...meeting,
    status: "failed",
    modelFailure,
    error: "Could not organize the conversation.",
  };
  function render(transcription, authorId = "owner") {
    const row = { ...rootPost, transcription, authorId };
    assert.equal(hasTranscriptReceipt(row), transcription.status !== "ready");
    show(h(RecordingProgress, { row, p }));
  }
  const body = () => document.body.textContent;
  render(failed);
  assert.match(body(), /Reconnect Private writer on this Mac, then try again/);
  assert.equal(inProgress(failed), false);
  await user.click(button("Try again", document));
  assert.deepEqual(
    actions.map((call) => call.slice(0, 2)),
    [["retry", "meeting"]],
  );
  assert.equal(typeof actions[0][2], "function");
  render(failed, "member");
  assert.doesNotMatch(body(), /Private writer|Try again/);
  render({ ...failed, canManage: false });
  assert.doesNotMatch(body(), /Private writer|Try again/);
  render({ ...failed, modelFailure: { scope: "workspace", name: "Editor" } });
  assert.match(body(), /Editor didn’t respond/);
  render({
    ...failed,
    modelFailure: undefined,
    error: "No speech was detected in this recording.",
  });
  assert.match(body(), /No speech was detected/);
  for (const [status, label] of [
    ["receiving", "Saving transcript"],
    ["separating", "Grouping speakers"],
    ["organizing", "Organizing replies"],
  ]) {
    render({ ...failed, status });
    assert.ok(body().includes(label));
    const card = document.querySelector('[aria-label="Recording status"]');
    assert.ok(card?.textContent.includes(label));
    assert.match(card.textContent, /Step [123] of 3/);
    assert.equal(card.querySelectorAll("[data-transcription]").length, 0);
    assert.doesNotMatch(body(), /Private writer|Try again/);
  }
  render({ ...failed, status: "ready" });
  assert.equal(body(), "");
});

test("iPad directs a failed Mac job back to the recording device", async (t) => {
  const { h, show, feature, p, user, actions, update } = await recordingFixture(
    t,
    "ipad",
    {
      phase: "idle",
    },
  );
  const { RecordingProgress } = await feature("transcription/posts.tsx");
  const row = {
    ...rootPost,
    transcription: {
      ...meeting,
      source: "mac",
      status: "failed",
      modelFailure: { scope: "personal", name: "Mac-only label" },
    },
  };
  show(h(RecordingProgress, { row, p }));
  assert.match(
    document.body.textContent,
    /Try again on the device that recorded this conversation/,
  );
  assert.doesNotMatch(
    document.body.textContent,
    /Mac-only label|Waiting for your Mac/,
  );
  assert.equal(button("Try again", document), undefined);

  update({
    phase: "recording",
    source: "mac",
    model: undefined,
    rootId: "other-call",
  });
  show(
    h(RecordingProgress, {
      p,
      row: { ...rootPost, transcription: { ...meeting, status: "failed" } },
    }),
  );
  const retry = () => button("Try again", document);
  assert.ok(retry().disabled);
  await user.click(retry());
  assert.deepEqual(actions, []);
  update({ phase: "idle", source: "room", rootId: undefined });
  await until(() => !retry().disabled);
  await user.click(retry());
  assert.deepEqual(
    actions.map((call) => call.slice(0, 2)),
    [["retry", "meeting"]],
  );
  assert.equal(typeof actions[0][2], "function");
});

test("Usage links an accessible transcript and withholds denied, missing and deleted destinations", async (t) => {
  const { h, show, loader, user } = await setup(t);
  const { ModelUsage } = await loader.ssrLoadModule(
    "/src/features/account/model-usage.tsx",
  );
  const { aiModelCommands } = await loader.ssrLoadModule(
    "@work-system/protocol/ai-model",
  );
  const { conversationCommands } = await loader.ssrLoadModule(
    "@work-system/protocol/conversations",
  );
  const opened = [];
  const lookups = [];
  const title = "Launch checklist and support handoff";
  const { useAccountEvents } = await loader.ssrLoadModule(
    "/src/features/account/live.ts",
  );
  let socket;
  t.mock.method(globalThis, "WebSocket", function LocalSocket() {
    socket = { close() {} };
    return socket;
  });
  let access = true;
  const command = async (def, input) => {
    if (def.name === aiModelCommands.listUsage.name)
      return {
        groups: [
          {
            key: "transcription",
            calls: 5,
            inputMeasuredCalls: 5,
            outputMeasuredCalls: 5,
            inputTokens: 2000,
            outputTokens: 500,
          },
        ],
        records: ["public", null, "removed", "revoked", "private"].map(
          (targetId) => ({
            createdAt: "2026-12-31T00:00:00.000Z",
            purpose: "transcription",
            targetId,
            modelId: "editor-1",
            memberId: "owner",
          }),
        ),
      };
    assert.equal(def.name, conversationCommands.getThread.name);
    const id = input.threadId;
    lookups.push(id);
    if (!access || id === "revoked") throw new Error("No access");
    return {
      thread: {
        id,
        authorId: "member",
        isPrivate: id === "private",
        deletedAt: id === "removed" ? "2026-12-31" : undefined,
        body: id === "public" ? title : "Withheld body",
      },
    };
  };
  function Usage() {
    useAccountEvents({ session, command });
    return h(ModelUsage, {
      session,
      command,
      model: { id: "model", method: "subscription", provider: "openai" },
      navigate: (target) => opened.push(target),
      onClose: () => {},
      memberNames: new Map([["owner", "Recorder"]]),
    });
  }
  show(h(Usage));
  await until(() => button(title) && lookups.length === 4);
  const table = dialog().querySelector('table[aria-label="Recent records"]');
  assert.equal(table.querySelectorAll("tbody button").length, 1);
  assert.equal(button(title).title, title);
  assert.equal(text().match(/Transcription/g)?.length, 6);
  assert.equal(text().match(/Private/g)?.length, 4);
  assert.doesNotMatch(text(), /Withheld body|No access/);
  assert.equal(lookups.includes(null), false);
  await user.click(button(title));
  assert.deepEqual(opened, [{ kind: "thread", id: "public", title }]);
  access = false;
  socket.onmessage({
    data: JSON.stringify({
      sequence: 1,
      type: "thread.deleted",
      payload: { threadId: "public" },
    }),
  });
  await until(() => !button(title) && lookups.length === 5);
  assert.equal(lookups.at(-1), "public");
  assert.equal(table.querySelector("[title]"), null);
  assert.equal(text().match(/Private/g)?.length, 5);
});

test("Live captions keep scrollable history separate from drafts and interrupted capture", async (t) => {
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
  const preview = document.querySelector('[aria-label="Recent speech"]');
  assert.match(preview.textContent, /Should we start/);
  assert.match(preview.textContent, /Do we have a draft/);
  assert.match(preview.textContent, /still tentative/);
  assert.equal(preview.querySelector("button, [role=alert]"), null);
  assert.equal(document.querySelector("label").textContent, "Private");
  assert.equal(
    document.querySelector('[role="alert"]').textContent,
    "Input interrupted.",
  );
  for (const name of ["Resume", "Write a message", "Expand transcript"])
    await user.click(button(name, document));
  show(h(LiveCapture, { ...props, expanded: true }));
  assert.match(document.body.textContent, /Should we start/);
  await user.click(button("Stop", document));
  assert.deepEqual(actions, ["resume", "write", "expand", "stop"]);
});

test("Compact and expanded speech follow until scrolled away and resume by arrow or manual return", async (t) => {
  const { h, show, loader, user } = await setup(t);
  const { LiveCapture } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/transcription/live",
  );
  // Supply the scroll geometry that jsdom cannot lay out.
  let height = 100;
  let content = 400;
  t.mock.getter(Element.prototype, "clientHeight", function () {
    return this.hasAttribute("data-scroll") ? height : 0;
  });
  t.mock.getter(Element.prototype, "scrollHeight", function () {
    return this.hasAttribute("data-scroll") ? content : 0;
  });
  let resize;
  globalThis.ResizeObserver = class extends ResizeObserver {
    constructor(callback) {
      super();
      this.callback = callback;
    }
    observe(node) {
      if (node.hasAttribute("data-scroll")) resize = this.callback;
    }
  };
  let toggles = 0;
  const jump = () => button("Jump to latest", document);
  for (const expanded of [false, true]) {
    const render = (turns = original, paused = false) =>
      show(
        h(LiveCapture, {
          state: { turns, elapsedMs: 5000, isPrivate: true },
          expanded,
          tablet: true,
          draft: true,
          size: "standard",
          paused,
          avatar: () => undefined,
          onToggle: () => toggles++,
        }),
      );
    height = 100;
    content = 400;
    render();
    const fold = button(
      expanded ? "Collapse transcript" : "Expand transcript",
      document,
    );
    assert.equal(fold.getAttribute("aria-expanded"), String(expanded));
    assert.ok(
      fold.querySelector(
        expanded ? ".lucide-chevron-down" : ".lucide-chevron-up",
      ),
    );
    assert.equal(
      document.querySelectorAll('button[aria-label$=" transcript"]').length,
      1,
    );
    const port = document.querySelector("[data-scroll]");
    const stop = button("Stop", document);
    // Automatic speech scrolling in the channel behind a drawer must not retract it.
    assert.equal(isIgnoredScrollTarget(port), true);
    assert.equal(
      port.getAttribute("aria-label"),
      expanded ? "Transcript history" : "Recent speech",
    );
    assert.equal(port.contains(fold) || port.contains(stop), false);
    assert.equal(port.tabIndex, 0);
    const edges = async (above, below) => {
      await until(
        () =>
          port.hasAttribute("data-above") === above &&
          port.hasAttribute("data-below") === below &&
          !!jump() === below,
      );
    };
    const scroll = (y) => {
      port.scrollTop = y;
      port.dispatchEvent(new Event("scroll"));
    };
    assert.equal(port.scrollTop, 300);
    await edges(true, false);
    scroll(0);
    await edges(false, true);
    scroll(295);
    await edges(true, true);
    const appended = [
      ...original,
      { ...original[0], id: "later", text: "Wait for approval." },
    ];
    content = 520;
    render(appended, true);
    assert.equal(port.scrollTop, 295);
    await edges(true, true);
    assert.equal(jump().textContent, "");
    assert.ok(jump().querySelector(".lucide-arrow-down"));
    assert.equal(port.contains(jump()), false);
    await user.click(jump());
    assert.equal(port.scrollTop, 420);
    await edges(true, false);
    content = 570;
    render(appended);
    assert.equal(port.scrollTop, 470);
    assert.match(port.textContent, /Wait for approval/);
    scroll(40);
    await edges(true, true);
    jump().focus();
    await user.keyboard("{Enter}");
    await edges(true, false);
    assert.equal(document.activeElement, port);
    scroll(200);
    await edges(true, true);
    scroll(470);
    await edges(true, false);
    height = 80;
    resize();
    assert.equal(port.scrollTop, 490);
    content = 600;
    render([...appended, { ...original[1], id: "last" }]);
    assert.equal(port.scrollTop, 520);
    // The next speech update may reach React before the browser delivers scroll.
    port.scrollTop = 350;
    content = 640;
    render(appended);
    await edges(true, true);
    assert.equal(port.scrollTop, 350);
    port.scrollTop = 560;
    content = 660;
    render(appended);
    await edges(true, false);
    assert.equal(port.scrollTop, 580);
    assert.equal(button("Stop", document), stop);
    assert.equal(toggles, 0);
    content = height;
    port.scrollTop = 0;
    render([], true);
    await edges(false, false);
    assert.equal(port.tabIndex, -1);
    assert.match(
      port.textContent,
      expanded ? /Paused at/ : /Nothing transcribed yet/,
    );
  }
});

test("Compact captions refit both speakers after growth, resize and corrections", async (t) => {
  const { h, show, loader } = await setup(t);
  const { LiveCapture } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/transcription/live",
  );
  // jsdom has no line layout. Give the exchange three lines of ten characters
  // each, with one line reserved for the older speaker when both are present.
  const style = document.createElement("style");
  style.textContent = `
    [data-words] { width: 100px; line-height: 20px; max-height: 40px }
    .ws-live-turn:only-child [data-words] { max-height: 60px }
  `;
  document.head.append(style);
  let resize;
  globalThis.ResizeObserver = class extends ResizeObserver {
    constructor(callback) {
      super();
      this.callback = callback;
    }
    observe(node) {
      if (node.matches(".ws-speech-measure .ws-live-exchange"))
        resize = this.callback;
    }
  };
  t.mock.getter(Element.prototype, "clientWidth", function () {
    return Number.parseFloat(this.style.width) || 100;
  });
  let probes = 0;
  t.mock.getter(HTMLElement.prototype, "offsetHeight", function () {
    if (!this.parentElement?.hasAttribute("data-words")) return 0;
    probes++;
    const columns = this.parentElement.clientWidth / 10;
    return Math.ceil(this.textContent.length / columns) * 20;
  });
  const render = (...turns) =>
    show(
      h(LiveCapture, {
        state: { turns, elapsedMs: 5000, isPrivate: false },
        size: "standard",
        paused: false,
      }),
    );
  const words = () => [
    ...document.querySelectorAll(".ws-speech-measure [data-words]"),
  ];
  const first = { ...original[0], text: "A".repeat(30) };
  const last = { ...original[1], text: `${"B".repeat(27)}END`, interim: true };
  const tail = `… ${last.text.slice(-18)}`;
  render();
  assert.match(document.body.textContent, /Listening…/);
  render({ ...first, text: "Yes" });
  assert.equal(words()[0].textContent, "Yes");
  render(first, last);
  assert.deepEqual(
    [...document.querySelectorAll("[data-scroll] [data-words]")].map(
      (node) => node.textContent,
    ),
    [first.text, last.text],
  );
  assert.equal(words()[0].textContent, `… ${first.text.slice(-8)}`);
  assert.equal(words()[1].textContent, tail);
  assert.ok(
    document
      .querySelector("[data-scroll] .ws-interim")
      .textContent.endsWith("END"),
  );
  const measured = probes;
  resize();
  assert.equal(probes, measured);
  for (const row of words()) row.style.width = "200px";
  resize();
  await until(() => words()[1].textContent === last.text);
  assert.equal(words()[0].textContent, `… ${first.text.slice(-18)}`);
  for (const row of words()) row.style.removeProperty("width");
  resize();
  await until(() => words()[1].textContent === tail);
  render(first, { ...last, text: "Corrected ending" });
  assert.equal(words()[1].textContent, "Corrected ending");
  render(first);
  assert.equal(words()[0].textContent, first.text);
  assert.equal(words()[0].style.maxHeight, "");
  render();
  assert.equal(words().length, 0);
  assert.match(document.body.textContent, /Listening…/);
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

async function readerFixture(t, overrides = {}) {
  const setupResult = await setup(t, overrides.mode);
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
  return { ...setupResult, p, visits, writes, reads };
}

async function openMenu(t, row, overrides = {}) {
  const { feature, h, show, user, loader, p, visits, writes, reads } =
    await readerFixture(t, overrides);
  const { MeetingReader, TranscriptMenu } = await feature(
    "transcription/reader.tsx",
  );
  const { ThreadMenuItems } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/thread/thread-menu-items",
  );
  const { Menu } = await import("@base-ui/react/menu");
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
                canCreateIssue: !!row.canCreateIssue,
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

test("A generated post with no issues keeps the first issue command beside the original menu action", async (t) => {
  const { item, reads } = await openMenu(t, {
    ...schedule,
    canCreateIssue: true,
  });
  assert.ok(item("View original transcript"));
  assert.ok(item("Create new issue"));
  assert.ok(!reads.includes("transcription.get"));
});

for (const mode of ["test", "ipad"]) {
  test(`Original shortcut targets the active post, topic and turn and restores focus (${mode})`, async (t) => {
    const { feature, loader, h, show, user, p, reads, writes } =
      await readerFixture(t, {
        mode,
        root: { ...rootPost, transcription: { ...meeting, canManage: false } },
      });
    const { MeetingReader } = await feature("transcription/reader.tsx");
    const { transcriptMetadata } = await feature("transcription/posts.tsx");
    const { PostedThreadActions } = await feature("posted-thread-actions.tsx");
    const { RootPost } = await loader.ssrLoadModule(
      "@work-system/ui/patterns/thread/root-post",
    );
    const { ThreadRow } = await loader.ssrLoadModule(
      "@work-system/ui/patterns/thread/thread-row",
    );
    const { ParentThread } = await loader.ssrLoadModule(
      "@work-system/ui/patterns/thread/parent-thread",
    );
    const actions = (thread) =>
      h(PostedThreadActions, {
        thread: { replyCount: 0, shareCount: 0, ...thread },
        viewer: session.member,
        reactions: [],
        onAction: () => assert.fail("Unexpected thread action"),
      });
    const byline = {
      author: session.member,
      timestamp: "Today",
      timestampTitle: "December 31 at noon",
    };
    const row = (thread, posted = true) =>
      h(ThreadRow, {
        ...byline,
        status: thread.isPrivate ? "private" : undefined,
        afterTimestamp: transcriptMetadata(thread, posted),
        actions: posted && actions(thread),
        children: thread.body,
      });
    const label = "View original transcript";
    show(
      h(
        MeetingReader,
        { p },
        h(
          ParentThread,
          { ...byline, actions: actions(rootPost) },
          rootPost.body,
        ),
        h(RootPost, {
          ...byline,
          reactionsDisabled: true,
          sectionCounts: { replies: 2, issues: 0, files: 0, shares: 0 },
          afterTimestamp: transcriptMetadata(rootPost),
        }),
        row({
          ...schedule,
          linkCounts: {
            issues: 1,
            draftPullRequests: 0,
            openPullRequests: 0,
            mergedPullRequests: 0,
          },
        }),
        row(turnPost(original[2])),
        row({ ...rootPost, isPrivate: true }),
        row(rootPost, false),
        row({ ...rootPost, transcription: undefined }),
        row({
          ...rootPost,
          transcription: { ...meeting, status: "organizing" },
        }),
        row({ ...rootPost, deletedAt: rootPost.createdAt }),
        row({ ...rootPost, isPrivate: true, authorId: "other" }),
        row({ ...turnPost(original[2]), id: "unrelated" }),
      ),
    );
    const controls = buttons(label, document);
    assert.equal(controls.length, 4);
    for (const [index, control] of controls.entries()) {
      const header = control.parentElement;
      assert.equal(header.dataset.slot, "thread-header");
      assert.ok(header.querySelector('[data-slot="thread-author-name"]'));
      assert.equal(
        control.previousElementSibling.textContent,
        index === 3 ? "Private" : "Today",
      );
      assert.equal(control.textContent, "");
      assert.equal(control.closest("button button, a button"), null);
      assert.equal(
        control.closest("article").dataset.slot,
        index ? "thread-row" : "root-post",
      );
    }
    assert.equal(
      document.querySelector(
        '[data-slot="parent-thread"] [data-original-transcript]',
      ),
      null,
    );
    const reactions = document.querySelector(
      '[data-slot="root-post-reactions"]',
    );
    assert.equal(reactions.lastElementChild.ariaLabel, "Add reaction");
    const linked = controls[1].closest("article");
    assert.equal(
      button("Share, 0 shares", linked).nextElementSibling.ariaLabel,
      "1 issue",
    );
    assert.equal(
      button("Share, 0 shares", controls[2].closest("article"))
        .nextElementSibling,
      null,
    );
    assert.equal(
      document.querySelector(
        '[data-slot="thread-actions"] [data-original-transcript]',
      ),
      null,
    );
    assert.ok(!reads.includes("transcription.get"));
    for (const [index, selected] of [null, "00:01", "06:10", null].entries()) {
      const control = controls[index];
      assert.equal(control.getAttribute("aria-haspopup"), "dialog");
      assert.ok(control.querySelector("svg.lucide-audio-lines"));
      if (index === 1) {
        control.previousElementSibling.focus();
        await user.tab();
        assert.equal(document.activeElement, control);
      } else control.focus();
      await user.keyboard(index === 1 ? " " : "{Enter}");
      await until(() => button("Select 00:01"));
      if (selected)
        assert.equal(
          button(`Select ${selected}`).getAttribute("aria-current"),
          "true",
        );
      else
        await until(() =>
          document.activeElement.hasAttribute("data-transcript-search"),
        );
      assert.equal(button("Identify"), undefined);
      await user.keyboard("{Escape}");
      await until(() => !dialog() && document.activeElement === control);
    }
    assert.deepEqual(writes, []);
  });
}

test("A shared speaker post opens its own original from the byline without opening the thread", async (t) => {
  const { feature, loader, show, h, user, p, visits } = await readerFixture(t);
  const { MeetingReader } = await feature("transcription/reader.tsx");
  const { ShareRows } = await feature("share-rows.tsx");
  const { FrameNavigation } = await loader.ssrLoadModule(
    "/src/location-link.tsx",
  );
  const access = {
    ...p,
    command: (def, ...args) =>
      def.name === "channel.list"
        ? Promise.resolve([])
        : p.command(def, ...args),
  };
  show(
    h(
      FrameNavigation.Provider,
      { value: { navigate: p.navigate, drawer: false } },
      h(
        MeetingReader,
        { p: access },
        h(ShareRows, {
          p: access,
          post: rootPost,
          rows: [
            {
              ...turnPost(original[1]),
              replyCount: 0,
              shareCount: 0,
              reactions: [],
            },
          ],
          size: "compact",
        }),
      ),
    ),
  );
  const controls = buttons("View original transcript", document);
  assert.equal(controls.length, 1);
  const [control] = controls;
  assert.equal(control.parentElement.dataset.slot, "thread-header");
  assert.equal(control.nextElementSibling.textContent, "in Conversation");
  await user.click(control);
  await until(() => button("Select 00:04"));
  assert.equal(button("Select 00:04").getAttribute("aria-current"), "true");
  await user.keyboard("{Escape}");
  await until(() => !dialog() && document.activeElement === control);
  assert.deepEqual(visits, []);
});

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
  assert.equal(
    document.querySelectorAll("[data-scroll] .ws-interim").length,
    1,
  );
  assert.equal(
    document.querySelector("[data-scroll] .ws-interim").textContent,
    "ready for review.",
  );
  assert.match(
    document.querySelector("[data-scroll] .ws-interim").parentElement.className,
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
  await user.click(button("Stop", document));
  assert.equal(calls.at(-1), "stop");
});

test("Processing receipt badge follows the native time and topic titles are shared with original lines", async (t) => {
  const { h, show, loader, feature } = await setup(t);
  const { ThreadRow } = await loader.ssrLoadModule(
    "@work-system/ui/patterns/thread/thread-row",
  );
  const { transcriptMetadata } = await feature("transcription/posts.tsx");
  show(
    h(ThreadRow, {
      author: { name: "Recorder" },
      timestamp: "10:15 AM",
      afterTimestamp: transcriptMetadata({
        ...rootPost,
        transcription: { ...meeting, status: "organizing" },
      }),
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

async function channelComposer(t, tablet = false) {
  const { h, show, feature, loader, user } = await setup(
    t,
    tablet ? "ipad" : "test",
  );
  // ProseMirror measures the selected text when the writer regains focus.
  window.Range.prototype.getClientRects = () => [];
  window.Range.prototype.getBoundingClientRect = () => new DOMRect();
  if (tablet)
    window.webkit = {
      messageHandlers: { tablet: { postMessage: async () => true } },
    };
  const socket = globalThis.WebSocket;
  globalThis.WebSocket = class {
    close() {}
  };
  t.after(() => {
    globalThis.WebSocket = socket;
  });
  const { PostComposer } = await feature("composer.tsx");
  const { TooltipProvider } = await loader.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const { conversationDraftKey, conversationDraftStorage } = await feature(
    "../account/shell-storage.ts",
  );
  const { transcriptionClient } = await loader.ssrLoadModule(
    "@work-system/protocol/transcription-client",
  );
  const command = async () => ({ members, teams: [], sendKey: "enter" });
  const client = transcriptionClient({
    command,
    platform: tablet ? "ipad" : "web",
    memberId: session.member.id,
    workspaceId: session.workspace.id,
    registrationId: window.location.origin,
  });
  t.after(() => client.dispose());
  const subscribers = new Set();
  let state = client.snapshot();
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
  const start = t.mock.method(client, "start", async (input) => {
    state = { ...state, ...input, phase: "recording" };
    for (const fn of subscribers) fn();
  });
  const stop = t.mock.method(client, "stop", async () => {});
  const storage = conversationDraftStorage(session);
  const key = conversationDraftKey(session, "room");
  storage.saveMessage(key, "A saved draft", null);
  const render = (channel = {}, props = {}) =>
    show(
      h(
        TooltipProvider,
        {},
        h(PostComposer, {
          command,
          session,
          focused: true,
          channel: {
            id: "room",
            name: "planning",
            type: "workspace",
            canPost: true,
            ...channel,
          },
          location: { kind: "channel", id: "room" },
          ...props,
        }),
      ),
    );
  const tab = (name) =>
    document.querySelector(`[role="tab"][aria-label="${name}"]`);
  return { render, user, tab, storage, key, start, stop };
}

test("Channel writing modes keep the draft private and require explicit keyboard selection", async (t) => {
  const { render, user, tab, storage, key, start } = await channelComposer(t);
  render();
  const field = document.querySelector('[contenteditable="true"]');
  field.tabIndex = 0;
  assert.ok(tab("Transcribe"));
  await user.click(tab("Write with AI"));
  await until(() => storage.getItem(`${key}:delivery`) === "ai");
  field.focus();
  const line = field.querySelector("p").firstChild;
  document.getSelection().setBaseAndExtent(line, 2, line, 7);
  await until(
    () => JSON.parse(storage.getItem(`${key}:selection`))?.head === 8,
  );
  tab("Write with AI").focus();
  await user.keyboard("{ArrowRight}");
  assert.equal(document.activeElement, tab("Transcribe"));
  assert.equal(tab("Write with AI").getAttribute("aria-selected"), "true");
  await user.keyboard("{Enter}");
  await until(() => button("Call", document));
  assert.equal(document.activeElement, tab("Transcribe"));
  assert.equal(
    tab("Write").getAttribute("aria-description"),
    "Return to your draft",
  );
  const panel = document.querySelector('[data-transcription="setup"]');
  assert.doesNotMatch(panel.textContent, /Posts to|planning/);
  assert.equal(
    panel.querySelector('[role="checkbox"]').getAttribute("aria-checked"),
    "true",
  );
  await user.click(button("Audio and privacy", panel));
  await until(() => dialog());
  await user.keyboard("{Escape}");
  await until(() => !dialog());
  assert.equal(tab("Transcribe").getAttribute("aria-selected"), "true");
  await user.keyboard("{Escape}");
  await until(() => document.activeElement === field);
  await until(() => document.getSelection().toString() === "saved");
  assert.equal(tab("Write with AI").getAttribute("aria-selected"), "true");
  await user.click(tab("Transcribe"));
  await user.keyboard("{Home}{Enter>}");
  await until(() => document.activeElement === field);
  const repeated = new KeyboardEvent("keydown", {
    key: "Enter",
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  field.dispatchEvent(repeated);
  assert.ok(repeated.defaultPrevented);
  await user.keyboard("{/Enter}");
  assert.equal(storage.getItem(key), "A saved draft");
  assert.equal(storage.getItem(`${key}:delivery`), "private");
  await until(() => document.getSelection().toString() === "saved");
  assert.equal(start.mock.callCount(), 0);
});

test("Only eligible channels offer Transcribe and iPad omits local AI", async (t) => {
  const { render, tab, user } = await channelComposer(t, true);
  for (const type of ["dm", "group_dm", "self", "file", "table"]) {
    render({ type });
    assert.equal(tab("Transcribe"), null);
  }
  render({ canPost: false });
  assert.equal(tab("Transcribe"), null);
  render({}, { agentRun: { state: "running" } });
  assert.equal(tab("Transcribe"), null);
  render({}, { parent: rootPost });
  assert.equal(tab("Transcribe"), null);
  render({ type: "project", projectId: "p" });
  assert.equal(tab("Write with AI"), null);
  await user.click(tab("Transcribe"));
  assert.equal(tab("Write with AI"), null);
  assert.equal(tab("Transcribe").getAttribute("aria-selected"), "true");
  await user.click(button("Issue", document));
  assert.ok(document.querySelector('[data-slot="composer-issue-fields"]'));
  assert.equal(tab("Transcribe"), null);
});

test("The call footer names the browser meeting tab and a second start tap cannot post", async (t) => {
  const { render, user, tab, start, stop } = await channelComposer(t);
  render();
  await user.click(button("Attach", document));
  await until(() => document.querySelector('[role="menuitem"]'));
  const menu = document.querySelector('[role="menu"]');
  assert.match(menu.textContent, /Record audio/);
  assert.doesNotMatch(menu.textContent, /Transcribe/);
  await user.keyboard("{Escape}");
  await user.click(tab("Transcribe"));
  await until(() => button("Call", document));
  await user.click(button("Call", document));
  await until(() => !button("Start transcribing", document).disabled);
  await user.click(button("Start transcribing", document));
  assert.equal(start.mock.callCount(), 1);
  assert.equal(confirmation(), null);
  await until(() => button("Stop", document));
  await user.click(button("Stop", document));
  assert.equal(stop.mock.callCount(), 0);
  await user.click(button("Expand transcript", document));
  assert.match(document.body.textContent, /Microphone and meeting tab/);
  assert.doesNotMatch(document.body.textContent, /Posts to|when you stop/);
  assert.doesNotMatch(document.body.textContent, /Choose a tab with audio/);
  await delay(625);
  await user.click(button("Stop", document));
  assert.equal(stop.mock.callCount(), 1);
});

const basic = { name: "GPT-6 Luna", selectionKey: "economical" };
const premium = {
  name: "GPT-6.2 Sol",
  selectionKey: "premium",
  costNotice: "premium",
};
const unknownCost = {
  name: "Studio model",
  selectionKey: "unknown",
  costNotice: "unpriced",
};
const catalog = {
  workspace: basic,
  workspaceChoices: [basic, premium, unknownCost],
  personal: [personal],
};
const waitingRow = {
  ...rootPost,
  transcription: {
    ...meeting,
    status: "selecting",
    speakerCount: 0,
    durationMs: 3000,
  },
};
const recording = { rootId: "meeting", channelId: "room", isPrivate: true };
const organizeButton = () => button("Organize", document);
const trigger = () => document.querySelector('[aria-label="Thread model"]');
const statusCard = () =>
  document.querySelector('[aria-label="Recording status"]');
function checkChoice(name, account, cost) {
  const picker = trigger();
  const description = [
    name,
    account === "Workspace" ? "North workspace" : account,
    cost,
  ]
    .filter(Boolean)
    .join(", ");
  assert.equal(picker.getAttribute("aria-description"), description);
  assert.ok(
    organizeButton().getAttribute("aria-description").endsWith(description),
  );
  assert.equal(picker.querySelector(".recording-scope").textContent, account);
  const actions = picker.closest('[data-transcription="organize"]');
  assert.ok(actions.contains(organizeButton()));
  if (cost) {
    const badge = organizeButton().previousElementSibling;
    assert.equal(badge.textContent, cost);
    assert.ok(
      picker.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  }
  assert.doesNotMatch(
    statusCard().textContent,
    /Sends the|left to organize|Transcribed conversation/,
  );
}

test("receipt titles are omitted only for non-ready roots with the fixed text", async (t) => {
  const { feature } = await setup(t);
  const { isRecordingPlaceholder } = await feature(
    "transcription/posts-title.ts",
  );
  const { threadFirstLine } = await feature("conversation-link-resolver.ts");
  const body = "Transcribed conversation";
  for (const status of [
    "selecting",
    "receiving",
    "separating",
    "organizing",
    "failed",
    "ready",
  ]) {
    const row = {
      ...waitingRow,
      body,
      transcription: { ...waitingRow.transcription, status },
    };
    assert.equal(isRecordingPlaceholder(row), status !== "ready");
    assert.equal(threadFirstLine(row), status === "ready" ? body : "");
    assert.equal(
      threadFirstLine({ ...row, body: "A real title" }),
      "A real title",
    );
    assert.equal(threadFirstLine({ ...row, id: "ordinary-reply" }), body);
    assert.equal(threadFirstLine({ ...row, transcription: undefined }), body);
  }
});

async function decisionFixture(t, { platform = "mac", lookup, state } = {}) {
  const fixture = await recordingFixture(t, platform, {
    model: undefined,
    elapsedMs: 3000,
    isPrivate: true,
    ...state,
  });
  const {
    h,
    feature,
    controller,
    owner,
    channel,
    p,
    show,
    user,
    select,
    local,
    update,
  } = fixture;
  const { PendingRecording, RecordingProgress, useReceipts } = await feature(
    "transcription/posts.tsx",
  );
  const models = t.mock.method(
    controller,
    "models",
    lookup ?? (async () => catalog),
  );
  const organize = t.mock.method(controller, "organize", async (id) => {
    local.delete(id);
  });
  const send = t.mock.fn();
  function Feed({ rows }) {
    const { receipts, setPicking, heldId } = useReceipts(p, "room", rows);
    return h(
      "div",
      null,
      rows
        .filter((row) => row.id !== heldId)
        .map((row) => h(RecordingProgress, { key: row.id, row, p })),
      receipts.map((receipt) =>
        h(PendingRecording, {
          key: receipt.rootId,
          setPicking,
          p,
          receipt,
          size: "standard",
        }),
      ),
    );
  }
  const render = (rows = []) =>
    show(
      h(
        "div",
        null,
        owner,
        channel,
        rows && h(Feed, { rows }),
        h(
          "div",
          { "data-slot": "composer" },
          h("button", { type: "button", onClick: send }, "Send"),
        ),
      ),
    );
  async function pick(name) {
    trigger().focus();
    await user.keyboard("{Enter}");
    const option = () =>
      [...document.querySelectorAll('[role="option"]')].find((item) =>
        item.textContent.includes(name),
      );
    await until(
      () => option() && getComputedStyle(option()).pointerEvents !== "none",
    );
    await user.click(option());
    await until(
      () =>
        trigger()?.textContent.includes(name) &&
        trigger()?.getAttribute("aria-expanded") === "false",
    );
  }
  controller.stop.mock.mockImplementation(async () => {
    select({ ...recording, expires: Date.now() + 20.5 * 3600000 });
    update({ phase: "stopping" });
  });
  return { ...fixture, models, organize, render, pick, send };
}

test("Stop restores the draft and shows one local decision before slow saves, models and receipt", async (t) => {
  const held = Promise.withResolvers();
  const {
    render,
    controller,
    select,
    user,
    models,
    organize,
    posted,
    update,
    pick,
  } = await decisionFixture(t, { lookup: () => held.promise });
  const save = Promise.withResolvers();
  controller.stop.mock.mockImplementation(async () => {
    select({ ...recording, expires: Date.now() + 20.5 * 3600000 });
    await save.promise;
  });
  render();
  await until(() => models.mock.callCount() === 1);
  assert.equal(trigger(), null);
  assert.equal(organizeButton(), undefined);
  await user.click(button("Expand transcript", document));
  await user.click(button("Stop", document));
  const body = () => document.body.textContent;
  await until(() => body().includes("Loading models"));
  assert.equal(button("Stop", document), undefined);
  assert.equal(dialog(), null);
  assert.equal(confirmation(), null);
  assert.match(statusCard().textContent, /3 s/);
  assert.doesNotMatch(body(), /Transcribed conversation|left to organize/);
  assert.doesNotMatch(body(), /Analyzing|Saving transcript|No model/);
  assert.equal(organizeButton(), undefined);
  assert.equal(document.querySelector('[data-slot="thread-body"]'), null);
  assert.equal(
    document.querySelectorAll('[aria-label="Recording status"]').length,
    1,
  );
  held.resolve(catalog);
  await until(() => trigger()?.textContent.includes("Writer"));
  assert.match(statusCard().textContent, /Ready to organize3 s/);
  checkChoice(personal.name, "Personal");
  await user.click(trigger());
  await until(() => trigger().getAttribute("aria-expanded") === "true");
  assert.match(body(), /North workspace.*Higher cost.*Cost unknown.*Personal/);
  await user.keyboard("{Escape}");
  await until(() => trigger()?.getAttribute("aria-expanded") === "false");
  assert.equal(organize.mock.callCount(), 0);
  await pick(premium.name);
  checkChoice(premium.name, "Workspace", "Higher cost");
  save.resolve();
  update({ phase: "idle", channelId: undefined, rootId: undefined });
  posted("meeting", "room");
  render([waitingRow]);
  assert.equal(
    document.querySelectorAll('[data-transcription="organize"]').length,
    1,
  );
  render(null);
  render([waitingRow]);
  assert.match(trigger().textContent, /GPT-6.2 Sol/);
  assert.equal(models.mock.callCount(), 1);
  assert.equal(organize.mock.callCount(), 0);
  await user.click(organizeButton());
  await until(() => body().includes("Saving transcript"));
  assert.deepEqual(
    organize.mock.calls.map((call) => call.arguments),
    [
      [
        "meeting",
        {
          scope: "workspace",
          selectionKey: "premium",
          confirmedCost: true,
          allowPrivate: true,
        },
      ],
    ],
  );
  assert.equal(trigger(), null);
});

test("A fresh press can Organize immediately, repeated Stop cannot send or submit", async (t) => {
  const { render, organize, send } = await decisionFixture(t);
  render();
  const click = (target, x, y, detail = 1) =>
    target.dispatchEvent(
      new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        detail,
      }),
    );
  click(button("Stop", document), 340, 810);
  await until(() => trigger());
  click(button("Send", document), 344, 808);
  click(organizeButton(), 340, 810, 2);
  assert.equal(organize.mock.callCount(), 0);
  assert.equal(send.mock.callCount(), 0);
  click(organizeButton(), 310, 610);
  await until(() => organize.mock.callCount() === 1);
  assert.deepEqual(organize.mock.calls[0].arguments, [
    "meeting",
    {
      scope: "personal",
      aiModelId: personal.aiModelId,
      modelId: personal.modelId,
    },
  ]);
});

test("A held Stop key cannot activate the newly restored composer", async (t) => {
  const { render, organize } = await decisionFixture(t);
  render();
  button("Stop", document).click();
  await until(() => trigger());
  const repeat = () =>
    new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
  assert.equal(button("Send", document).dispatchEvent(repeat()), false);
  assert.equal(organizeButton().dispatchEvent(repeat()), false);
  assert.equal(organize.mock.callCount(), 0);
  window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
  assert.equal(organizeButton().dispatchEvent(repeat()), true);
});

test("A private model is never chosen over an economical workspace option by price alone", async (t) => {
  const { feature } = await setup(t);
  const { modelChoices, displayedChoice } = await feature(
    "transcription/selection.ts",
  );
  const both = modelChoices(catalog);
  assert.equal(displayedChoice(both, true).name, personal.name);
  assert.equal(displayedChoice(both, false).name, basic.name);
  assert.equal(displayedChoice(both, true, "gone"), undefined);
  const paidPersonal = modelChoices({
    ...catalog,
    personal: [{ ...personal, costNotice: "premium" }],
  });
  assert.equal(displayedChoice(paidPersonal, true).name, basic.name);
  const paidWorkspace = modelChoices({
    workspace: premium,
    personal: [personal],
  });
  assert.equal(displayedChoice(paidWorkspace, false).name, personal.name);
  assert.equal(
    displayedChoice(modelChoices({ workspace: premium, personal: [] }), true)
      .name,
    premium.name,
  );
});

test("A restored selecting root requires both management rights and a local recording", async (t) => {
  const { render, models, local, controller, user, organize, pick } =
    await decisionFixture(t, {
      state: { phase: "idle", channelId: undefined, rootId: undefined },
    });
  render([{ ...waitingRow, authorId: "member" }]);
  assert.match(statusCard().textContent, /Waiting for the organizer3 s/);
  assert.equal(controller.getSelection.mock.callCount(), 0);
  render([
    {
      ...waitingRow,
      transcription: { ...waitingRow.transcription, canManage: false },
    },
  ]);
  assert.equal(controller.getSelection.mock.callCount(), 0);
  render([waitingRow]);
  await until(() => controller.getSelection.mock.callCount() === 1);
  await until(() =>
    statusCard()?.textContent.includes("Recording unavailable"),
  );
  assert.equal(trigger(), null);
  assert.equal(models.mock.callCount(), 0);
  assert.doesNotMatch(
    document.body.textContent,
    /Ready to organize|Analyzing|Try again/,
  );
  render(null);
  local.set("meeting", { ...recording, isPrivate: false });
  render([waitingRow]);
  await until(() => trigger()?.textContent.includes(basic.name));
  assert.doesNotMatch(document.body.textContent, /left to organize/);
  await pick(unknownCost.name);
  checkChoice(unknownCost.name, "Workspace", "Cost unknown");
  assert.equal(organize.mock.callCount(), 0);
  await user.click(organizeButton());
  assert.deepEqual(organize.mock.calls[0].arguments, [
    "meeting",
    {
      scope: "workspace",
      selectionKey: "unknown",
      confirmedCost: true,
    },
  ]);
});

test("A no-model recording stays actionable and a rejected choice never silently switches", async (t) => {
  let available = { personal: [] };
  const { render, user, organize, local, posted, pick } = await decisionFixture(
    t,
    { lookup: async () => available },
  );
  render();
  await user.click(button("Stop", document));
  await until(() => button("Try again", document));
  assert.match(
    document.body.textContent,
    /No model available3 sAsk an admin to connect a workspace model/,
  );
  assert.equal(organizeButton(), undefined);
  available = catalog;
  await user.click(button("Try again", document));
  await until(() => trigger());
  await pick(premium.name);
  render([waitingRow]);
  await user.click(organizeButton());
  await until(() => !trigger());
  available = { workspace: basic, personal: [personal] };
  local.set("meeting", recording);
  posted("meeting", "room");
  await until(() => trigger() && organizeButton().disabled);
  assert.doesNotMatch(trigger().textContent, /Writer|Luna/);
  assert.equal(organize.mock.callCount(), 1);
  await pick(basic.name);
  await user.click(organizeButton());
  assert.deepEqual(organize.mock.calls[1].arguments, [
    "meeting",
    {
      scope: "workspace",
      selectionKey: "economical",
      allowPrivate: true,
    },
  ]);
});

test("A receipt arriving under an open picker keeps the same listbox and the selected route", async (t) => {
  const { render, user, posted, organize } = await decisionFixture(t);
  render();
  await user.click(button("Stop", document));
  await until(() => trigger());
  assert.ok(
    document.querySelector(
      '[data-slot="thread-row-actions"] [aria-hidden="true"].h-7',
    ),
  );
  trigger().focus();
  await user.keyboard("{Enter}");
  await until(() => trigger().getAttribute("aria-expanded") === "true");
  const list = document.querySelector('[role="listbox"]');
  assert.ok(list);
  posted("meeting", "room");
  render([waitingRow]);
  await delay(40);
  assert.equal(document.querySelector('[role="listbox"]'), list);
  assert.equal(trigger().getAttribute("aria-expanded"), "true");
  assert.equal(
    document.querySelectorAll('[data-transcription="organize"]').length,
    1,
  );
  const item = [...list.querySelectorAll('[role="option"]')].find((el) =>
    el.textContent.includes(premium.name),
  );
  await user.click(item);
  await until(() => trigger()?.textContent.includes(premium.name));
  assert.equal(trigger().getAttribute("aria-expanded"), "false");
  assert.equal(
    document.querySelector('[data-slot="thread-row-actions"]'),
    null,
  );
  assert.equal(organize.mock.callCount(), 0);
});

test("Legacy retry confirms only its original model and cancels when access changes", async (t) => {
  const { render, controller, user, models, organize } = await decisionFixture(
    t,
    {
      state: { phase: "idle", channelId: undefined, rootId: undefined },
    },
  );
  const failed = {
    ...waitingRow,
    transcription: { ...waitingRow.transcription, status: "failed" },
  };
  const outcomes = [];
  controller.retry.mock.mockImplementation(async (id, confirm) => {
    assert.equal(id, "meeting");
    outcomes.push(
      await confirm({
        name: "Original route",
        scope: "workspace",
        costNotice: "premium",
        isPrivate: true,
      }),
    );
  });
  render([failed]);
  await user.click(button("Try again", document));
  await until(() => trigger());
  checkChoice("Original route", "Workspace", "Higher cost");
  assert.ok(
    trigger().disabled || trigger().getAttribute("aria-disabled") === "true",
  );
  assert.equal(models.mock.callCount(), 0);
  await user.keyboard("{Escape}");
  await until(() => outcomes.length === 1);
  await user.click(button("Try again", document));
  await until(() => trigger());
  render([
    { ...failed, transcription: { ...failed.transcription, canManage: false } },
  ]);
  await until(() => outcomes.length === 2);
  assert.equal(organizeButton(), undefined);
  render([failed]);
  await user.click(button("Try again", document));
  await until(() => trigger());
  await user.click(organizeButton());
  await until(() => outcomes.length === 3);
  assert.deepEqual(outcomes, [false, false, true]);
  assert.equal(organize.mock.callCount(), 0);
});

test("A late private permit requires a fresh Organize with separate cost and private flags", async (t) => {
  const { render, local, user, organize, select } = await decisionFixture(t, {
    lookup: async () => ({ workspace: premium, personal: [] }),
    state: { source: "mac", isPrivate: false },
  });
  render();
  select({ ...recording, isPrivate: false });
  await until(() => trigger());
  checkChoice(premium.name, "Workspace", "Higher cost");
  const saved = Promise.withResolvers();
  organize.mock.mockImplementationOnce(() => saved.promise);
  const submit = organizeButton();
  submit.click();
  submit.click();
  await until(() => !trigger());
  assert.equal(organize.mock.callCount(), 1);
  assert.deepEqual(organize.mock.calls[0].arguments, [
    "meeting",
    {
      scope: "workspace",
      selectionKey: "premium",
      confirmedCost: true,
    },
  ]);
  local.set("meeting", recording);
  saved.reject(new Error("Audience changed"));
  await until(() => trigger());
  assert.match(
    document.body.textContent,
    /PrivateTranscript.*Audience changed/,
  );
  assert.equal(organize.mock.callCount(), 1);
  await user.click(organizeButton());
  assert.deepEqual(organize.mock.calls[1].arguments, [
    "meeting",
    {
      scope: "workspace",
      selectionKey: "premium",
      confirmedCost: true,
      allowPrivate: true,
    },
  ]);
});

test("Only the opaque economical preference survives, scoped to this member, workspace and audience", async (t) => {
  const { feature, render, user, pick } = await decisionFixture(t);
  const { modelPreference, modelChoices } = await feature(
    "transcription/selection.ts",
  );
  const list = modelChoices(catalog);
  const pref = modelPreference(session, true);
  render();
  await user.click(button("Stop", document));
  await until(() => trigger());
  await pick(basic.name);
  assert.equal(pref.read(list), undefined);
  await user.click(organizeButton());
  await until(() => pref.read(list)?.value === list[0].value);
  assert.equal(modelPreference(session, false).read(list), undefined);
  assert.equal(
    modelPreference({ ...session, member: members[1] }, true).read(list),
    undefined,
  );
  assert.equal(
    modelPreference({ ...session, workspace: { id: "other" } }, true).read(
      list,
    ),
    undefined,
  );
  assert.equal(pref.read([{ ...list[0], costNotice: "premium" }]), undefined);
  pref.save(list[1]);
  assert.equal(pref.read(list), list[0]);
  assert.doesNotMatch(
    JSON.stringify(localStorage),
    /private|confirmedCost|selectionKey|economical|premium|Writer|GPT-6/,
  );
});

test("legacy timestamps never expire a retained recording or authorize a model", async (t) => {
  const { render, organize, select, user } = await decisionFixture(t);
  render();
  select({ ...recording, expires: Date.now() - 1 });
  await until(() => trigger());
  checkChoice(personal.name, "Personal");
  assert.equal(organizeButton().disabled, false);
  assert.equal(organize.mock.callCount(), 0);
  await user.click(organizeButton());
  assert.equal(organize.mock.callCount(), 1);
  assert.equal(organize.mock.calls[0].arguments[0], recording.rootId);
  assert.equal(organize.mock.calls[0].arguments[1].scope, "personal");
});

test("Offline pending recovery reopens the same decision and excludes paired iPad controllers", async (t) => {
  const { render, local, user, organize } = await decisionFixture(t, {
    platform: "ipad",
    state: { phase: "pending", source: "room" },
    lookup: async () => ({ workspace: basic, personal: [] }),
  });
  local.set("meeting", { ...recording, expires: Date.now() + 1_800_000 });
  render();
  await until(() => trigger());
  checkChoice(basic.name, "Workspace");
  assert.equal(organize.mock.callCount(), 0);
  render([
    {
      ...waitingRow,
      transcription: { ...waitingRow.transcription, source: "mac" },
    },
  ]);
  assert.equal(trigger(), null);
  assert.match(
    statusCard().textContent,
    /Waiting for your Mac3 sChoose a model on the recording Mac/,
  );
  render([waitingRow]);
  await until(() => trigger());
  await user.click(organizeButton());
  assert.deepEqual(organize.mock.calls[0].arguments, [
    "meeting",
    {
      scope: "workspace",
      selectionKey: "economical",
      allowPrivate: true,
    },
  ]);
});

test("An unpriced personal model never carries private workspace permission, a cost notice or a stored preference", async (t) => {
  const { render, user, organize } = await decisionFixture(t, {
    lookup: async () => ({
      personal: [{ ...personal, costNotice: "unpriced" }],
    }),
  });
  render();
  await user.click(button("Stop", document));
  await until(() => trigger());
  checkChoice(personal.name, "Personal", "Cost unknown");
  assert.equal(organize.mock.callCount(), 0);
  await user.click(organizeButton());
  assert.deepEqual(organize.mock.calls[0].arguments, [
    "meeting",
    {
      scope: "personal",
      aiModelId: personal.aiModelId,
      modelId: personal.modelId,
      confirmedCost: true,
    },
  ]);
  assert.equal(
    Object.keys(localStorage).some((key) =>
      key.startsWith("transcription-choice:"),
    ),
    false,
  );
});

test("A captured file ignores legacy deadlines and another recording’s posted event", async (t) => {
  const { render, select, posted, local, update, organize, controller } =
    await decisionFixture(t, {
      state: { phase: "starting", source: "file", elapsedMs: 0 },
    });
  render();
  select(recording);
  await until(() => trigger());
  assert.doesNotMatch(
    document.body.textContent,
    /left to organize|Starting microphone/,
  );
  local.set("meeting", { ...recording, expires: Date.now() + 2.5 * 3600000 });
  update({ phase: "stopping" });
  await until(() =>
    controller.getSelection.mock.calls.some(
      (call) => call.arguments[0] === "meeting",
    ),
  );
  checkChoice(personal.name, "Personal");
  update({ phase: "idle", channelId: undefined, rootId: undefined });
  posted("other", "other-room");
  await delay(25);
  checkChoice(personal.name, "Personal");
  assert.equal(organize.mock.callCount(), 0);
});

test("Offline Organize names the route only for the eligible recorder, normal processing never waits", async (t) => {
  const { render, user, organize, update } = await decisionFixture(t);
  render();
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: false,
  });
  await user.click(button("Stop", document));
  await until(() => trigger());
  const body = () => document.body.textContent;
  assert.doesNotMatch(body(), /Waiting for connection/);
  await user.click(organizeButton());
  await until(() => body().includes("Waiting for connection"));
  assert.match(statusCard().textContent, /3 s/);
  assert.doesNotMatch(body(), /Transcribed conversation|left to organize/);
  assert.match(
    statusCard().textContent,
    /Waiting for connection3 sSaved on this device\./,
  );
  assert.equal(statusCard().getAttribute("aria-description"), "Writer");
  assert.doesNotMatch(
    body(),
    /Try again|Saving transcript|Analyzing conversation/,
  );
  assert.equal(document.querySelector(".animate-spin"), null);
  assert.equal(organizeButton(), undefined);
  render([waitingRow]);
  assert.equal(statusCard().getAttribute("aria-description"), "Writer");
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: true,
  });
  window.dispatchEvent(new Event("online"));
  await until(() => body().includes("Saving transcript"));
  assert.doesNotMatch(body(), /Waiting for connection/);
  update({
    phase: "pending",
    error: "Waiting for a connection to post this transcription.",
  });
  await until(() => body().includes("Waiting for connection"));
  render([
    {
      ...waitingRow,
      transcription: { ...waitingRow.transcription, canManage: false },
    },
  ]);
  assert.doesNotMatch(body(), /Writer|Waiting for connection|left to organize/);
  assert.equal(statusCard().getAttribute("aria-description"), null);
  render([{ ...waitingRow, authorId: "member" }]);
  assert.doesNotMatch(
    body(),
    /Writer|Waiting for connection|Ready to organize/,
  );
  render([
    {
      ...waitingRow,
      transcription: { ...waitingRow.transcription, status: "separating" },
    },
  ]);
  assert.match(body(), /Grouping speakers/);
  assert.doesNotMatch(body(), /Waiting for connection|Writer/);
  assert.equal(organize.mock.callCount(), 1);
});

test("An offline pending vault job with no remaining selection has no retry or guessed model name", async (t) => {
  const { render, models, organize } = await decisionFixture(t, {
    state: {
      phase: "pending",
      error: "Waiting for a connection to post this transcription.",
    },
  });
  render();
  await until(() =>
    document.body.textContent.includes("Saved on this device."),
  );
  assert.equal(models.mock.callCount(), 0);
  assert.equal(organize.mock.callCount(), 0);
  assert.doesNotMatch(
    document.body.textContent,
    /Try again|Writer|left to organize|Ready to organize/,
  );
});

test("A failed post without management access never offers retry or model selection", async (t) => {
  const { render, controller, models } = await decisionFixture(t, {
    state: { phase: "idle", channelId: undefined, rootId: undefined },
  });
  render([
    {
      ...waitingRow,
      transcription: {
        ...waitingRow.transcription,
        status: "failed",
        canManage: false,
        error: "The recording expired before a model was selected.",
      },
    },
  ]);
  assert.match(
    document.body.textContent,
    /Couldn’t organize3 sThe recording expired before a model was selected\./,
  );
  assert.doesNotMatch(
    document.body.textContent,
    /Try again|organize$|left to organize|Writer/,
  );
  assert.equal(controller.getSelection.mock.callCount(), 0);
  assert.equal(models.mock.callCount(), 0);
  assert.equal(document.querySelector(".animate-spin"), null);
});

test("The iPad model action and selector use large controls without changing the desktop token", async (t) => {
  const { render, user } = await decisionFixture(t, {
    platform: "ipad",
    lookup: async () => ({ workspace: basic, personal: [] }),
  });
  render();
  await user.click(button("Stop", document));
  await until(() => trigger());
  assert.ok(
    document.querySelector(
      '[data-slot="thread-row-actions"] [aria-hidden="true"].h-8',
    ),
  );
  assert.equal(trigger().getAttribute("data-size"), "lg");
  assert.ok(organizeButton().classList.contains("h-9"));
  assert.equal(trigger().parentElement, organizeButton().parentElement);
  checkChoice(basic.name, "Workspace");
});

test("A room interrupted by an invalid app channel at 500 ms stays partial through receipt and paid personal selection", async (t) => {
  const { render, user, pick, posted, update, organize } =
    await decisionFixture(t, {
      state: {
        phase: "paused",
        source: "room",
        elapsedMs: 500,
        incomplete: true,
        cannotResume: true,
        error: "An audio segment could not be read.",
      },
      lookup: async () => ({
        ...catalog,
        personal: [{ ...personal, costNotice: "premium" }],
      }),
    });
  const body = () => document.body.textContent;
  const partial = {
    ...waitingRow,
    transcription: {
      ...waitingRow.transcription,
      incomplete: true,
      durationMs: 500,
    },
  };
  render();
  await user.click(button("Stop", document));
  await until(() => trigger());
  assert.match(body(), /Partial recording<1 sGPT-6 LunaWorkspace/);
  assert.doesNotMatch(body(), /Ready to organize|0 s ·/);
  update({
    phase: "idle",
    incomplete: undefined,
    rootId: undefined,
    channelId: undefined,
  });
  posted("meeting", "room");
  render([partial]);
  await pick(personal.name);
  render(null);
  render([partial]);
  assert.match(body(), /Partial recording<1 sWriterPersonal/);
  checkChoice(personal.name, "Personal", "Higher cost");
  assert.equal(organize.mock.callCount(), 0);
  await user.click(organizeButton());
  assert.deepEqual(organize.mock.calls[0].arguments, [
    "meeting",
    {
      scope: "personal",
      aiModelId: personal.aiModelId,
      modelId: personal.modelId,
      confirmedCost: true,
    },
  ]);
});

test("A restored iPad post uses the saved incomplete flag, never duration alone", async (t) => {
  const { render, local, organize } = await decisionFixture(t, {
    platform: "ipad",
    state: { phase: "idle", rootId: undefined, channelId: undefined },
    lookup: async () => ({ workspace: basic, personal: [] }),
  });
  local.set("meeting", recording);
  function show(incomplete) {
    render([
      {
        ...waitingRow,
        transcription: {
          ...waitingRow.transcription,
          durationMs: 500,
          incomplete,
        },
      },
    ]);
  }
  show(false);
  await until(() => trigger());
  assert.match(document.body.textContent, /Ready to organize<1 s/);
  show(true);
  assert.match(
    document.body.textContent,
    /Partial recording<1 sGPT-6 LunaWorkspace/,
  );
  assert.equal(organize.mock.callCount(), 0);
});
