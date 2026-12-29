import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@work-system/ui/components/ui/progress";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { GitMessage } from "@work-system/ui/patterns/project/branch-switch-notices";
import { CircleAlertIcon } from "lucide-react";
import { useId } from "react";

/** Clone repository or Choose existing folder (LF-03). */
export type LinkLocalFolderMethod = "clone" | "existing";

export type LinkLocalFolderError =
  /** The chosen folder isn't a Git clone of the project's repository (LF-03). */
  | { kind: "not-a-clone" }
  /** The clone location already has a folder with the repository's name (LF-03). */
  | { kind: "folder-exists" }
  /** The linked folder was moved or deleted, so it has to be linked again (LF-06). */
  | { kind: "folder-not-found"; path: string }
  /**
   * Git's own error text, shown as is under `Couldn't clone {repository}.` or
   * `Couldn't link this folder.` (LF-07, P-257).
   */
  | { kind: "git"; message: string };

export type LinkLocalFolderDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * Opened right after the member created the project on screen (LF-09).
   * Adds a line saying the project is ready, and puts `Skip for now` where
   * `Cancel` is until a clone starts.
   */
  afterCreate?: boolean;
  device?: "iPad";
  projectName: string;
  /** `{owner}/{repo}` */
  repository: string;
  method: LinkLocalFolderMethod;
  existingOnly?: boolean;
  onMethodChange?: (method: LinkLocalFolderMethod) => void;
  /** Folder the clone will create, `{chosen location}/{repo}`. */
  clonePath?: string;
  /** Existing folder the user chose. */
  existingPath?: string;
  onChooseLocation?: () => void;
  onChooseFolder?: () => void;
  /** Percent of the clone done, while cloning. */
  cloneProgress?: number;
  error?: LinkLocalFolderError;
  onLink?: () => void;
  /**
   * Closes the Dialog, and stops a clone in progress. Also called by
   * `Skip for now` when `afterCreate` is set.
   */
  onCancel?: () => void;
};

/** Link local folder Dialog (LF-03, LF-04). Opens in the desktop app. */
export function LinkLocalFolderDialog({
  open,
  onOpenChange,
  afterCreate = false,
  device,
  projectName,
  repository,
  method,
  existingOnly,
  onMethodChange,
  clonePath,
  existingPath,
  onChooseLocation,
  onChooseFolder,
  cloneProgress,
  error,
  onLink,
  onCancel,
}: LinkLocalFolderDialogProps) {
  const id = useId();
  const cloning = cloneProgress !== undefined;
  const chosenPath = method === "clone" ? clonePath : existingPath;
  const dismissLabel = afterCreate && !cloning ? "Skip for now" : "Cancel";
  const options: ReadonlyArray<{
    value: LinkLocalFolderMethod;
    label: string;
    button: string;
    path?: string;
    onChoose?: () => void;
  }> = [
    {
      value: "clone",
      label: "Clone repository",
      button: "Choose location",
      path: clonePath,
      onChoose: onChooseLocation,
    },
    {
      value: "existing",
      label: "Choose existing folder",
      button: "Choose folder",
      path: existingPath,
      onChoose: onChooseFolder,
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="link-local-folder-dialog"
        className="sm:max-w-120"
      >
        <DialogHeader>
          {/* pr-6 keeps a long project name clear of the close button. */}
          <DialogTitle className="pr-6 break-words">
            Link a local folder for {projectName}
          </DialogTitle>
          {afterCreate && (
            <DialogDescription>
              Your project is ready. Link a folder on this {device ?? "Mac"} to
              edit its files and open pull requests.
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogBody>
          {error && (
            <LinkError error={error} repository={repository} method={method} />
          )}
          <RadioGroup
            value={method}
            disabled={cloning}
            onValueChange={(value: LinkLocalFolderMethod) =>
              onMethodChange?.(value)
            }
          >
            {options.map((option) => (
              <Field
                key={option.value}
                orientation="horizontal"
                className={
                  device === "iPad"
                    ? "grid min-w-0 grid-cols-[auto_minmax(0,1fr)]"
                    : "min-w-0"
                }
              >
                <RadioGroupItem
                  className={
                    device === "iPad" ? "mt-0! self-center" : undefined
                  }
                  value={option.value}
                  id={`${id}-${option.value}`}
                  disabled={existingOnly && option.value === "clone"}
                />
                <FieldContent
                  className={device === "iPad" ? "contents" : "min-w-0 gap-2"}
                >
                  <FieldLabel
                    className={device === "iPad" ? "min-h-11" : undefined}
                    htmlFor={`${id}-${option.value}`}
                  >
                    {option.label}
                  </FieldLabel>
                  <div
                    className={
                      device === "iPad"
                        ? "col-start-2 flex min-w-0 flex-wrap items-center gap-2"
                        : "flex min-w-0 flex-wrap items-center gap-2"
                    }
                  >
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={
                        method !== option.value ||
                        cloning ||
                        (existingOnly && option.value === "clone")
                      }
                      onClick={option.onChoose}
                    >
                      {option.button}
                    </Button>
                    {option.path && (
                      <span
                        title={option.path}
                        className={
                          device
                            ? "min-w-0 flex-1 basis-36 text-xs break-all text-muted-foreground"
                            : "min-w-0 flex-1 basis-36 font-mono text-xs break-all text-muted-foreground"
                        }
                      >
                        {option.path}
                      </span>
                    )}
                  </div>
                </FieldContent>
              </Field>
            ))}
          </RadioGroup>
          {cloning && (
            <Progress value={cloneProgress}>
              <ProgressLabel>Cloning {repository}</ProgressLabel>
              <ProgressValue />
            </Progress>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {dismissLabel}
          </Button>
          <Button disabled={!chosenPath || cloning} onClick={onLink}>
            Link folder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LinkError({
  error,
  repository,
  method,
}: {
  error: LinkLocalFolderError;
  repository: string;
  method: LinkLocalFolderMethod;
}) {
  const repositoryName = repository.slice(repository.indexOf("/") + 1);
  return (
    <Alert variant="destructive">
      <CircleAlertIcon />
      {error.kind === "not-a-clone" && (
        <AlertTitle>This folder isn't a clone of {repository}</AlertTitle>
      )}
      {error.kind === "folder-exists" && (
        <AlertTitle>
          A folder named {repositoryName} is already there. Choose another
          location.
        </AlertTitle>
      )}
      {error.kind === "folder-not-found" && (
        <>
          <AlertTitle>Folder not found</AlertTitle>
          <AlertDescription>{error.path}</AlertDescription>
        </>
      )}
      {error.kind === "git" && (
        <>
          <AlertTitle>
            {method === "clone"
              ? `Couldn't clone ${repository}.`
              : "Couldn't link this folder."}
          </AlertTitle>
          <AlertDescription>
            <GitMessage>{error.message}</GitMessage>
          </AlertDescription>
        </>
      )}
    </Alert>
  );
}
