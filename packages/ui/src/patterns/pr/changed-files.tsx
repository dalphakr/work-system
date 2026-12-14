import { Button } from "@work-system/ui/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@work-system/ui/components/ui/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { cn } from "@work-system/ui/lib/utils";
import {
  ChevronDown,
  CopyIcon,
  FileCode,
  FileDiff,
  Gem,
  type LucideIcon,
} from "lucide-react";
import { type ComponentProps, type ReactNode, useRef, useState } from "react";
import { type ChangedFile, splitFilePath } from "./pr-types";

// The Figma library draws language logos as custom icons. Lucide has Ruby's gem;
// other languages fall back to a code file until their logos are exported.
const languageIcon: Record<string, LucideIcon> = {
  rb: Gem,
};

/** Language icon of a file. Figma: Lucide / {language} in an Icon Button Ghost Small. */
export function FileLanguageIcon({
  path,
  className,
}: {
  path: string;
  className?: string;
}) {
  const extension = path.slice(path.lastIndexOf(".") + 1);
  const Icon = languageIcon[extension] ?? FileCode;
  return <Icon aria-hidden className={cn("size-4", className)} />;
}

/** Added and deleted line counts, for example "+92 -90". */
export function LineChanges({
  additions,
  deletions,
}: Pick<ChangedFile, "additions" | "deletions">) {
  return (
    <span
      data-slot="line-changes"
      className="flex shrink-0 items-center gap-2 text-xs font-medium"
    >
      <span className="text-success-foreground">+{additions}</span>
      <span className="text-destructive">-{deletions}</span>
    </span>
  );
}

export type ChangedFileItemProps = Omit<
  ComponentProps<"div">,
  "children" | "onSelect"
> & {
  file: ChangedFile;
  /** Makes the row open the file, for example in the Diff section. */
  onSelect?: (path: string) => void;
  /** Changed lines the row points at, for example "Lines 12–30" in the Summary section. */
  location?: string;
  /** Controls after the line counts, for example the collapse button of a diff file. */
  trailing?: ReactNode;
};

/** One file: language icon, name, folder, and line counts. Shared by Changed Files and the Diff file header. */
export function ChangedFileItem({
  file,
  onSelect,
  location,
  trailing,
  className,
  ...rowProps
}: ChangedFileItemProps) {
  const { name, folder } = splitFilePath(file.path);
  const { openIn } = file;
  let title: ReactNode = <span className="truncate">{name}</span>;
  if (onSelect !== undefined) {
    title = (
      <button
        type="button"
        data-slot="changed-file-select"
        onClick={() => onSelect(file.path)}
        className="truncate outline-none after:absolute after:inset-0"
      >
        {name}
      </button>
    );
  }
  return (
    <Item
      {...rowProps}
      data-slot="changed-file"
      size="xs"
      layout="horizontal"
      className={cn(
        "flex-nowrap",
        onSelect !== undefined &&
          "relative hover:bg-muted has-[[data-slot=changed-file-select]:focus-visible]:border-ring has-[[data-slot=changed-file-select]:focus-visible]:ring-3 has-[[data-slot=changed-file-select]:focus-visible]:ring-ring",
        className,
      )}
    >
      <ItemMedia className="size-7">
        <FileLanguageIcon path={file.path} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="max-w-full">{title}</ItemTitle>
        <ItemDescription className="font-mono text-xs break-all">
          {folder}
        </ItemDescription>
      </ItemContent>
      <ItemActions className={openIn && "max-w-2/3"}>
        {location !== undefined && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {location}
          </span>
        )}
        {file.lineCountsAvailable !== false && (
          <LineChanges additions={file.additions} deletions={file.deletions} />
        )}
        {openIn && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="relative z-10 min-w-0 shrink"
            title={openIn.label}
            onClick={() => openIn.onSelect()}
          >
            <span className="truncate">{openIn.label}</span>
          </Button>
        )}
        {trailing}
      </ItemActions>
    </Item>
  );
}

