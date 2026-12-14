import { useQuery } from "@tanstack/react-query";
import { releaseIdentity } from "@work-system/protocol/account";
import type { AppUpdateReady } from "@work-system/ui/shell/app-update-button";
import type { WorkspaceUpdateScreenProps } from "@work-system/ui/shell/workspace-update-screen";
import { useEffect, useState } from "react";
import { z } from "zod";
import { reportExternalLinkError } from "./external-link-notices";
import { nativeCompatibility } from "./release";
import { serverInfoQuery } from "./web-release";

const nativeUpdateStatus = z.enum([
  "up-to-date",
  "checking",
  "downloading",
  "ready",
  "download-error",
  "backing-up",
  "checking-update",
  "backup-error",
  "install-error",
]);
export const nativeUpdateFields = z.object({
  status: nativeUpdateStatus,
  failureStage: z.enum(["backup", "preflight"]).nullish(),
  failureReason: z.string().nullish(),
});
const snapshot = nativeUpdateFields.extend({
  app: releaseIdentity,
  target: releaseIdentity.extend({ installerUrl: z.string() }).nullable(),
});
export type NativeUpdate = z.infer<typeof snapshot>;
declare global {
  interface Window {
    workSystemUpdates?: {
      getState(): Promise<NativeUpdate>;
      check(reason?: "reconnect"): Promise<NativeUpdate>;
      downloadInstaller(): Promise<void>;
      restart(): Promise<void>;
    };
  }
}

export function useNativeRelease(workspaceName: string) {
  const bridge = window.workSystemUpdates;
  const { data: info } = useQuery(serverInfoQuery());
  const [state, set] = useState<NativeUpdate>();
  useEffect(() => {
    if (!bridge) return;
    let revision = 0;
    const read = (task: Promise<NativeUpdate>) => {
      const request = ++revision;
      void task
        .then((value) => {
          if (request === revision) set(snapshot.parse(value));
        })
        .catch(() => {});
    };
    const updated = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const result = snapshot.safeParse(event.detail);
      if (result.success) {
        revision++;
        set(result.data);
      }
    };
    const check = () => read(bridge.check("reconnect"));
    window.addEventListener("work-system:update-state", updated);
    window.addEventListener("work-system:reconnected", check);
    read(bridge.getState());
    return () => {
      revision++;
      window.removeEventListener("work-system:update-state", updated);
      window.removeEventListener("work-system:reconnected", check);
    };
  }, [bridge]);
  let update: AppUpdateReady | undefined;
  let screen: WorkspaceUpdateScreenProps | undefined;
  if (bridge && state) {
    // The native updater publishes the failure stage. A rejected restart
    // (including cancellation) must not turn a backup failure into an install failure.
    const restart = async () => {
      try {
        await bridge.restart();
      } catch {
        // Keep the current action available for another user-initiated retry.
      }
    };
    const retry = () =>
      void bridge
        .check()
        .catch(() =>
          set((current) =>
            current === state
              ? { ...current, status: "download-error" }
              : current,
          ),
        );
    if (state.status === "ready" && state.target)
      update = {
        version: state.target.version,
        onRestart: restart,
      };
    const compatibility = info && nativeCompatibility(state.app, info);
    if (compatibility === "server")
      screen = { state: "server-update-required" };
    if (compatibility === "client") {
      if (state.status === "backing-up" || state.status === "checking-update") {
        screen = { state: state.status, workspaceName };
      } else if (state.status === "backup-error") {
        screen = {
          state: "backup-failed",
          workspaceName,
          onRetry: restart,
          failureStage: state.failureStage ?? undefined,
          failureReason: state.failureReason ?? undefined,
        };
      } else if (state.status === "install-error" && state.target) {
        screen = {
          state: "install-failed",
          workspaceName,
          // The native command opens the installer in the system browser.
          // The bridge refuses synchronously without a click, so await it.
          onDownloadInstaller: async () => {
            try {
              await bridge.downloadInstaller();
            } catch (cause) {
              reportExternalLinkError(
                typeof cause === "string" && cause
                  ? cause
                  : cause instanceof Error && cause.message
                    ? cause.message
                    : "Couldn't open the installer in your browser.",
                "Couldn't download the installer",
              );
            }
          },
        };
      } else if (
        state.status === "download-error" ||
        state.status === "install-error"
      )
        screen = { state: "download-failed", workspaceName, onRetry: retry };
      else if (update)
        screen = { state: "ready", workspaceName, onRestart: restart };
      else screen = { state: "downloading", workspaceName };
    }
  }
  return { update, screen };
}
