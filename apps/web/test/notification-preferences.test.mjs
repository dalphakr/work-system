import assert from "node:assert/strict";
import test, { after } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { fresh } from "../src/layout.ts";

const dom = new JSDOM("<main></main>", {
  url: "https://gateway.example",
  pretendToBeVisual: true,
});
for (const name of [
  "window",
  "document",
  "Event",
  "CustomEvent",
  "localStorage",
])
  globalThis[name] = dom.window[name];
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { flushSync } = await import("react-dom");
const { QueryClientProvider, QueryClient } = await import(
  "@tanstack/react-query"
);
const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(async () => {
  await vite.close();
  dom.window.close();
});
const { bannersPaused, notificationPreferences, useNotificationPreferences } =
  await vite.ssrLoadModule("/src/notification-preferences.ts");
const { noticeRefresh, useNotificationDelivery } = await vite.ssrLoadModule(
  "/src/notification-delivery.ts",
);

const origin = "https://workspace.example";
const key = `work-system:notifications:v1:${origin}:["ws","me"]`;
const session = { workspace: { id: "ws" }, member: { id: "me" } };
const defaults = {
  pauseUntil: 0,
  quietHours: false,
  quietStart: "22:00",
  quietEnd: "08:00",
  previews: true,
  sound: false,
  dockBadge: true,
};

test("quiet hours use local half-open intervals, including midnight, and pause takes priority", () => {
  const overnight = { ...defaults, quietHours: true };
  const daytime = { ...overnight, quietStart: "10:30", quietEnd: "15:00" };
  for (const [hour, minute, night, day] of [
    [21, 59, false, false],
    [22, 0, true, false],
    [0, 0, true, false],
    [7, 59, true, false],
    [8, 0, false, false],
    [10, 29, false, false],
    [10, 30, false, true],
    [14, 59, false, true],
    [15, 0, false, false],
  ]) {
    const at = new Date(2026, 11, 27, hour, minute);
    assert.equal(bannersPaused(overnight, at), night);
    assert.equal(bannersPaused(daytime, at), day);
    assert.equal(bannersPaused({ ...daytime, pauseUntil: +at + 1 }, at), true);
    assert.equal(bannersPaused({ ...overnight, pauseUntil: +at }, at), night);
  }
});

test("local DST skips spring times and includes both occurrences of a repeated time", (t) => {
  const saved = process.env.TZ;
  t.after(() => {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  });
  process.env.TZ = "America/New_York";
  const quiet = {
    ...defaults,
    quietHours: true,
    quietStart: "01:30",
    quietEnd: "03:00",
  };
  assert.equal(bannersPaused(quiet, new Date("2026-03-08T06:59:59Z")), true);
  assert.equal(bannersPaused(quiet, new Date("2026-03-08T07:00:00Z")), false);
  assert.equal(bannersPaused(quiet, new Date("2026-11-01T05:30:00Z")), true);
  assert.equal(bannersPaused(quiet, new Date("2026-11-01T06:30:00Z")), true);
  const tomorrow = (from) => {
    const to = new Date(from);
    to.setDate(to.getDate() + 1);
    to.setHours(8, 0, 0, 0);
    return (+to - from) / 3_600_000;
  };
  assert.equal(tomorrow(new Date(2026, 2, 7, 8)), 23);
  assert.equal(tomorrow(new Date(2026, 9, 31, 8)), 25);
});

test("preferences survive a changed gateway port, isolate accounts and reject invalid times", (t) => {
  localStorage.clear();
  window.workSystemNotifications = {};
  const value = JSON.stringify({
    ...defaults,
    previews: false,
    quietHours: true,
  });
  localStorage.setItem(
    'work-system:shell:v1:["ws","me"]',
    JSON.stringify({
      deviceNotifications: { origin, value },
    }),
  );
  const store = notificationPreferences(origin, "ws", "me");
  t.after(store.subscribe(() => {}));
  assert.deepEqual(store.getSnapshot(), JSON.parse(value));
  assert.equal(localStorage.getItem(key), value);
  for (const scope of [
    [origin, "ws", "other"],
    [origin, "other", "me"],
    ["https://elsewhere.example", "ws", "me"],
  ])
    assert.deepEqual(notificationPreferences(...scope).getSnapshot(), defaults);

  for (const patch of [
    { quietStart: "08:00" },
    { quietEnd: "24:00" },
    { quietStart: "13:15" },
    { pauseUntil: -1 },
    { pauseUntil: NaN },
    { previews: 1 },
  ])
    assert.equal(store.update(patch), false);
  assert.equal(localStorage.getItem(key), value);
  assert.equal(store.update({ quietEnd: "08:30", quietHours: false }), true);
  const restored = notificationPreferences(origin, "ws", "me").getSnapshot();
  assert.deepEqual(restored, {
    ...defaults,
    previews: false,
    quietEnd: "08:30",
  });
});

