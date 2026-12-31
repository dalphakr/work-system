import assert from "node:assert/strict";
import test from "node:test";
import { produce } from "immer";
import {
  beginHistoryCheck,
  finishHistoryCheck,
  historyTargets,
} from "../src/history-access.ts";
import {
  activeTab,
  close,
  current,
  expand,
  focus,
  frameVisitMark,
  fresh,
  jump,
  lastOpenedFloating,
  mainFrameAt,
  markEntryVisit,
  moveToFloat,
  moveToList,
  moveToNewTab,
  navigate,
  openSidebar,
  oppositeSplitLocation,
  otherFloatingFrames,
  paneRatio,
  pinPreview,
  placeFrame,
  placeInDrawer,
  placeInFloatingList,
  reopen,
  resizePanes,
  restore,
  selectApp,
  serialize,
  showNotifications,
  toggleFloat,
} from "../src/layout.ts";

const channel = { kind: "channel", id: "general" };
const thread = (id) => ({ kind: "thread", id });

test("A recording opens for reading in its own channel without changing other navigation", (t) => {
  const recording = {
    ...thread("meeting"),
    transcriptionChannelId: channel.id,
  };
  const oldWindow = globalThis.window;
  t.after(() => {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });
  globalThis.window = { innerWidth: 1180 };
  const defaults = { element: "thread" };
  const tablet = fresh(channel);
  const source = tablet.focus;
  navigate(tablet, source, recording, defaults);
  assert.equal(tablet.tabs.length, 2);
  assert.deepEqual(activeTab(tablet).panes, [tablet.focus]);
  assert.equal(current(tablet.frames[tablet.focus]).id, recording.id);
  assert.equal(current(tablet.frames[source]).id, channel.id);
  assert.equal(tablet.collapsed, false);
  for (const [location, options, preferences] of [
    [thread("ordinary"), defaults, {}],
    [{ ...recording, transcriptionChannelId: "elsewhere" }, defaults, {}],
    [recording, defaults, { "main.thread": "split" }],
    [recording, { ...defaults, target: "split" }, {}],
  ]) {
    const state = fresh(channel);
    navigate(state, state.focus, location, options, preferences);
    assert.equal(activeTab(state).panes.length, 2);
    assert.equal(paneRatio(state), 0.5);
  }
  const drawer = fresh(channel);
  const owner = drawer.focus;
  navigate(drawer, owner, recording, defaults, { "main.thread": "drawer" });
  assert.equal(drawer.drawers[owner], drawer.focus);

  window.innerWidth = 1280;
  const desktop = fresh(channel);
  const left = desktop.focus;
  navigate(desktop, left, recording, defaults);
  const right = desktop.focus;
  assert.deepEqual(activeTab(desktop).panes, [left, right]);
  assert.equal(paneRatio(desktop), 4 / 9);
  assert.equal(paneRatio(restore(serialize(desktop))), 4 / 9);
  navigate(desktop, left, thread("ordinary"), defaults);
  assert.equal(paneRatio(desktop), 0.5);
  jump(desktop, right, 0);
  assert.equal(paneRatio(desktop), 4 / 9);
  resizePanes(desktop, 0.5);
  assert.equal(paneRatio(desktop), 0.5);
  resizePanes(desktop, 0.42);
  assert.equal(paneRatio(desktop), 0.42);
});

test("an explicitly closed Drawer reopens last as a main tab with both history directions", () => {
  for (const placement of ["main", "floating"]) {
    const state = fresh(channel);
    const main = state.focus;
    if (placement === "floating")
      navigate(state, main, thread("floating"), { target: "floating" });
    const owner = state.focus;
    navigate(state, main, thread("older"), { target: "background" });
    close(state, state.tabs.at(-1).selected);
    const tabCount = state.tabs.length;
    const pull = { kind: "pull-request", id: "pull" };
    navigate(state, owner, pull, { target: "drawer" });
    const drawer = state.focus;
    navigate(state, drawer, thread("review reply"), { target: "drawer" });
    navigate(state, drawer, thread("later reply"), { target: "current" });
    jump(state, drawer, 1);
    current(state.frames[drawer]).scroll = 42;

    close(state, drawer);
    assert.equal(state.focus, owner);
    assert.equal(state.drawers[owner], undefined);
    assert.equal(state.closed.length, 2);
    assert.equal(state.closed[0].id, drawer);
    assert.equal(current(state.closed[1]).id, "older");
    reopen(state);

    assert.equal(state.focus, drawer);
    assert.equal(state.tabs.length, tabCount + 1);
    assert.deepEqual(state.tabs.at(-1).panes, [drawer]);
    assert.equal(current(state.frames[drawer]).scroll, 42);
    jump(state, drawer, 0);
    assert.equal(current(state.frames[drawer]).id, "pull");
    jump(state, drawer, 2);
    assert.equal(current(state.frames[drawer]).id, "later reply");
  }
});

test("automatic Drawer dismissal leaves reopen history alone, with a ten-frame limit", () => {
  const state = fresh(channel);
  const owner = state.focus;
  for (let i = 0; i < 11; i++) {
    navigate(state, owner, thread(`drawer ${i}`), { target: "drawer" });
    close(state, state.focus);
  }
  navigate(state, owner, thread("replaced"), { target: "drawer" });
  navigate(state, owner, thread("automatically dismissed"), {
    target: "drawer",
  });
  close(state, state.focus, false);
  navigate(state, owner, thread("owner is closing"), { target: "drawer" });
  close(state, owner);
  assert.equal(state.closed.length, 10);
  assert.deepEqual(
    state.closed.map((frame) => current(frame).id),
    ["general", ...Array.from({ length: 9 }, (_, i) => `drawer ${10 - i}`)],
  );
});

