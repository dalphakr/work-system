import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { isForeground, observe } from "./native";
import {
  liveArrival,
  passageSlack,
  readingChange,
  readingEnd,
  readingTop,
  type TimelinePost,
  tabsAtEdge,
  visiblePost,
} from "./timeline-state";
import { useApp, useScreenState, type WorkspaceUI } from "./workspace";

const channelKey = "reading.channel";
const manualUnread = "reading.paused";

/** Mark as unread also applies to a channel behind the current detail.
 * Navigation entries survive Back and are discarded on an actual reopen.
 * They belong to the active workspace, never to a process-wide cache. */
export function pauseChannelReads(
  screens: WorkspaceUI["screens"],
  channelId: string,
) {
  for (const screen of screens.values()) {
    if (screen.get(channelKey) === channelId)
      screen.set(manualUnread, channelId);
  }
}

function postAt(el: HTMLDivElement, mode: "first" | "last") {
  const list = el.querySelectorAll<HTMLElement>("[data-post]");
  const port = el.getBoundingClientRect();
  const picker = el.parentElement?.querySelector(".m-compose .m-suggestions");
  const bottom = Math.min(
    port.bottom -
      (Number.parseFloat(
        getComputedStyle(el).getPropertyValue("--arrival-fade"),
      ) || 0),
    picker?.getBoundingClientRect().top ?? port.bottom,
  );
  const tabs = el
    .querySelector(".m-thread-stream > .m-thread-tabs")
    ?.getBoundingClientRect();
  for (let n = 0; n < list.length; n++) {
    const item = list[mode === "first" ? n : list.length - n - 1];
    if (!item) continue;
    const bounds = item.getBoundingClientRect();
    if (bounds.bottom <= port.top || bounds.top >= bottom) continue;
    if (mode === "first") return item;
    if (item.closest("[data-child-channel], [data-skip-read]")) continue;
    const top =
      tabs && item.closest(".m-thread-panel")
        ? Math.max(tabs.bottom, port.top)
        : port.top;
    if (!visiblePost(bounds, top, bottom)) continue;
    // A saved label or the excerpt on a mirrored reply can fill the
    // exposed part of the row before any of the message is readable.
    const body = item
      .querySelector(".m-post-content .m-body")
      ?.getBoundingClientRect();
    if (!body?.height || body.top < bottom) return item;
  }
}

type ReadScope = {
  kind: "thread" | "channel";
  id: string;
  keys?: string[];
  enabled: boolean;
};

