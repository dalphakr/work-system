import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import type { createToastManager } from "@work-system/ui/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import type { FileBanner } from "@work-system/ui/patterns/files/file-banner";
import {
  FileTabBody,
  type FileTabBodyProps,
  type FileTabContent,
} from "@work-system/ui/patterns/files/file-tab-body";
import type { TabPane } from "@work-system/ui/shell/tab";
import { TriangleAlertIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import {
  type AttachmentStatusContent,
  AttachmentTabStatus,
} from "./plugin-attachment-tab";
import type { PluginIdentity } from "./plugin-types";
import { PluginView, type PluginViewProps } from "./plugin-view";

/** Deliver PB-10 readOnlyNotice to the originating frame. Only an authorized desktop editor can connect a missing folder. */
export function showPluginFileReadOnlyNotice(
  client:
    | { kind: "desktop"; onConnect: () => void }
    | { kind: "runtime-disconnected" | "read-only" },
  manager: Pick<ReturnType<typeof createToastManager>, "add">,
) {
  if (client.kind === "desktop") {
    manager.add({
      id: "plugin-file-read-only",
      title: "Connect a local folder to edit this file",
      actionProps: { children: "Connect", onClick: client.onConnect },
    });
  } else {
    manager.add({
      id: "plugin-file-read-only",
      title:
        client.kind === "read-only"
          ? "Read only"
          : "Restart Work System and try again.",
      actionProps: undefined,
    });
  }
}

export type PluginSourceConflict = {
  /** The source of the unsaved draft before the branch or working folder changed. */
  folder: string;
  branch: string;
  onResolve: (choice: "keepEditing" | "reload") => void;
};

function SourceConflictBanner({
  folder,
  branch,
  onResolve,
}: PluginSourceConflict) {
  return (
    <Alert>
      <TriangleAlertIcon />
      <AlertTitle>
        Your changes were made on {branch} in {folder}.
      </AlertTitle>
      <AlertDescription className="flex flex-wrap gap-2 pt-1">
        <Button
          variant="outline"
          size="xs"
          className="text-foreground"
          onClick={() => onResolve("keepEditing")}
        >
          Keep editing
        </Button>
        <Button
          variant="outline"
          size="xs"
          className="text-foreground"
          onClick={() => onResolve("reload")}
        >
          Reload from disk
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** Callbacks are bound to the host's frozen file, source, base hash and pending revision. */
export type PluginPendingSave = { onDiscard: () => void } & (
  | { fileSync: true; retrying?: boolean; onRetry: () => void }
  | { fileSync: false; retrying?: never; onRetry?: never }
);

export type PluginUnavailableSaveBannerProps = PluginPendingSave & {
  plugin: PluginIdentity;
};

export function PluginUnavailableSaveBanner(
  props: PluginUnavailableSaveBannerProps,
) {
  return (
    <Alert variant="destructive" aria-busy={props.retrying}>
      <TriangleAlertIcon />
      <AlertTitle>
        {props.plugin.displayName} is no longer available. Save your changes to
        keep them.
      </AlertTitle>
      <AlertDescription className="flex flex-wrap gap-2 pt-1">
        {props.fileSync && (
          <Tooltip>
            <TooltipTrigger
              render={
                <RetryButton
                  size="xs"
                  className="text-foreground"
                  pending={props.retrying}
                  onClick={props.onRetry}
                  aria-description="Retry saving your changes"
                />
              }
            />
            <TooltipContent>Retry saving your changes</TooltipContent>
          </Tooltip>
        )}
        <Button
          variant="outline"
          size="xs"
          className="text-foreground"
          disabled={props.retrying}
          onClick={props.onDiscard}
        >
          Discard changes
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The runtime applies frozen inside the existing iframe before accepting further input.
 * It locks the original target, source, hash and pending contents, and leaves the plugin's
 * own save control operable. Only matching writes / completion (or previously accepted
 * writes for legacy views) may finish. DOM events in the parent cannot enforce this.
 */
export type PluginFileInputMode = "editable" | "frozen";

export type PluginFileSaveState =
  | { state: "active"; fileSync: boolean }
  | ({ state: "unavailable" } & PluginPendingSave);

type WritablePluginFile = Omit<FileTabBodyProps, "content" | "source"> &
  Omit<PluginViewProps, "children"> & {
    access: "writable";
    source: "local";
    resource?: "file";
    header?: ReactNode;
    sourceConflict?: PluginSourceConflict;
  } & (
    | {
        save: Extract<PluginFileSaveState, { state: "active" }>;
        children?: ReactNode;
      }
    | {
        save: PluginFileSaveState;
        children: (mode: PluginFileInputMode) => ReactNode;
      }
  );

type ReadOnlyFileContent = Exclude<
  FileTabContent,
  { kind: "markdown" | "no-access" }
>;
type ReadOnlyPluginFile = Pick<
  FileTabBodyProps,
  "path" | "narrow" | "onAction" | "onRetry"
> & {
  access: "read-only";
  /** Only the currently permitted header and persisted contents, including any allowed existing comments. */
  header?: ReactNode;
  /** A readable view can still have a new release (PA-07). */
  banners?: readonly Extract<FileBanner, { kind: "plugin-release" }>[];
  /** Identity of the resolved read-only view/instance. A replacement must not reuse the previous iframe. */
  viewKey: string;
} & (
    | {
        resource: "attachment";
        source: "remote";
        readOnlyContent:
          | AttachmentStatusContent
          | Exclude<
              ReadOnlyFileContent,
              { kind: AttachmentStatusContent["kind"] | "not-found" }
            >;
      }
    | {
        resource: "file";
        source: FileTabBodyProps["source"];
        readOnlyContent: ReadOnlyFileContent;
      }
  );

export type PluginFileTabBodyProps =
  | WritablePluginFile
  | ReadOnlyPluginFile
  | { access: "none"; onGoBack?: () => void; onCloseTab: () => void };

/** Use the same current access for the shell's tab strip, including restored visits (02 P-12). */
export function pluginFileTabPane(
  access: PluginFileTabBodyProps["access"],
  pane: TabPane,
): TabPane {
  if (access === "none") return { title: "Not found", icon: null };
  return access === "read-only" ? { ...pane, unsaved: false } : pane;
}

/**
 * Place the resource header inside this boundary. The host provides current effective access
 * and invalidates old writes, media URLs, subscriptions and history on revocation. For an
 * attachment or another read-only frame it passes the authorized successor immediately.
 */
export function PluginFileTabBody(props: PluginFileTabBodyProps) {
  if (props.access === "none") {
    return (
      <Empty className="min-h-0 flex-1 p-8">
        <EmptyHeader className="max-w-none">
          <EmptyTitle>
            This page doesn't exist or you don't have access.
          </EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <Button
            variant="outline"
            size="sm"
            onClick={props.onGoBack ?? props.onCloseTab}
          >
            {props.onGoBack ? "Go back" : "Close tab"}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  if (props.access === "read-only") {
    const content = props.readOnlyContent;
    if ("onDownload" in content || "onRetry" in content) {
      return (
        <>
          {props.header}
          <AttachmentTabStatus path={props.path} content={content} />
        </>
      );
    }
    return (
      <Fragment key="read-only">
        {props.header}
        <FileTabBody
          key={props.viewKey}
          path={props.path}
          source={props.source}
          narrow={props.narrow}
          content={content}
          banners={props.banners}
          onRetry={props.onRetry}
          onAction={props.onAction}
        />
      </Fragment>
    );
  }
  const {
    access,
    resource,
    header,
    plugin,
    content,
    children,
    onOpenDetails,
    save,
    sourceConflict,
    banners,
    ...file
  } = props;
  const frozen = save.state === "unavailable";
  let fileBanners = banners;
  if (frozen) {
    fileBanners = [
      {
        kind: "plugin-release",
        alert: <PluginUnavailableSaveBanner plugin={plugin} {...save} />,
      },
    ];
  } else if (!save.fileSync) {
    fileBanners = banners?.filter(
      (banner) =>
        banner.kind === "editing-without-issue" ||
        banner.kind === "plugin-release",
    );
  } else if (sourceConflict) {
    fileBanners = [
      ...(banners?.filter((banner) => banner.kind === "save-failed") ?? []),
      {
        kind: "plugin-release",
        alert: <SourceConflictBanner {...sourceConflict} />,
      },
    ];
  }
  return (
    <>
      {header}
      <FileTabBody
        {...file}
        banners={fileBanners}
        content={{
          kind: "plugin",
          view: (
            <PluginView
              plugin={plugin}
              content={frozen ? { state: "ready" } : content}
              onOpenDetails={onOpenDetails}
            >
              {typeof children === "function"
                ? children(frozen ? "frozen" : "editable")
                : children}
            </PluginView>
          ),
        }}
      />
    </>
  );
}