test("a closed Drawer remains subject to the same history permission check", () => {
  const state = fresh(channel);
  navigate(
    state,
    state.focus,
    { kind: "pull-request", id: "private" },
    { target: "drawer" },
  );
  const drawer = state.focus;
  current(state.frames[drawer]).title = "Private PR title";
  close(state, drawer);
  const restored = restore(serialize(state));
  const targets = historyTargets(restored);
  finishHistoryCheck(
    restored,
    restored.historyAccess.epoch,
    targets,
    targets.map(({ id }) => id !== "private"),
  );
  reopen(restored);
  assert.equal(restored.focus, drawer);
  assert.equal(current(restored.frames[drawer]).title, undefined);
  assert.equal(
    restored.historyAccess.locations[
      JSON.stringify(["pull-request", "private", null])
    ],
    "denied",
  );
});
test("browse and creation dialogs leave the source tab and its history intact", () => {
  const state = fresh(channel);
  const before = serialize(state);
  for (const mode of ["preview", "current_tab", "tab_per_item"]) {
    openSidebar(state, { kind: "projects" }, false, mode);
    navigate(
      state,
      state.focus,
      { kind: "project-create" },
      { target: "split" },
    );
    assert.deepEqual(
      state.screenDialogs.map((item) => item.location.kind),
      ["projects", "project-create"],
    );
    state.screenDialogs.pop();
    state.screenDialogs.pop();
    assert.equal(serialize(state), before);
  }
  const direct = restore(null, { kind: "channels" });
  assert.equal(current(direct.frames[direct.focus]).kind, "new-tab");
  assert.equal(direct.screenDialogs[0].location.kind, "channels");
  assert.equal(restore(serialize(direct)).screenDialogs, undefined);
});
test("restoring older layouts removes dialog-only tabs and dialog history", () => {
  const state = fresh(channel);
  openSidebar(state, thread("one"), false, "tab_per_item");
  const legacy = state.frames[state.focus];
  legacy.entries[0].kind = "projects";
  state.closed.push(structuredClone(legacy));
  state.visits.push({
    frame: legacy.id,
    location: { kind: "channels" },
    time: 1,
  });
  const restored = restore(JSON.stringify(state));
  assert.equal(restored.tabs.length, 1);
  assert.equal(current(restored.frames[restored.focus]).kind, "channel");
  assert.equal(restored.closed.length, 0);
  assert.ok(restored.visits.every((v) => v.location.kind !== "channels"));
});
test("a sidebar or history open focuses an existing split pane and split histories branch independently", () => {
  let state = fresh();
  const left = state.focus;
  state = produce(state, (s) => openSidebar(s, channel));
  state = produce(state, (s) =>
    navigate(s, left, thread("a"), { element: "thread" }),
  );
  const right = state.focus;
  state = produce(state, (s) =>
    navigate(s, right, thread("b"), { element: "thread" }),
  );
  state = produce(state, (s) => jump(s, right, 0));
  state = produce(state, (s) =>
    navigate(s, right, thread("c"), { element: "thread" }),
  );
  assert.deepEqual(
    state.frames[right].entries.map((l) => l.id),
    ["a", "c"],
  );
  assert.equal(current(state.frames[left]).id, "general");
  state = produce(state, (s) => openSidebar(s, channel, false, "tab_per_item"));
  assert.equal(state.focus, left);
  assert.equal(state.tabs.length, 1);
  assert.deepEqual(state.tabs[0].panes, [left, right]);
});
test("promoting a drawer retains history after the current entry of the right pane", () => {
  const s = fresh(channel);
  const left = s.focus;
  navigate(s, left, thread("old"), { target: "split" });
  const right = s.focus;
  navigate(s, left, thread("a"), { target: "drawer" });
  const drawer = s.focus;
  navigate(s, drawer, thread("b"), { target: "current" });
  expand(s, drawer);
  assert.equal(s.focus, right);
  assert.deepEqual(
    s.frames[right].entries.map((l) => l.id),
    ["old", "a", "b"],
  );
  assert.equal(s.frames[drawer], undefined);
});
test("floating dialogs survive main-tab changes and discard their transient drawers", () => {
  const s = fresh(channel);
  const main = s.focus;
  navigate(s, main, thread("a"), { target: "floating" });
  const floating = s.focus;
  openSidebar(s, thread("b"));
  assert.equal(s.dialog, floating);
  navigate(s, floating, thread("c"), { target: "drawer" });
  const drawer = s.focus;
  const restored = restore(serialize(s));
  assert.equal(restored.focus, floating);
  assert.equal(restored.frames[drawer], undefined);
  toggleFloat(s, floating);
  assert.equal(s.dialog, null);
  assert.equal(s.frames[drawer], undefined);
  toggleFloat(s, floating);
  assert.equal(s.focus, floating);
});
test("⌘J reopens the floating tab opened last, not the list's last tab (S-81)", () => {
  const s = fresh(channel);
  const main = s.focus;
  navigate(s, main, thread("a"), { target: "floating" });
  const first = s.focus;
  navigate(s, main, thread("b"), { target: "floating" });
  const second = s.focus;
  toggleFloat(s, first);
  assert.equal(lastOpenedFloating(s), first);
  toggleFloat(s, first);
  assert.equal(s.dialog, null);
  assert.equal(lastOpenedFloating(s), first);
  const restored = restore(serialize(s));
  assert.equal(lastOpenedFloating(restored), first);
  close(s, first);
  assert.equal(lastOpenedFloating(s), second);
});
test("a move that also focuses another frame records one visit (S-20)", () => {
  const s = fresh(channel);
  const left = s.focus;
  navigate(s, left, thread("a"), { target: "split" });
  const right = s.focus;
  focus(s, left);
  // The left frame opens a thread in the right frame.
  let before = s.visits.length;
  navigate(s, left, thread("b"), { target: "split" });
  assert.equal(s.focus, right);
  assert.equal(s.visits.length, before + 1);
  // Back in the right frame from its menu while the left frame has focus.
  focus(s, left);
  before = s.visits.length;
  jump(s, right, 0);
  assert.equal(s.focus, right);
  assert.equal(s.visits.length, before + 1);
  assert.equal(s.visits[0].location.id, "a");
});
test("moving a frame preserves its history and closing the last main frame leaves a new tab", () => {
  const s = fresh(channel);
  const main = s.focus;
  navigate(s, main, thread("a"), { target: "current" });
  moveToFloat(s, main);
  assert.equal(activeTab(s).panes.length, 1);
  assert.equal(current(s.frames[activeTab(s).selected]).kind, "new-tab");
  placeFrame(s, main, 1);
  assert.equal(activeTab(s).panes[1], main);
  assert.equal(s.frames[main].entries.length, 2);
  close(s, main);
  close(s, activeTab(s).selected);
  assert.equal(s.tabs.length, 1);
  assert.equal(current(s.frames[s.focus]).kind, "new-tab");
});
test("restored and shared locations use the registered account's own tabs", () => {
  const s = fresh(channel);
  openSidebar(s, thread("a"), false, "tab_per_item");
  const a = s.focus;
  openSidebar(s, thread("b"), false, "tab_per_item");
  focus(s, a);
  const restored = restore(serialize(s), thread("b"));
  assert.equal(restored.tabs.length, 3);
  assert.equal(current(restored.frames[restored.focus]).id, "b");
  assert.equal(restore("invalid json", channel).tabs.length, 1);
});

