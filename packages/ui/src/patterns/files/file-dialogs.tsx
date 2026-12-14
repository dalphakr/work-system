import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { CircleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const untitled = "Untitled";

/** FS-02: segments joined by "/", without a leading "/" or empty, ".", and ".." segments. */
export function isProjectPath(path: string) {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export type NewFileDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** New file or New folder. */
  kind: "file" | "folder";
  /** The folder the Dialog opened from, such as `docs`. "" is the project root. */
  folder: string;
  /** The checked-out branch, for the help text. */
  branch: string;
  /** Whether an item already has the path (FL-11). */
  isTaken?: (path: string) => boolean;
  creating?: boolean;
  /** The host's reason for a failed creation attempt (FL-16). */
  error?: string;
  /** The trimmed path. A file without an extension gets `.md` when it is created (FL-11). */
  onCreate?: (path: string) => void;
};

/**
 * New file and New folder (06 Dialog). New file fills in
 * `{folder}/Untitled.md` with `Untitled` selected.
 */
export function NewFileDialog({
  open,
  onOpenChange,
  kind,
  folder,
  branch,
  isTaken,
  creating = false,
  error,
  onCreate,
}: NewFileDialogProps) {
  const prefix = folder === "" ? "" : `${folder}/`;
  const initialPath = kind === "file" ? `${prefix}${untitled}.md` : prefix;
  const [path, setPath] = useState(initialPath);
  const inputRef = useRef<HTMLInputElement>(null);

  // Each opening starts from the folder it opened from.
  useEffect(() => {
    if (!open) return;
    setPath(initialPath);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input === null) return;
      input.focus();
      if (kind === "file") {
        input.setSelectionRange(prefix.length, prefix.length + untitled.length);
      } else {
        input.setSelectionRange(initialPath.length, initialPath.length);
      }
    });
  }, [open, initialPath, prefix, kind]);

  useEffect(() => {
    const input = inputRef.current;
    if (
      open &&
      error &&
      input &&
      input.ownerDocument.activeElement === input.ownerDocument.body
    ) {
      input.focus({ preventScroll: true });
    }
  }, [open, error]);

  const trimmed = path.trim().replace(/\/$/, "");
  const taken = isProjectPath(trimmed) && (isTaken?.(trimmed) ?? false);
  const canCreate = isProjectPath(trimmed) && !taken && !creating;
  const title = kind === "file" ? "New file" : "New folder";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="new-file-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (canCreate) onCreate?.(trimmed);
          }}
        >
          <DialogBody>
            <Field data-invalid={taken}>
              <FieldLabel htmlFor="new-file-path">Path</FieldLabel>
              <Input
                ref={inputRef}
                id="new-file-path"
                value={path}
                aria-invalid={taken}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setPath(event.target.value)}
              />
              {taken ? (
                <FieldError>A file with this name already exists.</FieldError>
              ) : (
                <FieldDescription>
                  Created in your local folder on {branch}.
                </FieldDescription>
              )}
            </Field>
            {error && (
              <Alert variant="destructive">
                <CircleAlertIcon aria-hidden="true" />
                <AlertTitle>{error}</AlertTitle>
              </Alert>
            )}
          </DialogBody>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              Cancel
            </DialogClose>
            <Button type="submit" disabled={!canCreate}>
              {creating ? <Spinner /> : null}
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type ConfirmDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The host's reason for a failed attempt. The Dialog stays open to try again (FL-16). */
  error?: string;
  preparing?: boolean;
  /** Parent folder, or the name of the project for its root. */
  parentPath?: string;
  submitting?: boolean;
  onRetry?: () => void;
};

