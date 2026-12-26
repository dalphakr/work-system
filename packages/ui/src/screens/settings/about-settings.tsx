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
  onCheckForUpdates?: () => void;
  /** Restart now, after the update is downloaded and its signature checked (R-05). */
  onRestart?: () => void;
  /** Try again, after the download or the signature check failed (R-08). */
  onRetry?: () => void;
  retrying?: boolean;
  /** Download installer from the server, after the app couldn't be replaced (R-08). */
  onDownloadInstaller?: () => void;
}

const updateMessages: Partial<Record<AppUpdateStatus, string>> = {
  "up-to-date": "Work System is up to date",
  ...updateProgress,
  ready: "Update ready",
  "download-failed": "Couldn't download the update.",
  "install-failed":
    "Couldn't install the update. Download the installer and replace the app.",
};

/** Settings › Work System › About (R-09). */
export function AboutSettings({
  appIconUrl,
  app,
  server,
  update,
  failureStage,
  failureReason,
  onCheckForUpdates,
  onRestart,
  onRetry,
  retrying = false,
  onDownloadInstaller,
}: AboutSettingsProps) {
  const message =
    update === "backup-failed"
      ? backupFailureTitle(failureStage)
      : update && updateMessages[update];
  const retryable = update === "download-failed" || update === "backup-failed";
  const retryPending =
    retrying &&
    (retryable ||
      update === "checking" ||
      update === "downloading" ||
      update === "backing-up" ||
      update === "checking-update");
  const failed = retryable || update === "install-failed";
  const showCheck =
    !retryPending &&
    (update === "idle" ||
      update === "checking" ||
      update === "up-to-date" ||
      update === "downloading");
  const progressing =
    update === "downloading" ||
    update === "backing-up" ||
    update === "checking-update";
  return (
    <ItemGroup>
      <Item className="px-0">
        {appIconUrl && (
          <ItemMedia>
            <img className="size-10" src={appIconUrl} alt="Work System" />
          </ItemMedia>
        )}
        <ItemContent className="basis-48">
          <ItemTitle className="text-base">App</ItemTitle>
          <ItemDescription>{releaseText(app)}</ItemDescription>
          {message && (
            <p
              role="status"
              className={cn(
                "flex items-center gap-2 text-sm",
                failed ? "text-destructive" : "text-foreground",
              )}
            >
              {progressing && !retryPending && <Spinner />}
              {message}
            </p>
          )}
          {update === "backup-failed" && failureReason && (
            <ItemDescription className="line-clamp-none wrap-anywhere">
              {failureReason}
            </ItemDescription>
          )}
          {(retryable || retryPending) && (
            <RetryButton
              className="mt-1 self-start"
              size="sm"
              pending={retryPending}
              onClick={onRetry}
            />
          )}
          {update === "install-failed" && (
            <Button
              className="mt-1 self-start"
              variant="outline"
              size="sm"
              onClick={onDownloadInstaller}
            >
              Download installer
            </Button>
          )}
        </ItemContent>
        {(update === "ready" || showCheck) && (
          <ItemActions>
            {update === "ready" ? (
              <Button size="sm" onClick={onRestart}>
                Restart now
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={update === "checking" || update === "downloading"}
                onClick={onCheckForUpdates}
              >
                {update === "checking" && <Spinner />}
                Check for updates
              </Button>
            )}
          </ItemActions>
        )}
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

function releaseText({ version, build }: ReleaseInfo) {
  return `Version ${version} · Build ${build}`;
}