test("a floating tab opens buttons, links and files in a new main tab and keeps its Dialog open (S-61)", () => {
  for (const element of ["button", "link", "file"]) {
    const s = fresh(channel);
    navigate(s, s.focus, thread("a"), { target: "floating" });
    const floating = s.focus;
    const tabs = s.tabs.length;
    navigate(s, floating, thread(element), { element });
    assert.equal(s.tabs.length, tabs + 1, element);
    assert.equal(current(s.frames[s.focus]).id, element);
    assert.equal(activeTab(s).panes.length, 1);
    assert.equal(s.dialog, floating);
  }
  const s = fresh(channel);
  navigate(s, s.focus, thread("a"), { target: "floating" });
  const floating = s.focus;
  navigate(
    s,
    floating,
    thread("b"),
    { element: "link" },
    {
      "floating.link": "split",
    },
  );
  assert.equal(activeTab(s).panes.length, 2);
  assert.equal(current(s.frames[activeTab(s).panes[1]]).id, "b");
});

test("a floating thread row opens in the same frame unless the account chose split", () => {
  const s = fresh(channel);
  const main = s.focus;
  navigate(s, main, thread("parent"), { target: "floating" });
  const floating = s.focus;
  navigate(s, floating, thread("c"), { element: "thread" });
  assert.equal(s.focus, floating);
  assert.equal(s.dialog, floating);
  assert.deepEqual(
    s.frames[floating].entries.map((entry) => entry.id),
    ["parent", "c"],
  );
  assert.deepEqual(activeTab(s).panes, [main]);
  assert.equal(s.tabs.length, 1);

  navigate(
    s,
    floating,
    thread("next"),
    { element: "thread" },
    {
      "floating.thread": "split",
    },
  );
  assert.equal(activeTab(s).panes.length, 2);
  assert.equal(current(s.frames[activeTab(s).panes[1]]).id, "next");
  assert.equal(current(s.frames[floating]).id, "c");
});

test("personal navigation preferences change click and hold without overriding explicit targets", () => {
  const s = fresh(channel);
  const main = s.focus;
  const prefs = {
    "main.thread": "floating",
    "floating.longPress": "drawer",
    "drawer.button": "none",
  };
  navigate(s, main, thread("outside"), { element: "thread" }, prefs);
  assert.equal(s.dialog, s.focus);
  const floating = s.focus;
  navigate(s, floating, channel, { gesture: "longPress" }, prefs);
  const drawer = s.focus;
  assert.equal(s.drawers[floating], drawer);
  navigate(s, drawer, thread("ignored"), { element: "button" }, prefs);
  assert.equal(current(s.frames[drawer]).kind, "channel");
  navigate(
    s,
    drawer,
    thread("explicit"),
    { element: "button", target: "current" },
    prefs,
  );
  assert.equal(current(s.frames[drawer]).id, "explicit");
});

test("the one preview is reused, survives reload, and is pinned by writing in its split or drawer", () => {
  const s = fresh();
  const left = s.focus;
  openSidebar(s, channel);
  assert.equal(s.preview, left);
  navigate(s, left, thread("a"), { element: "thread" });
  const right = s.focus;
  openSidebar(s, { kind: "members" });
  assert.equal(s.focus, left);
  assert.equal(activeTab(s).panes[1], right);
  assert.equal(restore(serialize(s)).preview, left);
  navigate(s, right, thread("b"), { target: "drawer" });
  pinPreview(s, s.focus);
  assert.equal(s.preview, null);
  openSidebar(s, { kind: "sent" });
  assert.equal(s.tabs.length, 2);
  assert.notEqual(s.preview, left);
});
test("current tab navigates in place and tab per item reuses matching frames", () => {
  for (const mode of ["current_tab", "tab_per_item", "preview"]) {
    const s = fresh();
    openSidebar(s, channel, false, mode);
    const left = s.focus;
    navigate(s, left, thread("b"), { target: "split" });
    const right = s.focus;
    openSidebar(s, thread("a"), false, mode);
    if (mode === "current_tab") assert.equal(s.focus, right);
    if (mode === "tab_per_item") assert.equal(s.tabs.length, 2);
    if (mode === "preview") assert.equal(s.focus, left);
    const before = s.focus,
      length = s.tabs.length;
    openSidebar(s, channel, true, mode);
    assert.equal(s.focus, before);
    assert.equal(s.tabs.length, length + 1);
  }
});

test("file comments expand a drawer file into the right pane before opening its own drawer", () => {
  const s = fresh(channel),
    left = s.focus;
  navigate(
    s,
    left,
    { kind: "project-files", id: "readme" },
    { target: "drawer" },
  );
  const file = s.focus;
  const comments = { kind: "fileComments", id: "file-discussion" };
  navigate(s, file, comments, { target: "drawer" });
  assert.deepEqual(activeTab(s).panes, [left, file]);
  assert.equal(s.drawers[left], undefined);
  assert.equal(s.drawers[file], s.focus);
  assert.equal(current(s.frames[s.focus]).id, "file-discussion");
});

test("PR first-line title and state icon follow their history entry across reload and tab changes", async () => {
  const { setFrameTitle } = await import("../src/layout.ts");
  const pr = { kind: "pull-request", id: "one" };
  const state = fresh(pr),
    frame = state.focus;
  setFrameTitle(state, frame, pr, "First line", "git-pull-request-draft");
  navigate(state, frame, pr, { target: "split" });
  setFrameTitle(state, state.focus, pr, "Updated first line", "git-merge");
  assert.equal(current(state.frames[frame]).tabIcon, "git-merge");
  navigate(state, frame, channel, { target: "current" });
  setFrameTitle(state, frame, pr, "Late response", "git-pull-request-closed");
  assert.equal(current(state.frames[frame]).tabIcon, undefined);
  const recovered = restore(serialize(state));
  jump(recovered, frame, 0);
  assert.equal(current(recovered.frames[frame]).kind, "channel");
  finishHistoryCheck(recovered, recovered.historyAccess.epoch, [pr], [true]);
  jump(recovered, frame, 0);
  assert.equal(current(recovered.frames[frame]).title, "Updated first line");
  assert.equal(current(recovered.frames[frame]).tabIcon, "git-merge");
});

test("channel tab labels retain project paths and DM names alongside their own icons", async () => {
  const { channelTabTitle } = await import("../src/channel-tab-title.ts");
  assert.equal(
    channelTabTitle("# general", { type: "workspace", name: "general" }),
    "general",
  );
  assert.equal(
    channelTabTitle("# #installed-fixture", {
      type: "workspace",
      name: "#installed-fixture",
    }),
    "installed-fixture",
  );
  assert.equal(
    channelTabTitle("#project | #files", { type: "project", name: "#files" }),
    "#project | files",
  );
  assert.equal(
    channelTabTitle("# Riley", { type: "dm", name: "# Riley" }),
    "# Riley",
  );
});

