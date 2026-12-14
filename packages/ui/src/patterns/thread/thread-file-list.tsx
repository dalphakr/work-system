import {
  Alert,
  AlertAction,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import { FileLanguageIcon } from "@work-system/ui/patterns/pr/changed-files";
import { splitFilePath } from "@work-system/ui/patterns/pr/pr-types";
import {
  FileAudioIcon,
  FileImageIcon,
  FileTextIcon,
  FileVideoIcon,
  type LucideIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { ReplyListEmpty } from "./reply-list";
import { type ThreadSize, threadPaddingX } from "./thread-parts";

/** A project file mentioned in the thread or its replies (v0.1 06 FN-09, `thread.listFiles`). */
export interface ThreadFile {
  /** Stable project ID from thread.listFiles. */
  projectId?: string;
  /** Project name, such as `Project A`. */
  project: string;
  /** Path from the project root, such as `docs/spec.md`. */
  path: string;
  /** Posts the viewer can see that mention the file. */
  mentionCount: number;
}

export type ThreadFileListProps = {
  size?: ThreadSize;
  className?: string;
} & (
  | {
      status: "ready";
      files: ThreadFile[];
      /** Opens the file like any file link (06 FV-12). */
      onOpenFile?: (file: ThreadFile) => void;
    }
  | { status: "loading" }
  | { status: "error"; onRetry?: () => void }
);

// File icons by format (06 FV-07). Text and code files use the language icon of the Changed Files rows.
const formatIcons: Record<string, LucideIcon> = {
  md: FileTextIcon,
  markdown: FileTextIcon,
  pdf: FileTextIcon,
  png: FileImageIcon,
  jpg: FileImageIcon,
  jpeg: FileImageIcon,
  gif: FileImageIcon,
  webp: FileImageIcon,
  svg: FileImageIcon,
  avif: FileImageIcon,
  bmp: FileImageIcon,
  ico: FileImageIcon,
  mp3: FileAudioIcon,
  wav: FileAudioIcon,
  m4a: FileAudioIcon,
  ogg: FileAudioIcon,
  flac: FileAudioIcon,
  mp4: FileVideoIcon,
  mov: FileVideoIcon,
  webm: FileVideoIcon,
  m4v: FileVideoIcon,
};

function FileFormatIcon({ path }: { path: string }) {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const Icon = formatIcons[extension];
  if (Icon === undefined) {
    return <FileLanguageIcon path={path} />;
  }
  return <Icon aria-hidden className="size-4" />;
}

const skeletonRows = ["first", "second", "third"];

/**
 * The Files section of a thread tab: project files mentioned in the thread
 * and its replies, in the row pattern of Changed Files (06 스레드 상세의 Files 구획).
 */
export function ThreadFileList(props: ThreadFileListProps) {
  const { size = "standard", className } = props;
  if (props.status === "ready" && props.files.length === 0) {
    return <ReplyListEmpty>No related files</ReplyListEmpty>;
  }

  return (
    <section
      data-slot="thread-file-list"
      aria-label="Related files"
      className={cn("py-4", threadPaddingX[size], className)}
    >
      {props.status === "error" ? (
        <Alert className="max-w-300">
          <TriangleAlertIcon />
          <AlertTitle>Couldn't load related files</AlertTitle>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={props.onRetry}>
              Try again
            </Button>
          </AlertAction>
        </Alert>
      ) : (
        <div
          data-slot="file-list"
          className="flex max-w-300 flex-col rounded-lg border"
        >
          {props.status === "loading"
            ? skeletonRows.map((row) => (
                <div
                  key={row}
                  data-slot="thread-file-skeleton"
                  className="flex items-center gap-2 px-2.5 py-2"
                >
                  <Skeleton className="m-1.5 size-4" />
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3 w-24" />
                </div>
              ))
            : props.files.map((file) => (
                <ThreadFileItem
                  key={JSON.stringify(
                    file.projectId
                      ? ["id", file.projectId, file.path]
                      : ["name", file.project, file.path],
                  )}
                  file={file}
                  onOpen={props.onOpenFile}
                />
              ))}
        </div>
      )}
    </section>
  );
}

function ThreadFileItem({
  file,
  onOpen,
}: {
  file: ThreadFile;
  onOpen?: (file: ThreadFile) => void;
}) {
  const { name, folder } = splitFilePath(file.path);
  return (
    <Item
      data-slot="thread-file"
      size="xs"
      layout="horizontal"
      render={<button type="button" onClick={() => onOpen?.(file)} />}
      className="flex-nowrap text-left hover:bg-muted"
    >
      <ItemMedia className="size-7">
        <FileFormatIcon path={file.path} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>
          {folder ? `${file.project} > ${folder}` : file.project}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <span className="shrink-0 text-paragraph-mini font-medium text-muted-foreground">
          Mentioned in {file.mentionCount}{" "}
          {file.mentionCount === 1 ? "post" : "posts"}
        </span>
      </ItemActions>
    </Item>
  );
}
