import type { BannerPermission } from "@work-system/ui/screens/notifications/device-settings";
import { useCallback, useEffect, useRef, useState } from "react";
import { browserSupportsNotificationSound } from "../../notification-preferences";

function browserStatus(): BannerPermission {
  try {
    if (typeof Notification === "undefined") return "unavailable";
    const status = Notification.permission;
    if (status === "granted" || status === "denied") return status;
    return typeof Notification.requestPermission === "function"
      ? "undecided"
      : "unavailable";
  } catch {
    return "unavailable";
  }
}

export function useBannerPermission() {
  const native = window.workSystemNotifications;
  const [permission, setPermission] = useState<BannerPermission>();
  const [permissionError, setError] = useState<string>();
  const revision = useRef(0);
  const requesting = useRef(false);
  const read = useCallback(
    async (request: boolean) => {
      // A permission sheet can move focus back before the request resolves.
      if (requesting.current) return;
      requesting.current = request;
      const current = ++revision.current;
      try {
        let next: BannerPermission;
        if (native) {
          const status = request
            ? await native.requestPermission?.()
            : await native.permissionStatus?.();
          if (status === "not-determined") next = "undecided";
          else if (status === "denied" || status === "granted") next = status;
          else throw new Error("Unknown notification permission");
        } else if (request && browserStatus() === "undecided") {
          const status = await Notification.requestPermission();
          next = status === "default" ? "undecided" : status;
        } else {
          next = browserStatus();
        }
        if (current !== revision.current) return;
        setPermission(next);
        setError(undefined);
      } catch {
        if (current !== revision.current) return;
        setError(
          request
            ? "Could not request device permission."
            : "Check notification permission in System Settings › Notifications.",
        );
      } finally {
        if (current === revision.current) requesting.current = false;
      }
    },
    [native],
  );

  useEffect(() => {
    const refresh = () => void read(false);
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      revision.current++;
      requesting.current = false;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [read]);

  async function openSystemSettings() {
    try {
      if (!native?.openSettings) throw new Error();
      await native.openSettings();
      setError(undefined);
    } catch {
      setError("Could not open System Settings.");
    }
  }

  return {
    client: native ? ("mac" as const) : ("browser" as const),
    permission,
    permissionError,
    soundAvailable: !!native || browserSupportsNotificationSound(),
    onAllow: () => void read(true),
    onOpenSystemSettings: () => void openSystemSettings(),
  };
}
