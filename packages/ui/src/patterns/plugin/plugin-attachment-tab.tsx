import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import type { createToastManager } from "@work-system/ui/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import {
  fileNameOf,
  formatFileSize,
} from "@work-system/ui/patterns/files/file-format";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import {
  TabHeader,
  type TabHeaderProps,
} from "@work-system/ui/shell/tab-header";
import {
  DownloadIcon,
  EllipsisVerticalIcon,
  FolderPlusIcon,
  LinkIcon,
  MessageSquareIcon,
  RotateCwIcon,
} from "lucide-react";
import type { ReactNode } from "react";

export type AttachmentTabHeaderProps = Pick<
  TabHeaderProps,
  "layout" | "path" | "menu"
> & {
  name: string;
  /** The host may supply the view chooser above the attachment actions. */
  menuItems?: ReactNode;
  onDownload: () => void;
  onOpenThread?: () => void;
  onCopyLink?: () => void;
  onAddToProject?: () => void;
  compactMenu?: (menu: ReactNode) => ReactNode;
};

/** 01 attachment tab actions, with the same per-frame view choice as a file tab (PE-10). */
export function AttachmentTabHeader({
  layout,
  path,
  menu,
  name,
  menuItems,
  onDownload,
  onOpenThread,
  onCopyLink,
  onAddToProject,
  compactMenu,
}: AttachmentTabHeaderProps) {
  const compact = layout !== "wide";
  const size = compact ? "icon-sm" : "icon-lg";
  const action = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size={size}
            aria-label="Download"
            onClick={onDownload}
          />
        }
      >
        <DownloadIcon />
      </TooltipTrigger>
      <TooltipContent>Download</TooltipContent>
    </Tooltip>
  );
  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size={size} aria-label="More" />}
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {menuItems}
        {onOpenThread && (
          <DropdownMenuItem onClick={onOpenThread}>
            <MessageSquareIcon aria-hidden />
            Open thread
          </DropdownMenuItem>
        )}
        {onCopyLink && (
          <DropdownMenuItem onClick={onCopyLink}>
            <LinkIcon aria-hidden /> Copy link
          </DropdownMenuItem>
        )}
        {onAddToProject && (
          <DropdownMenuItem onClick={onAddToProject}>
            <FolderPlusIcon aria-hidden /> Add to project…
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const header = (
    <TabHeader
      layout={layout}
      path={path}
      current={{ label: name, icon: <FileIcon path={name} /> }}
      menu={menu}
      actions={action}
      badges={compact ? action : undefined}
      moreAction={compact && compactMenu ? undefined : more}
    />
  );
  return (
    <>
      {layout === "narrow" ? (
        // Give clickable and text-only ancestors the same inset around each chevron.
        <div className="contents [&_nav>button]:border-0 [&_nav>button]:px-1 [&_nav>span]:px-1 [&_nav>:first-child]:pl-0">
          {header}
        </div>
      ) : (
        header
      )}
      {compact && compactMenu?.(more)}
    </>
  );
}

/** Show a work-system/readOnlyNotice event in its originating attachment frame. */
export function showAttachmentReadOnlyNotice(
  manager: Pick<ReturnType<typeof createToastManager>, "add">,
) {
  manager.add({
    id: "attachment-read-only",
    title: "Attachments can't be edited.",
  });
}

export type AttachmentStatusContent =
  | { kind: "error"; onRetry: () => void }
  | { kind: "no-preview" | "too-large"; size?: number; onDownload: () => void };

/** Host file states for an already-open attachment (01 attachment tab, 07 PE-10/11). */
export function AttachmentTabStatus({
  path,
  content,
}: {
  path: string;
  content: AttachmentStatusContent;
}) {
  const title =
    content.kind === "error"
      ? "Couldn't load this file."
      : content.kind === "too-large"
        ? "This file is too large to preview"
        : "No preview available";
  return (
    <Empty role="status" className="min-h-0 flex-1">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {content.kind !== "error" && (
          <EmptyDescription className="break-all">
            {fileNameOf(path)}
            {content.size !== undefined && (
              <> · {formatFileSize(content.size)}</>
            )}
          </EmptyDescription>
        )}
      </EmptyHeader>
      <EmptyContent>
        {content.kind === "error" ? (
          <Button variant="outline" size="sm" onClick={content.onRetry}>
            <RotateCwIcon data-icon="inline-start" />
            Try again
          </Button>
        ) : (
          <Button variant="outline" size="sm" onClick={content.onDownload}>
            <DownloadIcon data-icon="inline-start" />
            Download
          </Button>
        )}
      </EmptyContent>
    </Empty>
  );
}
