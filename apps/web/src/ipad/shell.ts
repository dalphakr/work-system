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
    narrow: width < 1024 || (split && columns && width < sidebarWidth + splitWidth),
    railFits: width >= railWidth + paneWidth + paneInset,
    sidebarLimit: split && columns ? width - splitWidth : width - paneWidth - paneInset,
    singlePane: split && !columns && height < 740,
  };
}

// WKWebView is pinned to the native safe area and keyboard guide. A smaller
// visual viewport can precede that resize. Never subtract their heights twice.
export function tabletViewport() {
  const visual = window.visualViewport;
  return {
    width: window.innerWidth,
    height: visual?.scale === 1 && visual.height > 0
      ? Math.min(window.innerHeight, visual.height)
      : window.innerHeight,
  };
}

export function useTabletLayout(split: boolean) {
  const [size, setSize] = useState(() => isIPad() ? tabletViewport() : undefined);
  useLayoutEffect(() => {
    if (!isIPad()) return;
    const root = document.documentElement;
    const update = () => {
      const next = tabletViewport();
      root.style.setProperty("--ipad-viewport", `${next.height}px`);
      setSize((prev) => prev?.width === next.width && prev.height === next.height ? prev : next);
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
    tabs: state.tabs.map((item) => item === tab ? { ...item, panes: [item.selected] } : item),
  };
}