test("Duplicate uses the clicked frame of a background split and inserts one tab immediately to its right", async () => {
  const { duplicateFrame, otherMainFrames } = await import("../src/layout.ts");
  const s = fresh(channel);
  const first = s.focus;
  navigate(
    s,
    first,
    { kind: "file", id: "project-ref-page" },
    { target: "split" },
  );
  const right = s.focus,
    original = s.active;
  navigate(s, right, { kind: "sent" }, { target: "new-tab" });
  const next = s.focus;
  duplicateFrame(s, right);
  const copy = s.focus;
  assert.deepEqual(
    s.tabs.map((t) => t.panes),
    [[first, right], [copy], [next]],
  );
  assert.equal(s.frames[copy].entries.length, 1);
  assert.equal(current(s.frames[copy]).id, "project-ref-page");
  assert.equal(s.preview, null);
  assert.deepEqual(otherMainFrames(s, original, "right"), [copy, next]);
  assert.deepEqual(otherMainFrames(s, s.active, "others"), [
    first,
    right,
    next,
  ]);
  assert.deepEqual(otherMainFrames(s, s.tabs.at(-1).id, "right"), []);
});

test("only the readable peer in the currently visible split is exposed", () => {
  const state = fresh({ kind: "my-issues" });
  const left = state.focus;
  const issue = { kind: "issue", id: "first", title: "Private detail" };
  assert.equal(oppositeSplitLocation(state, left), undefined);
  navigate(state, left, issue, { target: "split" });
  const right = state.focus;
  focus(state, left);
  assert.deepEqual(oppositeSplitLocation(state, left), {
    kind: "issue",
    id: "first",
  });
  navigate(state, right, { ...issue, id: "next" }, { target: "current" });
  assert.deepEqual(oppositeSplitLocation(state, left), {
    kind: "issue",
    id: "next",
  });
  beginHistoryCheck(state);
  assert.equal(oppositeSplitLocation(state, left), undefined);
  const targets = historyTargets(state);
  finishHistoryCheck(
    state,
    state.historyAccess.epoch,
    targets,
    targets.map(() => false),
  );
  assert.equal(oppositeSplitLocation(state, left), undefined);
  navigate(state, left, { kind: "new-tab" }, { target: "new-tab" });
  assert.equal(oppositeSplitLocation(state, left), undefined);
  focus(state, left);
  moveToFloat(state, right);
  assert.equal(oppositeSplitLocation(state, left), undefined);
  assert.equal(oppositeSplitLocation(state, right), undefined);
});

test("reopening Issues targets only this thread frame without adding a history entry", () => {
  const place = { kind: "thread", id: "post" };
  const s = fresh(place),
    left = s.focus;
  navigate(
    s,
    left,
    { ...place, issuesRequestId: "first" },
    { target: "split" },
  );
  const right = s.focus;
  assert.equal(s.frames[right].issuesRequestId, "first");
  navigate(
    s,
    left,
    { ...place, issuesRequestId: "second" },
    { target: "split" },
  );
  assert.equal(s.frames[right].entries.length, 1);
  assert.equal(s.frames[right].issuesRequestId, "second");
  assert.equal(s.frames[left].issuesRequestId, undefined);
  assert.ok(!serialize(s).includes("issuesRequestId"));
  assert.equal(
    s.visits.some((v) => v.location.issuesRequestId),
    false,
  );
  navigate(s, right, { kind: "new-tab" }, { target: "current" });
  jump(s, right, 0);
  assert.equal(s.frames[right].issuesRequestId, undefined);
});

test("Comments promotes a project File from its Drawer and returns quotes to the expanded frame", () => {
  for (const existingSplit of [false, true]) {
    const s = fresh(channel),
      left = s.focus;
    if (existingSplit)
      navigate(s, left, thread("original"), { target: "split" });
    const right = s.focus;
    const target = {
      source: "installed",
      pluginId: "markdown",
      entrypoint: "file",
      projectId: "project",
      filePath: "handoff notes.md",
      fileSource: "remote",
    };
    const file = { kind: "plugin", id: JSON.stringify(target) };
    navigate(s, left, file, { target: "drawer" });
    const drawer = s.focus;
    const address = {
      projectId: target.projectId,
      path: target.filePath,
      pluginOrigin: {
        workspaceId: "ws",
        memberId: "member",
        frameId: drawer,
        checkout: null,
        target,
      },
    };
    navigate(
      s,
      drawer,
      { kind: "fileComments", id: JSON.stringify(address) },
      { target: "drawer" },
    );
    const expanded = existingSplit ? right : drawer;
    assert.deepEqual(activeTab(s).panes, [left, expanded]);
    assert.equal(s.tabs.length, 1);
    assert.equal(current(s.frames[expanded]).id, file.id);
    assert.deepEqual(s.drawers, { [expanded]: s.focus });
    assert.deepEqual(JSON.parse(current(s.frames[s.focus]).id), {
      ...address,
      pluginOrigin: { ...address.pluginOrigin, frameId: expanded },
    });
    if (existingSplit)
      assert.equal(s.frames[expanded].entries[0].id, "original");
  }
});
test("a plugin Preview does not open a nested comments Drawer", () => {
  const s = fresh(channel),
    left = s.focus;
  navigate(
    s,
    left,
    {
      kind: "plugin",
      id: JSON.stringify({
        entrypoint: "preview",
        projectId: "p",
        filePath: "doc.md",
      }),
    },
    { target: "drawer" },
  );
  const drawer = s.focus;
  navigate(
    s,
    drawer,
    { kind: "fileComments", id: "comments" },
    { target: "drawer" },
  );
  assert.deepEqual(activeTab(s).panes, [left]);
  assert.deepEqual(s.drawers, { [left]: drawer });
});

