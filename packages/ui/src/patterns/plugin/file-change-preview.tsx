import { Button } from "@work-system/ui/components/ui/button";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import type { OpenMenuFrame } from "@work-system/ui/shell/open-menu-items";
import type { ReactNode } from "react";
import { ChipActivation } from "./app-chip";
import type { PluginIdentity } from "./plugin-types";
import { type PluginWidgetContent, WidgetState } from "./plugin-widget";

/** What one version shows in a diff (07 CF-16, CF-22). */
export type FileChangePreviewContent =
  | PluginWidgetContent
  /** The version is over the source's size limit (06 FV-01, CF-09). */
  | { state: "too-large" }
  /** The type has no Preview (P-060): a FileEmbedChip that opens the compare tab (PD-56). */
  | { state: "chip"; chip: ReactNode };

export type FileChangePreviewSide = {
  content: FileChangePreviewContent;
  /** The read-only Preview iframe of this version, from the default File's installation (PW-01). */
  view?: ReactNode;
  /** The last size-changed height of this Preview in this frame. */
  lastReportedHeight?: number;
};

export type FileChangePreviewProps = {
  /** The installation of the default File for the file's type. */
  plugin: PluginIdentity;
  /** The merge base in a PR, or the last commit of the current branch. Leave it out for Added. */
  before?: FileChangePreviewSide;
  /** The PR head, or the working copy. Leave it out for Deleted. */
  after?: FileChangePreviewSide;
  /**
   * This device has no local folder for the project and the server can't
   * preview the file: one line replaces both Previews (07 CF-26, PD-64).
   */
  needsLocalFolder?: boolean;
  /** Opens the 03 LF-04 Dialog from the needsLocalFolder line. */
  onLinkFolder?: () => void;
  /** Where the diff is, for the long press (02 S-64). */
  frame: OpenMenuFrame;
  /**
   * A Preview was clicked. Open the compare tab (CF-21) like a link (02 S-61),
   * or the only version for Added and Deleted (PD-57).
   */
  onOpen: (target: "default" | "background") => void;
  /** Resolve the S-64 long-press preference, as for a link. */
  onLongPress: () => void;
  className?: string;
};

/**
 * Before and After of a changed file, each in its type's Preview, under the
 * file's header in the PR Diff section and the local change diff (07 커스텀
 * 파일과 일반 파일의 변경 비교). Side by side from 900px, stacked below. Added
 * and Deleted keep their one version in its column, as a split diff does.
 */
export function FileChangePreview({
  before,
  after,
  needsLocalFolder = false,
  onLinkFolder,
  className,
  ...props
}: FileChangePreviewProps) {
  const openLabel =
    before && after ? "Compare Before and After" : "Open this version";

  if (needsLocalFolder)
    return (
      <div
        data-slot="file-change-preview"
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-2 p-3",
          className,
        )}
      >
        <p className="text-sm text-muted-foreground">
          Link a local folder to preview this file.
        </p>
        <Button variant="outline" size="sm" onClick={onLinkFolder}>
          Link local folder
        </Button>
      </div>
    );

  return (
    <div
      data-slot="file-change-preview"
      className={cn("@container/file-change", className)}
    >
      <div className="grid gap-3 p-3 @min-[900px]/file-change:grid-cols-2">
        {before && (
          <div className="flex min-w-0 flex-col gap-1.5 @min-[900px]/file-change:col-start-1">
            <SideLabel>Before</SideLabel>
            <SideBody
              {...props}
              side={before}
              openLabel={`${openLabel}: Before`}
            />
          </div>
        )}
        {after && (
          <div className="flex min-w-0 flex-col gap-1.5 @min-[900px]/file-change:col-start-2">
            <SideLabel>After</SideLabel>
            <SideBody
              {...props}
              side={after}
              openLabel={`${openLabel}: After`}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function SideLabel({ children }: { children: ReactNode }) {
  return (
    <p className="text-xs font-medium text-muted-foreground">{children}</p>
  );
}

function SideBody({
  plugin,
  side,
  frame,
  openLabel,
  onOpen,
  onLongPress,
}: Omit<FileChangePreviewProps, "before" | "after" | "className"> & {
  side: FileChangePreviewSide;
  openLabel: string;
}) {
  const { content } = side;
  switch (content.state) {
    case "chip":
      return (
        <div className="flex min-h-12 items-center rounded-lg border px-3">
          {content.chip}
        </div>
      );
    case "too-large":
      return (
        <p className="flex min-h-12 items-center rounded-lg border px-3 text-sm text-muted-foreground">
          This file is too large to preview
        </p>
      );
    case "loading":
    case "ready":
      break;
    default:
      return (
        <div className="rounded-lg border">
          <WidgetState name={plugin.displayName} content={content} />
        </div>
      );
  }

  const loading = content.state === "loading";
  const reportedHeight = loading ? undefined : content.height;
  return (
    <div
      data-slot="file-change-preview-viewport"
      aria-busy={loading || undefined}
      className="relative box-content overflow-hidden rounded-lg border"
      style={{ height: reportedHeight ?? side.lastReportedHeight ?? 120 }}
    >
      {/* The Preview is read only here. A click opens the versions instead. */}
      <div
        inert
        className={cn("absolute inset-0 *:size-full", loading && "invisible")}
      >
        {side.view}
      </div>
      {loading ? (
        <Skeleton className="absolute inset-0 rounded-none" />
      ) : (
        <ChipActivation frame={frame} onOpen={onOpen} onLongPress={onLongPress}>
          <button
            type="button"
            aria-label={openLabel}
            className="absolute inset-0 cursor-pointer rounded-lg outline-hidden transition-colors hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset"
          />
        </ChipActivation>
      )}
    </div>
  );
}
