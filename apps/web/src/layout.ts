import { z } from "zod";
import {
  type NavigateOptions,
  type ScreenLocation,
  type TabIcon,
  tabIcons,
} from "./feature.ts";
import { pluginAppKind } from "./features/plugins/app-address.ts";
import { reloadsLocalHead } from "./file-route.ts";
import {
  attachmentFileLocation,
  expandedFileComments,
  fileVisitKey,
  isProjectFileLocation,
  reuseFilePosition,
} from "./frame-file-page.ts";
import {
  beginHistoryCheck,
  clearFileMentionVisits,
  clearMaskedTitles,
  type HistoryAccess,
  historyAccessOf,
  ordinaryLocation,
} from "./history-access.ts";
import { type Action, type Area, openingPolicy } from "./navigation.ts";
import { type PinnedFile, withFileOrigin } from "./pinned-file.ts";
import { createUuid } from "./uuid.ts";

const place = z.object({
  kind: z.string(),
  id: z.string().optional(),
  title: z.string().optional(),
  tabIcon: z.enum(tabIcons).optional(),
  replyId: z.string().optional(),
  activityId: z.string().optional(),
  selectedFileMention: z
    .object({ threadId: z.string(), ordinal: z.int().nonnegative() })
    .optional(),
  attachmentPostId: z.uuid().optional(),
});
const frameSchema = z.object({
  id: z.string(),
  issuesRequestId: z.string().optional(),
  entries: z
    .array(
      place.extend({
        scroll: z.number().default(0),
        recordingSplitChannel: z.string().optional(),
        scrollPath: z.array(z.number().int().nonnegative()).optional(),
        scrollSlot: z.string().optional(),
        // 07 PB-08: a plugin screen's window.openai.widgetState for this entry.
        widgetState: z.json().optional(),
      }),
    )
    .min(1),
  index: z.number().int().nonnegative(),
});
const tabSchema = z.object({
  id: z.string(),
  panes: z.array(z.string()).min(1).max(2),
  selected: z.string(),
  ratio: z.number().default(0.5),
});
const layoutSchema = z.object({
  frames: z.record(z.string(), frameSchema),
  tabs: z.array(tabSchema).min(1),
  active: z.string(),
  preview: z.string().nullable().default(null),
  focus: z.string(),
  floating: z.array(z.string()),
  dialog: z.string().nullable(),
  // 02 S-81: the floating tab opened last, which ⌘J opens again after it is minimized.
  lastDialog: z.string().nullable().default(null),
  drawers: z.record(z.string(), z.string()),
  visits: z.array(
    z.object({ frame: z.string(), location: place, time: z.number() }),
  ),
  closed: z.array(frameSchema),
  collapsed: z.boolean(),
  sidebarWidth: z.number().optional(),
  app: z.enum(["home", "dm", "files", "data", "agents", "custom"]),
  // 05 NT-20: the sidebar's notification list. Older saved states have it off.
  notificationsOpen: z.boolean().default(false),
});
export type Layout = z.infer<typeof layoutSchema> & {
  historyAccess?: HistoryAccess;
  screenDialogs?: { source: string; location: ScreenLocation }[];
  // The latest visit each frame received in this window, numbered in order.
  // Kept out of saved layouts, so a reload or another window starts without them.
  visitMarks?: Record<
    string,
    { mark: number; location: ScreenLocation; reveal?: number }
  >;
};
export type Frame = z.infer<typeof frameSchema>;
export type WidgetState = NonNullable<Frame["entries"][number]["widgetState"]>;
export type MainTab = z.infer<typeof tabSchema>;
export const blank: ScreenLocation = { kind: "new-tab", title: "New tab" };
export function isScreenDialog(location: ScreenLocation) {
  return ["projects", "project-create", "channels", "create-channel"].includes(
    location.kind,
  );
}
// 02 S-97: screens that no longer exist. Flow 2's Notifications screen became the
// sidebar's notification list (05 NT-20). P-256 moved GitHub settings into the
// Settings dialog and removed the empty Project files tab from the workspace menu.
function isRemovedScreen(location: ScreenLocation) {
  return (
    location.kind === "notifications" ||
    location.kind === "github" ||
    location.kind === "github-workspace" ||
    (location.kind === "project-files" && !location.id)
  );
}
/** 02 S-02, 05 NT-12: choosing an app shows its menu in place of the notification list. */
export function selectApp(s: Layout, app: Layout["app"]) {
  s.app = app;
  s.notificationsOpen = false;
}
/** 05 NT-20: turns the notification list on and expands a collapsed sidebar to show it. */
export function showNotifications(s: Layout, expand = true) {
  s.notificationsOpen = true;
  if (expand) s.collapsed = false;
}
function openScreenDialog(s: Layout, source: string, location: ScreenLocation) {
  if (!isScreenDialog(location)) return false;
  s.screenDialogs ??= [];
  const top = s.screenDialogs.at(-1);
  if (!top || !samePlace(top.location, location))
    s.screenDialogs.push({ source, location });
  return true;
}
export const samePlace = (a: ScreenLocation, b: ScreenLocation) =>
  a.kind === b.kind && a.id === b.id;
