import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

test("foreground, quiet, muted, opt-out, badge and native activation follow the web session", async () => {
  const actions = [];
  let permission = "denied";
  let answerPermission;
  const clicks = ["n1"];
  const window = new EventTarget();
  window.top = window;
  window.__TAURI__ = {
    core: {
      invoke: async (_name, { action }) => {
        actions.push(JSON.parse(JSON.stringify(action)));
        if (action.type === "take") return clicks.shift();
        if (
          action.type === "requestPermission" &&
          permission === "not-determined"
        )
          return new Promise((resolve) => {
            answerPermission = resolve;
          });
        if (
          ["start", "permissionStatus", "requestPermission"].includes(
            action.type,
          )
        )
          return permission;
      },
    },
  };
  const activation = { isActive: false };
  vm.runInNewContext(
    await readFile(
      new URL("../src-tauri/src/bridge.js", import.meta.url),
      "utf8",
    ),
    { window, navigator: { userActivation: activation } },
  );
  const api = window.workSystemNotifications;
  const opened = [];
  const unsubscribe = api.onActivate((id) => opened.push(id));
  assert.equal(await api.start("a1"), "denied");
  assert.deepEqual(opened, ["n1"]);
  assert.equal(await api.permissionStatus(), "denied");
  assert.equal(
    actions.some((a) => ["requestPermission", "openSettings"].includes(a.type)),
    false,
  );
  assert.throws(() => api.openSettings());
  assert.throws(() => api.requestPermission());
  activation.isActive = true;
  await api.openSettings();
  assert.equal(actions.at(-1).type, "openSettings");
  await api.requestPermission();
  assert.equal(actions.at(-1).type, "requestPermission");
  activation.isActive = false;

  const note = {
    id: "n2",
    kind: "reply",
    actorName: "Alex",
    location: "#work",
    direct: false,
    plainText: "👩‍💻".repeat(150),
    sentence: "Alex replied",
    enabled: true,
    muted: false,
    visible: false,
  };
  await api.deliver({ ...note, sound: true });
  assert.equal(
    actions.some((a) => a.type === "deliver"),
    false,
  );
  await api.badge(7);
  assert.deepEqual(actions.at(-1), { type: "badge", count: 7 });
  permission = "granted";
  await api.start("a1");
  for (const diff of [
    { visible: true },
    { enabled: false },
    { kind: "reaction" },
    { kind: "share" },
    { muted: true },
  ]) {
    await api.deliver({ ...note, ...diff });
  }
  assert.equal(
    actions.some((a) => a.type === "deliver"),
    false,
  );
  await api.deliver(note);
  assert.deepEqual(actions.at(-1), {
    type: "deliver",
    id: "n2",
    title: "Alex in #work",
    body: "👩‍💻".repeat(140),
  });
  await api.deliver({
    ...note,
    kind: "mention",
    direct: true,
    muted: true,
    plainText: null,
  });
  assert.deepEqual(actions.at(-1), {
    type: "deliver",
    id: "n2",
    title: "Alex",
    body: "Alex replied",
  });
  for (const plainText of ["Secret text", null]) {
    await api.deliver({ ...note, plainText, sound: true, previews: false });
    assert.deepEqual(actions.at(-1), {
      type: "deliver",
      id: "n2",
      title: "Work System",
      body: "You have a new notification.",
      sound: true,
    });
  }
  for (const sound of [false, "true", null]) {
    await api.deliver({ ...note, sound });
    assert.equal("sound" in actions.at(-1), false);
  }
  clicks.push("n2");
  window.dispatchEvent(new Event("work-system:notification-activated"));
  await new Promise(setImmediate);
  assert.deepEqual(opened, ["n1", "n2"]);
  permission = "denied";
  window.dispatchEvent(new Event("focus"));
  await new Promise(setImmediate);
  const before = actions.length;
  await api.deliver({ ...note, sound: true });
  assert.equal(actions.length, before);
  await api.badge(2);
  await api.remove(["n2"]);
  await api.badge(0);
  assert.deepEqual(actions.slice(-3), [
    { type: "badge", count: 2 },
    { type: "remove", ids: ["n2"] },
    { type: "badge", count: 0 },
  ]);
  await api.stop();
  unsubscribe();

  permission = "not-determined";
  actions.length = 0;
  await api.start("a2");
  await api.start("a2");
  assert.equal(
    actions.filter((action) => action.type === "requestPermission").length,
    1,
  );
  await api.badge(1);
  assert.equal(actions.at(-1).type, "badge");
  permission = "granted";
  answerPermission(permission);
  await new Promise(setImmediate);
  await api.deliver({
    ...note,
    direct: true,
    kind: "dm",
    plainText: "First DM",
  });
  assert.deepEqual(actions.at(-1), {
    type: "deliver",
    id: note.id,
    title: "Alex",
    body: "First DM",
  });
  await api.start("a2");
  assert.equal(
    actions.filter((action) => action.type === "requestPermission").length,
    1,
  );
  await api.stop();
});

test("a gateway switch transfers only matching device preferences with each account's layout", async () => {
  const window = new EventTarget();
  window.top = window;
  const document = new EventTarget();
  const origin = "https://server.example";
  document.querySelector = () => ({ content: origin });
  const key = 'work-system:shell:v1:["w","m"]';
  const other = 'work-system:shell:v1:["w","other"]';
  const layout = '{"tabs":["one"],"conversationDrafts":{"draft":"text"}}';
  const value = '{"previews":false,"sound":true}';
  const storage = new Map([
    [key, layout],
    [other, layout],
    [`work-system:notifications:v1:${origin}:["w","m"]`, value],
    [
      'work-system:notifications:v1:https://elsewhere.example:["w","other"]',
      value,
    ],
  ]);
  vm.runInNewContext(
    await readFile(
      new URL("../src-tauri/src/bridge.js", import.meta.url),
      "utf8",
    ),
    {
      window,
      document,
      localStorage: {
        length: storage.size,
        key: (index) => [...storage.keys()][index],
        getItem: (name) => storage.get(name) ?? null,
      },
    },
  );
  const snapshot = window.__workSystemReadShells();
  assert.deepEqual(Object.keys(snapshot), [key, other]);
  assert.deepEqual(JSON.parse(snapshot[key]), {
    ...JSON.parse(layout),
    deviceNotifications: { origin, value },
  });
  assert.equal(snapshot[other], layout);
  assert.equal(storage.get(key), layout);
});
