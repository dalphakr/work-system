import { useLayoutEffect } from "react";
import { padAction } from "./native";

const railSelector =
  '.ws-side [data-layout="landscape"] [data-slot="app-list"]';

// WebKit keeps the only interactive rail. UIKit provides its material, in
// the same coordinates as the keyboard-adjusted web view.
export function useAppRail(enabled: boolean) {
  useLayoutEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    const workspace = document.querySelector(".ipad-workspace");
    if (!workspace) return;
    let rail: HTMLElement | null = null;
    let frame = 0;
    let revision = 0;
    let previous = "";
    function publish(geometry: object) {
      const request = ++revision;
      void padAction("appRail", geometry)
        .catch(() => false)
        .then((result) => {
          if (revision === request)
            root.toggleAttribute("data-ipad-glass", result === "glass");
        });
    }
    function measure() {
      frame = 0;
      const next = workspace?.querySelector<HTMLElement>(railSelector) ?? null;
      if (next !== rail) {
        if (rail) resize.unobserve(rail);
        rail = next;
        if (rail) resize.observe(rail);
      }
      const rect = rail?.getBoundingClientRect();
      const geometry =
        rect?.width &&
        rect.height &&
        rect.x >= 0 &&
        !workspace?.hasAttribute("hidden")
          ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
          : {};
      const key = JSON.stringify(geometry);
      if (key === previous) return;
      previous = key;
      publish(geometry);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }
    function sync() {
      previous = "";
      schedule();
    }
    const resize = new ResizeObserver(schedule);
    resize.observe(workspace);
    // The document and its editors change on every keystroke. Only
    // observe sidebar replacements, coverage and workspace visibility.
    const mutations = new MutationObserver(schedule);
    mutations.observe(workspace, { attributeFilter: ["hidden"] });
    const shell = workspace.querySelector(".ws-shell");
    if (shell)
      mutations.observe(shell, {
        attributeFilter: [
          "data-sidebar-overlay",
          "data-sidebar-rail",
          "data-tablet-cover",
        ],
        childList: true,
      });
    const side = shell?.querySelector(".ws-side");
    if (side)
      mutations.observe(side, {
        attributeFilter: ["data-layout"],
        childList: true,
        subtree: true,
      });
    window.addEventListener("resize", schedule);
    window.addEventListener("work-system:ipad-resumed", sync);
    window.addEventListener("work-system:ipad-material", sync);
    workspace.addEventListener("transitionend", schedule);
    measure();
    return () => {
      mutations.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("work-system:ipad-resumed", sync);
      window.removeEventListener("work-system:ipad-material", sync);
      workspace.removeEventListener("transitionend", schedule);
      cancelAnimationFrame(frame);
      revision++;
      root.removeAttribute("data-ipad-glass");
      void padAction("appRail").catch(() => {});
    };
  }, [enabled]);
}