export const current = (frame: Frame) =>
  frame.entries[frame.index] ?? { ...blank, scroll: 0 };
export function activeTab(s: Layout) {
  const tab = s.tabs.find((t) => t.id === s.active) ?? s.tabs[0];
  if (!tab) throw new Error("Missing workspace tab");
  return tab;
}

/** Only the original channel and recording share the default 4:5 reading layout. */
export function paneRatio(state: Layout) {
  const tab = activeTab(state);
  const [left, right] = tab.panes;
  const source = left && state.frames[left];
  const target = right && state.frames[right];
  if (source && target && tab.ratio === 0.5) {
    const channel = current(source);
    const entry = target.entries[target.index];
    if (
      channel.kind === "channel" &&
      channel.id &&
      entry?.kind === "thread" &&
      entry.recordingSplitChannel === channel.id
    )
      return 4 / 9;
  }
  return tab.ratio;
}

export function resizePanes(state: Layout, ratio: number) {
  const tab = activeTab(state);
  tab.ratio = ratio;
  const right = tab.panes[1];
  const frame = right ? state.frames[right] : undefined;
  const entry = frame?.entries[frame.index];
  if (entry) delete entry.recordingSplitChannel;
}

export function oppositeSplitLocation(state: Layout, frameId: string) {
  const [left, right] = activeTab(state).panes;
  const peerId =
    frameId === left ? right : frameId === right ? left : undefined;
  const peer = peerId && state.frames[peerId];
  if (!peer) return;
  const location = current(peer);
  if (location.id && !historyAccessOf(state.historyAccess, location))
    return { kind: location.kind, id: location.id };
}

export function bindFrameFile(
  s: Layout,
  id: string,
  from: ScreenLocation,
  file: PinnedFile,
  epoch?: number,
) {
  if (
    epoch !== undefined &&
    (epoch !== (s.historyAccess?.epoch ?? 0) ||
      historyAccessOf(s.historyAccess, from))
  )
    return;
  const frame = s.frames[id];
  if (!frame || !samePlace(current(frame), from)) return;
  const entry = current(frame);
  const next = withFileOrigin(entry, file);
  if (next === entry) return;
  entry.id = next.id;
  for (const visit of s.visits) {
    if (visit.frame === id && samePlace(visit.location, from))
      visit.location.id = next.id;
  }
}

export function setFrameTitle(
  layout: Layout,
  id: string,
  place: ScreenLocation,
  title: string,
  icon?: TabIcon,
  epoch?: number,
) {
  if (
    historyAccessOf(layout.historyAccess, place) ||
    (epoch !== undefined && epoch !== (layout.historyAccess?.epoch ?? 0))
  )
    return;
  const frame = layout.frames[id];
  if (
    !frame ||
    !samePlace(current(frame), place) ||
    current(frame).replyId !== place.replyId
  )
    return;
  function update(entry: ScreenLocation) {
    if (
      !samePlace(entry, place) ||
      entry.replyId !== place.replyId ||
      historyAccessOf(layout.historyAccess, entry)
    )
      return;
    entry.title = title;
    if (icon) entry.tabIcon = icon;
  }
  update(current(frame));
  for (const visit of layout.visits) update(visit.location);
  if (icon) {
    for (const saved of [...Object.values(layout.frames), ...layout.closed]) {
      for (const entry of saved.entries) update(entry);
    }
  }
}