test("a standard project file expands for Comments only while its source is readable", () => {
  const file = {
    kind: "file",
    id: JSON.stringify({ projectId: "project", path: "handoff notes.md" }),
  };
  const comments = { kind: "fileComments", id: file.id };
  for (const access of ["checking", "denied", "readable"]) {
    const s = fresh(channel),
      left = s.focus;
    navigate(s, left, file, { target: "drawer" });
    const drawer = s.focus;
    beginHistoryCheck(s);
    if (access !== "checking")
      finishHistoryCheck(
        s,
        s.historyAccess.epoch,
        [file],
        [access === "readable"],
      );
    navigate(s, drawer, comments, { target: "drawer" });
    if (access === "readable") {
      assert.deepEqual(activeTab(s).panes, [left, drawer]);
      assert.equal(current(s.frames[s.drawers[drawer]]).id, comments.id);
    } else {
      assert.deepEqual(activeTab(s).panes, [left]);
      assert.deepEqual(s.drawers, { [left]: drawer });
    }
  }
});
test("05 NT-20: the notification list is saved per window and closes when an app is chosen", () => {
  const legacy = JSON.parse(serialize(fresh(channel)));
  delete legacy.notificationsOpen;
  assert.equal(restore(JSON.stringify(legacy)).notificationsOpen, false);
  const state = fresh(channel);
  state.collapsed = true;
  showNotifications(state);
  assert.equal(state.notificationsOpen, true);
  assert.equal(state.collapsed, false);
  assert.equal(restore(serialize(state)).notificationsOpen, true);
  selectApp(state, "dm");
  assert.equal(state.app, "dm");
  assert.equal(state.notificationsOpen, false);
});
test("02 S-97: restoring closes Notifications tabs and removes the screen from history", () => {
  const notifications = { kind: "notifications" };
  const state = fresh(channel);
  const kept = state.frames[state.focus];
  kept.entries.unshift(notifications);
  kept.index = 1;
  openSidebar(state, thread("one"), false, "tab_per_item");
  const removed = state.frames[state.focus];
  removed.entries.push(notifications);
  removed.index = 1;
  state.closed.push({
    ...structuredClone(removed),
    entries: [notifications],
    index: 0,
  });
  state.visits.push({ frame: removed.id, location: notifications, time: 1 });
  const restored = restore(JSON.stringify(state));
  assert.equal(restored.tabs.length, 1);
  const frame = restored.frames[restored.focus];
  assert.deepEqual(
    frame.entries.map((entry) => entry.kind),
    ["channel"],
  );
  assert.equal(frame.index, 0);
  assert.equal(restored.closed.length, 0);
  assert.ok(restored.visits.every((v) => v.location.kind !== "notifications"));
  const only = restore(serialize(fresh(notifications)));
  assert.equal(only.tabs.length, 1);
  assert.equal(current(only.frames[only.focus]).kind, "new-tab");
  // An old #/notifications address opens nothing, with or without a saved layout.
  const addressed = restore(serialize(fresh(channel)), notifications);
  assert.equal(addressed.tabs.length, 1);
  assert.ok(addressed.visits.every((v) => v.location.kind !== "notifications"));
  const unsaved = restore(null, notifications);
  assert.equal(current(unsaved.frames[unsaved.focus]).kind, "new-tab");
});
test("P-256: restoring drops the GitHub settings tabs and the empty Project files tab", () => {
  const projectFolder = {
    kind: "project-files",
    id: JSON.stringify({ projectId: "p1", folder: "docs" }),
  };
  for (const removed of [
    { kind: "github" },
    { kind: "github-workspace", title: "Workspace GitHub settings" },
    { kind: "project-files" },
  ]) {
    const only = restore(serialize(fresh(removed)));
    assert.equal(current(only.frames[only.focus]).kind, "new-tab");
  }
  const kept = restore(serialize(fresh(projectFolder)));
  assert.equal(current(kept.frames[kept.focus]).id, projectFolder.id);
});
test("06 DM: visit marks count only visits made in this window", () => {
  const dm = { kind: "channel", id: "dm-closed" };
  // Saving with a Drawer in focus neither marks nor records a visit.
  const saved = fresh(dm);
  const owner = saved.focus;
  navigate(saved, owner, thread("a"), { target: "drawer" });
  const raw = JSON.parse(serialize(saved));
  assert.equal(raw.visitMarks, undefined);
  assert.equal(raw.focus, owner);
  assert.equal(raw.visits.length, saved.visits.length);
  // Restoring closes a removed screen without marking a visit.
  const stale = fresh(dm);
  openSidebar(stale, { kind: "notifications" }, false, "tab_per_item");
  const staleRaw = serialize(stale);
  const restored = restore(staleRaw);
  assert.equal(restored.visitMarks, undefined);
  assert.deepEqual(
    restored.visits.map((v) => v.location.kind),
    JSON.parse(staleRaw)
      .visits.map((v) => v.location.kind)
      .filter((kind) => kind !== "notifications"),
  );
  assert.equal(frameVisitMark(restored, restored.focus), undefined);
  markEntryVisit(restored, dm);
  assert.notEqual(frameVisitMark(restored, restored.focus), undefined);
  // Choosing the focused place again, from History or in place, visits it.
  const state = fresh(dm);
  const id = state.focus;
  assert.equal(frameVisitMark(state, id), undefined);
  openSidebar(state, dm, false, "tab_per_item");
  const fromHistory = frameVisitMark(state, id);
  assert.notEqual(fromHistory, undefined);
  navigate(state, id, dm, { target: "current" });
  assert.ok(frameVisitMark(state, id) > fromHistory);
  // Focus that only passes through a frame while another frame moves, or
  // while a Drawer leaves, is no visit.
  const moving = fresh(dm);
  const dmFrame = moving.focus;
  openSidebar(moving, channel, false, "tab_per_item");
  const general = moving.focus;
  const visitCount = moving.visits.length;
  moveToFloat(moving, general);
  assert.equal(moving.focus, general);
  assert.equal(frameVisitMark(moving, dmFrame), undefined);
  assert.equal(moving.visits.length, visitCount);
  const drawers = fresh(dm);
  const drawerOwner = drawers.focus;
  navigate(drawers, drawerOwner, thread("a"), { target: "drawer" });
  navigate(drawers, drawerOwner, thread("b"), { target: "drawer" });
  assert.equal(frameVisitMark(drawers, drawerOwner), undefined);
  expand(drawers, drawers.focus);
  assert.equal(frameVisitMark(drawers, drawerOwner), undefined);
  // Closing a Drawer returns to its owner, which is a visit.
  const closing = fresh(dm);
  const closingOwner = closing.focus;
  navigate(closing, closingOwner, thread("a"), { target: "drawer" });
  close(closing, closing.focus);
  assert.equal(closing.focus, closingOwner);
  assert.notEqual(frameVisitMark(closing, closingOwner), undefined);
});

