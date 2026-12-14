import { Badge, type BadgeProps } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import type { LocalChange } from "@work-system/ui/patterns/files/files-types";
import { DiffSection } from "@work-system/ui/patterns/pr/diff";
import {
  type DiffView,
  DiffViewToggle,
  useResponsiveDiffView,
} from "@work-system/ui/patterns/pr/diff-view";
import { PRSectionMessage } from "@work-system/ui/patterns/pr/pr-section-message";
import { FileDiff, RotateCwIcon, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

type ReadyDiffProps = {
  /** The selected file, or the root of a custom file containing several diffs. */
  change: LocalChange;
  view?: DiffView;
  onViewChange: (view: DiffView) => void;
  /**
   * Before (the last commit) and After (the working copy) in the type's
   * Preview: FileChangePreview under the header (07 CF-16, CF-22).
   */
  preview?: ReactNode;
  /**
   * Render all files in order with this style and without a comment gutter.
   * Leave it out for a file whose Preview pair replaces its diff (CF-22).
   */
  children?: (diffStyle: DiffView) => ReactNode;
};

export type LocalChangeDiffProps = {
  /** Shell TabHeader with the project, Local changes, and the selected file. */
  header?: ReactNode;
} & (
  | ({ state?: "ready" } & ReadyDiffProps)
  | { state: "loading" | "empty"; path?: string }
  | { state: "error"; path?: string; onRetry: () => void }
);

// FL-01 uses the same labels and badge variants as the file tab header.
const badges = {
  added: { label: "Added", variant: "green" },
  modified: { label: "Modified", variant: "amber" },
  deleted: { label: "Deleted", variant: "destructive" },
  renamed: { label: "Renamed", variant: "green" },
} satisfies Record<
  LocalChange["status"],
  { label: string; variant: BadgeProps["variant"] }
>;

function ReadyDiff({
  change,
  view,
  onViewChange,
  preview,
  children,
}: ReadyDiffProps) {
  const { ref, canSplit, diffStyle } = useResponsiveDiffView(view);
  const { label, variant } = badges[change.status];
  const path =
    change.status === "renamed" && change.originalPath
      ? `${change.originalPath} → ${change.path}`
      : change.path;

  return (
    <section
      aria-label={change.path}
      className="w-full max-w-310.5 rounded-lg border"
    >
      <header className="flex min-h-11 items-center gap-2 border-b px-3 py-2">
        <FileDiff
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h2 className="min-w-0 wrap-anywhere text-sm font-medium">{path}</h2>
          <Badge variant={variant}>{label}</Badge>
        </div>
        {canSplit && children !== undefined && (
          <DiffViewToggle value={diffStyle} onValueChange={onViewChange} />
        )}
      </header>
      {preview !== undefined && (
        <div
          data-slot="local-change-preview"
          className={cn(children !== undefined && "border-b")}
        >
          {preview}
        </div>
      )}
      <div ref={ref} className="min-w-0 overflow-hidden rounded-b-lg">
        {children?.(diffStyle)}
      </div>
    </section>
  );
}

/** Read-only diff of a local file or custom file (03, Local change diff). */
export function LocalChangeDiff(props: LocalChangeDiffProps) {
  let body: ReactNode;
  switch (props.state) {
    case "loading":
      body = <DiffSection state="loading" files={[]} className="p-0" />;
      break;
    case "empty":
      body = <PRSectionMessage icon={FileDiff} title="No local changes" />;
      break;
    case "error":
      body = (
        <PRSectionMessage
          icon={TriangleAlert}
          title="Couldn't load the changes"
          action={
            <Button variant="outline" onClick={props.onRetry}>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          }
        />
      );
      break;
    default:
      body = <ReadyDiff {...props} />;
  }

  return (
    <div
      data-slot="local-change-diff"
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      {props.header}
      <div className="min-h-0 min-w-0 flex-1 overflow-auto p-4">
        {"path" in props && props.path !== undefined && (
          <p className="mb-2 font-mono text-xs break-all text-muted-foreground">
            {props.path}
          </p>
        )}
        {body}
      </div>
    </div>
  );
}
