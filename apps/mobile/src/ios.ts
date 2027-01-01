import { useLayoutEffect, useRef, useState } from "react";
import { appleUI, native, observe, randomId } from "./native";
import { type Tab, tabs } from "./navigation";

type TabMark = { shown: boolean; spoken?: string };
type TabMarks = Record<"home" | "dm" | "notes", TabMark>;
type Summary = {
  home: number;
  dm: number;
  notifications: number;
  unreadChannelIds?: readonly string[];
};
type Conversation = { id: string; type: string; joined: boolean };

function mark(count: number, noun: string): TabMark {
  if (!(count > 0)) return { shown: false };
  const amount = count > 99 ? "More than 99" : String(count);
  return {
    shown: true,
    spoken: `${amount} unread ${noun}${count === 1 ? "" : "s"}`,
  };
}

/** Both tab bars use the same filtered workspace summary and joined channel directory. */
export function tabMarks(
  summary: Summary | undefined,
  conversations: readonly Conversation[],
): TabMarks {
  const unread = new Set(summary?.unreadChannelIds);
  let channels = 0;
  if (!((summary?.home ?? 0) > 0) && unread.size) {
    for (const { id, type, joined } of conversations) {
      if (
        joined &&
        type !== "dm" &&
        type !== "group_dm" &&
        type !== "self" &&
        unread.delete(id)
      ) {
        channels++;
      }
    }
  }
  return {
    home:
      summary && summary.home > 0
        ? mark(summary.home, "notification")
        : mark(channels, "channel"),
    dm: mark(summary?.dm ?? 0, "message"),
    notes: mark(summary?.notifications ?? 0, "notification"),
  };
}

export type MenuEntry = {
  avatar?: { initials: string; photo?: string };
  rowSize?: "small" | "medium";
  title: string;
  subtitle?: string;
  image?: string;
  symbolValue?: number;
  run?: () => void;
  destructive?: boolean;
  selected?: boolean;
  disabled?: boolean;
  children?: MenuEntry[][];
};
type Display = {
  menuTitle?: string;
  count?: number;
  aliases?: readonly string[];
  title: string;
  image?: string;
  disabled?: boolean;
  run?: () => void;
  menu?: MenuEntry[][];
};
type NavigationBar = {
  fixedHeader?: boolean;
  middleTitle?: boolean;
  aliases?: readonly string[];
  actions?: readonly Display[];
  title: string;
  subtitle?: string;
  root?: boolean;
  back?: () => void;
  cancel?: boolean;
  tap?: () => void;
  action?: Display;
  menu?: MenuEntry[][];
};

function encoded(
  token: string,
  bar: NavigationBar,
  commands: Map<string, () => void>,
) {
  function register(name: string, action?: () => void) {
    if (action) commands.set(name, action);
    return action ? name : undefined;
  }
  function group(groups: MenuEntry[][]): unknown[] {
    return groups
      .map((items) =>
        items.map((entry) => ({
          title: entry.title,
          subtitle: entry.subtitle,
          rowSize: entry.rowSize,
          image: entry.image,
          avatar: entry.avatar,
          symbolValue: entry.symbolValue,
          selected: entry.selected,
          disabled: entry.disabled,
          destructive: entry.destructive,
          key: register(
            `${String(commands.size)}.${entry.title}`,
            entry.disabled ? undefined : entry.run,
          ),
          children: entry.children ? group(entry.children) : undefined,
        })),
      )
      .filter((items) => items.length > 0);
  }
  function control(action: Display, key: string) {
    return {
      title: action.title,
      menuTitle: action.menuTitle,
      count: action.count && action.count > 0 ? action.count : undefined,
      image: action.image,
      aliases: action.aliases,
      key: register(key, action.disabled ? undefined : action.run),
      disabled: action.disabled,
      menu: action.menu ? group(action.menu) : undefined,
    };
  }
  return JSON.stringify({
    token,
    title: bar.title,
    subtitle: bar.subtitle,
    root: bar.root,
    fixedHeader: bar.fixedHeader,
    middleTitle: bar.middleTitle,
    back: register("back", bar.back),
    cancel: bar.cancel,
    tap: register("tap", bar.tap),
    menu: bar.menu ? group(bar.menu) : undefined,
    aliases: bar.aliases,
    action: bar.action ? control(bar.action, "action") : undefined,
    actions: bar.actions?.map((action, i) =>
      control(action, `action.${i}.${action.title}`),
    ),
  });
}

