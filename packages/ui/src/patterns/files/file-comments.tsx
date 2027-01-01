import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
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
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { ThreadList } from "@work-system/ui/patterns/thread/thread-list";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import type { TabHeaderLayout } from "@work-system/ui/shell/tab-header";
import {
  ChevronRightIcon,
  EllipsisVerticalIcon,
  FileTextIcon,
  LinkIcon,
  MessageCircleIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { fileNameOf } from "./file-format";
import { FileIcon } from "./file-icon";

export type FileCommentsAction = "open-file" | "copy-link";

export type FileCommentsHeaderProps = {
  /** wide: main and split tabs. narrow: floating tab. drawer: the side Drawer of a file tab (P-042). */
  layout: TabHeaderLayout;
  projectName: string;
  /** Path of the file from the project root. */
  path: string;
  /** The file name item and the more menu (FC-13). */
  onAction?: (action: FileCommentsAction) => void;
};

/** Supplies the comments header and its menu to a floating or Drawer frame. */
export function fileCommentsWindowHeader(
  props: FileCommentsHeaderProps & { layout: "narrow" | "drawer" },
) {
  return {
    header: <FileCommentsHeader {...props} />,
    moreAction: <FileCommentsMoreAction {...props} />,
  };
}

function FileCommentsMoreAction({
  layout,
  onAction,
}: Pick<FileCommentsHeaderProps, "layout" | "onAction">) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size={layout === "wide" ? "icon-lg" : "icon-sm"}
            aria-label="More"
          />
        }
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem onClick={() => onAction?.("open-file")}>
          <FileTextIcon aria-hidden />
          Open file
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAction?.("copy-link")}>
          <LinkIcon aria-hidden />
          Copy link
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The tab header of a file's comments (06 파일의 댓글창): project, file name,
 * and Comments. The file name opens the file, and the more menu has
 * Open file and Copy link.
 */
export function FileCommentsHeader({
  layout,
  projectName,
  path,
  onAction,
}: FileCommentsHeaderProps) {
  const small = layout === "narrow";
  const separator = (
    <ChevronRightIcon
      className={cn(
        "shrink-0 text-muted-foreground",
        small ? "size-3" : "size-4",
      )}
    />
  );
  const fileName = fileNameOf(path);

  return (
    <header
      data-slot="tab-header"
      data-layout={layout}
      className={cn(
        "flex w-full shrink-0 items-center justify-between",
        small ? "p-4" : "p-2",
        layout === "wide" && "border-b border-border",
      )}
    >
      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center">
        {small ? (
          <>
            <span
              title={projectName}
              className="flex h-5.5 min-w-0 max-w-1/3 items-center pr-1 text-xs font-medium text-muted-foreground"
            >
              <span className="truncate">{projectName}</span>
            </span>
            {separator}
            <button
              type="button"
              title={path}
              className="flex h-5.5 min-w-0 items-center gap-1 px-1 text-xs font-medium text-muted-foreground outline-hidden hover:text-foreground focus-visible:text-foreground"
              onClick={() => onAction?.("open-file")}
            >
              <FileIcon path={path} className="size-3 shrink-0" />
              <span className="truncate">{fileName}</span>
            </button>
            {separator}
          </>
        ) : (
          <>
            <Button
              variant="ghost"
              size="lg"
              disabled
              title={projectName}
              className="min-w-0 max-w-1/3 shrink"
            >
              <span className="truncate">{projectName}</span>
            </Button>
            {separator}
            {/* The same look as the disabled path buttons, but it opens the file (FC-13). */}
            <Button
              variant="ghost"
              size="lg"
              title={path}
              className="min-w-0 shrink opacity-50 hover:opacity-100 focus-visible:opacity-100"
              onClick={() => onAction?.("open-file")}
            >
              <FileIcon path={path} />
              <span className="truncate">{fileName}</span>
            </Button>
            {separator}
          </>
        )}
        <Button
          variant="ghost"
          size={small ? "xs" : "lg"}
          aria-current="page"
          className="shrink-0"
        >
          <MessageCircleIcon className={small ? "size-3" : undefined} />
          Comments
        </Button>
      </nav>
      {layout === "wide" && (
        <div className="flex shrink-0 items-center gap-1 px-1">
          <FileCommentsMoreAction layout={layout} onAction={onAction} />
        </div>
      )}
    </header>
  );
}