function newFrame({ issuesRequestId, ...location }: ScreenLocation): Frame {
  return {
    id: createUuid(),
    entries: [{ ...location, scroll: 0 }],
    index: 0,
    ...(issuesRequestId && { issuesRequestId }),
  };
}
function tabFor(id: string): MainTab {
  return { id: createUuid(), panes: [id], selected: id, ratio: 0.5 };
}
export function fresh(location = blank): Layout {
  if (location.kind === "pull-conflicts") {
    const state = fresh({ kind: "pull-request", id: location.id });
    navigate(state, state.focus, location, { target: "drawer" });
    return state;
  }
  const frame = newFrame(
    isScreenDialog(location) || isRemovedScreen(location) ? blank : location,
  );
  const tab = tabFor(frame.id);
  const state: Layout = {
    frames: { [frame.id]: frame },
    tabs: [tab],
    active: tab.id,
    preview: null,
    focus: frame.id,
    floating: [],
    dialog: null,
    lastDialog: null,
    drawers: {},
    visits: [],
    closed: [],
    collapsed: false,
    app: "home",
    notificationsOpen: false,
  };
  openScreenDialog(state, frame.id, location);
  return state;
}
function removeLegacyEntries(frame: Frame) {
  const legacy = (entry: ScreenLocation) =>
    isScreenDialog(entry) || isRemovedScreen(entry);
  const before = frame.entries.slice(0, frame.index + 1);
  frame.entries = frame.entries.filter((entry) => !legacy(entry));
  frame.index = Math.max(
    0,
    before.filter((entry) => !legacy(entry)).length - 1,
  );
  return frame.entries.length > 0;
}
export function restore(
  raw: string | null,
  requested?: ScreenLocation,
  reloaded = false,
): Layout {
  // 02 S-97: an address of a removed screen (an old #/notifications) opens nothing.
  const location =
    requested && !isRemovedScreen(requested) ? requested : undefined;
  try {
    const s: Layout = layoutSchema.parse(JSON.parse(raw ?? "null"));
    clearFileMentionVisits(s);
    const ids = s.tabs.flatMap((t) => t.panes).concat(s.floating);
    if (
      !s.tabs.some((t) => t.id === s.active) ||
      !ids.includes(s.focus) ||
      (s.dialog !== null && !s.floating.includes(s.dialog)) ||
      s.tabs.some((t) => !t.panes.includes(t.selected)) ||
      ids.some((id) => !s.frames[id]?.entries[s.frames[id]?.index ?? -1])
    )
      return fresh(location);
    if (s.preview && !s.tabs.some((t) => t.panes.includes(s.preview ?? "")))
      s.preview = null;
    for (const frame of Object.values(s.frames)) {
      // 02 S-97: a tab left on the Notifications screen closes. Its other tabs stay.
      if (isRemovedScreen(current(frame)) || !removeLegacyEntries(frame))
        close(s, frame.id, false);
    }
    s.closed = s.closed.filter(removeLegacyEntries);
    s.visits = s.visits.filter(
      (v) => !isScreenDialog(v.location) && !isRemovedScreen(v.location),
    );
    const focused = current(s.frames[s.focus] ?? newFrame(blank));
    // 07 PE-02: a reloaded window reads an /apps address before the catalog
    // names the installation. That address is the restored focused screen, so
    // it opens no second tab.
    const reloadedFocus =
      reloaded &&
      location &&
      (location.kind === pluginAppKind || reloadsLocalHead(focused, location));
    if (location && !reloadedFocus && !samePlace(focused, location)) {
      if (location.kind === "pull-conflicts") {
        openSidebar(
          s,
          { kind: "pull-request", id: location.id },
          false,
          "tab_per_item",
        );
        navigate(s, s.focus, location, { target: "drawer" });
      } else openSidebar(s, location, false, "tab_per_item");
    }
    // A direct attachment address has no posting context, even if the same
    // account already visited the file through a particular reply.
    const entry = s.frames[s.focus];
    if (
      location &&
      entry &&
      samePlace(current(entry), location) &&
      attachmentFileLocation(location)
    )
      delete current(entry).attachmentPostId;
    beginHistoryCheck(s);
    // Visit marks count visits in this window. The window marks its own
    // entry address after restoring.
    delete s.visitMarks;
    return s;
  } catch {
    return fresh(location);
  }
}
export function serialize(state: Layout) {
  const s = structuredClone(state);
  clearFileMentionVisits(s);
  clearMaskedTitles(s);
  delete s.historyAccess;
  delete s.screenDialogs;
  delete s.visitMarks;
  for (const owner of Object.keys(s.drawers)) dismissDrawer(s, owner);
  for (const frame of Object.values(s.frames)) delete frame.issuesRequestId;
  return JSON.stringify(s);
}
function visit(s: Layout, id: string) {
  const frame = s.frames[id];
  if (!frame) return;
  s.visits.unshift({
    frame: id,
    location: ordinaryLocation(current(frame)),
    time: Date.now(),
  });
  s.visits.length = Math.min(1000, s.visits.length);
  markVisit(s, id);
}
let visitCount = 0;
function markVisit(s: Layout, id: string) {
  const frame = s.frames[id];
  if (!frame) return;
  s.visitMarks = {
    ...s.visitMarks,
    [id]: {
      mark: ++visitCount,
      location: ordinaryLocation(current(frame)),
      reveal: s.visitMarks?.[id]?.reveal,
    },
  };
}
/** Opening the window at an address visits that place in the focused frame. */
export function markEntryVisit(s: Layout, location: ScreenLocation) {
  const frame = s.frames[s.focus];
  if (frame && samePlace(current(frame), location)) markVisit(s, s.focus);
}
/** The latest visit to the frame's current place in this window, if any. */
export function frameVisitMark(s: Layout, id: string) {
  const frame = s.frames[id];
  const latest = s.visitMarks?.[id];
  if (!frame || !latest) return undefined;
  return samePlace(latest.location, current(frame)) ? latest.mark : undefined;
}
export function focus(s: Layout, id: string) {
  if (!s.frames[id]) return;
  const moved = s.focus !== id;
  settle(s, id);
  if (moved) visit(s, id);
}
/**
 * Moves focus without counting a visit. Focus only passes through a frame
 * while a Drawer closes or a frame moves, restores or leaves its place.
 */
