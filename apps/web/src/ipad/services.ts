import { createUuid } from "../uuid.ts";
import { padAction } from "./native.ts";
import { startTabletNotices, stopTabletNotices } from "./push-status.ts";

function approval(step: "member" | "install" | "create-app") {
  if (!navigator.userActivation.isActive)
    throw Error("Choose a GitHub action to continue.");
  const id = createUuid();
  let ended = false;
  let opened = false;
  let accepted: (() => void) | undefined;
  let timer: number | undefined;
  function close(event: Event) {
    if (!(event instanceof CustomEvent) || event.detail !== id || ended) return;
    // Leave the callback poll one round to read a completed browser consent.
    timer = window.setTimeout(() => accepted?.(), 1600);
  }
  window.addEventListener("work-system:ipad-github-close", close);
  return {
    async open(address: string) {
      if (ended || opened)
        throw new DOMException(
          "GitHub authorization was cancelled.",
          "AbortError",
        );
      opened = true;
      await padAction("github", { id, address, step });
    },
    onDismiss(cancel: () => void) {
      accepted = cancel;
    },
    cancel() {
      if (ended) return;
      ended = true;
      window.removeEventListener("work-system:ipad-github-close", close);
      window.clearTimeout(timer);
      if (opened) void padAction("githubClosed", { id }).catch(() => {});
    },
  };
}

export function installTabletServices() {
  window.workSystemGitHub = {
    begin: () => approval("member"),
    beginAppSetup: approval,
  };
  window.workSystemExternal = {
    async open(address) {
      await padAction("external", { url: address });
    },
  };
  window.workSystemNotifications = {
    start: startTabletNotices,
    permissionStatus: () => padAction("notices.status"),
    requestPermission: () => padAction("notices.permission"),
    async openSettings() {
      if ((await padAction<boolean>("notices.settings")) === false) {
        throw new Error("Couldn't open Settings.");
      }
    },
    async deliver(note) {
      await padAction("notices.deliver", { note });
    },
    onActivate(handler) {
      function open(event: Event) {
        if (event instanceof CustomEvent && typeof event.detail === "string")
          void handler(event.detail);
      }
      window.addEventListener("work-system:ipad-notice", open);
      return () => window.removeEventListener("work-system:ipad-notice", open);
    },
    badge: (count) => padAction("notices.badge", { count }),
    remove: (ids) => padAction("notices.remove", { ids }),
    stop: stopTabletNotices,
  };
}
