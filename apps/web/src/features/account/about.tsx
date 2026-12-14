import { useQuery } from "@tanstack/react-query";
import {
  AboutSettings,
  type AppUpdateStatus,
  type ReleaseInfo,
} from "@work-system/ui/screens/settings/about-settings";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { nativeUpdateFields } from "../../native-release";
import { loadedWebRelease, serverInfoQuery } from "../../web-release";
import { Failure, ReadFailure, retryingRead } from "./fields";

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

export function WorkspaceAbout() {
  const info = useQuery(serverInfoQuery());
  // The installed app injects this bridge at document start (#411).
  const bridge = window.workSystemUpdates;
  const [state, setState] = useState<UpdateState>();
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const revision = useRef(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!bridge) return;
    let current = true;
    const started = revision.current;
    function onUpdate(event: Event) {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const result = updateSnapshot.safeParse(event.detail);
      if (!result.success) return;
      revision.current++;
      setBusy(false);
      setState(result.data);
      setError(undefined);
    }
    window.addEventListener("work-system:update-state", onUpdate);
    void bridge.getState().then(
      (snapshot) => {
        if (current && revision.current === started) {
          setState(snapshot);
          setError(undefined);
        }
      },
      () => {
        if (current && revision.current === started)
          setError(
            new Error("Couldn't read the installed app's update status."),
          );
      },
    );
    return () => {
      current = false;
      window.removeEventListener("work-system:update-state", onUpdate);
    };
  }, [bridge, attempt]);

  async function check() {
    if (!bridge || busy) return;
    setError(undefined);
    setBusy(true);
    const started = ++revision.current;
    try {
      const snapshot = await bridge.check();
      if (revision.current === started) setState(snapshot);
    } catch {
      if (revision.current === started)
        setError(new Error("Couldn't check for updates."));
    } finally {
      setBusy(false);
    }
  }
  async function restart() {
    if (!bridge) return;
    const started = revision.current;
    setError(undefined);
    try {
      await bridge.restart();
    } catch {
      // A refused restart is not evidence that installation failed. The
      // native event reports install-error only if replacement really fails.
      if (revision.current === started && state?.status !== "backup-error")
        setError(new Error("Couldn't restart the app."));
    }
  }
  const server = info.data;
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
          (busy ? "checking" : state ? updateStatus[state.status] : undefined)
        }
        failureStage={state?.failureStage ?? undefined}
        failureReason={state?.failureReason ?? undefined}
        onCheckForUpdates={() => void check()}
        retrying={retrying}
        onRetry={async () => {
          if (retrying) return;
          setRetrying(true);
          try {
            if (state?.status === "backup-error") await restart();
            else await check();
          } finally {
            setRetrying(false);
          }
        }}
        onRestart={() => void restart()}
        onDownloadInstaller={async () => {
          if (!bridge) return;
          setError(undefined);
          // The native command opens the installer from the registered server
          // in the system browser. The webview refuses download windows.
          try {
            await bridge.downloadInstaller();
          } catch {
            setError(new Error("Couldn't download the installer."));
          }
        }}
      />
      {(info.isError || retryingRead(info)) && <ReadFailure query={info} />}
      {error && (
        <Failure
          error={error}
          retry={
            state?.status === "ready"
              ? () => void restart()
              : state
                ? () => void check()
                : () => setAttempt((n) => n + 1)
          }
        />
      )}
    </>
  );
}
