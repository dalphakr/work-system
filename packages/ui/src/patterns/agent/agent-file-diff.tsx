import { parsePatchFiles } from "@pierre/diffs";
import { FileDiff as PierreFileDiff } from "@pierre/diffs/react";
import { Badge, type BadgeProps } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import type { LocalChangeStatus } from "@work-system/ui/patterns/files/files-types";
import {
  ChangedFileItem,
  LineChanges,
} from "@work-system/ui/patterns/pr/changed-files";
import {
  DiffFile,
  type DiffFileProps,
  DiffSection,
  type DiffView,
  diffOptions,
  diffThemeStyle,
} from "@work-system/ui/patterns/pr/diff";
import type { ChangedFile } from "@work-system/ui/patterns/pr/pr-types";
import { ArrowRightIcon, Undo2Icon } from "lucide-react";
import { useMemo, useState } from "react";

export interface AgentChangedFile extends ChangedFile {
  /** Omitted for older records that only contain a path and line counts. */
  kind?: LocalChangeStatus;
  /** Older records may omit counts even when no patch is forthcoming. */
  countsUnavailable?: boolean;
  /** Pending and unavailable take precedence over an earlier patch for the same file. */
  patchState?: "pending" | "ready" | "unavailable";
  /** One file's unified diff, including its headers or starting at the first @@ hunk. */
  patch?: string;
}

function countsKnown(file: AgentChangedFile) {
  return file.patchState !== "pending" && !file.countsUnavailable;
}

// Totals are only meaningful once every file has reported both counts.
export function AgentLineChanges({ files }: Pick<AgentFileDiffProps, "files">) {
  if (!files.length || !files.every(countsKnown)) return null;
  return (
    <LineChanges
      additions={files.reduce((sum, file) => sum + file.additions, 0)}
      deletions={files.reduce((sum, file) => sum + file.deletions, 0)}
    />
  );
}

export interface AgentDiffControls {
  /** The same member preference used for pull requests and local changes. */
  view?: DiffView;
  onViewChange?: (view: DiffView) => void;
  /** Opens the file tab at its project-relative path. */
  onOpenFile?: (path: string) => void;
}

export interface AgentFileDiffProps extends AgentDiffControls {
  files: readonly AgentChangedFile[];
}

export interface AgentChangeSummaryProps {
  files: readonly AgentChangedFile[];
  /** Actionable restore feedback from the originating device. */
  restoreUnavailableReason?: string;
  onOpenFile?: (path: string) => void;
  /** Opens Local changes on the device that ran the Agent. */
  onOpenChanges?: () => void;
  /**
   * Opens the restore preview (04 4-14). Pass it only on the device that ran the Agent
   * when the harness left a checkpoint for the run's files.
   */
  onUndoFileChanges?: () => void;
  /** When the run's files were restored, such as "4:27 AM". Replaces Undo file changes. */
  restoredAt?: string;
}

// Measure the space inside the reply or approval card, including in a wide window.
const fileTitleLayout = cn(
  "@container/agent-files [&_[data-slot=item-title]]:max-w-full [&_[data-slot=item-title]>button]:truncate",
  // A vertical request Item surrounds the horizontal changed-file Item.
  // Its compact gap must not collapse the space between file name and folder.
  "[&_[data-slot=changed-file]>[data-slot=item-content]]:gap-x-2",
  "@max-sm/agent-files:[&_[data-slot=item-content]]:grid @max-sm/agent-files:[&_[data-slot=item-content]]:grid-cols-1 @max-sm/agent-files:[&_[data-slot=item-content]]:gap-y-0",
);

// The labels and variants used on file tabs and the local changes screen (FL-01).
const fileKinds: Record<
  LocalChangeStatus,
  { label: string; variant: BadgeProps["variant"] }
> = {
  added: { label: "Added", variant: "green" },
  modified: { label: "Modified", variant: "amber" },
  deleted: { label: "Deleted", variant: "destructive" },
  renamed: { label: "Renamed", variant: "green" },
};

function ChangeKindBadge({ kind }: { kind: LocalChangeStatus }) {
  const { label, variant } = fileKinds[kind];
  return <Badge variant={variant}>{label}</Badge>;
}

function readPatch(path: string, patch?: string) {
  if (!patch) return;
  const source = patch.startsWith("@@ ")
    ? `--- ${JSON.stringify(path)}\n+++ ${JSON.stringify(path)}\n${patch}`
    : patch;
  try {
    const patches = parsePatchFiles(source, { throwOnError: true });
    const files = patches[0]?.files;
    if (patches.length !== 1 || files?.length !== 1) return;
    const diff = files[0];
    return diff?.unifiedLineCount ? diff : undefined;
  } catch {
    // A partial or truncated patch can be replaced by a later harness update.
    return undefined;
  }
}

