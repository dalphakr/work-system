import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { FieldError } from "@work-system/ui/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  FileLanguageIcon,
  LineChanges,
} from "@work-system/ui/patterns/pr/changed-files";
import { splitFilePath } from "@work-system/ui/patterns/pr/pr-types";
import { DescribedTooltip } from "@work-system/ui/patterns/thread/described-tooltip";

/** One file of the restore preview (04 4-14). */
export type RestoreFile = {
  /** Project-relative path. */
  path: string;
  /**
   * restore: back to how it was before the run. delete: the run created the file.
   * Omit when the harness can't tell.
   */
  action?: "restore" | "delete";
  /** A later run or a member changed the file after this run. */
  changedAfterRun?: boolean;
};

/** The restore found files that changed since the preview (04 4-14). */
export const restoreFilesChangedError = "The files changed. Review them again.";

export type RestoreFilesDialogContentProps = {
  files: readonly RestoreFile[];
  /**
   * What the files go back to: before this run (Work System's own harness) or before
   * this prompt (Claude Code's checkpoints).
   */
  boundary?: "run" | "prompt";
  /** Later runs or prompts whose file changes are undone too. */
  laterCount?: number;
  /**
   * The harness can't tell which files changed afterwards, so the restore replaces any
   * edit made since then, including the member's own.
   */
  laterEditsUnknown?: boolean;
  /** Lines the restore adds and removes in total, when the harness reports them. */
  lineChanges?: { additions: number; deletions: number };
  /** Restore files is running. */
  restoring?: boolean;
  /** Why the restore failed, such as restoreFilesChangedError. */
  error?: string;
  /** Shown at the left of the footer after a failed restore. */
  onViewChanges?: () => void;
  onRestore?: () => void;
};

/** The sentences that say what the restore covers, so it never reads as undoing one run only. */
function restoreScope({
  files,
  boundary,
  laterCount,
  laterEditsUnknown,
}: Required<
  Pick<
    RestoreFilesDialogContentProps,
    "files" | "boundary" | "laterCount" | "laterEditsUnknown"
  >
>) {
  const sentences = [
    !laterEditsUnknown && files.some((file) => file.changedAfterRun)
      ? `Some files changed after this ${boundary}. Restoring them also removes those later changes.`
      : `These files go back to how they were before this ${boundary}.`,
  ];
  if (laterCount > 0)
    sentences.push(
      `Changes from the next ${laterCount === 1 ? boundary : `${laterCount} ${boundary}s`} are undone too.`,
    );
  if (laterEditsUnknown)
    sentences.push(
      "Edits made to these files since then, including your own, are replaced.",
    );
  sentences.push(
    "Changes made by commands, the conversation, tool and approval side effects, and Structured Data stay as they are.",
  );
  return sentences.join(" ");
}

/**
 * The preview of Undo file changes (04 4-14, screen table "프롬프트와 파일 복원"): what
 * the restore covers, the files it touches, then Cancel and Restore files.
 */
export function RestoreFilesDialogContent({
  files,
  boundary = "run",
  laterCount = 0,
  laterEditsUnknown = false,
  lineChanges,
  restoring = false,
  error,
  onViewChanges,
  onRestore,
}: RestoreFilesDialogContentProps) {
  return (
    <DialogContent data-slot="restore-files-dialog" className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Undo file changes?</DialogTitle>
        <DialogDescription>
          {restoreScope({ files, boundary, laterCount, laterEditsUnknown })}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">
            {files.length === 1 ? "1 file" : `${files.length} files`}
          </span>
          {lineChanges && <LineChanges {...lineChanges} />}
        </div>
        <ul
          aria-label="Files to restore"
          className="max-h-72 min-w-0 overflow-y-auto rounded-lg border"
        >
          {files.map((file) => {
            const { name, folder } = splitFilePath(file.path);
            return (
              <li key={file.path}>
                <Item data-slot="restore-file" size="xs" className="flex-wrap">
                  <ItemMedia className="size-7">
                    <FileLanguageIcon path={file.path} />
                  </ItemMedia>
                  <ItemContent className="min-w-0 basis-40">
                    <ItemTitle className="max-w-full line-clamp-none">
                      <span className="font-mono text-xs break-all">
                        {name}
                      </span>
                    </ItemTitle>
                    {folder && (
                      <DescribedTooltip title={folder}>
                        <ItemDescription
                          className="line-clamp-2 font-mono text-xs break-all"
                          tabIndex={0}
                        >
                          {folder}
                        </ItemDescription>
                      </DescribedTooltip>
                    )}
                  </ItemContent>
                  <ItemActions className="flex-wrap justify-end">
                    {file.changedAfterRun && (
                      <Badge variant="amber">
                        Changed after this {boundary}
                      </Badge>
                    )}
                    {file.action === "delete" && (
                      <Badge variant="destructive">Delete</Badge>
                    )}
                    {file.action === "restore" && (
                      <Badge variant="outline">Restore</Badge>
                    )}
                  </ItemActions>
                </Item>
              </li>
            );
          })}
        </ul>
        {error && <FieldError>{error}</FieldError>}
      </DialogBody>
      <DialogFooter>
        {error && onViewChanges && (
          <Button
            variant="ghost"
            className="sm:mr-auto"
            disabled={restoring}
            onClick={() => onViewChanges()}
          >
            View local changes
          </Button>
        )}
        <DialogClose render={<Button variant="outline" />} disabled={restoring}>
          Cancel
        </DialogClose>
        <Button disabled={restoring} onClick={onRestore}>
          {restoring && <Spinner />}
          Restore files
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
