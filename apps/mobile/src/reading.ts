import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { observe } from "./native";
import { useApp } from "./workspace";

function postAt(el: HTMLDivElement, mode: "first" | "last") {
  const list = el.querySelectorAll<HTMLElement>("[data-post]");
  const port = el.getBoundingClientRect();
  for (let n = 0; n < list.length; n++) {
    const item = list[mode === "first" ? n : list.length - n - 1];
    if (!item) continue;
    const bounds = item.getBoundingClientRect();
    if (bounds.bottom <= port.top || bounds.top >= port.bottom) continue;
    if (
      mode === "last" &&
      (bounds.top + Math.min(28, bounds.height * 0.4) > port.bottom ||
        item.closest("[data-child-channel]"))
    )
      continue;
    return item;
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
  const { api } = useApp(),
    cache = useQueryClient();
  const previous = useRef<{ id: string; keys: string[] } | undefined>(
    undefined,
  );
  const stopped = useRef(false);
  const signature = scope.keys?.join(",");
  const { kind, id, enabled } = scope;
  useEffect(() => {
    const port = el.current;
    if (!port || !enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let paused = false;
    async function mark() {
      if (
        !port ||
        paused ||
        stopped.current ||
        document.hidden ||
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
      if (event.event === "pause") paused = true;
      if (event.event === "resume") {
        paused = false;
        schedule();
      }
    });
    const sheets = new MutationObserver(schedule);
    const root = port.closest("main")?.parentElement;
    if (root) sheets.observe(root, { childList: true });
    port.addEventListener("scroll", schedule, { passive: true });
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      clearTimeout(timer);
      remove();
      resize.disconnect();
      sheets.disconnect();
      port.removeEventListener("scroll", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [api, cache, el, enabled, kind, id, signature, last]);
  return () => {
    stopped.current = true;
  };
}

type PageJump = { id: string; offset: number };

/** Preserve the first visible post while an older page is prepended. Pin only readers already at the end. */
export function useReadingPosition(
  ready: boolean,
  last: string | undefined,
  start: "top" | "end" | "anchor",
  rows: number,
) {
  const { scroll, entryId } = useApp();
  const el = useRef<HTMLDivElement>(null);
  const stick = useRef(false),
    settled = useRef(false);
  const jump = useRef<PageJump | undefined>(undefined);
  const [newer, notify] = useState(false);
  const previous = useRef(last);
  const bottom = useCallback(() => {
    const port = el.current;
    if (port) {
      stick.current = true;
      port.scrollTop = port.scrollHeight;
      notify(false);
    }
  }, []);
  function onScroll(port: HTMLDivElement) {
    if (!settled.current) return;
    stick.current = port.scrollHeight - port.clientHeight - port.scrollTop < 42;
    if (stick.current) notify(false);
  }
  function preserve() {
    const port = el.current;
    if (!port) return;
    const post = postAt(port, "first");
    if (post?.dataset.post)
      jump.current = {
        id: post.dataset.post,
        offset: post.getBoundingClientRect().top,
      };
  }
  useLayoutEffect(() => {
    const port = el.current;
    if (!port) return;
    return () => {
      if (settled.current) scroll.set(entryId, port.scrollTop);
    };
  }, [scroll, entryId]);
  useLayoutEffect(() => {
    const port = el.current;
    if (!ready || !port) return;
    if (!settled.current) {
      const prior = scroll.get(entryId);
      const marker = port.querySelector<HTMLElement>("[data-anchor]");
      if (prior !== undefined) port.scrollTop = prior;
      else if (marker)
        port.scrollTop +=
          marker.getBoundingClientRect().top -
          port.getBoundingClientRect().top -
          8;
      else if (start === "end") bottom();
      settled.current = true;
      onScroll(port);
    } else if (jump.current) {
      const anchor = jump.current;
      const node = Array.from(
        port.querySelectorAll<HTMLElement>("[data-post]"),
      ).find((n) => n.dataset.post === anchor.id);
      if (node)
        port.scrollTop += node.getBoundingClientRect().top - anchor.offset;
      jump.current = undefined;
    } else if (stick.current) bottom();
    else if (previous.current && last && last !== previous.current)
      notify(true);
    previous.current = last;
  }, [entryId, scroll, ready, start, rows, last, bottom]);
  useEffect(() => {
    const port = el.current;
    if (!port || !ready) return;
    const watcher = new ResizeObserver(() => {
      if (stick.current && !jump.current) bottom();
    });
    watcher.observe(port);
    if (port.firstElementChild) watcher.observe(port.firstElementChild);
    return () => watcher.disconnect();
  }, [ready, bottom]);
  return { el, onScroll, bottom, preserve, newer };
}
