import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Layout } from "./layout";

type Source = { id: string; tab: boolean };
export type TabDrop =
  | { area: "main" | "floating"; before?: string }
  | { area: "split"; side: 0 | 1 }
  | { area: "drawer"; owner: string };

function sourceAt(target: Element): Source | undefined {
  const item = target.closest<HTMLElement>("[data-tab-item]");
  if (item?.dataset.tabItem && !target.closest('button[aria-label^="Close "]'))
    return {
      id: item.dataset.tabItem,
      tab: !item.closest('[data-tab-list="floating"]'),
    };
  if (
    target.closest(
      "button,a,input,textarea,select,[contenteditable=true],[role=button]",
    )
  )
    return;
  const header = target.closest<HTMLElement>(
    "[data-window-drag],[data-frame-menu-header],[data-slot=tab-header],[data-slot=dm-tab-header]",
  );
  const id =
    header?.closest<HTMLElement>("[data-window-drag]")?.dataset.windowDrag ??
    header?.closest<HTMLElement>("[data-pane-id]")?.dataset.paneId;
  return id ? { id, tab: false } : undefined;
}

function dropAt(
  shell: HTMLElement,
  x: number,
  y: number,
  frame?: string,
): TabDrop | undefined {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !shell.contains(hit)) return;
  const list = hit.closest<HTMLElement>("[data-tab-list]");
  if (list) {
    const direction = list.dataset.tabList;
    if (direction === "floating" && !frame) return;
    const tabs = list.querySelector(":scope > [data-tab-scroll]") ?? list;
    if (!tabs.contains(hit)) return { area: "main" };
    const before = Array.from(
      tabs.querySelectorAll<HTMLElement>(":scope > [data-tab-item]"),
    ).find((item) => {
      const box = item.getBoundingClientRect();
      return direction === "vertical"
        ? y < box.top + box.height / 2
        : x < box.left + box.width / 2;
    })?.dataset.tabItem;
    return { area: direction === "floating" ? "floating" : "main", before };
  }
  if (!frame || hit.closest(".ws-floating-position")) return;
  const pane = hit.closest<HTMLElement>("[data-pane-id]");
  const owner = pane?.dataset.paneId;
  if (!pane || !owner) return;
  const rect = pane.getBoundingClientRect();
  if (x >= rect.right - 32) return { area: "drawer", owner };
  const splitSide = pane.dataset.splitSide;
  const vertical =
    pane.parentElement &&
    getComputedStyle(pane.parentElement).flexDirection === "column";
  const second = vertical
    ? y >= rect.top + rect.height / 2
    : x >= rect.left + rect.width / 2;
  return {
    area: "split",
    side: splitSide ? (splitSide === "1" ? 1 : 0) : second ? 1 : 0,
  };
}

export function useTabDrag(
  state: Layout,
  commit: (source: Source, target: TabDrop, frame?: string) => void,
) {
  const pointer = useRef<{
    id: number;
    x: number;
    y: number;
    source: Source;
    frame?: string;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const [preview, setPreview] = useState<{
    frame?: string;
    target?: TabDrop;
  }>();
  function cancel() {
    pointer.current = null;
    setPreview(undefined);
  }
  useEffect(() => {
    function cancelOnEscape(e: KeyboardEvent) {
      if (e.key !== "Escape" || !pointer.current?.moved) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    }
    window.addEventListener("keydown", cancelOnEscape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", cancelOnEscape, true);
      window.removeEventListener("blur", cancel);
    };
  }, []);
  return {
    preview,
    handlers: {
      onPointerDownCapture(e: ReactPointerEvent<HTMLElement>) {
        if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element))
          return;
        suppressClick.current = false;
        const source = sourceAt(e.target);
        if (!source) return;
        const tab = source.tab && state.tabs.find((t) => t.id === source.id);
        const frame = source.tab
          ? tab && tab.panes.length === 1
            ? tab.panes[0]
            : undefined
          : source.id;
        pointer.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          source,
          frame,
          moved: false,
        };
        e.target.setPointerCapture(e.pointerId);
      },
      onPointerMoveCapture(e: ReactPointerEvent<HTMLElement>) {
        const p = pointer.current;
        if (!p || e.pointerId !== p.id) return;
        if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 8)
          return;
        p.moved = true;
        suppressClick.current = true;
        e.preventDefault();
        const target = dropAt(e.currentTarget, e.clientX, e.clientY, p.frame);
        setPreview((old) =>
          old && JSON.stringify(old.target) === JSON.stringify(target)
            ? old
            : { frame: p.frame, target },
        );
      },
      onPointerUpCapture(e: ReactPointerEvent<HTMLElement>) {
        const p = pointer.current;
        if (!p || p.id !== e.pointerId) return;
        const target =
          p.moved && dropAt(e.currentTarget, e.clientX, e.clientY, p.frame);
        cancel();
        if (target) commit(p.source, target, p.frame);
      },
      onPointerCancelCapture(e: ReactPointerEvent<HTMLElement>) {
        if (pointer.current?.id === e.pointerId) cancel();
      },
      onLostPointerCapture(e: ReactPointerEvent<HTMLElement>) {
        if (pointer.current?.id === e.pointerId) cancel();
      },
      onDragStartCapture(e: React.DragEvent<HTMLElement>) {
        if (pointer.current) e.preventDefault();
      },
      onClickCapture(e: React.MouseEvent<HTMLElement>) {
        if (!suppressClick.current || e.detail === 0) return;
        suppressClick.current = false;
        e.preventDefault();
        e.stopPropagation();
      },
    },
  };
}