test("floating and drawer tabs move to a new main tab with history and list other floating tabs", () => {
  const s = fresh(channel);
  const firstMain = s.focus;
  openSidebar(s, thread("second"), false, "tab_per_item");
  focus(s, firstMain);
  navigate(s, firstMain, thread("f1"), { target: "floating" });
  const f1 = s.focus;
  navigate(s, f1, thread("f1-next"), { target: "current" });
  navigate(s, firstMain, thread("f2"), { target: "floating" });
  const f2 = s.focus;
  assert.deepEqual(otherFloatingFrames(s, f1), [f2]);
  assert.deepEqual(otherFloatingFrames(s, f2), [f1]);

  moveToNewTab(s, f1);
  assert.deepEqual(s.floating, [f2]);
  assert.equal(s.tabs.length, 3);
  assert.deepEqual(s.tabs[1].panes, [f1]);
  assert.equal(s.active, s.tabs[1].id);
  assert.equal(s.focus, f1);
  assert.deepEqual(
    s.frames[f1].entries.map((entry) => entry.id),
    ["f1", "f1-next"],
  );

  // Moving a Drawer tab to a new main tab places it immediately after the active tab.
  focus(s, firstMain);
  navigate(s, firstMain, thread("d1"), { target: "drawer" });
  const d1 = s.focus;
  navigate(s, d1, thread("d2"), { target: "current" });
  moveToNewTab(s, d1);
  assert.equal(s.drawers[firstMain], undefined);
  assert.equal(s.tabs.length, 4);
  assert.deepEqual(s.tabs[1].panes, [d1]);
  assert.equal(s.active, s.tabs[1].id);
  assert.equal(s.focus, d1);
  assert.deepEqual(
    s.frames[d1].entries.map((entry) => entry.id),
    ["d1", "d2"],
  );
});

test("normal opens reuse a standalone main tab and explicit placements retain their target", () => {
  const file = {
    kind: "file",
    id: JSON.stringify({
      attachmentId: "04b1579f-326b-4148-818d-ff23b267aa6d",
    }),
  };
  const s = fresh(file);
  const standalone = s.focus;
  openSidebar(s, channel, false, "tab_per_item");
  const source = s.focus;
  navigate(s, source, file, { element: "file" });
  assert.equal(s.focus, standalone);
  assert.equal(s.tabs.length, 2);
  focus(s, source);
  navigate(s, source, file, { gesture: "longPress", element: "file" });
  assert.equal(s.drawers[source], s.focus);
  assert.notEqual(s.focus, standalone);
  navigate(s, source, file, { target: "new-tab" });
  assert.equal(s.tabs.length, 3);
});

test("S-23 and S-06 focus a matching split pane while ordinary navigate only reuses standalone main tabs", () => {
  const search = { kind: "search", id: "q=venue" };
  const dm = { kind: "channel", id: "dm-peer" };
  const s = fresh(search);
  const searchPane = s.focus;
  openSidebar(s, dm, false, "tab_per_item");
  const standaloneDm = s.focus;
  focus(s, searchPane);
  navigate(s, searchPane, dm, { target: "split" });
  const splitDm = s.focus;
  assert.deepEqual(activeTab(s).panes, [searchPane, splitDm]);
  assert.equal(s.tabs.length, 2);
  focus(s, searchPane);
  // History (S-23) and sidebar preview/tab_per_item (S-06) prefer the more recently
  // focused right split pane over the older standalone tab and keep the split intact.
  openSidebar(s, dm, false, "tab_per_item");
  assert.equal(s.focus, splitDm);
  assert.equal(s.tabs.length, 2);
  assert.deepEqual(activeTab(s).panes, [searchPane, splitDm]);
  const markBefore = frameVisitMark(s, splitDm);
  openSidebar(s, dm, false, "tab_per_item");
  assert.equal(s.focus, splitDm);
  assert.ok((frameVisitMark(s, splitDm) ?? 0) > (markBefore ?? 0));
  // Sidebar preview mode also focuses a matching pinned split pane without duplicating it.
  openSidebar(s, search, false, "preview");
  assert.equal(s.focus, searchPane);
  assert.equal(s.tabs.length, 2);
  assert.deepEqual(activeTab(s).panes, [searchPane, splitDm]);
  // Current-tab mode always uses the selected main frame.
  openSidebar(s, channel, false, "tab_per_item");
  const third = s.focus;
  openSidebar(s, search, false, "current_tab");
  assert.equal(s.focus, third);
  assert.equal(current(s.frames[third]).kind, "search");
  openSidebar(s, dm, false, "current_tab");
  assert.equal(s.focus, third);
  assert.equal(current(s.frames[third]).id, dm.id);
  assert.equal(current(s.frames[standaloneDm]).id, dm.id);
  // Ordinary navigate does not hijack a split pane in another tab (#1706).
  const onlyInSplit = {
    kind: "file",
    id: JSON.stringify({
      attachmentId: "14b1579f-326b-4148-818d-ff23b267aa6d",
    }),
  };
  const n = fresh(channel);
  const left = n.focus;
  navigate(n, left, onlyInSplit, { target: "split" });
  const rightFile = n.focus;
  assert.equal(mainFrameAt(n, onlyInSplit), rightFile);
  assert.equal(mainFrameAt(n, onlyInSplit, true), undefined);
  openSidebar(n, { kind: "channel", id: "random" }, false, "tab_per_item");
  const otherTab = n.focus;
  navigate(n, otherTab, onlyInSplit, { element: "file" });
  assert.notEqual(n.focus, rightFile);
  assert.equal(activeTab(n).panes[0], otherTab);
  assert.equal(activeTab(n).panes.length, 2);
  assert.deepEqual(n.tabs[0].panes, [left, rightFile]);
});

test("dropping a frame on the drawer edge keeps the displaced drawer and the frame histories", () => {
  const s = fresh(channel);
  const owner = s.focus;
  navigate(s, owner, thread("prior"), { target: "drawer" });
  const prior = s.focus;
  navigate(s, prior, thread("draft"), { target: "current" });
  const entries = structuredClone(s.frames[prior].entries);
  navigate(s, owner, thread("floating"), { target: "floating" });
  const floating = s.focus;
  placeInDrawer(s, floating, owner);
  assert.equal(s.drawers[owner], floating);
  assert.equal(s.focus, floating);
  assert.deepEqual(s.tabs[1].panes, [prior]);
  assert.deepEqual(s.frames[prior].entries, entries);
  placeInFloatingList(s, floating);
  assert.equal(s.dialog, floating);
  assert.equal(s.drawers[owner], undefined);
  assert.deepEqual(s.floating, [floating]);
});
test("a frame header dropped on its own tab list never leaves an extra blank tab", () => {
  const s = fresh(channel);
  moveToList(s, { id: s.focus, tab: false });
  assert.equal(s.tabs.length, 1);
  assert.deepEqual(s.tabs[0].panes, [s.focus]);
  placeInDrawer(s, s.focus, s.focus);
  const parent = activeTab(s).selected;
  assert.equal(current(s.frames[parent]).kind, "new-tab");
  assert.equal(s.drawers[parent], s.focus);
  assert.equal(current(s.frames[s.focus]).id, channel.id);
});