function settle(s: Layout, id: string) {
  if (!s.frames[id]) return;
  const owner = Object.keys(s.drawers).find((k) => s.drawers[k] === id) ?? id;
  const tab = s.tabs.find((t) => t.panes.includes(owner));
  if (tab) {
    s.active = tab.id;
    tab.selected = owner;
  }
  if (s.floating.includes(owner)) {
    s.dialog = owner;
    s.lastDialog = owner;
  }
  s.focus = id;
}
function dismissDrawer(s: Layout, owner: string) {
  const id = s.drawers[owner];
  if (!id) return;
  delete s.drawers[owner];
  delete s.frames[id];
  if (s.focus === id) settle(s, owner);
}
export function jump(s: Layout, id: string, index: number) {
  const frame = s.frames[id];
  const next = frame?.entries[index];
  if (
    !frame ||
    !next ||
    frame.index === index ||
    historyAccessOf(s.historyAccess, next)
  )
    return;
  dismissDrawer(s, id);
  delete current(frame).selectedFileMention;
  frame.index = index;
  delete frame.issuesRequestId;
  // One visit per move, even when the move also focuses the frame (S-20).
  settle(s, id);
  visit(s, id);
}
function inPlace(
  s: Layout,
  id: string,
  { issuesRequestId, ...location }: ScreenLocation,
) {
  const frame = s.frames[id];
  if (!frame) return;
  const moved =
    !samePlace(current(frame), location) ||
    current(frame).attachmentPostId !== location.attachmentPostId;
  if (moved) {
    delete current(frame).selectedFileMention;
    delete frame.issuesRequestId;
    dismissDrawer(s, id);
    frame.entries.splice(frame.index + 1, Infinity, { ...location, scroll: 0 });
    frame.index++;
    visit(s, id);
  } else if (s.focus === id) markVisit(s, id);
  const entry = frame.entries[frame.index];
  if (entry) {
    entry.replyId = location.replyId;
    entry.activityId = location.activityId;
    if (location.selectedFileMention)
      entry.selectedFileMention = location.selectedFileMention;
    else delete entry.selectedFileMention;
  }
  if (issuesRequestId) frame.issuesRequestId = issuesRequestId;
  // The move already counted its visit, so focusing it does not count another (S-20).
  if (moved) settle(s, id);
  else focus(s, id);
  // Opening a notification twice should reveal the row twice. Focusing an
  // existing pane, e.g. while reading its Diff, is not a second request.
  const request = s.visitMarks?.[id];
  if (
    request &&
    location.kind === "pull-request" &&
    (location.replyId || location.activityId)
  )
    request.reveal = request.mark;
}
function insert(s: Layout, frame: Frame, at: number, activate: boolean) {
  s.frames[frame.id] = frame;
  s.tabs.splice(at, 0, tabFor(frame.id));
  if (activate) focus(s, frame.id);
}
export type SidebarMode = "preview" | "current_tab" | "tab_per_item";
export function pinPreview(s: Layout, source: string) {
  if (!s.preview) return;
  const owner =
    Object.keys(s.drawers).find((id) => s.drawers[id] === source) ?? source;
  if (
    s.tabs.some(
      (t) => t.panes.includes(owner) && t.panes.includes(s.preview ?? ""),
    )
  )
    s.preview = null;
}
export function mainFrameAt(
  s: Layout,
  location: ScreenLocation,
  standaloneOnly = false,
) {
  const fileKey = fileVisitKey(location);
  const ids = s.tabs
    .filter((t) => !standaloneOnly || t.panes.length === 1)
    .flatMap((t) => t.panes)
    .filter((id) => {
      const frame = s.frames[id];
      return (
        frame &&
        (samePlace(current(frame), location) ||
          (fileKey && fileKey === fileVisitKey(current(frame))))
      );
    });
  return [
    s.focus,
    ...s.visits.map((v) => v.frame),
    ...activeTab(s).panes,
    ...ids,
  ].find((id) => ids.includes(id));
}
function reuseMainTab(
  s: Layout,
  location: ScreenLocation,
  standaloneOnly = false,
) {
  const id = mainFrameAt(s, location, standaloneOnly);
  const frame = id && s.frames[id];
  if (!frame) return false;
  inPlace(s, frame.id, reuseFilePosition(current(frame), location));
  return true;
}
export function openSidebar(
  s: Layout,
  location: ScreenLocation,
  background = false,
  mode: SidebarMode = "preview",
) {
  if (openScreenDialog(s, s.focus, location)) return;
  if (background) {
    insert(s, newFrame(location), s.tabs.length, false);
    return;
  }
  const tab = activeTab(s);
  if (mode === "current_tab") {
    const selected = s.frames[tab.selected];
    if (!selected) return;
    const previous = current(selected);
    const file = fileVisitKey(location);
    inPlace(
      s,
      tab.selected,
      file && file === fileVisitKey(previous)
        ? reuseFilePosition(previous, location)
        : location,
    );
    return;
  }
  if (reuseMainTab(s, location)) return;
  if (mode === "preview" && s.preview && s.frames[s.preview]) {
    inPlace(s, s.preview, location);
    return;
  }
  const empty = s.frames[tab.selected];
  if (empty && current(empty).kind === "new-tab") {
    inPlace(s, empty.id, location);
    if (mode === "preview") s.preview = empty.id;
  } else {
    const frame = newFrame(location);
    insert(s, frame, s.tabs.length, true);
    if (mode === "preview") s.preview = frame.id;
  }
}
export function where(s: Layout, source: string): Area {
  if (Object.values(s.drawers).includes(source)) return "drawer";
  if (s.floating.includes(source)) return "floating";
  const t = s.tabs.find((t) => t.panes.includes(source));
  if (!t || t.panes.length === 1) return "main";
  return t.panes[0] === source ? "mainSplitLeft" : "mainSplitRight";
}
export function navigate(
  s: Layout,
  source: string,
  { transcriptionChannelId, ...location }: ScreenLocation,
  opts: NavigateOptions = {},
  preferences: Readonly<Record<string, Action>> = {},
) {
  if (!s.frames[source]) return;
  if (openScreenDialog(s, source, location)) return;
  const area = where(s, source);
  const postedFile = !!(opts.threadAttachment || location.attachmentPostId);
  const {
    target: chosenTarget,
    reuseStandalone,
    preserveAttachmentPosition,
  } = openingPolicy(area, opts, postedFile, preferences);
  const from = current(s.frames[source]);
  const readRecording =
    transcriptionChannelId &&
    from.kind === "channel" &&
    from.id === transcriptionChannelId &&
    location.kind === "thread" &&
    !location.issuesRequestId &&
    area === "main" &&
    opts.element === "thread" &&
    !opts.gesture &&
    !opts.target &&
    !preferences["main.thread"];
  const target =
    readRecording && typeof window !== "undefined" && window.innerWidth < 1280
      ? "new-tab"
      : chosenTarget;
  if (!target) return;
  // 07 PE-02: an app address read before the catalog resolves in place.
  if (location.kind === pluginAppKind) beginHistoryCheck(s, location);
  if (location.selectedFileMention) {
    if (
      location.kind !== "file" ||
      historyAccessOf(s.historyAccess, current(s.frames[source]))
    )
      return;
    beginHistoryCheck(s, location);
  }
  if (reuseStandalone && reuseMainTab(s, location, true)) return;
  const t = activeTab(s);
  if (target === "current") {
    inPlace(s, source, location);
    return;
  }
  const right = t.panes[1] && s.frames[t.panes[1]];
  if (target === "split" && right) {
    const previous = current(right);
    const requestedFile = preserveAttachmentPosition && fileVisitKey(location);
    inPlace(
      s,
      right.id,
      requestedFile && requestedFile === fileVisitKey(previous)
        ? reuseFilePosition(previous, location)
        : location,
    );
    return;
  }
  if (target === "drawer" && area === "drawer") {
    const from = current(s.frames[source]);
    if (historyAccessOf(s.historyAccess, from)) return;
    const fileComments = location.kind === "fileComments";
    const fileOwner =
      from.kind === "project-files" || isProjectFileLocation(from);
    // Preview plugins cannot initiate a file comment from an unbound frame.
    if (fileComments && from.kind === "plugin" && !fileOwner) return;
    if (
      (fileComments && fileOwner) ||
      (location.kind === "database-table-comments" &&
        from.kind === "database-table") ||
      (location.kind === "database-comments" && from.kind === "database") ||
      (location.kind === "database-metric-view-comments" &&
        from.kind === "database-metric-view") ||
      (location.kind === "database-schema-comments" &&
        from.kind === "database-schema")
    ) {
      expand(s, source);
      navigate(
        s,
        s.focus,
        expandedFileComments(location, source, s.focus),
        { target: "drawer" },
        preferences,
      );
    } else {
      inPlace(s, source, location);
    }
    return;
  }
  const f = newFrame(location);
  if (target === "new-tab" || target === "background") {
    insert(s, f, s.tabs.indexOf(t) + 1, target === "new-tab");
    return;
  }
  if (target === "drawer") {
    for (const owner of s.floating.includes(source) ? [source] : t.panes)
      dismissDrawer(s, owner);
    s.drawers[source] = f.id;
  }
  if (target === "floating") {
    if (s.dialog) dismissDrawer(s, s.dialog);
    s.floating.push(f.id);
    s.dialog = f.id;
  }
  if (target === "split") {
    if (readRecording && t.ratio === 0.5 && f.entries[0])
      f.entries[0].recordingSplitChannel = transcriptionChannelId;
    t.panes.push(f.id);
  }
  s.frames[f.id] = f;
  focus(s, f.id);
}
export function toggleFloat(s: Layout, id: string) {
  if (s.dialog) dismissDrawer(s, s.dialog);
  if (s.dialog === id) {
    s.dialog = null;
    focus(s, activeTab(s).selected);
  } else focus(s, id);
}
/**
 * 02 S-81: the floating tab ⌘J toggles. An open Dialog minimizes. Otherwise the
 * floating tab opened last opens again, or the list's last tab if that one is gone.
 */
