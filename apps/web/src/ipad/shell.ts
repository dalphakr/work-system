import { useLayoutEffect, useState } from "react";
import type { Layout, MainTab } from "../layout.ts";
import { isIPad } from "./platform.ts";

const railWidth = 60;
const sidebarWidth = 300;
const paneWidth = 480;
const paneInset = 4;
const divider = 4;
const splitWidth = 2 * paneWidth + divider + paneInset;

export function tabletLayout(width: number, height: number, split: boolean) {
  const portrait = width < 1024 || width <= height;
  const columns = !portrait && width >= railWidth + splitWidth;
  return {
    portrait,
    columns,
    narrow:
      width < 1024 || (split && columns && width < sidebarWidth + splitWidth),
    railFits: width >= railWidth + paneWidth + paneInset,
    sidebarLimit:
      split && columns ? width - splitWidth : width - paneWidth - paneInset,
    singlePane: split && !columns && height < 740,
  };
}

// WKWebView is pinned to the native safe area and keyboard guide. A smaller
// visual viewport can precede that resize. Never subtract their heights twice.
export function tabletViewport() {
  const visual = window.visualViewport;
  return {
    width: window.innerWidth,
    height:
      visual?.scale === 1 && visual.height > 0
        ? Math.min(window.innerHeight, visual.height)
        : window.innerHeight,
  };
}

export function useTabletLayout(split: boolean) {
  const [size, setSize] = useState(() =>
    isIPad() ? tabletViewport() : undefined,
  );
  useLayoutEffect(() => {
    if (!isIPad()) return;
    const root = document.documentElement;
    const update = () => {
      const next = tabletViewport();
      root.style.setProperty("--ipad-viewport", `${next.height}px`);
      setSize((prev) =>
        prev?.width === next.width && prev.height === next.height ? prev : next,
      );
    };
    update();
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      root.style.removeProperty("--ipad-viewport");
    };
  }, []);
  return size && tabletLayout(size.width, size.height, split);
}

// Hidden panes stay mounted. Only the notification readers need the narrower
// view of the layout, so restoring a split never rewrites the stored tab.
export function selectedPaneLayout(state: Layout, tab: MainTab): Layout {
  return {
    ...state,
    tabs: state.tabs.map((item) =>
      item === tab ? { ...item, panes: [item.selected] } : item,
    ),
  };
}

/** Fade only the scroll distance still available beyond an edge. */
export function watchTabletEdges() {
  const horizontal =
    '.ws-tab-scroll, .ws-floats, [role="tablist"][aria-label="Frame"]';
  const vertical = '[data-slot="menu-list"], [data-slot="settings-body"]';
  const cleanup: (() => void)[] = [];
  // Settings mounts in a portal after the workspace commits.
  const ready = requestAnimationFrame(() => {
    for (const el of document.querySelectorAll<HTMLElement>(
      `${horizontal}, ${vertical}`,
    )) {
      const across = el.matches(horizontal);
      const update = () => {
        const start = across ? el.scrollLeft : el.scrollTop;
        const range = across
          ? el.scrollWidth - el.clientWidth
          : el.scrollHeight - el.clientHeight;
        el.style.setProperty(
          "--ipad-fade-start",
          `${Math.max(0, Math.min(across ? 14 : 15, start))}px`,
        );
        el.style.setProperty(
          "--ipad-fade-end",
          `${Math.max(0, Math.min(across ? 22 : 15, range - start))}px`,
        );
      };
      const resize = new ResizeObserver(update);
      const observe = () => {
        resize.disconnect();
        resize.observe(el);
        for (const child of el.children) resize.observe(child);
        update();
      };
      const added = new MutationObserver(observe);
      added.observe(el, { childList: true });
      observe();
      el.addEventListener("scroll", update);
      cleanup.push(() => {
        el.removeEventListener("scroll", update);
        added.disconnect();
        resize.disconnect();
      });
    }
  });
  return () => {
    cancelAnimationFrame(ready);
    for (const stop of cleanup) stop();
  };
}