const menus = new Map<
  string,
  { invoke: (key: string) => void; value: string }
>();
let covered = false;
let attached = false;
let lifted: { token: string; row: HTMLElement; visibility: string } | undefined;

// Lift one self-contained row. Menu triggers and chart regions inside a row
// keep their own hit targets, without lifting or hiding the surrounding post.
const liftableRow = ":is(.m-post, .f-note-row, .f-row, .f-row2, .f-post)";

// UIKit lifts a snapshot. Its source is a DOM row, so preserve that row's
// layout and scroll anchor until the native dismissal animation completes.
function setMessageLift(token: string, hidden: boolean) {
  if (lifted && (hidden || lifted.token === token)) {
    lifted.row.style.visibility = lifted.visibility;
    lifted = undefined;
  }
  if (!hidden || !menus.has(token) || !canInvoke(token)) return;
  const row = document.querySelector<HTMLElement>(
    `${liftableRow}[data-apple-menu="${CSS.escape(token)}"]`,
  );
  if (!row) return;
  lifted = { token, row, visibility: row.style.visibility };
  row.style.visibility = "hidden";
}

let presented: { token: string; target: Element } | undefined;

function canInvoke(token: string) {
  const dialog = document.querySelector("dialog[open]");
  if (!dialog) return !covered;
  const trigger =
    presented?.token === token
      ? presented.target
      : dialog.querySelector(`[data-apple-trigger="${CSS.escape(token)}"]`);
  return (
    !!trigger &&
    dialog.contains(trigger) &&
    !trigger.closest("[hidden],[inert],:disabled") &&
    trigger.getClientRects().length > 0
  );
}
function listen() {
  if (attached) return;
  attached = true;
  observe((event) => {
    if (
      event.event === "control" &&
      event.token &&
      event.key &&
      canInvoke(event.token)
    ) {
      // Edit and reply can move focus before the dismissal animation finishes.
      if (lifted?.token === event.token) setMessageLift(event.token, false);
      menus.get(event.token)?.invoke(event.key);
    }
    if (count && (event.event === "insets" || event.event === "resume"))
      syncRects();
  });
}
function useMenu(bar: NavigationBar | undefined) {
  const [token] = useState(randomId);
  const commands = new Map<string, () => void>();
  const payload = appleUI && bar ? encoded(token, bar, commands) : undefined;
  useLayoutEffect(() => {
    if (!payload) return;
    listen();
    menus.set(token, {
      invoke: (key) => commands.get(key)?.(),
      value: payload,
    });
    return () => {
      menus.delete(token);
    };
  });
  return { token, payload };
}

export function useAppleBar(bar: NavigationBar) {
  const { payload } = useMenu(bar);
  useLayoutEffect(() => {
    if (payload) void native("bar", { bar: payload }).catch(() => {});
  }, [payload]);
}

/** Match the native controls to a single active navigation entry. Never send account credentials in a menu. */
export function useAppleTabs(
  tab: Tab,
  root: boolean,
  badges: Record<Tab, number> | TabMarks,
  choose: (tab: Tab) => void,
  overlay: boolean,
) {
  const current = useRef(choose);
  current.current = choose;
  const lastState = useRef("");
  useLayoutEffect(() => {
    if (!appleUI) return;
    listen();
    document.documentElement.dataset.apple = "true";
    const remove = observe((event) => {
      const next = tabs.find((t) => t === event.key);
      if (event.event === "select" && next && !covered) current.current(next);
    });
    return () => {
      remove();
      covered = false;
      lastState.current = "";
      if (lifted) setMessageLift(lifted.token, false);
      void native("hideBars").catch(() => {});
    };
  }, []);
  useLayoutEffect(() => {
    if (!appleUI) return;
    // Read the committed top panel. Its showModal effect can run after this
    // one, and a different sheet can replace it without changing overlay.
    const activePanel =
      overlay && !root
        ? document.querySelector("dialog.m-sheet .m-sheet-body:not([hidden])")
        : null;
    const navigationCover = activePanel?.querySelector(
      ":scope > .m-delete-confirm",
    )
      ? "confirmation"
      : activePanel?.querySelector(":scope > .m-emoji-picker")
        ? "picker"
        : activePanel?.querySelector(
              ":scope > :is(.m-file-picker, .m-reactors, .fr-posted-query, .tx-sheet, .tx-voice)",
            )
          ? "sheet"
          : undefined;
    const state = JSON.stringify({
      tab,
      root,
      overlay,
      navigationCover,
      ...(typeof badges.home === "number" ? { badges } : { marks: badges }),
    });
    if (state === lastState.current) return;
    lastState.current = state;
    if (covered !== overlay) {
      if (lifted) setMessageLift(lifted.token, false);
      previous = "";
      presented = undefined;
    }
    covered = overlay;
    syncRects();
    void native("tabs", JSON.parse(state)).catch(() => {});
  });
}

