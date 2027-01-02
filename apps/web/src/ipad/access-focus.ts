import { useLayoutEffect } from "react";
import { createUuid } from "../uuid.ts";
import { padAction } from "./native.ts";
import { isIPad } from "./platform.ts";

// The login screen lives inside the workspace, Add replaces it, and Update
// is a portal. Never search the mounted workspace behind a chooser or dialog.
const surfaces = {
  account: ".ipad-workspace .ipad-access",
  add: "#root > .ipad-access",
  update: '[data-slot="update-server-address-dialog"]',
};

function available(control: HTMLElement) {
  return (
    control.tabIndex >= 0 &&
    !control.matches(":disabled") &&
    !control.closest(
      '[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]',
    ) &&
    control.getClientRects().length > 0 &&
    getComputedStyle(control).visibility === "visible"
  );
}

export function useTabletAccessFocus(surface: keyof typeof surfaces | null) {
  useLayoutEffect(() => {
    if (!isIPad() || !surface) return;
    const selector = surfaces[surface];
    function destination(current: HTMLElement, reverse: boolean) {
      const root = document.querySelector<HTMLElement>(selector);
      if (
        !root?.querySelector("form") ||
        document.querySelector("#root[data-ipad-retired]")
      )
        return;
      const controls = Array.from(
        root.querySelectorAll<HTMLElement>("input, button, a[href]"),
      ).filter(available);
      if (current === document.body || current === root)
        return controls.at(reverse ? -1 : 0);
      const index = controls.indexOf(current);
      return index === -1 ? undefined : controls[index + (reverse ? -1 : 1)];
    }

    // UIKit may handle Tab before WKWebView sees a keydown. Give the host
    // only this focus turn and the directions that stay inside the form.
    let turn: string | undefined;
    let composing = false;
    function release() {
      if (!turn) return;
      const ended = turn;
      turn = undefined;
      void padAction("accessKeys", { ended }).catch(() => {});
    }
    function arm() {
      release();
      const field = document.activeElement;
      if (
        composing ||
        !(field instanceof HTMLInputElement) ||
        !field.closest(selector)
      )
        return;
      const forward = !!destination(field, false);
      const backward = !!destination(field, true);
      if (!forward && !backward) return;
      turn = createUuid();
      void padAction("accessKeys", { turn, forward, backward }).catch(() => {});
    }
    function nativeTab(event: Event) {
      if (
        !(event instanceof CustomEvent) ||
        !turn ||
        event.detail?.turn !== turn
      )
        return;
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && !composing)
        destination(field, event.detail.backward === true)?.focus();
    }
    function composition(event: CompositionEvent) {
      composing = event.type === "compositionstart";
      arm();
    }
    function blur() {
      composing = false;
      release();
    }
    const tab = (event: KeyboardEvent) => {
      const isTab =
        event.key === "Tab" || event.code === "Tab" || event.keyCode === 9;
      if (
        !isTab ||
        event.defaultPrevented ||
        !event.cancelable ||
        composing ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return;

      const current = document.activeElement;
      if (!(current instanceof HTMLElement) || event.target !== current) return;
      // Leave the boundaries to WebKit or the dialog's focus manager.
      const next = destination(current, event.shiftKey);
      if (!next) return;
      next.focus();
      if (document.activeElement === next) event.preventDefault();
    };
    document.addEventListener("keydown", tab);
    window.addEventListener("work-system:ipad-access-tab", nativeTab);
    document.addEventListener("focusin", arm);
    document.addEventListener("focusout", blur);
    document.addEventListener("compositionstart", composition);
    document.addEventListener("compositionend", composition);
    arm();
    return () => {
      release();
      window.removeEventListener("work-system:ipad-access-tab", nativeTab);
      document.removeEventListener("focusin", arm);
      document.removeEventListener("focusout", blur);
      document.removeEventListener("compositionstart", composition);
      document.removeEventListener("compositionend", composition);
      document.removeEventListener("keydown", tab);
    };
  }, [surface]);
}