export type FileCommentsContent =
  | { state: "loading" }
  | { state: "error" }
  | { state: "empty" }
  | {
      state: "ready";
      /** ThreadRow and DateDivider items, oldest first, as in a channel. */
      threads: ReactNode;
      /** Shows the New threads button while newer threads arrived below the visible part (01 L-03). */
      onShowNewThreads?: () => void;
    }
  /** 02 P-09. Leave out the header and the composer. */
  | { state: "no-access" };

export type FileCommentsBodyProps = {
  /** standard in a main tab, compact in a split tab or the Drawer, floating in a floating tab. */
  size?: ThreadSize;
  /** Path of the file, for the empty text. */
  path: string;
  content: FileCommentsContent;
  /**
   * The default branch when the file is no longer on it (FC-10). The threads
   * stay and an Alert sits above them.
   */
  deletedOnBranch?: string;
  /** File absent from the reader's current source, with no confirmed deletion (FC-03). */
  missingOnBranch?: string;
  onRetry?: () => void;
  retrying?: boolean;
};

/** The thread list of a file's comments, between FileCommentsHeader and the Composer. */
export function FileCommentsBody({
  size = "standard",
  path,
  content,
  deletedOnBranch,
  missingOnBranch,
  onRetry,
  retrying,
}: FileCommentsBodyProps) {
  if (content.state === "no-access") {
    return (
      <Empty className="min-h-0 flex-1 p-8">
        <EmptyHeader className="max-w-none">
          <EmptyTitle>
            This page doesn't exist or you don't have access.
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div
      data-slot="file-comments"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {(deletedOnBranch !== undefined || missingOnBranch !== undefined) && (
        <div className={cn("shrink-0 pt-4", threadPaddingX[size])}>
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>
              {deletedOnBranch !== undefined
                ? `This file no longer exists on ${deletedOnBranch}.`
                : `File not found on ${missingOnBranch}.`}
            </AlertTitle>
          </Alert>
        </div>
      )}
      {content.state === "ready" && (
        <ThreadList onShowNewThreads={content.onShowNewThreads}>
          {content.threads}
        </ThreadList>
      )}
      {content.state === "loading" && (
        <ThreadList>
          <ThreadSkeleton size={size} lines={["w-3/5", "w-2/5"]} />
          <ThreadSkeleton size={size} lines={["w-4/5", "w-3/5", "w-1/3"]} />
          <ThreadSkeleton size={size} lines={["w-1/2"]} />
        </ThreadList>
      )}
      {content.state === "error" && (
        <CommentsEmpty
          media={<TriangleAlertIcon />}
          title="Couldn't load threads."
          action={
            onRetry && <RetryButton pending={retrying} onClick={onRetry} />
          }
        />
      )}
      {content.state === "empty" && (
        <CommentsEmpty
          media={<MessageCircleIcon />}
          title="No comments yet"
          description={`Start a thread about ${fileNameOf(path)}.`}
        />
      )}
    </div>
  );
}

// The empty and error states of the channel feed, as in the DM screen.
function CommentsEmpty({
  media,
  title,
  description,
  action,
}: {
  media: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <Empty className="min-h-0 flex-1 p-8">
      <EmptyHeader className="max-w-none gap-1">
        <EmptyMedia variant="icon" className="mb-3">
          {media}
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && (
          <EmptyDescription className="leading-5">
            {description}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/** A thread row while the comments load: avatar, header line, and body lines. */
function ThreadSkeleton({
  size,
  lines,
}: {
  size: ThreadSize;
  lines: string[];
}) {
  return (
    <div
      aria-hidden="true"
      className={cn("flex items-start gap-2.5 py-4", threadPaddingX[size])}
    >
      <Skeleton
        className={cn(
          "shrink-0 rounded-full",
          size === "floating" ? "size-6" : "size-8",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
        <Skeleton className="h-4 w-40" />
        {lines.map((width) => (
          <Skeleton key={width} className={cn("h-4", width)} />
        ))}
      </div>
    </div>
  );
}

export type FileCommentQuoteProps = {
  /** The selected text the thread is pinned to (FA-03). */
  text: string;
  /** Thread detail repeats the source without a second file action. */
  passive?: boolean;
  /** The text is no longer in the document (FA-04). The quote does not move to it. */
  outdated?: boolean;
  /** Opens the file and scrolls to the range (FA-07). */
  onOpen?: () => void;
};

/**
 * The quote above the body of a pinned thread (FA-07): a 2px line and two
 * lines of muted text. Put it first in the ThreadRow body, and set the row's
 * status to "outdated" when the range is gone.
 */
export function FileCommentQuote({
  text,
  passive,
  outdated = false,
  onOpen,
}: FileCommentQuoteProps) {
  const style =
    "line-clamp-2 w-full border-l-2 border-border pl-3 text-left text-sm text-muted-foreground";
  if (passive)
    return (
      <div data-slot="file-comment-quote" className={style}>
        {text}
      </div>
    );
  return (
    <button
      type="button"
      data-slot="file-comment-quote"
      disabled={outdated}
      className={cn(
        style,
        "outline-hidden hover:text-foreground focus-visible:text-foreground disabled:hover:text-muted-foreground",
      )}
      onClick={onOpen}
    >
      {text}
    </button>
  );
}

export type FileCommentsJoinBarProps = {
  projectName: string;
  onJoinProject?: () => void;
};

/**
 * In place of the Composer for someone outside a public project (06 파일의
 * 댓글창, 01 C-06). Joining the project lets them comment.
 */
export function FileCommentsJoinBar({
  projectName,
  onJoinProject,
}: FileCommentsJoinBarProps) {
  return (
    <div
      data-slot="file-comments-join-bar"
      className="flex shrink-0 items-center justify-center gap-3 border-t border-border px-6 py-4"
    >
      <span className="text-sm text-muted-foreground">
        Join {projectName} to comment
      </span>
      <Button size="sm" onClick={onJoinProject}>
        Join project
      </Button>
    </div>
  );
}

export type FileCommentHighlightThread = {
  id: string;
  author: string;
  /** First line of the thread's body. */
  firstLine: string;
  /** Only the author sees a Private thread's range (FA-05). */
  isPrivate?: boolean;
};

export type FileCommentHighlightProps = {
  /** Threads pinned to this range. More than one opens a menu to pick one. */
  threads: readonly FileCommentHighlightThread[];
  /** The document text of the range. */
  children: ReactNode;
  onOpenThread?: (threadId: string) => void;
};

/** Background of a pinned range: the Amber Badge background (06 파일 탭). It stays inline in the text. */
export const fileCommentHighlightClassName =
  "inline cursor-pointer rounded-xs bg-badge-amber text-left text-inherit outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

/** Private threads add a dotted underline to the range. */
export const privateFileCommentHighlightClassName =
  "underline decoration-dotted underline-offset-4";

/**
 * A range of a document with inline comments (FA-05). Pointing at it shows the
 * author and first line, and a click opens the thread. Editors that draw the
 * range themselves use the two class names above.
 */
export function FileCommentHighlight({
  threads,
  children,
  onOpenThread,
}: FileCommentHighlightProps) {
  const onlyPrivate = threads.every((thread) => thread.isPrivate);
  const className = cn(
    fileCommentHighlightClassName,
    onlyPrivate && privateFileCommentHighlightClassName,
  );
  const first = threads[0];
  if (first === undefined) return children;

  if (threads.length === 1) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className={className}
              onClick={() => onOpenThread?.(first.id)}
            />
          }
        >
          {children}
        </TooltipTrigger>
        <TooltipContent className="flex-col items-start gap-0.5">
          <span className="font-medium">{first.author}</span>
          <span className="line-clamp-1">{first.firstLine}</span>
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={className}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-64">
        {threads.map((thread) => (
          <DropdownMenuItem
            key={thread.id}
            onClick={() => onOpenThread?.(thread.id)}
          >
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{thread.author}</span>
              <span className="truncate text-muted-foreground">
                {thread.firstLine}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
