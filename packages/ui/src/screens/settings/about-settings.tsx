import { Button } from "@work-system/ui/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";

import {
  type BackupFailure,
  backupFailureTitle,
  updateProgress,
} from "@work-system/ui/shell/update-messages";

/** A release of the app or the server (R-01). */
export interface ReleaseInfo {
  version: string;
  /** The first 12 characters of the commit SHA. */
  build: string;
}

/** Check for updates of the installed app (R-04, R-05, R-08, R-09). */
export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "downloading"
  | "ready"
  | "backing-up"
  | "checking-update"
  | "backup-failed"
  | "download-failed"
  | "install-failed";

export interface AboutSettingsProps extends BackupFailure {
  appIconUrl?: string;
  app: ReleaseInfo;
  server: ReleaseInfo;
  /** The installed app only. The browser leaves it out and shows the versions and builds (R-09). */
  update?: AppUpdateStatus;
  /**
   * A request to the installed app failed: reading the update status, checking,
   * restarting or opening the installer. It replaces the status line, and Try again calls onRetry.
   */
  error?: string;
  onCheckForUpdates?: () => void;
  /** Restart now, after the update is downloaded and its signature checked (R-05). */
  onRestart?: () => void;
  /** Try again, after the download, the backup or a request to the installed app failed (R-08). */
  onRetry?: () => void;
  /** Try again is running and the failure has not been replaced by the next step yet. */
  retrying?: boolean;
  /** Open the verified release's installer if app replacement failed (R-08). */
  onDownloadInstaller?: () => void;
}

const statusMessages: Partial<Record<AppUpdateStatus, string>> = {
  "up-to-date": "Work System is up to date",
  ready: "Update ready",
  "download-failed": "Couldn't download the update.",
  "install-failed":
    "Couldn't install the update. Download the installer and replace the app.",
};

/** The action button names the step that is running. */
const stepLabels: Partial<Record<AppUpdateStatus, string>> = {
  checking: "Checking…",
  downloading: "Downloading…",
  "backing-up": "Backing up…",
  "checking-update": "Checking update…",
};

/** The status line announces the running step to screen readers only. */
const stepAnnouncements: Partial<Record<AppUpdateStatus, string>> = {
  checking: "Checking for updates…",
  ...updateProgress,
};

/** Settings › Work System › About (R-09). */
export function AboutSettings({
  appIconUrl,
  app,
  server,
  update,
  error,
  failureStage,
  failureReason,
  onCheckForUpdates,
  onRestart,
  onRetry,
  retrying = false,
  onDownloadInstaller,
}: AboutSettingsProps) {
  const retryable =
    error !== undefined ||
    update === "download-failed" ||
    update === "backup-failed";
  const failed = retryable || update === "install-failed";
  const step = !retryable && update ? stepLabels[update] : undefined;
  const message =
    error ??
    (update === "backup-failed"
      ? backupFailureTitle(failureStage)
      : update && statusMessages[update]);
  const announcement = step && update && stepAnnouncements[update];
  return (
    <ItemGroup>
      <Item className="px-0">
        {appIconUrl && (
          <ItemMedia>
            <img className="size-10" src={appIconUrl} alt="Work System" />
          </ItemMedia>
        )}
        <ItemContent className="basis-48">
          {/* The action stays beside the name and version while the lines below change. */}
          <div className="flex items-center gap-2.5">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <ItemTitle className="text-base">App</ItemTitle>
              <ItemDescription>{releaseText(app)}</ItemDescription>
            </div>
            {(update || error !== undefined) && (
              // Every label keeps at least the width of Check for updates, so the
              // version text wraps the same way in every state.
              <ItemActions className="*:min-w-32">
                <UpdateAction
                  update={update}
                  step={step}
                  retryable={retryable}
                  retrying={retrying}
                  onCheckForUpdates={onCheckForUpdates}
                  onRestart={onRestart}
                  onRetry={onRetry}
                  onDownloadInstaller={onDownloadInstaller}
                />
              </ItemActions>
            )}
          </div>
          <p
            role="status"
            className={cn(
              "text-sm",
              failed ? "text-destructive" : "text-foreground",
              !message && "sr-only",
            )}
          >
            {message ?? announcement}
          </p>
          {update === "backup-failed" &&
            error === undefined &&
            failureReason && (
              <ItemDescription className="line-clamp-none wrap-anywhere">
                {failureReason}
              </ItemDescription>
            )}
        </ItemContent>
      </Item>
      <Separator />
      <Item className="px-0">
        <ItemContent>
          <ItemTitle className="text-base">Server</ItemTitle>
          <ItemDescription>{releaseText(server)}</ItemDescription>
        </ItemContent>
      </Item>
    </ItemGroup>
  );
}

function UpdateAction({
  update,
  step,
  retryable,
  retrying,
  onCheckForUpdates,
  onRestart,
  onRetry,
  onDownloadInstaller,
}: Pick<
  AboutSettingsProps,
  | "update"
  | "onCheckForUpdates"
  | "onRestart"
  | "onRetry"
  | "onDownloadInstaller"
> & { step?: string; retryable: boolean; retrying: boolean }) {
  if (retryable)
    return <RetryButton size="sm" pending={retrying} onClick={onRetry} />;
  if (step) {
    // Backing up and checking the update continue Restart now, so they keep its fill.
    const restarting = update === "backing-up" || update === "checking-update";
    return (
      <Button
        variant={restarting ? "default" : "outline"}
        size="sm"
        disabled
        aria-busy
      >
        <Spinner aria-hidden data-icon="inline-start" />
        {step}
      </Button>
    );
  }
  if (update === "ready")
    return (
      <Button size="sm" onClick={onRestart}>
        Restart now
      </Button>
    );
  if (update === "install-failed")
    return (
      <Button variant="outline" size="sm" onClick={onDownloadInstaller}>
        Download installer
      </Button>
    );
  return (
    <Button variant="outline" size="sm" onClick={onCheckForUpdates}>
      Check for updates
    </Button>
  );
}

function releaseText({ version, build }: ReleaseInfo) {
  return `Version ${version} · Build ${build}`;
}