test("an ordinary attachment link without a page reuses the scrolled file and preserves its current page", () => {
  const base = {
    attachmentId: "ec71b447-ff4b-4baa-ae94-d1014b3f5967",
    fileViewer: "builtin",
  };
  const file = (page) => ({
    kind: "file",
    id: JSON.stringify({ ...base, page }),
  });
  const s = fresh(file(3));
  const pdf = s.focus;
  openSidebar(s, channel, false, "tab_per_item");
  navigate(s, s.focus, file(undefined), { element: "file" });
  assert.equal(s.focus, pdf);
  assert.equal(current(s.frames[pdf]).id, file(3).id);
  openSidebar(s, file(2));
  assert.equal(s.focus, pdf);
  assert.equal(current(s.frames[pdf]).id, file(2).id);
});

test("layout serialization preserves scrollSlot and accepts legacy entries without it", () => {
  const s = fresh(channel);
  const entry = s.frames[s.focus].entries[0];
  entry.scroll = -1156;
  entry.scrollPath = [0, 0, 0, 0];
  entry.scrollSlot = "thread-list";
  const roundtripped = restore(serialize(s));
  const restoredEntry = roundtripped.frames[s.focus].entries[0];
  assert.equal(restoredEntry.scroll, -1156);
  assert.deepEqual(restoredEntry.scrollPath, [0, 0, 0, 0]);
  assert.equal(restoredEntry.scrollSlot, "thread-list");

  const legacy = JSON.parse(serialize(s));
  delete legacy.frames[s.focus].entries[0].scrollSlot;
  const restoredLegacy = restore(JSON.stringify(legacy));
  assert.equal(restoredLegacy.frames[s.focus].entries[0].scroll, -1156);
  assert.equal(restoredLegacy.frames[s.focus].entries[0].scrollSlot, undefined);
});

test("posted attachments use the existing right pane and leave ordinary file placement available", () => {
  const s = fresh(thread("source"));
  const left = s.focus;
  const file = { kind: "file", id: '{"attachmentId":"file"}' };
  navigate(s, left, file, { target: "new-tab" });
  const standalone = s.focus;
  focus(s, left);
  navigate(s, left, thread("right history"), { target: "split" });
  const right = s.focus;
  const posted = { ...file, attachmentPostId: "source" };
  navigate(
    s,
    left,
    posted,
    { element: "file" },
    { "mainSplitLeft.file": "newTab" },
  );
  assert.equal(s.focus, right);
  assert.deepEqual(activeTab(s).panes, [left, right]);
  assert.equal(s.tabs.length, 2);
  assert.equal(current(s.frames[right]).attachmentPostId, "source");
  jump(s, right, 0);
  assert.equal(current(s.frames[right]).id, "right history");
  navigate(s, left, file, { element: "file" });
  assert.equal(s.focus, standalone);
  navigate(s, standalone, posted, { element: "file", target: "current" });
  assert.equal(s.focus, standalone);
  navigate(s, standalone, posted, { element: "file", gesture: "longPress" });
  assert.ok(s.drawers[standalone]);
});

test("posted attachments keep the configured behavior outside the single and left main frames", () => {
  const posted = {
    kind: "file",
    id: '{"attachmentId":"file"}',
    attachmentPostId: "source",
  };
  const fromPost = { element: "file" };
  const state = fresh(channel);
  const left = state.focus;
  navigate(state, left, thread("right source"), { target: "split" });
  const right = state.focus;
  navigate(state, right, posted, fromPost);
  assert.equal(state.tabs.length, 2);
  assert.deepEqual(activeTab(state).panes, [state.focus]);
  assert.equal(current(state.frames[right]).id, "right source");

  const floatState = fresh(channel);
  navigate(floatState, floatState.focus, thread("float source"), {
    target: "floating",
  });
  const floating = floatState.focus;
  navigate(floatState, floating, posted, fromPost);
  assert.equal(floatState.dialog, floating);
  assert.equal(floatState.tabs.length, 2);
  assert.equal(current(floatState.frames[floating]).id, "float source");

  const drawerState = fresh(channel);
  const owner = drawerState.focus;
  navigate(drawerState, owner, thread("drawer source"), { target: "drawer" });
  const drawer = drawerState.focus;
  navigate(drawerState, drawer, posted, fromPost);
  assert.equal(drawerState.drawers[owner], drawer);
  assert.deepEqual(activeTab(drawerState).panes, [owner, drawerState.focus]);
  assert.equal(current(drawerState.frames[drawer]).id, "drawer source");
  assert.equal(drawerState.frames[drawerState.focus].entries.length, 1);

  navigate(
    drawerState,
    drawer,
    { ...posted, id: '{"attachmentId":"other"}' },
    fromPost,
    {
      "drawer.file": "inPlace",
    },
  );
  assert.equal(drawerState.focus, drawer);
  assert.equal(drawerState.drawers[owner], drawer);
  assert.equal(current(drawerState.frames[drawer]).kind, "file");
});

test("ordinary Drawer navigation uses one back stack in its left, right or floating owner", () => {
  for (const ownerTarget of ["current", "split", "floating"]) {
    for (const [sourceKind, destinationKind, options] of [
      ["pull-request", "thread", { target: "drawer" }],
      ["database-table", "database-table-history", { target: "drawer" }],
      ["entity", "database-table-comments", { target: "drawer" }],
      ["pull-request", "pull-conflicts", { target: "drawer" }],
      ["thread", "channel", { element: "link" }],
      ["channel", "file", { element: "file" }],
      ["thread", "thread", { element: "thread" }],
    ]) {
      const state = fresh(channel);
      const destination = { kind: destinationKind, id: "destination" };
      navigate(state, state.focus, destination, { target: "new-tab" });
      focus(state, state.tabs[0].selected);
      navigate(state, state.focus, thread("owner"), { target: ownerTarget });
      const owner = state.focus;
      navigate(
        state,
        owner,
        { kind: sourceKind, id: "source" },
        { target: "drawer" },
      );
      const drawer = state.focus;
      current(state.frames[drawer]).scroll = 42;
      const panes = [...activeTab(state).panes];
      navigate(state, drawer, destination, options);
      assert.equal(state.focus, drawer);
      assert.equal(current(state.frames[drawer]).id, "destination");
      assert.deepEqual(state.drawers, { [owner]: drawer });
      assert.deepEqual(activeTab(state).panes, panes);
      assert.equal(state.tabs.length, 2);
      jump(state, drawer, 0);
      assert.deepEqual(current(state.frames[drawer]), {
        kind: sourceKind,
        id: "source",
        scroll: 42,
      });
      assert.equal(state.dialog, ownerTarget === "floating" ? owner : null);
    }
  }
});