/** Only visible, clipped source rectangles enter the native interaction. */
let frame = 0;
let count = 0;
let previous = "";
let boundsObserver: ResizeObserver | undefined;
let visibility: IntersectionObserver | undefined;
let mutations: MutationObserver | undefined;
const visible = new Set<HTMLElement>();

function sourceRect(item: Element) {
  const rect = item.getBoundingClientRect();
  const port = item.closest(".m-scroll,.m-sheet-body")?.getBoundingClientRect();
  const viewport = window.visualViewport;
  const ox = viewport?.offsetLeft ?? 0;
  const oy = viewport?.offsetTop ?? 0;
  const right = Math.min(
    rect.right,
    port?.right ?? Infinity,
    ox + (viewport?.width ?? innerWidth),
  );
  // The visible body owns taps below the author line, including first-line
  // links. Keep the native menu hit area in sync with the web hit test.
  const byline = item.classList.contains("m-when")
    ? item.closest(".m-byline")?.getBoundingClientRect()
    : undefined;
  const bottom = Math.min(
    rect.bottom,
    byline?.bottom ?? Infinity,
    port?.bottom ?? Infinity,
    oy + (viewport?.height ?? innerHeight),
  );
  const left = Math.max(rect.left, port?.left ?? 0, ox);
  const top = Math.max(rect.top, port?.top ?? 0, oy);
  if (right <= left || bottom <= top) return;
  const scale = viewport?.scale ?? 1;
  // Keep the actual trigger for taps. Only the attachment menu needs to
  // clear a variable-height draft and its destination above the toolbar.
  const card = item.matches(".m-compose-attach")
    ? item.closest(".m-compose-card")?.getBoundingClientRect()
    : undefined;
  return {
    x: (left - ox) * scale,
    y: (top - oy) * scale,
    w: (right - left) * scale,
    h: (bottom - top) * scale,
    composerTop: card ? (card.top - oy) * scale : undefined,
    post:
      item.matches(liftableRow) && item.hasAttribute("data-apple-menu")
        ? {
            clippedTop: top > rect.top,
            clippedBottom: bottom < rect.bottom,
            fullGutter: !item.classList.contains("m-post"),
          }
        : undefined,
  };
}

function syncRects() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const areas = [];
    const dialog = document.querySelector("dialog[open]");
    if (covered === !!dialog) {
      for (const item of visible) {
        const token = item.dataset.appleMenu ?? item.dataset.appleTrigger;
        if (
          !item.isConnected ||
          (dialog && (!item.dataset.appleTrigger || !dialog.contains(item))) ||
          !token ||
          !menus.has(token) ||
          item.matches(":disabled,[inert] *")
        )
          continue;
        const rect = sourceRect(item);
        if (!rect) continue;
        const trigger = !!item.dataset.appleTrigger;
        const exclude: number[][] = [];
        if (!trigger) {
          for (const node of item.querySelectorAll(
            "a,input,textarea,button,video,audio,pre,select,img,summary,[contenteditable],[data-apple-trigger]",
          )) {
            // A keyboard and VoiceOver target may cover the entire plot.
            // Its own hold still belongs to the plot, never to the parent post.
            if (node.getAttribute("data-context-control") === token) continue;
            if (
              !node.matches(
                "[data-apple-trigger],[data-original-transcript]",
              ) &&
              node.closest(".m-byline,.m-avatar")
            )
              continue;
            const r = sourceRect(node);
            if (r) exclude.push([r.x, r.y, r.w, r.h]);
          }
        }
        areas.push({
          token,
          ...rect,
          exclude,
          trigger,
        });
      }
    }
    const current = JSON.stringify(areas);
    if (current === previous) return;
    previous = current;
    void native("hitAreas", { areas, overlay: covered }).catch(() => {
      if (previous === current) previous = "";
    });
  });
}
if (appleUI) {
  Object.assign(window, {
    workSystemMessageLift: setMessageLift,
    workSystemContext: (token: string) =>
      canInvoke(token) ? (menus.get(token)?.value ?? null) : null,
  });
}

