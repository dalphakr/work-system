import { useLayoutEffect, useRef, useState } from "react";
import { appleUI, native, observe, randomId } from "./native";
import { type Tab, tabs } from "./navigation";

export type MenuEntry = {
  title: string;
  image?: string;
  run?: () => void;
  destructive?: boolean;
  selected?: boolean;
  disabled?: boolean;
  children?: MenuEntry[][];
};
type Display = {
  title: string;
  image?: string;
  disabled?: boolean;
  run?: () => void;
  menu?: MenuEntry[][];
};
type NavigationBar = {
  title: string;
  subtitle?: string;
  root?: boolean;
  back?: () => void;
  tap?: () => void;
  action?: Display;
  menu?: MenuEntry[][];
};

function encoded(
  token: string,
  bar: NavigationBar,
  commands: Map<string, () => void>,
) {
  function register(name: string, action?: () => void) {
    if (action) commands.set(name, action);
    return action ? name : undefined;
  }
  function group(groups: MenuEntry[][]): unknown[] {
    return groups
      .map((items) =>
        items.map((entry) => ({
          title: entry.title,
          image: entry.image,
          selected: entry.selected,
          disabled: entry.disabled,
          destructive: entry.destructive,
          key: register(
            `${String(commands.size)}.${entry.title}`,
            entry.disabled ? undefined : entry.run,
          ),
          children: entry.children ? group(entry.children) : undefined,
        })),
      )
      .filter((items) => items.length > 0);
  }
  const { action } = bar;
  return JSON.stringify({
    token,
    title: bar.title,
    subtitle: bar.subtitle,
    root: bar.root,
    back: register("back", bar.back),
    tap: register("tap", bar.tap),
    menu: bar.menu ? group(bar.menu) : undefined,
    action: action
      ? {
          title: action.title,
          image: action.image,
          key: register("action", action.disabled ? undefined : action.run),
          disabled: action.disabled,
          menu: action.menu ? group(action.menu) : undefined,
        }
      : undefined,
  });
}

const menus = new Map<
  string,
  { invoke: (key: string) => void; value: string }
>();
let attached = false;
function listen() {
  if (attached) return;
  attached = true;
  observe((event) => {
    if (
      event.event === "control" &&
      event.token &&
      event.key &&
      !document.querySelector("dialog[open]")
    )
      menus.get(event.token)?.invoke(event.key);
    if (event.event === "insets") {
      const root = document.documentElement.style;
      root.setProperty("--ios-top", `${Math.max(0, event.top ?? 0)}px`);
      root.setProperty("--ios-bottom", `${Math.max(0, event.bottom ?? 0)}px`);
    }
  });
}
function useMenu(bar: NavigationBar | undefined) {
  const [token] = useState(randomId);
  const commands = new Map<string, () => void>();
  const payload = appleUI && bar ? encoded(token, bar, commands) : undefined;
  useLayoutEffect(() => {
    if (!payload) return;
    listen();
    menus.set(token, {
      invoke: (key) => commands.get(key)?.(),
      value: payload,
    });
    return () => {
      menus.delete(token);
    };
  });
  return { token, payload };
}

export function useAppleBar(bar: NavigationBar) {
  const { payload } = useMenu(bar);
  useLayoutEffect(() => {
    if (payload) void native("bar", { bar: payload }).catch(() => {});
  }, [payload]);
}

/** Match the native controls to a single active navigation entry. Never send account credentials in a menu. */
export function useAppleTabs(
  tab: Tab,
  root: boolean,
  badges: Record<Tab, number>,
  choose: (tab: Tab) => void,
  overlay: boolean,
) {
  const current = useRef(choose);
  current.current = choose;
  const state = JSON.stringify({ tab, root, badges, overlay });
  useLayoutEffect(() => {
    if (!appleUI) return;
    listen();
    document.documentElement.dataset.apple = "true";
    const remove = observe((event) => {
      const next = tabs.find((t) => t === event.key);
      if (event.event === "select" && next) current.current(next);
    });
    return () => {
      remove();
      delete document.documentElement.dataset.apple;
      void native("hideBars").catch(() => {});
    };
  }, []);
  useLayoutEffect(() => {
    if (appleUI) void native("tabs", JSON.parse(state)).catch(() => {});
  }, [state]);
}

/** Only send the visible hit regions to UIKit. A held post resolves to the current set of actions. */
let frame = 0,
  count = 0;
function syncRects() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const areas = [];
    if (!document.querySelector("dialog[open]")) {
      for (const item of document.querySelectorAll<HTMLElement>(
        "[data-apple-menu]",
      )) {
        const token = item.dataset.appleMenu;
        const rect = item.getBoundingClientRect();
        const port = item.closest(".m-scroll")?.getBoundingClientRect();
        if (!token || !port) continue;
        const top = Math.max(rect.top, port.top),
          bottom = Math.min(rect.bottom, port.bottom);
        if (bottom <= top) continue;
        const exclude = Array.from(
          item.querySelectorAll(
            "a,input,textarea,button,video,audio,pre,select,img,summary",
          ),
        )
          .filter((node) => !node.closest(".m-byline,.m-avatar"))
          .map((node) => {
            const r = node.getBoundingClientRect();
            return [r.left, r.top, r.width, r.height];
          });
        areas.push({
          token,
          x: rect.left,
          y: top,
          w: rect.width,
          h: bottom - top,
          exclude,
        });
      }
    }
    void native("hitAreas", { areas }).catch(() => {});
  });
}
if (appleUI) {
  Object.assign(window, {
    workSystemContext: (token: string) => menus.get(token)?.value ?? null,
  });
}
export function useAppleContext(title: string, menu?: MenuEntry[][]) {
  const { token, payload } = useMenu(menu ? { title, menu } : undefined);
  useLayoutEffect(() => {
    if (!appleUI || !payload) return;
    if (!count++) {
      document.addEventListener("scroll", syncRects, true);
      window.addEventListener("resize", syncRects);
    }
    syncRects();
    const item = document.querySelector(`[data-apple-menu="${token}"]`);
    const watcher = new ResizeObserver(syncRects);
    if (item) watcher.observe(item);
    return () => {
      watcher.disconnect();
      if (!--count) {
        document.removeEventListener("scroll", syncRects, true);
        window.removeEventListener("resize", syncRects);
      }
      syncRects();
    };
  }, [payload, token]);
  return {
    token: payload ? token : undefined,
    present: (target: Element) => {
      if (!payload) return;
      const { left, top, width, height } = target.getBoundingClientRect();
      void native("presentMenu", {
        bar: payload,
        x: left + width / 2,
        y: top + height / 2,
      }).catch(() => {});
    },
  };
}
