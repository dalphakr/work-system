import {
  type MouseEvent,
  type PointerEvent,
  useContext,
  useEffect,
  useRef,
} from "react";
import type { ScreenLocation } from "../../feature";
import { FrameNavigation } from "../../location-link";

const interactive = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  "iframe",
  "[contenteditable]",
  "[tabindex]",
  "[role=button]",
  "[role=link]",
  "[role=menuitem]",
  "[data-slot=avatar]",
  "[data-slot=thread-author-name]",
  "[data-slot=thread-header] > [data-slot=thread-timestamp]",
  "audio[controls]",
  "video[controls]",
].join(",");

function interactiveTarget(
  event: MouseEvent<HTMLElement> | PointerEvent<HTMLElement>,
) {
  const { target, currentTarget } = event;
  if (!(target instanceof Element) || !currentTarget.contains(target))
    return true;
  const control = target.closest(interactive);
  return (
    control !== null &&
    control !== currentTarget &&
    currentTarget.contains(control)
  );
}

export function useThreadRowOpen(location: ScreenLocation, enabled: boolean) {
  const frame = useContext(FrameNavigation);
  const press = useRef<{ x: number; y: number; held: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const cancelHold = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      cancelHold();
      press.current = null;
      if (!enabled || interactiveTarget(event)) return;
      press.current = { x: event.clientX, y: event.clientY, held: false };
      if (
        event.button === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        // Keep a hold on selectable text available for selecting/copying.
        !(
          event.target instanceof Element &&
          event.target.closest("[data-slot=thread-body]")
        ) &&
        frame &&
        !frame.drawer
      ) {
        timer.current = window.setTimeout(() => {
          if (!press.current) return;
          press.current.held = true;
          frame.navigate(location, { element: "thread", gesture: "longPress" });
        }, 500);
      }
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (
        press.current &&
        Math.hypot(
          event.clientX - press.current.x,
          event.clientY - press.current.y,
        ) > 6
      )
        cancelHold();
    },
    onPointerUp: cancelHold,
    onPointerCancel() {
      cancelHold();
      press.current = null;
    },
    onPointerLeave: cancelHold,
    onClick(event: MouseEvent<HTMLElement>) {
      const started = press.current;
      press.current = null;
      if (
        !enabled ||
        !frame ||
        event.defaultPrevented ||
        interactiveTarget(event)
      )
        return;
      if (
        started &&
        (started.held ||
          Math.hypot(event.clientX - started.x, event.clientY - started.y) > 6)
      )
        return;
      const selection = event.currentTarget.ownerDocument.getSelection();
      if (
        selection &&
        !selection.isCollapsed &&
        (event.currentTarget.contains(selection.anchorNode) ||
          event.currentTarget.contains(selection.focusNode))
      )
        return;
      frame.navigate(location, {
        element: "thread",
        target: event.metaKey || event.ctrlKey ? "background" : undefined,
      });
    },
    onAuxClick(event: MouseEvent<HTMLElement>) {
      if (
        !enabled ||
        !frame ||
        event.button !== 1 ||
        event.defaultPrevented ||
        interactiveTarget(event)
      )
        return;
      event.preventDefault();
      frame.navigate(location, { element: "thread", target: "background" });
    },
  };
}

export const threadRowGutter =
  "absolute inset-y-0 left-0 z-10 w-4 rounded-sm focus-visible:outline";