test("invalid records recover field by field and storage denial never commits a failed choice", (t) => {
  localStorage.clear();
  window.workSystemNotifications = {};
  localStorage.setItem(key, "{");
  const store = notificationPreferences(origin, "ws", "me");
  assert.deepEqual(store.getSnapshot(), defaults);
  t.after(store.subscribe(() => {}));
  localStorage.setItem(
    key,
    JSON.stringify({
      previews: false,
      quietStart: "14:00",
      quietEnd: "14:00",
      sound: "true",
      dockBadge: "false",
      pauseUntil: "forever",
    }),
  );
  window.dispatchEvent(new window.StorageEvent("storage", { key }));
  const current = store.getSnapshot();
  assert.deepEqual(current, { ...defaults, previews: false });
  t.mock.method(window.Storage.prototype, "setItem", () => {
    throw new DOMException("Quota", "QuotaExceededError");
  });
  assert.equal(store.update({ previews: true }), false);
  assert.equal(store.getSnapshot(), current);
  t.mock.method(window.Storage.prototype, "getItem", () => {
    throw new DOMException("Denied", "SecurityError");
  });
  assert.equal(store.update({ previews: true }), false);
  assert.equal(store.read().preferences, current);
});

test("a paused window expires on its timer, on wake, or immediately on resume", (t) => {
  localStorage.clear();
  const now = 1_800_000_000_000;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const store = notificationPreferences(origin, "ws", "me");
  const changes = [];
  t.after(store.subscribe(() => changes.push(store.getSnapshot().pauseUntil)));
  store.update({ pauseUntil: now + 1000 });
  t.mock.timers.tick(999);
  assert.deepEqual(changes, [now + 1000]);
  t.mock.timers.tick(1);
  assert.deepEqual(changes, [now + 1000, 0]);
  assert.equal(JSON.parse(localStorage.getItem(key)).pauseUntil, 0);
  store.update({ pauseUntil: now + 3600_000 });
  t.mock.timers.setTime(now + 7200_000);
  window.dispatchEvent(new Event("pageshow"));
  assert.equal(store.getSnapshot().pauseUntil, 0);
  store.update({ pauseUntil: now + 8_000_000 });
  store.update({ pauseUntil: 0 });
  assert.equal(JSON.parse(localStorage.getItem(key)).pauseUntil, 0);
});

function notice(id, type = "mention") {
  const createdAt = new Date().toISOString();
  return {
    id,
    type,
    createdAt,
    read: false,
    event: null,
    issue: null,
    pull: null,
    location: "#secret",
    channelType: "workspace",
    actorId: "actor",
    actor: { id: "actor", name: "Alice", avatar: null, agent: null },
    excerpt: "Classified excerpt",
    detail: "Private detail",
    thread: {
      id: "post",
      rootId: "post",
      channelId: "room",
      parentThreadId: null,
      body: "Sensitive body",
      authorId: "actor",
      authorAgent: null,
      isFollowing: false,
      savedState: null,
      agentPostKind: null,
      type: "thread",
      isPrivate: false,
      sendToChannel: true,
      createdAt,
      publishedAt: createdAt,
      editedAt: null,
      deletedAt: null,
      source: null,
      shared: false,
      sourceDeleted: false,
      replyCount: 0,
      shareCount: 0,
      reactions: [],
    },
  };
}

