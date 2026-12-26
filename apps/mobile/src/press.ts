import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
} from "react";

export function useHold(
  open: () => void,
  exclude = "a,input,video,audio,textarea,select",
) {
  const point = useRef<{ x: number; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fired = useRef(false);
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
      point.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        fired.current = true;
        open();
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
      if (fired.current) {
        fired.current = false;
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
}