const sourceSelector = "[data-apple-menu],[data-apple-trigger]";
function watchSource(item: HTMLElement) {
  if (item.isConnected && item.matches(sourceSelector)) {
    boundsObserver?.observe(item);
    visibility?.observe(item);
  } else {
    visible.delete(item);
    boundsObserver?.unobserve(item);
    visibility?.unobserve(item);
  }
}
function changedSources(records: MutationRecord[]) {
  let changed = false;
  for (const record of records) {
    if (record.type === "attributes" && record.target instanceof HTMLElement) {
      watchSource(record.target);
      changed = true;
    }
    for (const nodes of [record.removedNodes, record.addedNodes]) {
      for (const node of nodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(sourceSelector)) watchSource(node);
        for (const item of node.querySelectorAll<HTMLElement>(sourceSelector))
          watchSource(item);
        changed = true;
      }
    }
  }
  if (changed) syncRects();
}

function observeSource(token: string) {
  if (!count++) {
    previous = "";
    document.addEventListener("scroll", syncRects, true);
    window.addEventListener("resize", syncRects);
    window.visualViewport?.addEventListener("resize", syncRects);
    window.visualViewport?.addEventListener("scroll", syncRects);
    boundsObserver = new ResizeObserver(syncRects);
    visibility = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!(entry.target instanceof HTMLElement)) continue;
        if (entry.isIntersecting && entry.target.isConnected)
          visible.add(entry.target);
        else visible.delete(entry.target);
      }
      syncRects();
    });
    // A single subscription covers late-mounted buttons and recycled rows.
    // Avoid scanning the whole document once per row on a long timeline.
    mutations = new MutationObserver(changedSources);
    mutations.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "data-apple-menu",
        "data-apple-trigger",
        "disabled",
        "hidden",
        "open",
      ],
    });
    for (const item of document.querySelectorAll<HTMLElement>(sourceSelector))
      watchSource(item);
  }
  syncRects();
  return () => {
    if (presented?.token === token) presented = undefined;
    if (lifted?.token === token) setMessageLift(token, false);
    if (!--count) {
      document.removeEventListener("scroll", syncRects, true);
      window.removeEventListener("resize", syncRects);
      window.visualViewport?.removeEventListener("resize", syncRects);
      window.visualViewport?.removeEventListener("scroll", syncRects);
      boundsObserver?.disconnect();
      visibility?.disconnect();
      mutations?.disconnect();
      visible.clear();
    }
    syncRects();
  };
}

export function useAppleContext(title: string, menu?: MenuEntry[][]) {
  const { token, payload } = useMenu(menu ? { title, menu } : undefined);
  const enabled = !!payload;
  useLayoutEffect(() => {
    if (enabled) return observeSource(token);
  }, [enabled, token]);
  return {
    token: payload ? token : undefined,
    present: (target: Element) => {
      const dialog = document.querySelector("dialog[open]");
      if (
        !payload ||
        !target.isConnected ||
        !!dialog !== covered ||
        (dialog && !dialog.contains(target)) ||
        target.closest("[hidden],[inert],:disabled")
      )
        return;
      const rect = sourceRect(target);
      if (!rect) return;
      presented = { token, target };
      void native("presentMenu", {
        bar: payload,
        overlay: covered,
        ...rect,
      }).catch(() => {});
    },
  };
}