async function delivery(
  t,
  { mac = false, permission = "granted", stored } = {},
) {
  localStorage.clear();
  if (stored) localStorage.setItem(key, JSON.stringify(stored));
  window.workSystemWorkspaces = { origin };
  const banners = [],
    badges = [],
    opened = [],
    calls = [],
    notes = [];
  const control = { level: "mentions", setting: "all", dock: 7 };
  let onClick;
  window.workSystemNotifications = mac
    ? {
        async start() {
          return permission;
        },
        async stop() {},
        async remove() {},
        async badge(count) {
          badges.push(count);
        },
        async deliver(banner) {
          banners.push(banner);
        },
        onActivate(fn) {
          onClick = fn;
          return () => {
            onClick = undefined;
          };
        },
      }
    : undefined;
  globalThis.Notification = class {
    static permission = permission;
    get silent() {
      return this.options.silent;
    }
    constructor(title, options) {
      this.title = title;
      this.options = options;
      banners.push(this);
    }
    close() {
      this.closed = true;
    }
  };
  window.focus = () => {};
  document.hasFocus = () => !!control.focused;
  const open = (event) => opened.push(event.detail);
  window.addEventListener("work-system:open-notification", open);
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const name = path.split("/").at(-1);
    calls.push(name);
    switch (name) {
      case "unread.getSummary":
        return Response.json({
          channels: [],
          unreadThreadIds: [],
          unreadChannelIds: [],
          notifications: notes.length,
          home: 0,
          dm: 0,
          threads: 0,
          dock: control.dock,
        });
      case "notification.list":
        await control.list;
        return Response.json(notes);
      case "notification.get":
        return Response.json(
          notes.find((note) => note.id === JSON.parse(init.body).id),
        );
      case "member.get":
        return Response.json({
          id: "actor",
          email: "alice@example.org",
          name: "Alice",
          role: "member",
          active: true,
        });
      case "preference.getConversation":
        return Response.json({ sendKey: "enter", banner: control.setting });
      case "channel.get":
        await control.channel;
        return Response.json({
          id: "room",
          name: "secret",
          type: "workspace",
          notificationLevel: control.level,
          description: "",
          memberCount: 2,
          participants: [],
          unreadNotifications: 1,
          canPost: true,
          unreadCount: 1,
          projectId: null,
          folderPath: "",
          isDefault: false,
          joined: true,
          archived: false,
          unread: true,
          lastReadAt: null,
          creatorId: "actor",
          createdAt: "2026-01-01T00:00:00Z",
        });
      default:
        throw Error(name);
    }
  });
  let settings, summary;
  const layout = fresh({ kind: "channel", id: "room" });
  const errors = [];
  function Hooks({ account }) {
    settings = useNotificationPreferences(account);
    summary = useNotificationDelivery(account, layout, (error) =>
      errors.push(error),
    );
    return null;
  }
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  const root = createRoot(document.querySelector("main"));
  function render(account = session) {
    flushSync(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(Hooks, { account }),
        ),
      ),
    );
  }
  t.after(() => {
    root.unmount();
    client.clear();
    window.removeEventListener("work-system:open-notification", open);
    assert.deepEqual(errors, []);
  });
  render();
  await settle();
  assert.ok(calls.includes("unread.getSummary"));
  if (mac || permission === "granted")
    assert.ok(calls.includes("notification.list"));
  return {
    control,
    badges,
    banners,
    calls,
    opened,
    render,
    get preferences() {
      return settings.preferences;
    },
    get summary() {
      return summary;
    },
    update(patch) {
      let ok;
      flushSync(() => {
        ok = settings.update(patch);
      });
      return ok;
    },
    async send(id, type = "mention", at = new Date()) {
      notes.push({ ...notice(id, type), createdAt: at.toISOString() });
      window.dispatchEvent(
        new CustomEvent(noticeRefresh, { detail: "notification.created" }),
      );
      await settle();
    },
    async click(id) {
      await onClick(id);
    },
  };
}

test("Mac redacts before the legacy bridge and activation fetches only by ID", async (t) => {
  const h = await delivery(t, { mac: true, stored: { previews: false } });
  await h.send("hidden");
  assert.equal(h.calls.includes("member.get"), false);
  assert.deepEqual(h.banners[0], {
    id: "hidden",
    kind: "mention",
    enabled: true,
    visible: false,
    muted: false,
    direct: true,
    actorName: "Work System",
    location: "",
    sentence: "You have a new notification.",
    plainText: null,
    sound: false,
    previews: false,
  });
  await h.click("hidden");
  assert.deepEqual(h.opened, [
    {
      workspaceId: "ws",
      memberId: "me",
      notificationId: "hidden",
      type: "mention",
      threadId: "post",
      parentThreadId: null,
    },
  ]);
  assert.equal(h.update({ previews: true, sound: true }), true);
  await h.send("plain");
  assert.equal(h.banners.at(-1).actorName, "Alice");
  assert.equal(h.banners.at(-1).sound, true);
  let release;
  h.control.channel = new Promise((done) => {
    release = done;
  });
  await h.send("delayed", "issue_assigned");
  assert.equal(h.update({ previews: false }), true);
  release();
  await settle();
  assert.equal(h.banners.at(-1).id, "delayed");
  assert.doesNotMatch(
    JSON.stringify(h.banners.at(-1)),
    /Alice|secret|Classified|Private|Sensitive|assigned you/,
  );
});

