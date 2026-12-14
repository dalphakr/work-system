import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import { DialogFooter } from "@work-system/ui/components/ui/dialog";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { splitFilePath } from "@work-system/ui/patterns/pr/pr-types";
import { useRef } from "react";
import { FileIcon } from "./file-icon";
import { FilePickerError, type FilePickerFile } from "./file-picker";

export type FileSelectDialogFile = FilePickerFile & {
  /** The value the app returns for the file, such as its ws-file:// address. */
  id: string;
};

export type FileSelectDialogProps = {
  open: boolean;
  /** Esc, a click outside, and Cancel close the dialog without files. */
  onCancel?: () => void;
  onRetry?: () => void;
  /** loading: one Spinner row. error: Couldn't load files. */
  state: "ready" | "loading" | "error";
  /** The files that match the search. The app filters them, so the dialog shows them as given. */
  files: readonly FileSelectDialogFile[];
  query: string;
  onQueryChange?: (query: string) => void;
  /** The chosen files. A row stays chosen while the search hides it. */
  selectedIds: readonly string[];
  onSelectedIdsChange?: (ids: string[]) => void;
  /** Select. Off until a file is chosen. */
  onSelect?: () => void;
};

/**
 * The dialog that lets a member give an app several project files (07 PB-08,
 * window.openai.selectFiles). Rows match the file menu (06 파일 선택 메뉴): the
 * file icon, the name, and the folder, with the project name first outside a
 * project. Choosing a row toggles its check.
 */
export function FileSelectDialog({
  open,
  onCancel,
  onRetry,
  state,
  files,
  query,
  onQueryChange,
  selectedIds,
  onSelectedIdsChange,
  onSelect,
}: FileSelectDialogProps) {
  const input = useRef<HTMLInputElement>(null);
  function toggle(id: string) {
    onSelectedIdsChange?.(
      selectedIds.includes(id)
        ? selectedIds.filter((selected) => selected !== id)
        : [...selectedIds, id],
    );
  }
  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel?.();
      }}
      title="Select files"
      description="Choose project files to give this app."
    >
      <Command data-slot="file-select-dialog" shouldFilter={false}>
        <CommandInput
          ref={input}
          placeholder="Search files"
          value={query}
          onValueChange={onQueryChange}
        />
        {state === "error" && (
          <FilePickerError
            onRetry={
              onRetry &&
              (() => {
                input.current?.focus();
                onRetry();
              })
            }
          />
        )}
        <CommandList>
          {state === "loading" && (
            <div className="flex items-center justify-center py-2">
              <Spinner />
            </div>
          )}
          {state === "ready" && (
            <>
              <CommandEmpty className="px-2 py-1.5 text-left text-sm text-muted-foreground">
                No files found
              </CommandEmpty>
              {files.map((file) => {
                const { name, folder } = splitFilePath(file.path);
                const location = [file.project, folder]
                  .filter((part) => part !== undefined && part !== "")
                  .join(" / ");
                return (
                  <CommandItem
                    key={file.id}
                    value={file.id}
                    data-checked={selectedIds.includes(file.id)}
                    onSelect={() => toggle(file.id)}
                  >
                    {file.icon ?? <FileIcon path={file.path} />}
                    <span
                      title={file.path}
                      className="min-w-0 shrink truncate font-medium"
                    >
                      {name}
                    </span>
                    <span
                      title={location}
                      className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                    >
                      {location}
                    </span>
                  </CommandItem>
                );
              })}
            </>
          )}
        </CommandList>
      </Command>
      <DialogFooter className="m-0 items-center">
        <span role="status" className="mr-auto text-sm text-muted-foreground">
          {selectedIds.length} selected
        </span>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={selectedIds.length === 0} onClick={onSelect}>
          Select
        </Button>
      </DialogFooter>
    </CommandDialog>
  );
}