function AgentDiffFile({
  file,
  open,
  diffStyle,
  onOpenFile,
  onOpenChange,
}: Pick<DiffFileProps, "onOpenFile" | "onOpenChange"> & {
  file: AgentChangedFile;
  open: boolean;
  diffStyle: DiffView;
}) {
  const { path, patch, patchState = "ready", kind } = file;
  const diff = useMemo(
    () => (open && patchState === "ready" ? readPatch(path, patch) : undefined),
    [open, path, patch, patchState],
  );
  return (
    <article
      aria-label={kind && `${fileKinds[kind].label} file ${path}`}
      className="isolate grid w-full max-w-310.5 min-w-0 grid-cols-1"
    >
      <DiffFile
        file={file}
        open={open}
        onOpenChange={onOpenChange}
        onOpenFile={onOpenFile}
        className={cn(
          "col-start-1 row-start-1 min-w-0",
          !countsKnown(file) && "[&_[data-slot=line-changes]]:hidden",
          // In a narrow header the change badge sits above the counts and disclosure.
          kind && [
            "@sm/agent-files:[&>[data-slot=changed-file]]:pr-20",
            "@max-sm/agent-files:[&_[data-slot=item-actions]]:min-w-20 @max-sm/agent-files:[&_[data-slot=item-actions]]:justify-end @max-sm/agent-files:[&_[data-slot=item-actions]]:pt-6",
          ],
        )}
      >
        {patchState === "pending" ? (
          <p
            role="status"
            className="flex items-center gap-2 p-4 text-sm text-muted-foreground"
          >
            <Spinner aria-hidden /> Waiting for diff…
          </p>
        ) : (
          diff && (
            <PierreFileDiff
              fileDiff={diff}
              style={diffThemeStyle}
              options={{
                ...diffOptions,
                diffStyle,
                enableGutterUtility: false,
              }}
            />
          )
        )}
      </DiffFile>
      {kind && (
        // Align with the sticky PR header while leaving its two hit targets intact.
        <div className="pointer-events-none sticky top-0 z-10 col-start-1 row-start-1 flex h-12 items-center self-start justify-self-end px-2.5 @max-sm/agent-files:h-auto @max-sm/agent-files:pt-2">
          <ChangeKindBadge kind={kind} />
        </div>
      )}
    </article>
  );
}

/** Shared by a file-change log entry and a request to approve edits. */
export function AgentFileDiff({
  files,
  view,
  onViewChange,
  onOpenFile,
}: AgentFileDiffProps) {
  const [expanded, setExpanded] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  function isOpen(file: AgentChangedFile) {
    const choice = expanded.get(file.path);
    if (choice !== undefined) return choice;
    if (
      !file.patch ||
      file.patchState === "pending" ||
      file.patchState === "unavailable"
    )
      return true;
    // Text diffs for large changes and deletions start folded, as in PT-07.
    const deleted =
      file.kind === "deleted" ||
      (!file.kind &&
        file.additions === 0 &&
        /^\+\+\+ \/dev\/null(?:\t.*)?\r?$/m.test(file.patch));
    return file.additions + file.deletions <= 400 && !deleted;
  }
  const allCollapsed = files.every((file) => !isOpen(file));
  return (
    <DiffSection
      className={cn(
        "gap-2 p-0 text-foreground [&_[data-slot=diff-section-header]]:flex-wrap",
        fileTitleLayout,
        !files.every(countsKnown) &&
          "[&>[data-slot=diff-section-header]>[data-slot=line-changes]]:hidden",
      )}
      files={[...files]}
      state={files.length ? "ready" : "empty"}
      view={view}
      onViewChange={onViewChange}
      allCollapsed={allCollapsed}
      onToggleAll={() =>
        setExpanded(new Map(files.map((file) => [file.path, allCollapsed])))
      }
    >
      {(diffStyle) =>
        files.map((file) => (
          <AgentDiffFile
            key={file.path}
            file={file}
            open={isOpen(file)}
            diffStyle={diffStyle}
            onOpenFile={onOpenFile}
            onOpenChange={(open) =>
              setExpanded((current) => new Map(current).set(file.path, open))
            }
          />
        ))
      }
    </DiffSection>
  );
}

/** Files changed by the completed run, outside its collapsible work log. */
export function AgentChangeSummary({
  files,
  restoreUnavailableReason,
  onOpenFile,
  onOpenChanges,
  onUndoFileChanges,
  restoredAt,
}: AgentChangeSummaryProps) {
  const hasFiles = files.length > 0;
  if (!hasFiles && !restoreUnavailableReason && !restoredAt) return null;
  const showUndo = onUndoFileChanges && !restoredAt;
  return (
    <section
      aria-label="Files changed"
      data-slot="agent-change-summary"
      className={`flex min-w-0 flex-col rounded-lg border bg-background text-foreground ${fileTitleLayout}`}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 pr-1 pl-3 @max-[348px]/agent-files:gap-x-1">
        {hasFiles && (
          <>
            <span className="text-sm font-medium">
              {files.length === 1
                ? "1 file changed"
                : `${files.length} files changed`}
            </span>
            <AgentLineChanges files={files} />
          </>
        )}
        {(showUndo || onOpenChanges) && (
          <div
            className={cn(
              "ml-auto flex min-w-0 flex-wrap items-center gap-1",
              showUndo &&
                onOpenChanges &&
                "@max-[460px]/agent-files:basis-full @max-[460px]/agent-files:-ml-2",
            )}
          >
            {showUndo && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => onUndoFileChanges()}
              >
                <Undo2Icon aria-hidden /> Undo file changes
              </Button>
            )}
            {onOpenChanges && (
              <Button size="xs" variant="ghost" onClick={() => onOpenChanges()}>
                View local changes <ArrowRightIcon aria-hidden />
              </Button>
            )}
          </div>
        )}
        {restoreUnavailableReason && (
          <p className="min-w-0 basis-full text-sm wrap-anywhere text-muted-foreground">
            {restoreUnavailableReason}
          </p>
        )}
        {restoredAt && (
          <p className="min-w-0 basis-full text-sm text-muted-foreground">
            Files restored · {restoredAt}
          </p>
        )}
      </header>
      {hasFiles && (
        <div className="min-w-0 border-t">
          {files.map((file) => (
            <ChangedFileItem
              key={file.path}
              file={file}
              className={
                countsKnown(file)
                  ? undefined
                  : "[&_[data-slot=line-changes]]:hidden"
              }
              onSelect={onOpenFile}
              trailing={file.kind && <ChangeKindBadge kind={file.kind} />}
            />
          ))}
        </div>
      )}
    </section>
  );
}
