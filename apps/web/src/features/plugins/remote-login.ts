import { pluginCommands as c } from "@work-system/protocol/plugins";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import type { SidebarProps } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";

type Target = z.input<typeof c.connect.input>;
/** Browsers sign in through a popup. The desktop app opens the system browser and has no popup. */
type Attempt = {
  popup?: Window;
  stop: AbortController;
  timer?: number;
  focus?: () => void;
};
function finish(attempt: Attempt) {
  attempt.stop.abort();
  window.clearInterval(attempt.timer);
  attempt.popup?.close();
  if (attempt.focus) window.removeEventListener("focus", attempt.focus);
}

/** The callback and the account-specific inspection determine success. Closing a popup never does. */
export function useRemoteLogin(
  command: SidebarProps["command"],
  target: Target | undefined,
  connected: boolean,
  refresh: () => Promise<boolean>,
) {
  const pending = useRef<Attempt>(undefined);
  const latest = useRef(refresh);
  latest.current = refresh;
  const [error, setError] = useState("");
  const key = target && ("url" in target ? target.url : target.pluginId);
  useEffect(() => {
    setError("");
    return () => {
      const attempt = pending.current;
      pending.current = undefined;
      if (attempt) finish(attempt);
    };
  }, [key]);
  useEffect(() => {
    if (connected && pending.current) {
      finish(pending.current);
      pending.current = undefined;
    }
  }, [connected]);
  async function connect() {
    if (isIPad() || !target) return;
    if (pending.current) {
      const popup = pending.current.popup;
      if (popup && !popup.closed) {
        popup.focus();
        return;
      }
      finish(pending.current);
      pending.current = undefined;
    }
    setError("");
    const external = window.workSystemExternal;
    const popup = external
      ? undefined
      : (window.open("about:blank", "_blank", "popup") ?? undefined);
    if (!external && !popup) {
      setError("Allow pop-ups to connect your account.");
      return;
    }
    if (popup) popup.opener = null;
    const attempt: Attempt = { popup, stop: new AbortController() };
    pending.current = attempt;
    const { signal } = attempt.stop;
    async function closed() {
      window.clearInterval(attempt.timer);
      try {
        await latest.current();
      } catch (e) {
        if (!signal.aborted)
          setError(
            e instanceof Error ? e.message : "Could not check the connection.",
          );
      } finally {
        if (pending.current === attempt) pending.current = undefined;
        finish(attempt);
      }
    }
    try {
      const { authorizationUrl } = await command(c.connect, target, signal);
      signal.throwIfAborted();
      const url = new URL(authorizationUrl);
      if (url.protocol !== "https:" || url.username || url.password)
        throw new Error("Invalid authorization URL.");
      if (!popup) {
        await external?.open(url.href);
        signal.throwIfAborted();
        // Returning from the system browser refocuses the app window.
        attempt.focus = () => {
          void latest.current().then(
            (connected) => {
              if (connected && pending.current === attempt) {
                pending.current = undefined;
                finish(attempt);
              }
            },
            (e) => {
              if (!signal.aborted)
                setError(
                  e instanceof Error
                    ? e.message
                    : "Could not check the connection.",
                );
            },
          );
        };
        window.addEventListener("focus", attempt.focus);
        return;
      }
      if (popup.closed) {
        await closed();
        return;
      }
      popup.location.replace(url.href);
      attempt.timer = window.setInterval(() => {
        if (popup.closed) void closed();
      }, 500);
    } catch (e) {
      if (!signal.aborted)
        setError(e instanceof Error ? e.message : "Could not start sign-in.");
      if (pending.current === attempt) pending.current = undefined;
      finish(attempt);
    }
  }
  return { connect, error };
}
