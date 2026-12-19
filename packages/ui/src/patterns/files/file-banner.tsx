import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { GitBranchIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * The host supplies active conflicts (FE-10), save failures (FE-11/PE-11),
 * branch guidance (FB-03) and plugin updates (PA-07).
 */
export type FileBanner =
  | {
      kind: "source-changed";
      /** Both values identify the draft's original working copy. */
      folder?: string;
      branch?: string;
      onResolve: (choice: "keepEditing" | "reload") => void;
    }
  | { kind: "save-failed"; retrying?: boolean }
  | { kind: "changed-on-disk" }
  | { kind: "deleted-on-disk" }
  | {
      kind: "editing-without-issue";
      /** The checked-out branch. */
      branch: string;
      /** Whether that branch is the project's default branch. */
      defaultBranch: boolean;
    }
  | {
      kind: "plugin-release";
      /** The PA-07 update Alert. */
      alert: ReactNode;
    }
  | {
      kind: "plugin-save-failed";
      /** The PE-11 Alert bound to the open frame and its pending edit. */
      alert: ReactNode;
    };

export type FileBannerAction =
  | "try-again"
  | "reload-from-disk"
  | "keep-my-changes"
  | "discard"
  | "choose-issue"
  | "dismiss";

// Resolve the draft's source before comparing bytes or retrying writes.
const priority: Record<FileBanner["kind"], number> = {
  "source-changed": 0,
  "changed-on-disk": 1,
  "deleted-on-disk": 1,
  "plugin-save-failed": 2,
  "save-failed": 3,
  "editing-without-issue": 4,
  "plugin-release": 5,
};

export type FileBannerAreaProps = {
  /** Edge-to-edge editors have no prose column to align with. */
  fullWidth?: boolean;
  /** Every banner that applies. The area shows the first by priority. */
  banners: readonly FileBanner[];
  /** narrow: 16px sides for floating and Drawer tabs. */
  narrow?: boolean;
  onAction?: (action: FileBannerAction) => void;
};

/** The banner place between the file tab header and the body. Empty takes no space. */
export function FileBannerArea({
  fullWidth = false,
  banners,
  narrow = false,
  onAction,
}: FileBannerAreaProps) {
  const banner = [...banners].sort(
    (left, right) => priority[left.kind] - priority[right.kind],
  )[0];
  if (banner === undefined) return null;
  if (fullWidth && banner.kind === "editing-without-issue") {
    return (
      <div
        data-slot="file-banner"
        role="status"
        className="flex shrink-0 items-center gap-3 border-b bg-muted/50 px-4 py-2 text-sm"
      >
        <GitBranchIcon
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
          <span className="min-w-0 flex-1 basis-52 wrap-anywhere">
            {editingMessage(banner)}
          </span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => onAction?.("choose-issue")}
          >
            Choose issue
          </Button>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={() => onAction?.("dismiss")}
        >
          <XIcon />
        </Button>
      </div>
    );
  }

  return (
    <div
      data-slot="file-banner"
      className="@container/file-banner shrink-0 pt-4"
    >
      {/* The same column as the Markdown body, so the banner lines up with the text. */}
      <div
        className={cn(
          "mx-auto w-full max-w-200 @max-[14rem]/file-banner:px-2 @max-[14rem]/file-banner:[&_[data-slot=alert-description]]:col-span-full",
          narrow ? "px-4" : "px-6",
        )}
      >
        <FileBannerAlert banner={banner} onAction={onAction} />
      </div>
    </div>
  );
}

function editingMessage(
  banner: Extract<FileBanner, { kind: "editing-without-issue" }>,
) {
  return banner.defaultBranch
    ? `You're editing on ${banner.branch}. Set a current issue to work on a branch.`
    : `You're editing on ${banner.branch}. Choose an issue to move your changes to its branch.`;
}

function FileBannerAlert({
  banner,
  onAction,
}: {
  banner: FileBanner;
  onAction?: (action: FileBannerAction) => void;
}) {
  if (
    banner.kind === "plugin-release" ||
    banner.kind === "plugin-save-failed"
  ) {
    return banner.alert;
  }

  if (banner.kind === "source-changed") {
    return (
      <Alert>
        <TriangleAlertIcon />
        <AlertTitle className="min-w-0 wrap-anywhere">
          {banner.branch && banner.folder
            ? "Your changes were made on " +
              banner.branch +
              " in " +
              banner.folder +
              "."
            : "The working folder or branch changed."}
        </AlertTitle>
        <AlertDescription className="flex flex-wrap gap-2 pt-1">
          <Button
            variant="outline"
            size="xs"
            className="text-foreground"
            onClick={() => banner.onResolve("keepEditing")}
          >
            Keep editing
          </Button>
          <Button
            variant="outline"
            size="xs"
            className="text-foreground"
            onClick={() => banner.onResolve("reload")}
          >
            Reload from disk
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  function action(name: FileBannerAction, label: string) {
    return (
      <Button
        variant="outline"
        size="xs"
        className="text-foreground"
        onClick={() => onAction?.(name)}
      >
        {label}
      </Button>
    );
  }

  if (banner.kind === "editing-without-issue") {
    return (
      <Alert>
        <GitBranchIcon />
        <AlertTitle>{editingMessage(banner)}</AlertTitle>
        <AlertDescription className="flex flex-wrap gap-2 pt-1">
          {action("choose-issue", "Choose issue")}
        </AlertDescription>
        <AlertAction>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss"
            onClick={() => onAction?.("dismiss")}
          >
            <XIcon />
          </Button>
        </AlertAction>
      </Alert>
    );
  }

  if (banner.kind === "save-failed") {
    return (
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertTitle>Couldn't save your changes.</AlertTitle>
        <AlertDescription className="flex flex-wrap gap-2 pt-1">
          <RetryButton
            size="xs"
            className="text-foreground"
            pending={banner.retrying}
            onClick={() => onAction?.("try-again")}
          />
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert>
      <TriangleAlertIcon />
      <AlertTitle>
        {banner.kind === "changed-on-disk"
          ? "This file changed on disk while you were editing."
          : "This file was deleted on disk."}
      </AlertTitle>
      <AlertDescription className="flex flex-wrap gap-2 pt-1">
        {banner.kind === "changed-on-disk"
          ? action("reload-from-disk", "Reload from disk")
          : null}
        {action("keep-my-changes", "Keep my changes")}
        {banner.kind === "deleted-on-disk" && action("discard", "Discard")}
      </AlertDescription>
    </Alert>
  );
}
