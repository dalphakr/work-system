import { useQuery } from "@tanstack/react-query";
import {
  AboutSettings,
  type AppUpdateStatus,
  type ReleaseInfo,
} from "@work-system/ui/screens/settings/about-settings";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { nativeUpdateFields } from "../../native-release";
import { loadedWebRelease, serverInfoQuery } from "../../web-release";
import { ReadFailure, retryingRead } from "./fields";

const release = z.object({ version: z.string(), build: z.string() });
const updateSnapshot = nativeUpdateFields.extend({
  app: release,
  target: release.extend({ installerUrl: z.string() }).nullable(),
});
type UpdateState = z.output<typeof updateSnapshot>;
const updateStatus: Record<UpdateState["status"], AppUpdateStatus> = {
  "up-to-date": "up-to-date",
  checking: "checking",
  downloading: "downloading",
  ready: "ready",
  "download-error": "download-failed",
  "backing-up": "backing-up",
  "checking-update": "checking-update",
  "backup-error": "backup-failed",
  "install-error": "install-failed",
};
const unavailable: ReleaseInfo = {
  version: "Unavailable",
  build: "Unavailable",
};

const requestErrors = {
  getState: "Couldn't read the installed app's update status.",
  check: "Couldn't check for updates.",
  restart: "Couldn't restart the app.",
  downloadInstaller: "Couldn't download the installer.",
};
type UpdateRequest = keyof typeof requestErrors;

export function WorkspaceAbout() {
  const info = useQuery(serverInfoQuery());
  // The installed app injects this bridge at document start (#411).
  const bridge = window.workSystemUpdates;
  const [state, setState] = useState<UpdateState>();
  const [failed, setFailed] = useState<UpdateRequest>();
  const [pending, setPending] = useState<UpdateRequest>();
  const active = useRef<symbol | null>(null);

  const request = useCallback(
    async (operation: UpdateRequest) => {
      if (!bridge || active.current) return;
      const id = Symbol(operation);
      active.current = id;
      setPending(operation);
      let snapshot: UpdateState | undefined;
      let failure: UpdateRequest | undefined;
      try {
        if (operation === "getState" || operation === "check") {
          snapshot = updateSnapshot.parse(await bridge[operation]());
        } else {
          // Both commands require the original click's user activation.
          await bridge[operation]();
        }
      } catch {
        failure = operation;
      }
      // A native event may already have moved on or enabled another request.
      if (active.current !== id) return;
      active.current = null;
      if (snapshot) setState(snapshot);
      setFailed(failure);
      setPending(undefined);
    },
    [bridge],
  );

  useEffect(() => {
    if (!bridge) return;
    function onUpdate(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const result = updateSnapshot.safeParse(event.detail);
      if (!result.success) return;
      active.current = null;
      setPending(undefined);
      setFailed(undefined);
      setState(result.data);
    }
    window.addEventListener("work-system:update-state", onUpdate);
    void request("getState");
    return () => {
      active.current = null;
      window.removeEventListener("work-system:update-state", onUpdate);
    };
  }, [bridge, request]);

  const server = info.data;
  const retry =
    failed ?? (state?.status === "backup-error" ? "restart" : "check");
  // Keep the verified backup or preflight reason if the restart was refused.
  const error =
    failed && !(failed === "restart" && state?.status === "backup-error")
      ? requestErrors[failed]
      : undefined;
  return (
    <>
      <AboutSettings
        appIconUrl="/work-system-mark.svg"
        app={bridge ? (state?.app ?? unavailable) : loadedWebRelease}
        server={{
          version: server?.version ?? unavailable.version,
          build: server?.build ?? unavailable.build,
        }}
        update={
          bridge &&
          (pending === "check"
            ? "checking"
            : state && updateStatus[state.status])
        }
        failureStage={state?.failureStage ?? undefined}
        failureReason={state?.failureReason ?? undefined}
        error={bridge && error}
        retrying={pending !== undefined}
        onCheckForUpdates={() => void request("check")}
        onRetry={() => void request(retry)}
        onRestart={() => void request("restart")}
        onDownloadInstaller={() => void request("downloadInstaller")}
      />
      {(info.isError || retryingRead(info)) && <ReadFailure query={info} />}
    </>
  );
}
