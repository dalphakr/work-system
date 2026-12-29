import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
} from "react";
import { isForeground } from "./native";

// Dismissing the keyboard on pointer down can move a post or an outbox
// action before UIKit delivers the click. Navigation will blur the editor.
export function keepDraftFocus(event: ReactMouseEvent<HTMLElement>) {
  const host = event.currentTarget;
  const active = host.ownerDocument.activeElement;
  if (
    event.button === 0 &&
    active?.matches(".m-writing[contenteditable=true]") &&
    active.closest(".m-page") === host.closest(".m-page") &&
    event.target instanceof Element &&
    (event.target.closest("button, a[href]") ||
      (event.target.closest(".m-post:not([data-root]) .m-body") &&
        !event.target.closest(
          "input,video,audio,summary,pre,code,table,details,select,.fr-context",
        )))
  )
    event.preventDefault();
}

export function useHold(
  open: () => void,
  exclude = "a,input,video,audio,textarea,select",
) {
  const point = useRef<{ x: number; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fired = useRef(false);
  const handler = useRef(open);
  handler.current = open;
  const clear = () => {
    clearTimeout(timer.current);
    point.current = null;
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const skip = (target: EventTarget) =>
    target instanceof Element && !!target.closest(exclude);
  return {
    onPointerDown(e: ReactPointerEvent) {
      clear();
      fired.current = false;
      if (e.button !== 0 || skip(e.target) || !e.isPrimary) return;
      const source = e.currentTarget;
      point.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        if (
          !source.isConnected ||
          source.closest("[inert],[hidden]") ||
          !isForeground()
        )
          return;
        const sheet = document.querySelector("dialog[open]");
        if (sheet && !sheet.contains(source)) return;
        fired.current = true;
        handler.current();
        clear();
      }, 490);
    },
    onPointerMove(e: ReactPointerEvent) {
      if (
        point.current &&
        Math.hypot(point.current.x - e.clientX, point.current.y - e.clientY) > 9
      )
        clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    onContextMenu(e: ReactMouseEvent) {
      if (skip(e.target)) return;
      e.preventDefault();
      clear();
      if (!fired.current) open();
      fired.current = true;
    },
    onClickCapture(e: ReactMouseEvent) {
      if (fired.current && e.detail !== 0) {
        fired.current = false;
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
}
