import assert from "node:assert/strict";
import test from "node:test";
import {
  activeTab,
  focus,
  fresh,
  navigate,
  newTab,
  toggleFloat,
} from "../src/layout.ts";
import {
  appUnread,
  registrationsInOrder,
  snapshotRegistrations,
  summaryKey,
  unreadFrames,
} from "../src/unread.ts";

const summary = {
  home: 0,
  dm: 0,
  threads: 1,
  notifications: 2,
  dock: 0,
  channels: [],
  unreadChannelIds: ["general"],
  unreadThreadIds: ["a", "b", "c"],
};
test("only hidden channel and thread frames show marks, including individual split panes", () => {
  const s = fresh({ kind: "channel", id: "general" }),
    left = s.focus;
  navigate(s, left, { kind: "thread", id: "a" }, { target: "split" });
  const right = s.focus;
  navigate(s, right, { kind: "thread", id: "b" }, { target: "floating" });
  const floating = s.focus;
  navigate(s, floating, { kind: "thread", id: "c" }, { target: "drawer" });
  assert.deepEqual([...unreadFrames(s, summary)], []);
  toggleFloat(s, floating);
  newTab(s);
  const blank = activeTab(s).selected;
  assert.deepEqual(unreadFrames(s, summary), new Set([left, right, floating]));
  assert.equal(unreadFrames(s, summary).has(blank), false);
  focus(s, right);
  assert.deepEqual(unreadFrames(s, summary), new Set([floating]));
});
test("home dot excludes DM-only unread and zero notifications does not imply a badge", () => {
  const rooms = [
    { id: "general", type: "workspace", joined: true },
    { id: "dm", type: "dm", joined: true },
  ];
  assert.deepEqual(appUnread(summary, rooms), {
    home: { count: 0, unread: true },
    dm: { count: 0 },
  });
  assert.equal(
    appUnread({ ...summary, unreadChannelIds: ["dm"] }, rooms).home.unread,
    false,
  );
  assert.equal(appUnread({ ...summary, home: 3, dm: 2 }, rooms).dm.count, 2);
});
test("registration snapshots and unread cache keys are isolated by origin, workspace and member", () => {
  const a = { origin: "https://a.example", workspaceId: "w", memberId: "one" },
    b = { ...a, memberId: "two" },
    c = { ...a, origin: "https://b.example" };
  const event = {
    active: a,
    registrations: [
      { ...a, notifications: 9 },
      { ...b, notifications: 0 },
      { ...c, notifications: 2 },
    ],
  };
  assert.deepEqual(snapshotRegistrations(event, a), event.registrations);
  assert.equal(snapshotRegistrations(event, b), undefined);
  // 02 S-81: the current registration keeps its stored place for ⌃⇧1~⌃⇧9.
  const current = { ...b, notifications: 5 };
  assert.deepEqual(registrationsInOrder(current, event.registrations), [
    event.registrations[0],
    current,
    event.registrations[2],
  ]);
  // A newly signed-in account can precede its first native snapshot.
  assert.deepEqual(registrationsInOrder(current, [event.registrations[0]]), [
    event.registrations[0],
    current,
  ]);
  assert.notDeepEqual(
    summaryKey(a.origin, "w", "one"),
    summaryKey(b.origin, "w", "two"),
  );
  assert.notDeepEqual(
    summaryKey(a.origin, "w", "one"),
    summaryKey(c.origin, "w", "one"),
  );
  assert.notDeepEqual(
    summaryKey(a.origin, "w", "one"),
    summaryKey(a.origin, "other", "one"),
  );
});

test("the first menu render accepts only the current desktop registration and preserves shortcut order", async (t) => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { useRegistrations } = await import("../src/registered-workspaces.ts");
  const previous = globalThis.window;
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const active = {
    origin: "https://one.example",
    workspaceId: "w",
    memberId: "m",
  };
  const rows = [
    {
      ...active,
      origin: "https://two.example",
      workspaceName: "Other",
      notifications: 0,
    },
    { ...active, memberId: "signed-out", signedIn: false, notifications: 0 },
    { ...active, notifications: 0 },
  ];
  const bridge = {
    origin: active.origin,
    initialRegistrations: () => ({ active, registrations: rows }),
  };
  globalThis.window = { workSystemWorkspaces: bridge };
  function Menu({ workspaceId, memberId }) {
    const known = useRegistrations({
      workspace: { id: workspaceId },
      member: { id: memberId },
    });
    return registrationsInOrder(
      {
        origin: bridge.origin,
        workspaceId,
        memberId,
        workspaceName: "Current",
        notifications: 0,
      },
      known,
    )
      .filter((row) => row.signedIn !== false)
      .map((row) => row.workspaceName)
      .join(",");
  }
  const show = (overrides = {}) =>
    renderToStaticMarkup(createElement(Menu, { ...active, ...overrides }));
  assert.equal(show(), "Other,Current");
  assert.equal(show({ memberId: "else" }), "Current");
  assert.equal(show({ workspaceId: "different" }), "Current");
  bridge.origin = "https://different.example";
  assert.equal(show(), "Current");
});