test("opening policy resolves source, intent, saved preferences and explicit actions before reuse", async () => {
  const { openingPolicy } = await import("../src/navigation.ts");
  const cases = [
    ["main", { intent: "schemaTable" }, {}, "split"],
    ["mainSplitLeft", { intent: "schemaTable" }, {}, "split"],
    ["mainSplitRight", { intent: "schemaTable" }, {}, "current"],
    ["floating", { intent: "schemaTable" }, {}, "new-tab"],
    [
      "mainSplitLeft",
      { intent: "schemaTable" },
      { "mainSplitLeft.button": "none" },
      undefined,
    ],
    [
      "mainSplitRight",
      { intent: "schemaTable" },
      { "mainSplitRight.button": "floating" },
      "floating",
    ],
    [
      "floating",
      { element: "link", intent: "bodyThreadReference" },
      {},
      "drawer",
    ],
    [
      "floating",
      { element: "link", intent: "bodyThreadReference" },
      { "floating.link": "newTab" },
      "new-tab",
    ],
    [
      "floating",
      { element: "link", intent: "bodyThreadReference", target: "background" },
      {},
      "background",
    ],
    ["floating", { element: "link" }, {}, "new-tab"],
    ["floating", { element: "thread" }, {}, "current"],
    ["drawer", { element: "button", target: "new-tab" }, {}, "new-tab"],
    ["drawer", { element: "link" }, { "drawer.link": "split" }, "split"],
    ["drawer", { gesture: "longPress" }, {}, undefined],
    ["drawer", { element: "link" }, { "drawer.link": "drawer" }, undefined],
  ];
  for (const [area, options, preferences, target] of cases)
    assert.equal(
      openingPolicy(area, options, false, preferences).target,
      target,
    );
});

test("schema and floating reference destinations win over a matching standalone tab", () => {
  const table = { kind: "database-table", id: "t" };
  for (const area of ["main", "mainSplitLeft", "mainSplitRight", "floating"]) {
    const state = fresh(channel);
    const first = state.focus;
    const place = area === "floating" ? thread("referred") : table;
    navigate(state, first, place, { target: "new-tab" });
    const existing = state.focus;
    focus(state, first);
    if (area === "mainSplitLeft" || area === "mainSplitRight")
      navigate(
        state,
        first,
        { kind: "database-schema", id: "schema" },
        { target: "split" },
      );
    if (area === "mainSplitLeft") focus(state, first);
    if (area === "floating")
      navigate(state, first, thread("source"), { target: "floating" });
    const from = state.focus;
    const row =
      area === "floating"
        ? { element: "link", intent: "bodyThreadReference" }
        : { intent: "schemaTable" };
    navigate(state, from, place, row);
    assert.notEqual(state.focus, existing);
    assert.equal(state.tabs.length, 2);
    assert.equal(
      state.focus,
      area === "floating" ? state.drawers[from] : activeTab(state).panes[1],
    );
    assert.equal(current(state.frames[state.focus]).id, place.id);
  }
});

test("a project suggestion fills the empty frame with its available destination", async () => {
  const { projectDestination } = await import(
    "../src/features/projects/project-destination.ts"
  );
  for (const [defaultChannelId, kind, id] of [
    ["general", "channel", "general"],
    [null, "project", "p"],
  ]) {
    const s = fresh({ kind: "new-tab" });
    const frame = s.focus;
    const project = { id: "p", name: "Planning", defaultChannelId };
    navigate(s, frame, projectDestination(project), { target: "current" });
    assert.equal(s.focus, frame);
    assert.equal(s.tabs.length, 1);
    assert.equal(current(s.frames[frame]).kind, kind);
    assert.equal(current(s.frames[frame]).id, id);
  }
});

test("a sidebar current-tab selection targets the main pane even from a floating Drawer", () => {
  const s = fresh(channel);
  const first = s.focus;
  const dm = { kind: "channel", id: "dm" };
  navigate(s, first, dm, { target: "new-tab" });
  const existing = s.focus;
  focus(s, first);
  navigate(s, first, thread("right"), { target: "split" });
  const right = s.focus;
  navigate(s, right, thread("floating"), { target: "floating" });
  const floating = s.focus;
  navigate(s, floating, thread("drawer"), { target: "drawer" });
  openSidebar(s, dm, false, "current_tab");
  assert.equal(s.focus, right);
  assert.deepEqual(activeTab(s).panes, [first, right]);
  assert.equal(current(s.frames[existing]).id, "dm");
  assert.equal(current(s.frames[right]).id, "dm");
  assert.equal(current(s.frames[first]).id, "general");
});

test("Schema modified clicks keep the owner and SQL creates its own tab from a Drawer", () => {
  const schema = { kind: "database-schema", id: "public" };
  const table = { kind: "database-table", id: "people" };
  const s = fresh(schema);
  const owner = s.focus;
  navigate(s, owner, table, { intent: "schemaTable", target: "background" });
  assert.equal(s.tabs.length, 2);
  assert.equal(s.focus, owner);
  assert.deepEqual(activeTab(s).panes, [owner]);
  navigate(s, owner, table, { target: "drawer" });
  const drawer = s.focus;
  navigate(
    s,
    drawer,
    { kind: "database-sql-editor", id: "draft" },
    { target: "new-tab" },
  );
  assert.equal(s.tabs.length, 3);
  assert.equal(current(s.frames[s.focus]).id, "draft");
  assert.equal(current(s.frames[s.drawers[owner]]).id, "people");
});

test("reopening a review target requests a new reveal without stealing focus on ordinary pane visits", () => {
  const state = fresh(channel);
  const owner = state.focus;
  const target = { kind: "pull-request", id: "pr", replyId: "review" };
  const open = () => navigate(state, owner, target, { target: "split" });
  open();
  const frame = state.focus;
  assert.notEqual(frame, owner);
  open();
  const first = state.visitMarks[frame].reveal;
  assert.ok(first);
  focus(state, owner);
  focus(state, frame);
  assert.equal(state.visitMarks[frame].reveal, first);
  open();
  assert.ok(state.visitMarks[frame].reveal > first);
  assert.equal(state.frames[frame].entries.length, 1);
  assert.equal(JSON.parse(serialize(state)).visitMarks, undefined);
});
