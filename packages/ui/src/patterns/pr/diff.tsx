import type { FileDiffOptions } from "@pierre/diffs/react";
import {
  Alert,
  AlertAction,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@work-system/ui/components/ui/collapsible";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import { formatFileSize } from "@work-system/ui/patterns/files/file-format";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  ChevronDown,
  FileDiff,
  GitCommitHorizontal,
  RotateCwIcon,
  TriangleAlert,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";
import { ChangedFileItem, LineChanges } from "./changed-files";
import {
  type DiffView,
  DiffViewToggle,
  useResponsiveDiffView,
} from "./diff-view";
import { PRSectionMessage } from "./pr-section-message";
import type { ChangedFile } from "./pr-types";

export {
  type DiffView,
  DiffViewToggle,
  type DiffViewToggleProps,
  useResponsiveDiffView,
} from "./diff-view";

/**
 * Colors and fonts for `@pierre/diffs`. Pass it as the `style` of FileDiff,
 * MultiFileDiff, PatchDiff, or CodeView. The values point at the design tokens.
 */
export const diffThemeStyle = {
  "--diffs-font-family": "var(--font-mono)",
  "--diffs-header-font-family": "var(--font-sans)",
  "--diffs-font-size": "var(--text-sm)",
  "--diffs-line-height": "var(--text-sm--line-height)",
  "--diffs-light-bg": "var(--background)",
  "--diffs-light": "var(--foreground)",
  "--diffs-addition-color-override": "var(--success)",
  "--diffs-deletion-color-override": "var(--destructive)",
  "--diffs-fg-number-override": "var(--muted-foreground)",
  "--diffs-bg-separator-override": "var(--muted)",
} as CSSProperties;

/**
 * Display options for `@pierre/diffs` in the Diff section. DiffFile draws the file
 * header, so the library header is off. Only the light theme is designed so far.
 */
export const diffOptions = {
  diffStyle: "unified",
  diffIndicators: "bars",
  hunkSeparators: "line-info",
  lineDiffType: "word",
  overflow: "scroll",
  disableFileHeader: true,
  theme: "pierre-light",
  themeType: "light",
} satisfies FileDiffOptions<unknown, unknown>;

/**
 * ready: the files. loading: skeleton file headers and lines. error: the diff
 * could not be loaded. empty: the pull request changes nothing.
 */
export type DiffSectionState = "ready" | "loading" | "error" | "empty";

export type DiffSectionProps = {
  size?: ThreadSize;
  state?: DiffSectionState;
  /** The member's diff_view preference. Defaults to unified. */
  view?: DiffView;
  /** Called when the member chooses a view in the header. */
  onViewChange?: (view: DiffView) => void;
  /** All changed files, for the count and line totals at the top. */
  files: ChangedFile[];
  /** Every DiffFile is collapsed, so the top button expands them all. */
  allCollapsed?: boolean;
  onToggleAll?: () => void;
  onRetry?: () => void;
  /** New commits arrived. The diff on screen stays until Refresh. */
  newCommits?: boolean;
  onRefresh?: () => void;
  /** Pass the effective diffStyle to each Pierre renderer when offering view selection. */
  children?: ReactNode | ((diffStyle: DiffView) => ReactNode);
  className?: string;
};

/** Body of the Diff section of a pull request thread. Figma: Diff Section. */
export function DiffSection({
  size = "standard",
  state = "ready",
  view = "unified",
  onViewChange,
  files,
  allCollapsed = false,
  onToggleAll,
  onRetry,
  newCommits = false,
  onRefresh,
  children,
  className,
}: DiffSectionProps) {
  const { ref, canSplit, diffStyle } = useResponsiveDiffView(view);
  const countedFiles = files.filter(
    (file) => file.lineCountsAvailable !== false,
  );
  const additions = countedFiles.reduce(
    (total, file) => total + file.additions,
    0,
  );
  const deletions = countedFiles.reduce(
    (total, file) => total + file.deletions,
    0,
  );
  return (
    <div
      ref={ref}
      data-slot="diff-section"
      className={cn(
        "flex min-w-0 flex-col gap-4 py-4",
        threadPaddingX[size],
        className,
      )}
    >
      {newCommits && (
        <Alert className="max-w-310.5">
          <GitCommitHorizontal />
          <AlertTitle>New commits were pushed</AlertTitle>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={onRefresh}>
              Refresh
            </Button>
          </AlertAction>
        </Alert>
      )}
      {state === "ready" && (
        <div
          data-slot="diff-section-header"
          className="flex max-w-310.5 items-center gap-2"
        >
          <span className="text-sm font-medium">
            {files.length === 1
              ? "1 file changed"
              : `${files.length} files changed`}
          </span>
          {(countedFiles.length > 0 || files.length === 0) && (
            <LineChanges additions={additions} deletions={deletions} />
          )}
          <div className="ml-auto flex items-center gap-2">
            {canSplit && onViewChange && (
              <DiffViewToggle value={view} onValueChange={onViewChange} />
            )}
            <Button variant="ghost" size="xs" onClick={onToggleAll}>
              {allCollapsed ? "Expand all" : "Collapse all"}
            </Button>
          </div>
        </div>
      )}
      {state === "ready" &&
        (typeof children === "function" ? children(diffStyle) : children)}
      {state === "loading" && <DiffFileSkeleton />}
      {state === "error" && (
        <PRSectionMessage
          icon={TriangleAlert}
          title="Couldn't load the diff"
          action={
            <Button variant="outline" onClick={onRetry}>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          }
        />
      )}
      {state === "empty" && (
        <PRSectionMessage icon={FileDiff} title="No changes" />
      )}
    </div>
  );
}

// Widths of the skeleton code lines, from long to short like real code.
const skeletonLines = ["w-3/5", "w-2/5", "w-4/5", "w-1/3", "w-1/2", "w-2/3"];

function DiffFileSkeleton() {
  return (
    <div
      aria-busy="true"
      className="flex w-full max-w-310.5 flex-col rounded-lg border"
    >
      <div className="flex h-11 items-center gap-2 border-b px-3">
        <Skeleton className="size-4" />
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-3 w-56" />
      </div>
      <div className="flex flex-col gap-2 p-4">
        {skeletonLines.map((width) => (
          <Skeleton key={width} className={cn("h-4", width)} />
        ))}
      </div>
    </div>
  );
}

export type DiffFileProps = {
  file: ChangedFile;
  /**
   * Changed lines of a Summary fragment, shown in the header as "Lines 12–30".
   * Equal start and end show "Line 12".
   */
  lines?: { start: number; end: number };
  /** Whether the diff is shown. Uncontrolled files use defaultOpen. */
  open?: boolean;
  /** Files start open in the Diff section and collapsed in the Summary section. */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Opens the file at its position in the Diff section. Summary fragments use it. */
  onOpenFile?: (path: string) => void;
  /** Link to the file on GitHub, shown when the diff is not available. */
  githubUrl?: string;
  /**
   * A text file too large for GitHub on a device without a local folder (PT-07,
   * D-44): Link local folder opens the LF-04 Dialog.
   */
  onLinkLocalFolder?: () => void;
  /** True when the displayed revision confirms the file is binary. */
  isBinary?: boolean;
  /**
   * Byte sizes of a binary file before and after, shown beside "Binary file
   * changed" in the local change diff (03, 07 CF-16). Added and Deleted have one side.
   */
  byteSize?: { before?: number; after?: number };
  /**
   * Before and After of a custom file (07 CF-16): FileChangePreview under the
   * header. It stays visible while the inner diffs are collapsed. A file whose
   * Preview pair is its whole diff (CF-22) passes it as children instead.
   */
  preview?: ReactNode;
  /**
   * A diff of `@pierre/diffs` rendered with diffOptions and diffThemeStyle. Leave
   * it out when GitHub provides no content, such as binary files or very large changes.
   */
  children?: ReactNode;
  className?: string;
};

function linesLabel(lines: { start: number; end: number }) {
  if (lines.start === lines.end) {
    return `Line ${lines.start}`;
  }
  return `Lines ${lines.start}–${lines.end}`;
}

function binaryLabel(byteSize: DiffFileProps["byteSize"]) {
  const sizes = [byteSize?.before, byteSize?.after]
    .filter((size) => size !== undefined)
    .map(formatFileSize);
  if (sizes.length === 0) return "Binary file changed";
  return `Binary file changed · ${sizes.join(" → ")}`;
}

/**
 * The diff of one file under a header that repeats its row in Changed Files,
 * with a button that collapses the diff. The header stays at the top while the
 * file scrolls. Figma: Diff File.
 */
export function DiffFile({
  file,
  lines,
  open,
  defaultOpen = true,
  onOpenChange,
  onOpenFile,
  githubUrl,
  onLinkLocalFolder,
  isBinary,
  byteSize,
  preview,
  children,
  className,
}: DiffFileProps) {
  const [expanded, setExpanded] = useState(defaultOpen);
  const shown = open ?? expanded;
  return (
    <Collapsible
      open={shown}
      onOpenChange={(next) => {
        setExpanded(next);
        onOpenChange?.(next);
      }}
      render={<section aria-label={file.path} />}
      data-slot="diff-file"
      className={cn(
        "group/diff-file w-full max-w-310.5 rounded-lg border",
        className,
      )}
    >
      <ChangedFileItem
        file={isBinary ? { ...file, lineCountsAvailable: false } : file}
        onSelect={onOpenFile}
        location={lines === undefined ? undefined : linesLabel(lines)}
        className={cn(
          "sticky top-0 z-10 bg-background group-data-open/diff-file:rounded-b-none group-data-open/diff-file:border-b-border",
          preview !== undefined && "rounded-b-none border-b-border",
        )}
        trailing={
          <CollapsibleTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`${shown ? "Collapse" : "Expand"} ${file.path}`}
                className="relative z-10"
              />
            }
          >
            <ChevronDown className="transition-transform group-data-closed/diff-file:-rotate-90" />
          </CollapsibleTrigger>
        }
      />
      {preview !== undefined && (
        <div
          data-slot="diff-file-preview"
          className="group-data-open/diff-file:border-b"
        >
          {preview}
        </div>
      )}
      <CollapsibleContent
        data-slot="diff-file-body"
        className="overflow-hidden rounded-b-lg"
      >
        {children ?? (
          <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
            {isBinary === true ? binaryLabel(byteSize) : "Diff not available"}
            {githubUrl !== undefined && (
              <Button
                variant="link"
                size="sm"
                render={<a href={githubUrl} target="_blank" rel="noreferrer" />}
              >
                Open in GitHub
              </Button>
            )}
            {isBinary !== true && onLinkLocalFolder !== undefined && (
              <Button variant="link" size="sm" onClick={onLinkLocalFolder}>
                Link local folder
              </Button>
            )}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

export type DiffCommentThreadProps = {
  /** ThreadRow elements of the thread patterns in the compact size, oldest first. */
  children: ReactNode;
  /** Composer for a reply to the comment thread. */
  reply?: ReactNode;
  className?: string;
};

/**
 * Comments on a line of a diff. Return it from renderAnnotation of `@pierre/diffs`.
 * Figma: Diff Comment Thread.
 */
export function DiffCommentThread({
  children,
  reply,
  className,
}: DiffCommentThreadProps) {
  return (
    <div
      data-slot="diff-comment-thread"
      className={cn(
        "mx-4 my-2 flex flex-col divide-y overflow-hidden rounded-lg border bg-background font-sans",
        className,
      )}
    >
      {children}
      {reply}
    </div>
  );
}