test("Dock changes immediately without mutating unread data or restarting delivery", async (t) => {
  const h = await delivery(t, { mac: true, stored: { dockBadge: false } });
  assert.deepEqual([...new Set(h.badges)], [0]);
  const before = h.calls.length;
  assert.equal(h.update({ dockBadge: true }), true);
  assert.equal(h.badges.at(-1), 7);
  assert.equal(h.update({ dockBadge: false }), true);
  assert.equal(h.badges.at(-1), 0);
  assert.equal(h.calls.length, before);
  h.control.dock = 13;
  await h.send("one");
  assert.equal(h.badges.at(-1), 0);
  localStorage.setItem(
    key,
    JSON.stringify({ dockBadge: true, previews: false }),
  );
  flushSync(() =>
    window.dispatchEvent(new window.StorageEvent("storage", { key })),
  );
  assert.equal(h.badges.at(-1), 13);
  assert.equal(h.preferences.previews, false);
  assert.equal(h.summary.dock, 13);
  assert.equal(h.summary.notifications, 1);
  h.render({ workspace: { id: "ws" }, member: { id: "second" } });
  assert.equal(h.preferences.previews, true);
  h.render();
  assert.equal(h.preferences.previews, false);
  await settle();
});

test("browser keeps the OS default, respects silent support and opens a protected banner", async (t) => {
  const h = await delivery(t);
  await h.send("normal");
  assert.deepEqual(h.banners[0].options, {
    tag: "ws/me/normal",
    body: "Classified excerpt",
  });
  assert.equal(h.banners[0].title, "Alice in #secret");
  assert.equal(h.update({ previews: false }), true);
  await h.send("default-sound");
  assert.deepEqual(h.banners.at(-1).options, {
    tag: "default-sound",
    body: "You have a new notification.",
  });
  assert.equal(h.update({ sound: false }), true);
  await h.send("private", "issue_assigned");
  const protectedNote = h.banners.at(-1);
  assert.equal(protectedNote.title, "Work System");
  assert.deepEqual(protectedNote.options, {
    tag: "private",
    body: "You have a new notification.",
    silent: true,
  });
  protectedNote.onclick();
  assert.equal(protectedNote.closed, true);
  assert.deepEqual(h.opened[0], {
    workspaceId: "ws",
    memberId: "me",
    notificationId: "private",
    type: "issue_assigned",
    threadId: "post",
    parentThreadId: null,
  });
  assert.doesNotMatch(
    JSON.stringify(h.opened),
    /Alice|secret|Private|Sensitive|Classified/,
  );
  h.update({ sound: true });
  await h.send("audible");
  assert.equal(h.banners.at(-1).options.silent, false);
  Reflect.deleteProperty(Notification.prototype, "silent");
  await h.send("unsupported");
  assert.equal("silent" in h.banners.at(-1).options, false);
});

test("a blocked browser never requests permission or blocks local settings and unread updates", async (t) => {
  const h = await delivery(t, { permission: "denied" });
  assert.equal(h.update({ previews: false }), true);
  assert.equal(h.preferences.previews, false);
  await h.send("denied");
  globalThis.Notification = undefined;
  await h.send("unavailable");
  assert.equal(h.calls.includes("notification.list"), false);
  assert.equal(h.banners.length, 0);
  assert.equal(
    h.calls.filter((call) => call === "unread.getSummary").length,
    3,
  );
});