export type ChangedFileMenuActions = {
  /** Changing the displayed revision dismisses an open menu for the previous file. */
  revision: string;
  /** Omit when this path cannot be opened in the displayed revision. */
  onOpenFile?: () => void;
  onCopyPath: () => void;
};

type ChangedFileEntry = ChangedFile & { menu?: ChangedFileMenuActions };

export type ChangedFilesProps = {
  /** A registered custom file can contain changes to several repository files. */
  files: (ChangedFileEntry & {
    containedFiles?: readonly ChangedFileEntry[];
  })[];
  /** Opens the selected path in the Diff section. */
  onFileSelect?: (path: string) => void;
  className?: string;
};

type ChangedFilesRowProps = {
  file: ChangedFileEntry;
  onFileSelect?: ChangedFilesProps["onFileSelect"];
  trailing?: ReactNode;
};

function ChangedFilesRow({
  file,
  onFileSelect,
  trailing,
}: ChangedFilesRowProps) {
  const openedFile = useRef(false);
  const row = (
    <ChangedFileItem file={file} onSelect={onFileSelect} trailing={trailing} />
  );
  const menu = file.menu;
  if (!menu) return row;
  return (
    <ContextMenu>
      <ContextMenuTrigger render={row} />
      <ContextMenuContent
        finalFocus={() => {
          // Opening the file transfers focus to its frame. Escape and Copy return to this row.
          const restore = !openedFile.current;
          openedFile.current = false;
          return restore;
        }}
      >
        <ContextMenuItem
          disabled={!menu.onOpenFile}
          onClick={() => {
            openedFile.current = true;
            menu.onOpenFile?.();
          }}
        >
          <FileCode aria-hidden />
          Open file
        </ContextMenuItem>
        <ContextMenuItem onClick={menu.onCopyPath}>
          <CopyIcon aria-hidden />
          Copy path
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ChangedFileGroup({
  file,
  onFileSelect,
  containedFiles,
}: Omit<ChangedFilesRowProps, "trailing"> & {
  containedFiles: readonly ChangedFileEntry[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      className="group/changed-file"
      open={open}
      onOpenChange={setOpen}
    >
      <ChangedFilesRow
        file={file}
        onFileSelect={onFileSelect}
        trailing={
          <CollapsibleTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`${open ? "Collapse" : "Expand"} ${file.path}`}
                className="relative z-10"
              />
            }
          >
            <ChevronDown className="transition-transform group-data-closed/changed-file:-rotate-90" />
          </CollapsibleTrigger>
        }
      />
      <CollapsibleContent className="border-t pl-4">
        {containedFiles.map((child) => (
          <ChangedFilesRow
            key={JSON.stringify([child.path, child.menu?.revision])}
            file={child}
            onFileSelect={onFileSelect}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Files changed by a pull request. Figma: Changed Files. */
export function ChangedFiles({
  files,
  onFileSelect,
  className,
}: ChangedFilesProps) {
  return (
    <section
      data-slot="changed-files"
      aria-label="Files changed"
      className={cn("flex w-full max-w-310.5 flex-col pt-4", className)}
    >
      <div
        data-slot="changed-files-title"
        className="flex items-center gap-2 rounded-md p-2"
      >
        <FileDiff aria-hidden className="size-4" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
          Files changed
        </span>
      </div>
      <div data-slot="file-list" className="flex flex-col rounded-lg border">
        {files.map((file) => {
          const key = JSON.stringify([file.path, file.menu?.revision]);
          return file.containedFiles?.length ? (
            <ChangedFileGroup
              key={key}
              file={file}
              onFileSelect={onFileSelect}
              containedFiles={file.containedFiles}
            />
          ) : (
            <ChangedFilesRow
              key={key}
              file={file}
              onFileSelect={onFileSelect}
            />
          );
        })}
      </div>
    </section>
  );
}