export function lastOpenedFloating(s: Layout) {
  if (s.dialog) return s.dialog;
  if (s.lastDialog && s.floating.includes(s.lastDialog)) return s.lastDialog;
  return s.floating.at(-1);
}
function rememberClosedFrame(s: Layout, frame: Frame) {
  delete current(frame).selectedFileMention;
  delete frame.issuesRequestId;
  s.closed.unshift(frame);
  s.closed.length = Math.min(s.closed.length, 10);
}
export function close(s: Layout, id: string, remember = true) {
  const frame = s.frames[id];
  if (!frame) return;
  const owner = Object.keys(s.drawers).find((key) => s.drawers[key] === id);
  if (owner) {
    const focused = s.focus === id;
    if (remember) rememberClosedFrame(s, frame);
    dismissDrawer(s, owner);
    // Closing the Drawer itself returns to its owner.
    if (focused && remember) visit(s, owner);
    return;
  }
  const t = s.tabs.find((tab) => tab.panes.includes(id));
  if (
    t &&
    s.tabs.length === 1 &&
    t.panes.length === 1 &&
    current(frame).kind === "new-tab" &&
    remember
  )
    return;
  dismissDrawer(s, id);
  if (remember) rememberClosedFrame(s, frame);
  delete s.frames[id];
  if (s.preview === id) s.preview = null;
  if (!t) {
    s.floating = s.floating.filter((key) => key !== id);
    if (s.dialog === id) s.dialog = null;
  } else {
    t.panes = t.panes.filter((key) => key !== id);
    const remaining = t.panes[0];
    if (remaining) t.selected = remaining;
    else {
      const i = s.tabs.indexOf(t);
      s.tabs.splice(i, 1);
      if (!s.tabs.length) {
        const f = newFrame(blank);
        s.frames[f.id] = f;
        s.tabs.push(tabFor(f.id));
      }
      if (s.active === t.id)
        s.active = (s.tabs[i] ?? s.tabs[i - 1] ?? activeTab(s)).id;
    }
  }
  if (s.focus === id) {
    if (remember) focus(s, activeTab(s).selected);
    else settle(s, activeTab(s).selected);
  }
}
export function expand(s: Layout, id: string) {
  const frame = s.frames[id];
  if (!frame) return;
  const focused = s.focus === id;
  close(s, id, false);
  const tab = activeTab(s);
  const right = tab.panes[1] && s.frames[tab.panes[1]];
  if (right) {
    dismissDrawer(s, right.id);
    const start = right.index + 1;
    right.entries.splice(start, Infinity, ...frame.entries);
    right.index = start + frame.index;
    settle(s, right.id);
    visit(s, right.id);
  } else {
    s.frames[id] = frame;
    tab.panes.push(id);
    if (focused) settle(s, id);
    else focus(s, id);
  }
}
export function moveToFloat(s: Layout, id: string) {
  const frame = s.frames[id];
  if (!frame || s.floating.includes(id)) return;
  const focused = s.focus === id;
  close(s, id, false);
  s.frames[id] = frame;
  s.floating.push(id);
  if (s.dialog) dismissDrawer(s, s.dialog);
  if (focused) settle(s, id);
  else focus(s, id);
}
export function moveToNewTab(s: Layout, id: string) {
  const frame = s.frames[id];
  if (!frame) return;
  const focused = s.focus === id;
  close(s, id, false);
  const at = s.tabs.indexOf(activeTab(s)) + 1;
  insert(s, frame, at, !focused);
  if (focused) settle(s, id);
}
export function otherFloatingFrames(s: Layout, frameId: string) {
  return s.floating.filter((id) => id !== frameId);
}
export function duplicateFrame(s: Layout, id: string) {
  const at = s.tabs.findIndex((tab) => tab.panes.includes(id));
  const frame = s.frames[id];
  if (at < 0 || !frame) return;
  insert(s, newFrame(ordinaryLocation(current(frame))), at + 1, true);
}
export function otherMainFrames(
  s: Layout,
  tabId: string,
  side: "others" | "right",
) {
  const at = s.tabs.findIndex((tab) => tab.id === tabId);
  if (at < 0) return [];
  return s.tabs
    .filter((_, index) => (side === "right" ? index > at : index !== at))
    .flatMap((tab) => tab.panes);
}
export function newTab(s: Layout) {
  insert(s, newFrame(blank), s.tabs.length, true);
}
export function reopen(s: Layout) {
  const frame = s.closed.shift();
  if (frame) insert(s, frame, s.tabs.length, true);
}
export function separate(s: Layout, tab: MainTab) {
  const id = tab.panes[1];
  if (!id) return;
  tab.panes.splice(1);
  tab.selected = tab.panes[0] ?? tab.selected;
  s.tabs.splice(s.tabs.indexOf(tab) + 1, 0, tabFor(id));
  focus(s, id);
}
export function clearHistory(s: Layout) {
  s.visits = [];
  for (const f of Object.values(s.frames)) {
    f.entries = [current(f)];
    f.index = 0;
  }
}
export function placeFrame(s: Layout, id: string, side: 0 | 1) {
  const frame = s.frames[id];
  if (!frame) return;
  const tab = activeTab(s);
  if (tab.panes.includes(id)) {
    if (tab.panes.length === 2 && tab.panes[side] !== id) tab.panes.reverse();
    focus(s, id);
    return;
  }
  const preview = s.preview === id;
  const focused = s.focus === id;
  close(s, id, false);
  if (preview) s.preview = id;
  s.frames[id] = frame;
  const previous = tab.panes[side];
  if (tab.panes.length === 1) {
    if (side === 0) tab.panes.unshift(id);
    else tab.panes.push(id);
  } else if (previous) {
    tab.panes[side] = id;
    s.tabs.splice(s.tabs.indexOf(tab) + 1, 0, tabFor(previous));
  }
  if (focused) settle(s, id);
  else focus(s, id);
}
export function moveToList(
  s: Layout,
  drag: { id: string; tab: boolean },
  before?: string,
) {
  const wholeTab = drag.tab
    ? drag.id
    : s.tabs.find((t) => t.panes.length === 1 && t.panes[0] === drag.id)?.id;
  if (wholeTab) {
    const old = s.tabs.findIndex((t) => t.id === wholeTab);
    if (old < 0 || before === wholeTab) return;
    const [tab] = s.tabs.splice(old, 1);
    if (!tab) return;
    const i = s.tabs.findIndex((t) => t.id === before);
    s.tabs.splice(i < 0 ? s.tabs.length : i, 0, tab);
    return;
  }
  const frame = s.frames[drag.id];
  if (!frame) return;
  const preview = s.preview === drag.id;
  const focused = s.focus === drag.id;
  close(s, drag.id, false);
  if (preview) s.preview = drag.id;
  const i = s.tabs.findIndex((t) => t.id === before);
  insert(s, frame, i < 0 ? s.tabs.length : i, !focused);
  if (focused) settle(s, drag.id);
}

