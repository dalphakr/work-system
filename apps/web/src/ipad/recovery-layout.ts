import { useLayoutEffect, useRef } from "react";
import { tabletViewport } from "./shell";

function watchScroll(body: HTMLElement, field?: HTMLElement) {
  const fade = () => {
    const remaining = body.scrollHeight - body.clientHeight - body.scrollTop;
    body.style.setProperty(
      "--fade-start",
      `${Math.max(0, Math.min(14, body.scrollTop))}px`,
    );
    body.style.setProperty(
      "--fade-end",
      `${Math.max(0, Math.min(field ? 10 : 14, remaining))}px`,
    );
  };
  // Resize both when the software keyboard appears and when verification
  // inserts an error. Keep the input, reason and trust explanation together.
  const resize = new ResizeObserver(() => {
    if (field && body.scrollHeight > body.clientHeight) {
      const offset =
        field.getBoundingClientRect().top - body.getBoundingClientRect().top;
      body.scrollTop = Math.max(0, body.scrollTop + offset - 10);
    }
    fade();
  });
  resize.observe(body);
  if (field) resize.observe(field);
  else if (body.firstElementChild) resize.observe(body.firstElementChild);
  body.addEventListener("scroll", fade, { passive: true });
  return () => {
    resize.disconnect();
    body.removeEventListener("scroll", fade);
  };
}

export function useRecoveryLayout(
  screen: string,
  dialog: string | undefined,
  updated: number,
) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (screen === "workspace" && !dialog) return;
    const style = document.documentElement.style;
    const resize = () =>
      style.setProperty("--ipad-access-height", `${tabletViewport().height}px`);
    // Inert hides the workspace from focus, but its window shortcuts stay
    // registered while mounted. Let the field and menu handle keys first.
    const stopShortcut = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey) event.stopPropagation();
    };
    document.addEventListener("keydown", stopShortcut);
    resize();
    window.visualViewport?.addEventListener("resize", resize);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("keydown", stopShortcut);
      window.visualViewport?.removeEventListener("resize", resize);
      window.removeEventListener("resize", resize);
      style.removeProperty("--ipad-access-height");
    };
  }, [screen, dialog]);

  useLayoutEffect(() => {
    if (screen !== "choose") return;
    const nav = root.current?.querySelector("nav");
    if (nav) return watchScroll(nav);
  }, [screen]);

  useLayoutEffect(() => {
    if (dialog !== "update-address") return;
    let stop: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      const body = document.querySelector<HTMLElement>(
        '[data-slot="update-server-address-dialog"] [data-slot="dialog-body"]',
      );
      const field = body?.querySelector<HTMLElement>('[data-slot="field"]');
      if (body && field) stop = watchScroll(body, field);
    });
    return () => {
      cancelAnimationFrame(frame);
      stop?.();
    };
  }, [dialog]);

  useLayoutEffect(() => {
    if (screen !== "choose" || dialog || updated < 0) return;
    const row = root.current?.querySelectorAll('nav [role="listitem"]')[
      updated
    ];
    const frame = requestAnimationFrame(() => {
      row?.querySelector("button")?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [dialog, screen, updated]);
  return root;
}
