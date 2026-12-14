import { Alert, AlertDescription } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  CircleArrowUpIcon,
  type LucideIcon,
  ServerIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  type BackupFailure,
  backupFailureTitle,
  updateProgress,
} from "./update-messages";

export type WorkspaceUpdateScreenProps =
  | { state: "downloading"; workspaceName: string }
  | { state: "backing-up"; workspaceName: string }
  | { state: "checking-update"; workspaceName: string }
  | ({
      state: "backup-failed";
      workspaceName: string;
      onRetry: () => void;
    } & BackupFailure)
  | { state: "ready"; workspaceName: string; onRestart: () => void }
  | { state: "download-failed"; workspaceName: string; onRetry: () => void }
  | {
      state: "install-failed";
      workspaceName: string;
      onDownloadInstaller: () => void;
    }
  | { state: "server-update-required" };

export type FrameUpdateNoticeProps = { onReload: () => void };

/** Replaces the selected workspace's content while its server and client are incompatible. */
export function WorkspaceUpdateScreen(props: WorkspaceUpdateScreenProps) {
  if (props.state === "server-update-required") {
    return (
      <UpdateEmpty
        slot="workspace-update-screen"
        icon={ServerIcon}
        title="This workspace needs a server update"
        description="Ask a workspace admin to update the server."
      />
    );
  }

  const progressing =
    props.state === "downloading" ||
    props.state === "backing-up" ||
    props.state === "checking-update";
  return (
    <UpdateEmpty
      slot="workspace-update-screen"
      title="Update Work System"
      description={`${props.workspaceName} needs a newer version of the app.`}
    >
      {progressing || props.state === "ready" ? (
        <EmptyContent aria-live="polite" aria-atomic="true">
          {progressing ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Spinner
                aria-hidden="true"
                className="motion-reduce:animate-none"
              />
              {updateProgress[props.state]}
            </p>
          ) : (
            <Button type="button" size="sm" onClick={props.onRestart}>
              Restart to update
            </Button>
          )}
        </EmptyContent>
      ) : (
        <EmptyContent>
          <Alert
            variant="destructive"
            className="*:data-[slot=alert-description]:text-destructive"
          >
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription>
              {props.state === "download-failed"
                ? "Couldn't download the update."
                : props.state === "backup-failed"
                  ? backupFailureTitle(props.failureStage)
                  : "Couldn't install the update. Download the installer and replace the app."}
              {props.state === "backup-failed" && props.failureReason && (
                <p>{props.failureReason}</p>
              )}
            </AlertDescription>
          </Alert>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={
              props.state === "install-failed"
                ? props.onDownloadInstaller
                : props.onRetry
            }
          >
            {props.state === "install-failed"
              ? "Download installer"
              : "Try again"}
          </Button>
        </EmptyContent>
      )}
    </UpdateEmpty>
  );
}

/** Replaces only the frame whose screen file could not be loaded after a release. */
export function FrameUpdateNotice({ onReload }: FrameUpdateNoticeProps) {
  return (
    <UpdateEmpty slot="frame-update-notice" title="A new version is available">
      <EmptyContent>
        <Button type="button" variant="outline" size="sm" onClick={onReload}>
          Reload
        </Button>
      </EmptyContent>
    </UpdateEmpty>
  );
}

function UpdateEmpty({
  slot,
  icon: Icon = CircleArrowUpIcon,
  title,
  description,
  children,
}: {
  slot: "workspace-update-screen" | "frame-update-notice";
  icon?: LucideIcon;
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  const Heading = slot === "frame-update-notice" ? "h2" : "h1";
  return (
    <Empty
      data-slot={slot}
      className="h-full min-h-0 justify-center-safe overflow-y-auto"
    >
      <EmptyHeader className="w-full">
        <EmptyMedia variant="icon">
          <Icon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle className="text-base tracking-normal">
          <Heading>{title}</Heading>
        </EmptyTitle>
        {description && (
          <EmptyDescription className="max-w-full wrap-anywhere">
            {description}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {children}
    </Empty>
  );
}
