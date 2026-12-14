import { Button } from "@work-system/ui/components/ui/button";
import { Progress } from "@work-system/ui/components/ui/progress";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { formatFileSize } from "@work-system/ui/patterns/files/file-format";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import { PaperclipIcon, RotateCwIcon, XIcon } from "lucide-react";
import type * as React from "react";

export function ComposerAttachmentLoading() {
  return (
    <span
      data-slot="attachment-loading"
      role="status"
      contentEditable={false}
      className="inline-flex h-7 max-w-full items-center gap-2 rounded-md border px-2 align-middle text-sm text-muted-foreground"
    >
      <Spinner aria-hidden className="size-4 shrink-0" />
      <span className="truncate">Loading attachment…</span>
    </span>
  );
}

export type ComposerUploadState = "uploading" | "failed" | "expired";

export interface ComposerUploadProps {
  name: string;
  /** Bytes. Shown next to the name while uploading. */
  size: number;
  /**
   * `uploading` shows the progress, `failed` shows `Couldn't upload.` and `Try again`,
   * and `expired` shows `This upload expired.` for an attachment of a saved draft that
   * was cleaned up (v0.1 01 I-18, T-64). Each state keeps the `x` that removes it.
   */
  state: ComposerUploadState;
  /** From 0 to 1. Leave it out while the total is unknown, and a Spinner shows instead. */
  progress?: number;
  onRetry?: () => void;
  /** Cancels the upload while uploading, and removes the attachment otherwise. */
  onRemove?: () => void;
  className?: string;
}

/**
 * One attachment of the post being written, while it is not ready to send (v0.1 01 I-18).
 * It fits the line above the field next to the quote and the row anchor, and the attachment's
 * place in the body.
 */
export function ComposerUpload({
  name,
  size,
  state,
  progress,
  onRetry,
  onRemove,
  className,
}: ComposerUploadProps) {
  return (
    <div
      data-slot="composer-upload"
      data-state={state}
      aria-busy={state === "uploading" || undefined}
      className={cn(
        "flex min-h-7 min-w-0 max-w-full flex-wrap items-center gap-2 rounded-md border px-2 text-sm",
        className,
      )}
    >
      <FileIcon path={name} className="size-4 shrink-0 text-muted-foreground" />
      <span
        className="min-w-0 max-w-full flex-1 basis-16 truncate"
        title={name}
      >
        {name}
      </span>
      {state === "uploading" ? (
        <>
          <span className="shrink-0 text-xs text-muted-foreground">
            {formatFileSize(size)}
          </span>
          {progress === undefined ? (
            <Spinner aria-label={`Uploading ${name}`} className="size-3.5" />
          ) : (
            <Progress
              aria-label={`Uploading ${name}`}
              value={Math.round(progress * 100)}
              className="w-16 shrink-0"
            />
          )}
        </>
      ) : state === "failed" ? (
        <>
          <span role="alert" className="shrink-0 text-destructive">
            Couldn't upload.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={onRetry}
          >
            <RotateCwIcon data-icon="inline-start" />
            Try again
          </Button>
        </>
      ) : (
        <span className="shrink-0 text-destructive">This upload expired.</span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0"
        aria-label={
          state === "uploading" ? `Cancel uploading ${name}` : `Remove ${name}`
        }
        onClick={onRemove}
      >
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}

/** The attachments not ready to send, for the composer's `uploads` slot. */
export function ComposerUploadList({
  className,
  ...props
}: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="composer-upload-list"
      aria-label="Attachments"
      className={cn(
        "flex min-w-0 flex-col divide-y rounded-md border [&_[data-slot=composer-upload]]:border-0",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Covers the frame that holds the composer while files are dragged over it (v0.1 01 I-17).
 * Put it in the frame as its last child; the frame needs `relative`, and a frame with
 * another radius passes it in `className`. It lets the drop through to the frame.
 */
export function ComposerDropOverlay({ className }: { className?: string }) {
  return (
    <div
      data-slot="composer-drop-overlay"
      className={cn(
        "pointer-events-none absolute inset-0 z-50 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-primary/30 bg-background/90 text-sm font-medium",
        className,
      )}
    >
      <PaperclipIcon aria-hidden className="size-5 text-muted-foreground" />
      Drop files to attach
    </div>
  );
}