export function newFloatingTab(s: Layout) {
  const f = newFrame(blank);
  s.frames[f.id] = f;
  s.floating.push(f.id);
  if (s.dialog) dismissDrawer(s, s.dialog);
  focus(s, f.id);
}

export function placeInFloatingList(s: Layout, id: string, before?: string) {
  if (!s.frames[id]) return;
  if (!s.floating.includes(id)) moveToFloat(s, id);
  if (before !== id) {
    s.floating = s.floating.filter((f) => f !== id);
    const at = before ? s.floating.indexOf(before) : -1;
    s.floating.splice(at < 0 ? s.floating.length : at, 0, id);
  }
  if (s.dialog && s.dialog !== id) dismissDrawer(s, s.dialog);
  focus(s, id);
}

export function placeInDrawer(s: Layout, id: string, owner: string) {
  const tab = s.tabs.find((t) => t.panes.includes(owner));
  const frame = s.frames[id];
  if (!frame || !tab || s.drawers[owner] === id) return;
  const displaced = tab.panes.flatMap((pane) => {
    const drawer = s.drawers[pane];
    if (!drawer || drawer === id) return [];
    delete s.drawers[pane];
    return [tabFor(drawer)];
  });
  s.tabs.splice(s.tabs.indexOf(tab) + 1, 0, ...displaced);
  if (id === owner && tab.panes.length === 1) {
    const empty = newFrame(blank);
    s.frames[empty.id] = empty;
    tab.panes.push(empty.id);
  }
  if (id === owner) owner = tab.panes.find((f) => f !== id) ?? owner;
  close(s, id, false);
  s.frames[id] = frame;
  s.drawers[owner] = id;
  focus(s, id);
}
