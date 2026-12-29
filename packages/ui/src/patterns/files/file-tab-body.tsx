import { File } from "@pierre/diffs/react";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import { useDeviceFileLabels } from "@work-system/ui/patterns/files/device-labels";
import { diffThemeStyle } from "@work-system/ui/patterns/pr/diff";
import {
  ExternalLinkIcon,
  FolderInputIcon,
  MessageSquareIcon,
  RotateCwIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  type FileBanner,
  type FileBannerAction,
  FileBannerArea,
} from "./file-banner";
import { fileFormatOf, fileNameOf, formatFileSize } from "./file-format";
import type {
  FilesSource,
  FileTreeAction,
  FileTreeTarget,
} from "./files-types";

/**
 * The host reads the file and checks access and size before opening its resolved
 * File view (06 FV-01, 07 CF-06). With no matching File, text and code use the
 * read-only code view and unsupported project files use no-preview.
 */
export type FileTabContent =
  /** Reading the file itself, before the plugin initializes. */
  | { kind: "loading" }
  /** A file read failed. Retry the read with FileTabBody.onRetry. */
  | { kind: "error" }
  | {
      kind: "not-found";
      /** The branch the path was read from. */
      branch: string;
      /** The path's comments have posts (FV-10). */
      hasComments: boolean;
    }
  | { kind: "no-access" }
  | { kind: "too-large"; size: number }
  | { kind: "no-preview"; size: number }
  /**
   * This device has no local folder for the project, and the file is outside
   * what the server previews: custom files, PDF, audio, video, other formats,
   * and files over the server limits (06 FV-14, 07 CF-26). A plugin read that
   * answers `local_folder_required` shows it too. The compare tab shows it in
   * place of both File screens.
   */
  | { kind: "link-folder" }
  | {
      /** @deprecated Compatibility for app consumers until the P-088 acceptance release. */
      kind: "markdown";
      editor: ReactNode;
    }
  | {
      kind: "code";
      contents: string;
      /** Lines of the location (FV-09), from 1. */
      lines?: { start: number; end: number };
    }
  | {
      /**
       * The selected installation's File fills the unpadded slot. Markdown,
       * Media and PDF use the same PluginView as other installations (PA-15).
       * Startup and execution failures retry that view inside PluginView.
       */
      kind: "plugin";
      view: ReactNode;
    };

export type FileTabBodyProps = {
  /** Path from the project root. */
  path: string;
  source: FilesSource;
  content: FileTabContent;
  /** 16px sides for floating and Drawer tabs, 24px otherwise. */
  narrow?: boolean;
  banners?: readonly FileBanner[];
  onBannerAction?: (action: FileBannerAction) => void;
  /** Retries a failed file read. PluginView owns retries for its installation. */
  onRetry?: () => void;
  /** Opens the 03 LF-04 Dialog from link-folder. */
  onLinkFolder?: () => void;
  /** `open-comments`, `open-in-default-app`, and `open-on-github` of the empty states. */
  onAction?: (action: FileTreeAction, target: FileTreeTarget) => void;
};

/** The banner place and the body of a file tab. Put it under FileTabHeader. */
export function FileTabBody({
  path,
  source,
  content,
  narrow = false,
  banners = [],
  onBannerAction,
  onRetry,
  onLinkFolder,
  onAction,
}: FileTabBodyProps) {
  return (
    <div
      data-slot="file-tab-body"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <FileBannerArea
        banners={banners}
        narrow={narrow}
        onAction={onBannerAction}
      />
      <FileView
        path={path}
        source={source}
        content={content}
        narrow={narrow}
        onRetry={onRetry}
        onLinkFolder={onLinkFolder}
        onAction={onAction}
      />
    </div>
  );
}

const markdownColumn = "mx-auto w-full max-w-200 pt-6 pb-24";

function FileView({
  path,
  source,
  content,
  narrow,
  onRetry,
  onLinkFolder,
  onAction,
}: Omit<FileTabBodyProps, "banners" | "onBannerAction"> & { narrow: boolean }) {
  const labels = useDeviceFileLabels();
  const target: FileTreeTarget = { kind: "file", path };
  const paddingX = narrow ? "px-4" : "px-6";

  switch (content.kind) {
    case "loading":
      return fileFormatOf(path) === "markdown" ? (
        <div
          data-slot="file-skeleton"
          aria-busy="true"
          className={cn(markdownColumn, paddingX, "flex flex-col gap-3")}
        >
          <Skeleton className="mb-3 h-8 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      ) : (
        <div
          data-slot="file-skeleton"
          aria-busy="true"
          className="flex min-h-0 flex-1 p-6"
        >
          <Skeleton className="size-full rounded-lg" />
        </div>
      );
    case "error":
      return (
        <FileEmpty title="Couldn't load this file.">
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RotateCwIcon data-icon="inline-start" />
            Try again
          </Button>
        </FileEmpty>
      );
    case "not-found":
      return (
        <FileEmpty
          title="File not found"
          description={`${path} doesn't exist on ${content.branch}.`}
        >
          {content.hasComments && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onAction?.("open-comments", target)}
            >
              <MessageSquareIcon data-icon="inline-start" />
              Open comments
            </Button>
          )}
        </FileEmpty>
      );
    case "no-access":
      // 02 P-09: the screen does not reveal the target's name.
      return (
        <Empty className="min-h-0 flex-1 p-8">
          <EmptyHeader className="max-w-none">
            <EmptyTitle>
              This page doesn't exist or you don't have access.
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      );
    case "too-large":
    case "no-preview":
      return (
        <FileEmpty
          title={
            content.kind === "too-large"
              ? "This file is too large to preview"
              : "No preview available"
          }
          description={`${fileNameOf(path)} · ${formatFileSize(content.size)}`}
        >
          {source === "local" ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onAction?.("open-in-default-app", target)}
            >
              <ExternalLinkIcon data-icon="inline-start" />
              {labels.preview}
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onAction?.("open-on-github", target)}
            >
              <ExternalLinkIcon data-icon="inline-start" />
              Open on GitHub
            </Button>
          )}
        </FileEmpty>
      );
    case "link-folder":
      return (
        <FileEmpty title="Link a local folder to open this file">
          <Button variant="outline" size="sm" onClick={onLinkFolder}>
            <FolderInputIcon data-icon="inline-start" />
            Link local folder
          </Button>
        </FileEmpty>
      );
    case "markdown":
      return (
        <div
          data-slot="file-markdown"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <div className={cn(markdownColumn, paddingX)}>{content.editor}</div>
        </div>
      );
    case "code":
      return (
        <div data-slot="file-code" className="min-h-0 flex-1 overflow-auto">
          <File
            file={{ name: fileNameOf(path), contents: content.contents }}
            selectedLines={content.lines ?? null}
            options={{
              disableFileHeader: true,
              overflow: "scroll",
              theme: "pierre-light",
              themeType: "light",
            }}
            style={diffThemeStyle}
          />
        </div>
      );
    case "plugin":
      return (
        <div data-slot="file-plugin" className="flex min-h-0 flex-1 flex-col">
          {content.view}
        </div>
      );
  }
}

function FileEmpty({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <Empty className="min-h-0 flex-1">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {description && (
          <EmptyDescription className="break-all">
            {description}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}
