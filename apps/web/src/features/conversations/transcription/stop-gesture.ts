import type { MouseEvent as ReactMouseEvent } from "react";

// Stop disappears while the pointer is still over the composer. Consume only
// the repeated gesture, leaving a distinct Organize click available immediately.
export function protectStopGesture(event?: ReactMouseEvent) {
  if (!event) return;
  const { clientX, clientY, detail } = event;
  const controller = new AbortController();
  const opts = { capture: true, signal: controller.signal };
  const finish = () => controller.abort();
  const cancel = (next: Event) => {
    next.preventDefault();
    next.stopImmediatePropagation();
  };
  if (detail) {
    window.addEventListener(
      "click",
      (next) => {
        if (!next.detail || !(next.target instanceof Element)) return;
        if (
          !next.target.closest(
            '[data-slot="composer"], [data-transcription="organize"]',
          )
        )
          return;
        if (
          Math.hypot(next.clientX - clientX, next.clientY - clientY) <= 24 &&
          (clientX || clientY || next.detail > 1)
        )
          cancel(next);
      },
      opts,
    );
    window.setTimeout(finish, 600);
    return;
  }
  window.addEventListener(
    "keydown",
    (next) => {
      if (next.key !== "Enter" && next.key !== " ") return;
      if (next.repeat) cancel(next);
      else finish();
    },
    opts,
  );
  window.addEventListener("keyup", finish, opts);
  window.addEventListener("blur", finish, opts);
  window.addEventListener("pointerdown", finish, opts);
}