export function DiscardUnsavedFileDialog({
  open,
  onOpenChange,
  fileName,
  path,
  onDiscard,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileName: string;
  path: string;
  onDiscard: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="min-w-0 wrap-anywhere">
            Discard unsaved edits to {fileName}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Your unsaved edits will be lost.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <dl className="grid min-w-0 grid-cols-label-value gap-2 text-sm">
          <dt className="text-muted-foreground">Path</dt>
          <dd className="font-mono text-xs break-all">{path}</dd>
        </dl>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDiscard}>
            Discard edits
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export type DiscardChangesDialogProps = ConfirmDialogProps & {
  fileName: string;
  confirmDisabled?: boolean;
  /** Deleted files use Restore file without a Dialog (FL-06). */
  status: "added" | "modified" | "renamed" | undefined;
  onDiscard?: () => void;
};

/** Discard changes (FL-06). */
export function DiscardChangesDialog({
  open,
  onOpenChange,
  fileName,
  status,
  onDiscard,
  error,
  confirmDisabled,
  preparing,
  parentPath,
  submitting,
  onRetry,
}: DiscardChangesDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard changes to {fileName}?</AlertDialogTitle>
          <AlertDialogDescription aria-busy={preparing}>
            {parentPath && (
              <span className="mb-1 block text-xs wrap-anywhere text-muted-foreground">
                {parentPath}
              </span>
            )}
            {preparing ? (
              <span role="status" className="flex items-center gap-2">
                <Spinner aria-hidden />
                Checking local changes…
              </span>
            ) : status === "added" ? (
              "This file will be moved to the Trash."
            ) : status ? (
              "Your local changes will be lost. This can't be undone."
            ) : (
              "Check the current file changes to continue."
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {(onRetry || preparing) && (
            <RetryButton onClick={onRetry} pending={preparing} />
          )}
          <AlertDialogAction
            variant="destructive"
            disabled={confirmDisabled || !status || preparing || submitting}
            aria-busy={submitting}
            onClick={onDiscard}
          >
            {submitting && <Spinner aria-hidden />}
            {submitting ? "Discarding…" : "Discard"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export type DeleteFileDialogProps = ConfirmDialogProps & {
  /** Name of the file or folder. */
  name: string;
  kind: "file" | "folder";
  /** Items inside a folder, files and folders at every depth. */
  itemCount?: number;
  onDelete?: () => void;
  confirmDisabled?: boolean;
};

/** Delete (FL-15). The item goes to the Trash. */
export function DeleteFileDialog({
  open,
  onOpenChange,
  name,
  kind,
  itemCount = 0,
  onDelete,
  error,
  confirmDisabled,
  preparing,
  parentPath,
  submitting,
  onRetry,
}: DeleteFileDialogProps) {
  const inside =
    kind === "folder" && itemCount > 0
      ? `It and the ${itemCount} ${itemCount === 1 ? "item" : "items"} inside will be moved to the Trash.`
      : "It will be moved to the Trash.";
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
          <AlertDialogDescription aria-busy={preparing}>
            {parentPath && (
              <span className="mb-1 block text-xs wrap-anywhere text-muted-foreground">
                {parentPath}
              </span>
            )}
            {preparing ? (
              <span role="status" className="flex items-center gap-2">
                <Spinner aria-hidden />
                Checking folder contents…
              </span>
            ) : onRetry ? (
              "Check the folder contents to continue."
            ) : (
              inside
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {(onRetry || preparing) && (
            <RetryButton onClick={onRetry} pending={preparing} />
          )}
          <AlertDialogAction
            variant="destructive"
            disabled={confirmDisabled || preparing || submitting}
            aria-busy={submitting}
            onClick={onDelete}
          >
            {submitting && <Spinner aria-hidden />}
            {submitting ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export type CloseWithoutSavingDialogProps = ConfirmDialogProps & {
  fileName: string;
  onClose?: () => void;
};

/** Closing a frame whose edits couldn't be saved (FE-11). */
export function CloseWithoutSavingDialog({
  open,
  onOpenChange,
  fileName,
  onClose,
}: CloseWithoutSavingDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Close without saving?</AlertDialogTitle>
          <AlertDialogDescription>
            Your latest edits to {fileName} couldn't be saved and will be lost.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onClose}>
            Close
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