test("granting browser permission sets the unread baseline before the first new banner", async (t) => {
  const status = new window.EventTarget();
  Object.defineProperty(window.navigator, "permissions", {
    configurable: true,
    value: { query: async () => status },
  });
  t.after(() => Reflect.deleteProperty(window.navigator, "permissions"));
  const h = await delivery(t, { permission: "default" });
  await h.send("blocked");
  Notification.permission = "granted";
  status.dispatchEvent(new Event("change"));
  await settle();
  await h.send("allowed");
  Notification.permission = "denied";
  window.dispatchEvent(new Event("focus"));
  await h.send("blocked-again");
  Notification.permission = "granted";
  window.dispatchEvent(new Event("focus"));
  await settle();
  await h.send("allowed-again");
  assert.deepEqual(
    h.banners.map((banner) => banner.options.tag),
    ["ws/me/allowed", "ws/me/allowed-again"],
  );
});

test("an inaccessible Notification API leaves device preferences and unread updates usable", async (t) => {
  const h = await delivery(t, { permission: "denied" });
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "Notification",
  );
  Object.defineProperty(globalThis, "Notification", {
    configurable: true,
    get() {
      throw new DOMException("Denied", "SecurityError");
    },
  });
  t.after(() => Object.defineProperty(globalThis, "Notification", descriptor));
  assert.equal(h.update({ previews: false }), true);
  assert.equal(h.preferences.previews, false);
  await h.send("blocked");
  assert.equal(h.calls.includes("notification.list"), false);
  assert.equal(h.banners.length, 0);
  assert.equal(
    h.calls.filter((name) => name === "unread.getSummary").length,
    2,
  );
});

test("paused notices never replay, including priority notices and changes during a channel read", async (t) => {
  const h = await delivery(t, { mac: true });
  h.update({ pauseUntil: Date.now() + 1_800_000 });
  await h.send("paused");
  assert.equal(h.calls.includes("channel.get"), false);
  assert.equal(h.badges.at(-1), 7);
  h.update({ pauseUntil: 0 });
  await h.send("resumed");
  let release;
  h.control.channel = new Promise((done) => {
    release = done;
  });
  await h.send("slow");
  h.update({ pauseUntil: Date.now() + 3_600_000 });
  release();
  await settle();
  h.update({ pauseUntil: 0 });
  await h.send("next");
  assert.deepEqual(
    h.banners.map((note) => note.id),
    ["resumed", "next"],
  );
});

test("device overrides retain priority, muted exceptions, quiet types and visible-frame suppression", async (t) => {
  const h = await delivery(t, { mac: true });
  h.update({ sound: true, previews: false });
  h.control.setting = "mentions_replies_dms";
  await h.send("low", "channel_thread");
  h.control.level = "muted";
  await h.send("muted", "reply");
  await h.send("priority");
  await h.send("agent", "agent_run");
  h.control.focused = true;
  await h.send("visible");
  h.control.focused = false;
  h.control.level = "all";
  h.control.setting = "all";
  await h.send("reaction", "reaction");
  await h.send("share", "share");
  h.control.setting = "off";
  await h.send("off");
  assert.deepEqual(
    h.banners.map((note) => note.id),
    ["priority", "agent"],
  );
});

test("a late list and delayed notices from quiet hours cannot replay after resume", async (t) => {
  const h = await delivery(t);
  let release;
  h.control.list = new Promise((done) => {
    release = done;
  });
  h.update({ pauseUntil: Date.now() + 1_800_000 });
  await h.send("paused");
  h.update({ pauseUntil: 0 });
  release();
  await settle();
  assert.equal(h.banners.length, 0);
  const now = new Date();
  const start = new Date(now);
  start.setHours((now.getHours() + 3) % 24, 0, 0, 0);
  const hour = String(start.getHours()).padStart(2, "0");
  h.update({
    quietHours: true,
    quietStart: `${hour}:00`,
    quietEnd: `${hour}:30`,
  });
  await h.send("quiet", "mention", start);
  await h.send("fresh");
  assert.deepEqual(
    h.banners.map((banner) => banner.options.tag),
    ["ws/me/fresh"],
  );
});

test("a pending paused list cannot swallow the first notification after resume", async (t) => {
  const h = await delivery(t);
  let release;
  h.control.list = new Promise((done) => {
    release = done;
  });
  h.update({ pauseUntil: Date.now() + 1_800_000 });
  await h.send("paused", "mention", new Date(Date.now() - 1000));
  h.update({ pauseUntil: 0 });
  await h.send("resumed");
  release();
  await settle();
  assert.deepEqual(
    h.banners.map((banner) => banner.options.tag),
    ["ws/me/resumed"],
  );
});