/** Re-sample the visible row after scrolling has settled, including keyboard resizes. */
export function useVisibleRead(
  el: RefObject<HTMLDivElement | null>,
  scope: ReadScope,
  last?: string,
) {
  const { api, screens, entryId } = useApp(),
    cache = useQueryClient();
  const previous = useRef<{ id: string; keys: string[] } | undefined>(
    undefined,
  );
  const stopped = useRef(false);
  const signature = scope.keys?.join(",");
  const { kind, id, enabled } = scope;
  useLayoutEffect(() => {
    previous.current = undefined;
    stopped.current = false;
    if (kind !== "channel") return;
    const screen = screens.get(entryId) ?? new Map<string, unknown>();
    if (screen.get(channelKey) !== id) screen.delete(manualUnread);
    screen.set(channelKey, id);
    screens.set(entryId, screen);
  }, [screens, entryId, kind, id]);
  useEffect(() => {
    const port = el.current;
    if (!port || !enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function mark() {
      if (
        !port ||
        !isForeground() ||
        !document.hasFocus() ||
        stopped.current ||
        (kind === "channel" &&
          screens.get(entryId)?.get(manualUnread) === id) ||
        document.querySelector("dialog[open]") ||
        !port.isConnected
      )
        return;
      const item = postAt(port, "last");
      const row = item?.dataset.post;
      if (!row) return;
      const keys = signature ? signature.split(",") : [];
      if (
        previous.current?.id === row &&
        keys.every((v) => previous.current?.keys.includes(v))
      )
        return;
      const pending = { id: row, keys };
      previous.current = pending;
      try {
        if (kind === "thread")
          await api.call(c.readThread, {
            threadId: id,
            detailNoticeKeys: signature === undefined ? undefined : keys,
            lastVisibleReplyId: id === row ? null : row,
          });
        else await api.call(c.markRead, { channelId: id, threadId: row });
        void cache.invalidateQueries({
          predicate: (q) =>
            q.queryKey[0] === "notes" ||
            [
              c.listChannels.name,
              c.listDirect.name,
              c.followed.name,
              c.getChannel.name,
            ].some((name) => q.queryKey[1] === name),
        });
      } catch {
        if (previous.current === pending) previous.current = undefined;
      }
    }
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => void mark(), 360);
    }
    const resize = new ResizeObserver(schedule);
    resize.observe(port);
    if (port.firstElementChild) resize.observe(port.firstElementChild);
    const remove = observe((event) => {
      if (event.event === "pause") clearTimeout(timer);
      if (event.event === "resume") schedule();
    });
    const sheets = new MutationObserver(schedule);
    const root = port.closest("main")?.parentElement;
    if (root) sheets.observe(root, { childList: true });
    const dock = port.parentElement?.querySelector(":scope > .m-compose");
    if (dock) sheets.observe(dock, { childList: true });
    window.addEventListener("focus", schedule);
    port.addEventListener("scroll", schedule, { passive: true });
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      clearTimeout(timer);
      remove();
      resize.disconnect();
      sheets.disconnect();
      window.removeEventListener("focus", schedule);
      port.removeEventListener("scroll", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [api, cache, el, enabled, kind, id, signature, last, screens, entryId]);
  return () => {
    stopped.current = true;
    if (kind === "channel") pauseChannelReads(screens, id);
  };
}

type Position = {
  top: number;
  height: number;
  extent: number;
  row?: HTMLElement | null;
  offset: number;
};

function position(
  port: HTMLDivElement,
  following: boolean,
  prepend = false,
): Position {
  const top = Math.max(0, port.scrollTop);
  const height = port.clientHeight;
  const extent = port.scrollHeight;
  if (following && !prepend) return { top, height, extent, offset: 0 };
  const box = port.getBoundingClientRect();
  // A single hit test keeps the scroll path independent of history length.
  // While paging explicitly anchor the first row, even under a popover.
  const hit = prepend
    ? postAt(port, "first")
    : document
        .elementFromPoint(
          box.left + box.width / 2,
          box.bottom - Math.min(24, height / 2),
        )
        ?.closest<HTMLElement>("[data-post]");
  const row = hit && port.contains(hit) ? hit : null;
  return {
    top,
    height,
    extent,
    row,
    offset: row ? row.getBoundingClientRect().top - box.top : 0,
  };
}

function reflow(port: HTMLDivElement, before: Position) {
  const height = port.clientHeight;
  const box = port.getBoundingClientRect();
  const row = before.row;
  const shift =
    row && port.contains(row)
      ? row.getBoundingClientRect().top -
        box.top -
        before.offset +
        port.scrollTop -
        before.top
      : 0;
  let next = readingTop(before.top, before.height, height, shift);
  if (
    row &&
    height < before.height &&
    port.nextElementSibling?.matches(".m-jump") &&
    port.contains(row)
  ) {
    const body = row
      .querySelector(".m-post-content .m-body")
      ?.getBoundingClientRect();
    if (body) {
      const gap = box.bottom - body.bottom + next - port.scrollTop;
      if (gap <= 24.5 && body.height + gap <= before.height)
        next -= passageSlack(height, body.height, gap);
    }
  }
  if (Math.abs(next - port.scrollTop) >= 0.5) port.scrollTop = next;
}

// With the keyboard up, keep a strip that only just met the header intact.
// A longer list scrolls it away. Its panel gives the natural (unstuck) edge.
function settleTabs(port: HTMLDivElement, following: boolean) {
  const panel = port.querySelector<HTMLElement>(".m-thread-panel");
  const strip = panel?.previousElementSibling;
  if (!panel || !strip) return;
  const height = strip.getBoundingClientRect().height;
  const offset =
    panel.getBoundingClientRect().top -
    port.getBoundingClientRect().top -
    height;
  port.toggleAttribute(
    "data-tabs-at-edge",
    tabsAtEdge(following, offset, height),
  );
}

// An empty channel can overflow at large text sizes or above the keyboard.
// Follow the first delivery as usual once the outbox has content.
function followingOffset(port: HTMLDivElement) {
  return port.firstElementChild?.matches(
    ".m-channel-stream:has(> [data-fill] + .m-stream-tail:empty)",
  )
    ? 0
    : port.scrollHeight;
}

export function useReadingPosition(
  ready: boolean,
  last: string | undefined,
  start: "top" | "end" | "recording",
  live: readonly TimelinePost[] | undefined,
  target?: string | null,
) {
  const { scroll, entryId, me, screens } = useApp();
  const el = useRef<HTMLDivElement>(null);
  const stick = useRef(false);
  const openingTopics = useRef(false);
  const saved = useRef<Position | undefined>(undefined);
  const composerAnchor = useRef<Position | undefined>(undefined);
  const liveWindow = live !== undefined;
  const previous = useRef<TimelinePost | null | undefined>(undefined);
  const [newer, notify] = useScreenState<string | undefined>(
    "reading.arrival",
    undefined,
  );
  const remember = useCallback(
    (port: HTMLDivElement) => {
      const following = readingEnd(port);
      // Shorter than three enlarged body lines plus both normal edge gaps.
      if (saved.current?.height !== port.clientHeight)
        port.toggleAttribute(
          "data-short-reading",
          port.clientHeight < 3 * 48 + 2 * 24,
        );
      if (stick.current !== following || following) settleTabs(port, following);
      stick.current = following;
      saved.current = position(port, following);
      if (following && !port.querySelector(".m-stream-tail[hidden]"))
        notify(undefined);
    },
    [notify],
  );
  const bottom = useCallback(() => {
    const port = el.current;
    if (port) {
      port.scrollTop = port.scrollHeight;
      remember(port);
    }
  }, [remember]);
  const sync = useCallback(
    (port: HTMLDivElement, scrolled = false) => {
      const before = saved.current;
      if (!before) return;
      const change = readingChange(
        before,
        port,
        stick.current && composerAnchor.current === before,
      );
      // A fresh recording can fit until its first topic replies arrive.
      // Once they settle or the reader moves, use normal scroll anchoring.
      if (openingTopics.current) {
        const atStart = !target && !port.scrollTop && !before.top;
        openingTopics.current =
          atStart && !!port.querySelector('.tx-topic[aria-busy="true"]');
        if (atStart && change === "resize") {
          remember(port);
          return;
        }
      }
      if (change === "none") return;
      if (change === "scroll") {
        if (scrolled) remember(port);
        return;
      }
      // The active edit owns its reveal. In particular an edit of an older
      // message must not be dragged to the tail by the keyboard transition.
      const editing = port.querySelector("[data-editing], [data-edit-saved]");
      if (change === "clamp") {
        if (!editing) port.scrollTop = before.top;
        else if (scrolled) remember(port);
        return;
      }
      if (
        stick.current &&
        (!editing || editing.getAttribute("data-post") === last)
      )
        port.scrollTop = followingOffset(port);
      else if (!editing) reflow(port, before);
      remember(port);
    },
    [last, remember, target],
  );
  function onScroll(port: HTMLDivElement) {
    // Correct a clamp before history paging reads the direction of travel.
    sync(port, true);
  }
  useLayoutEffect(() => {
    const port = el.current;
    const page = port?.parentElement;
    if (!port || !page || !ready || !liveWindow) return;
    // Limit recovery to one composer update. Holding focus alone must never
    // prevent scrolling back, even by less than a line.
    let frame: number | undefined;
    const cancel = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      composerAnchor.current = undefined;
    };
    const capture = (event: Event) => {
      if (!stick.current || frame !== undefined) return;
      const target =
        event.type === "resize" ? document.activeElement : event.target;
      if (
        !(target instanceof Element) ||
        target.closest(".m-compose:not([data-edit])")?.parentElement !== page ||
        saved.current?.top !== port.scrollTop
      )
        return;
      composerAnchor.current = saved.current;
      frame = requestAnimationFrame(() => {
        if (
          composerAnchor.current === saved.current &&
          saved.current?.top !== port.scrollTop
        )
          sync(port);
        composerAnchor.current = undefined;
        frame = undefined;
      });
    };
    const stop = new AbortController();
    const options = { capture: true, passive: true, signal: stop.signal };
    for (const type of [
      "beforeinput",
      "input",
      "compositionupdate",
      "compositionend",
      "click",
      "focusin",
    ])
      page.addEventListener(type, capture, options);
    window.visualViewport?.addEventListener("resize", capture, options);
    for (const type of [
      "pointerdown",
      "touchmove",
      "wheel",
      "keydown",
      "focusin",
    ])
      port.addEventListener(type, cancel, options);
    return () => {
      stop.abort();
      cancel();
    };
  }, [liveWindow, ready, sync]);
  function preserve() {
    const port = el.current;
    if (!port || !saved.current) return;
    saved.current = position(port, stick.current, true);
    stick.current = false;
  }
  useLayoutEffect(() => {
    const port = el.current;
    if (!port) return;
    return () => {
      if (saved.current) {
        scroll.set(entryId, port.scrollTop);
        screens.get(entryId)?.set("reading.following", stick.current);
      }
    };
  }, [scroll, entryId, screens]);
  useLayoutEffect(() => {
    const port = el.current;
    if (!ready || !port) return;
    if (!saved.current) {
      const prior = scroll.get(entryId);
      const focused = target
        ? port.querySelector<HTMLElement>(`[data-post="${CSS.escape(target)}"]`)
        : undefined;
      const marker =
        focused ?? port.querySelector<HTMLElement>("[data-anchor]");
      if (prior !== undefined)
        port.scrollTop = screens.get(entryId)?.get("reading.following")
          ? followingOffset(port)
          : prior;
      else if (start === "recording" && !target) {
        port.scrollTop = 0;
        openingTopics.current = !!port.querySelector(
          '.tx-topic[aria-busy="true"]',
        );
      } else if (marker)
        port.scrollTop +=
          marker.getBoundingClientRect().top -
          port.getBoundingClientRect().top -
          8;
      else if (start === "end") port.scrollTop = followingOffset(port);
      remember(port);
    } else sync(port);
  }, [entryId, scroll, screens, ready, start, remember, sync, target]);
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = live ? (live.at(-1) ?? null) : undefined;
    if (!live || stick.current || newer) return;
    const incoming = liveArrival(live, prior, me.member.id);
    if (incoming) notify(incoming);
  }, [live, me.member.id, newer, notify]);
  useLayoutEffect(() => {
    const port = el.current;
    if (!port || !ready) return;
    const watcher = new ResizeObserver(() => sync(port));
    watcher.observe(port);
    if (port.firstElementChild) watcher.observe(port.firstElementChild);
    return () => watcher.disconnect();
  }, [ready, sync]);
  return {
    el,
    onScroll,
    bottom,
    preserve,
    newer,
    following: () => stick.current,
    remember,
  };
}
