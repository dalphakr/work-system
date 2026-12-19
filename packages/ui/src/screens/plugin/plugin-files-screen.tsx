import {
  Alert,
  AlertAction,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Input } from "@work-system/ui/components/ui/input";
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
import {
  fileExtensionOf,
  fileFormatOf,
} from "@work-system/ui/patterns/files/file-format";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import type {
  FilesSource,
  LocalChangeStatus,
} from "@work-system/ui/patterns/files/files-types";
import { DescribedTooltip } from "@work-system/ui/patterns/thread/described-tooltip";
import { FilmIcon, TriangleAlertIcon } from "lucide-react";
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/** "document" lists every extension it queries, for plugins with their own file types. */
export type PluginFilesKind = "markdown" | "media" | "pdf" | "document";

export interface PluginFileLocation {
  type: "file";
  projectId: string;
  path: string;
  source: FilesSource;
  ref?: string;
}

/** The project's selected source when CF-19 was issued. Retire it on access, connection or branch changes. */
export interface PluginFileSource {
  projectId: string;
  source: FilesSource;
  signal: AbortSignal;
}

/** A CF-19 item. Only the image preview is supplied separately by the host (PB-15). */
export interface PluginListFile {
  projectId: string;
  projectIdentifier: string;
  projectName: string;
  path: string;
  name: string;
  kind: "file" | "folder";
  resourceUri: string;
  source: FilesSource;
  changeKind?: LocalChangeStatus;
  modifiedAt: string;
  location: PluginFileLocation;
  thumbnail?: {
    /** Null when the initial address request failed. */
    url: string | null;
    /** Recheck access for this resource and request a fresh PB-15 URL. */
    renew: (resourceUri: string, signal: AbortSignal) => Promise<string | null>;
  };
}

type FileLink = { target: PluginFileLocation; element: "fileRow" };

export type PluginFileOpenRequest = FileLink & {
  gesture: "click" | "modifierClick" | "middleClick" | "keyboard" | "longPress";
};

interface FileActions {
  /** The host chooses the destination from the frame, gesture and account preferences. */
  onOpenFile:
    | ((request: PluginFileOpenRequest) => void)
    | ((request: PluginFileOpenRequest) => Promise<unknown>);
  /** Coordinates in the plugin viewport for work-system/contextMenu (PB-11). */
  onFileContextMenu?: (request: FileLink & { x: number; y: number }) => void;
}

export type PluginFilesQuery = { extension: string; kind: "file" };
export type PluginFilesQueryResult = {
  extension: string;
  /** Capture the grants when starting the request, including for an empty or failed lookup. */
  sources: readonly PluginFileSource[];
} & (
  | { state: "ready"; items: readonly PluginListFile[] }
  | {
      state: "error";
      retrying?: boolean;
      onRetry: (query: PluginFilesQuery) => void;
    }
);

export type PluginFilesContent =
  | { state: "loading" }
  | { state: "ready"; queries: readonly PluginFilesQueryResult[] };

export interface PluginFilesScreenProps extends FileActions {
  kind: PluginFilesKind;
  /** The empty list's title, such as "No spreadsheets yet". */
  emptyTitle?: string;
  /** The host mounts PluginTabHeader outside the iframe. Standalone tabs can slot it here. */
  header?: ReactNode;
  narrow?: boolean;
  /** Only pass files returned for the current member by customFile.list. */
  content: PluginFilesContent;
  query: string;
  onQueryChange: (query: string) => void;
}

const noQueries: readonly PluginFilesQueryResult[] = [];

function belongsTo(kind: PluginFilesKind, extension: string) {
  if (kind === "document") return true;
  const format = fileFormatOf(`file.${extension}`);
  return kind === "media"
    ? format === "image" || format === "video" || format === "audio"
    : format === kind;
}

type ReadableRow = { file: PluginListFile; grant: PluginFileSource };

function lookupIsCurrent(query: PluginFilesQueryResult) {
  return (
    !query.sources.length || query.sources.some(({ signal }) => !signal.aborted)
  );
}

function groupFiles(
  kind: PluginFilesKind,
  queries: readonly PluginFilesQueryResult[],
) {
  const projects = new Map<
    string,
    { id: string; name: string; files: ReadableRow[] }
  >();
  const failed: Extract<PluginFilesQueryResult, { state: "error" }>[] = [];
  let succeeded = 0;
  for (const query of queries) {
    if (!belongsTo(kind, query.extension) || !lookupIsCurrent(query)) continue;
    if (query.state === "error") {
      failed.push(query);
      continue;
    }
    succeeded++;
    const grants = new Map(
      query.sources
        .filter((source) => !source.signal.aborted)
        .map((source) => [source.projectId, source]),
    );
    for (const file of query.items) {
      const grant = grants.get(file.projectId);
      if (
        !grant ||
        grant.source !== file.source ||
        file.kind !== "file" ||
        file.changeKind === "deleted" ||
        !file.resourceUri.startsWith("ws-file://") ||
        fileExtensionOf(file.path) !== query.extension ||
        file.location.projectId !== file.projectId ||
        file.location.path !== file.path ||
        file.location.source !== file.source
      )
        continue;
      let project = projects.get(file.projectId);
      if (!project) {
        project = { id: file.projectId, name: file.projectName, files: [] };
        projects.set(file.projectId, project);
      }
      project.files.push({ file, grant });
    }
  }
  for (const project of projects.values()) {
    project.files.sort(({ file: a }, { file: b }) => {
      const time = Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt);
      if (time) return time;
      const left = a.path.normalize();
      const right = b.path.normalize();
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }
  return { projects: [...projects.values()], failed, succeeded };
}

function useFileGroups(kind: PluginFilesKind, content: PluginFilesContent) {
  const queries = content.state === "ready" ? content.queries : noQueries;
  const store = useMemo(() => {
    const signals = [
      ...new Set(
        queries.flatMap((query) =>
          query.sources.map((source) => source.signal),
        ),
      ),
    ];
    const countRevoked = () =>
      signals.filter((signal) => signal.aborted).length;
    let revoked = countRevoked();
    let groups = groupFiles(kind, queries);
    return {
      subscribe(notify: () => void) {
        for (const signal of signals) signal.addEventListener("abort", notify);
        return () => {
          for (const signal of signals)
            signal.removeEventListener("abort", notify);
        };
      },
      getSnapshot() {
        // Once aborted, a grant cannot become current again. Searching can reuse the sorted rows.
        const next = countRevoked();
        if (next !== revoked) {
          revoked = next;
          groups = groupFiles(kind, queries);
        }
        return groups;
      },
    };
  }, [kind, queries]);
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

const modifiedTime = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function useFileThumbnail({ file, grant }: ReadableRow) {
  const initial = file.thumbnail?.url;
  const [result, setResult] = useState<{
    initial: typeof initial;
    grant: AbortSignal;
    url: string | null;
    failed: readonly string[];
    busy: boolean;
  }>();
  const current =
    result?.grant === grant.signal && result.initial === initial
      ? result
      : undefined;
  const url = current ? current.url : initial;
  const pending = useRef<{
    controller: AbortController;
    initial: typeof initial;
    grant: AbortSignal;
  } | null>(null);
  useLayoutEffect(
    () => () => {
      pending.current?.controller.abort();
      pending.current = null;
    },
    [],
  );

  function imageFailed() {
    if (!url || grant.signal.aborted) return;
    setResult({
      initial,
      grant: grant.signal,
      url: null,
      failed: [...(current?.failed ?? []), url],
      busy: false,
    });
  }
  async function retry() {
    if (!file.thumbnail || grant.signal.aborted || url !== null) return;
    if (
      pending.current?.grant === grant.signal &&
      pending.current.initial === initial
    )
      return;
    pending.current?.controller.abort();
    const controller = new AbortController();
    pending.current = { controller, initial, grant: grant.signal };
    const signal = AbortSignal.any([controller.signal, grant.signal]);
    const failed = current?.failed ?? [];
    const attempt = { initial, grant: grant.signal, failed, url: null };
    setResult({ ...attempt, busy: true });
    let fresh: string | null = null;
    try {
      fresh = await file.thumbnail.renew(file.resourceUri, signal);
    } catch {
      // The same row keeps its retry action while its read grant is current.
    }
    if (pending.current?.controller !== controller) return;
    pending.current = null;
    if (!signal.aborted)
      setResult({
        ...attempt,
        url: fresh && !failed.includes(fresh) ? fresh : null,
        busy: false,
      });
  }
  return { url, imageFailed, retry, busy: current?.busy ?? false };
}

function FileRowMedia({
  file,
  url,
  onError,
}: {
  file: PluginListFile;
  url?: string | null;
  onError: () => void;
}) {
  const format = fileFormatOf(file.path);
  if (format === "image") {
    return (
      <ItemMedia className="size-10 overflow-hidden rounded-sm bg-muted">
        {url ? (
          <img
            key={url}
            src={url}
            alt=""
            loading="lazy"
            draggable={false}
            className="size-full object-cover"
            onError={onError}
          />
        ) : (
          <FileIcon path={file.path} />
        )}
      </ItemMedia>
    );
  }
  return (
    <ItemMedia
      variant="icon"
      className={
        format === "video" || format === "audio" ? "size-10" : "size-7"
      }
    >
      {format === "video" ? (
        <FilmIcon aria-hidden />
      ) : (
        <FileIcon path={file.path} />
      )}
    </ItemMedia>
  );
}

function FileRow({
  file,
  grant,
  narrow,
  onOpenFile,
  onFileContextMenu,
}: FileActions & ReadableRow & { narrow: boolean }) {
  const name = file.name;
  const parent =
    file.path.split("/").slice(0, -1).join("/") || file.projectName;
  const [openFailed, setOpenFailed] = useState(false);
  const attempt = useRef(0);
  const preview = useFileThumbnail({ file, grant });
  const id = useId();
  const press = useRef<{
    timer: number;
    x: number;
    y: number;
    touch: boolean;
  } | null>(null);
  const held = useRef(false);
  useLayoutEffect(() => () => window.clearTimeout(press.current?.timer), []);

  function cancelHold() {
    window.clearTimeout(press.current?.timer);
    press.current = null;
  }

  function open(gesture: PluginFileOpenRequest["gesture"]) {
    if (grant.signal.aborted) return;
    const current = ++attempt.current;
    setOpenFailed(false);
    void Promise.resolve(
      onOpenFile({ target: file.location, element: "fileRow", gesture }),
    ).catch(() => {
      if (current === attempt.current && !grant.signal.aborted)
        setOpenFailed(true);
    });
  }

  return (
    <li className="flex min-w-0 items-center">
      <Item
        size="xs"
        layout={narrow ? "vertical" : "horizontal"}
        className="min-w-0 flex-1 flex-nowrap text-left hover:bg-muted"
        render={
          <a
            href={file.resourceUri}
            data-work-system-location={JSON.stringify(file.location)}
            aria-label={name}
            aria-describedby={`${id}-path ${id}-modified`}
            onPointerDown={(event) => {
              cancelHold();
              held.current = false;
              if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
              // Match LocationLink's 500ms hold and 8px movement tolerance.
              press.current = {
                x: event.clientX,
                y: event.clientY,
                touch: event.pointerType === "touch",
                timer: window.setTimeout(() => {
                  held.current = true;
                  open("longPress");
                }, 500),
              };
            }}
            onPointerMove={(event) => {
              const start = press.current;
              if (
                start &&
                Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8
              ) {
                cancelHold();
              }
            }}
            onPointerLeave={cancelHold}
            onPointerUp={cancelHold}
            onPointerCancel={cancelHold}
            onBlur={cancelHold}
            onKeyDown={(event) => {
              held.current = false;
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (!event.repeat) open("keyboard");
            }}
            onClick={(event) => {
              event.preventDefault();
              if (held.current) {
                held.current = false;
                return;
              }
              open(event.metaKey || event.ctrlKey ? "modifierClick" : "click");
            }}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              open("middleClick");
            }}
            onContextMenu={(event) => {
              if (
                grant.signal.aborted ||
                press.current?.touch ||
                held.current
              ) {
                event.preventDefault();
                return;
              }
              if (!onFileContextMenu) return;
              event.preventDefault();
              onFileContextMenu({
                target: file.location,
                element: "fileRow",
                x: event.clientX,
                y: event.clientY,
              });
            }}
          />
        }
      >
        <FileRowMedia
          file={file}
          url={preview.url}
          onError={preview.imageFailed}
        />
        <ItemContent>
          <ItemTitle
            className={cn(
              "min-w-0 shrink",
              narrow ? "max-w-full" : "max-w-1/2",
            )}
          >
            <span className="truncate" title={name}>
              {name}
            </span>
          </ItemTitle>
          <ItemDescription
            id={`${id}-path`}
            className="truncate"
            title={parent}
          >
            {parent}
          </ItemDescription>
          {openFailed && (
            <span role="alert" className="text-sm text-destructive">
              Couldn't open file
            </span>
          )}
        </ItemContent>
        <ItemActions className="shrink-0">
          <time
            id={`${id}-modified`}
            dateTime={file.modifiedAt}
            className="text-xs tabular-nums text-muted-foreground"
          >
            {modifiedTime.format(new Date(file.modifiedAt))}
          </time>
        </ItemActions>
      </Item>
      {file.thumbnail &&
        preview.url === null &&
        fileFormatOf(file.path) === "image" && (
          <DescribedTooltip title="Couldn't load the preview.">
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="mr-2 shrink-0"
              disabled={preview.busy}
              onClick={preview.retry}
            >
              Try again
            </Button>
          </DescribedTooltip>
        )}
    </li>
  );
}

const skeletonRows = [1, 2, 3, 4, 5, 6];
const emptyTitles: Record<PluginFilesKind, string> = {
  markdown: "No Markdown files yet",
  media: "No media files yet",
  pdf: "No PDF files yet",
  document: "No files yet",
};

/** The built-in plugins' Global lists (PA-15). File navigation goes through PB-11. */
export function PluginFilesScreen({
  kind,
  emptyTitle,
  header,
  narrow = false,
  content,
  query,
  onQueryChange,
  ...actions
}: PluginFilesScreenProps) {
  const { projects, failed, succeeded } = useFileGroups(kind, content);
  const needle = query.trim().normalize().toLowerCase();
  const matches = needle
    ? projects
        .map((project) => ({
          ...project,
          files: project.files.filter(({ file }) =>
            file.name.normalize().toLowerCase().includes(needle),
          ),
        }))
        .filter((project) => project.files.length > 0)
    : projects;

  return (
    <div
      data-slot="plugin-files-screen"
      className="flex size-full min-h-0 flex-col bg-background"
    >
      {header}
      <div
        className={cn(
          "mx-auto flex min-h-0 w-full max-w-300 flex-1 flex-col gap-4 py-4",
          narrow ? "px-4" : "px-6",
        )}
      >
        <Input
          type="search"
          aria-label="Search by name"
          placeholder="Search by name"
          value={query}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          className="shrink-0"
        />
        <div
          aria-busy={content.state === "loading"}
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto"
        >
          {content.state === "loading" && (
            <div aria-hidden="true" className="rounded-lg border">
              {skeletonRows.map((row) => (
                <div
                  key={row}
                  data-slot="plugin-file-loading-row"
                  className="flex items-center gap-2 px-2.5 py-2"
                >
                  <Skeleton
                    className={
                      kind === "media" ? "size-10 shrink-0" : "size-7 shrink-0"
                    }
                  />
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="ml-auto h-3 w-24" />
                </div>
              ))}
            </div>
          )}
          {failed.length > 0 && (
            <Alert>
              <TriangleAlertIcon />
              <AlertTitle>
                {succeeded ? "Couldn't load some files" : "Couldn't load files"}
              </AlertTitle>
              <AlertAction>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={failed.every((q) => q.retrying)}
                  onClick={() => {
                    for (const q of failed) {
                      if (!q.retrying && lookupIsCurrent(q))
                        q.onRetry({ extension: q.extension, kind: "file" });
                    }
                  }}
                >
                  Try again
                </Button>
              </AlertAction>
            </Alert>
          )}
          {content.state === "ready" &&
            matches.length === 0 &&
            (!failed.length || projects.length > 0) && (
              <Empty role="status">
                <EmptyHeader>
                  <EmptyTitle className="break-words">
                    {projects.length > 0
                      ? `No files match "${query}"`
                      : (emptyTitle ?? emptyTitles[kind])}
                  </EmptyTitle>
                </EmptyHeader>
              </Empty>
            )}
          {matches.map((project) => (
            <section
              key={project.id}
              aria-label={project.name}
              className="flex flex-col gap-1"
            >
              <h2
                className="truncate px-2 py-1 text-xs font-medium text-muted-foreground"
                title={project.name}
              >
                {project.name}
              </h2>
              <ul className="rounded-lg border">
                {project.files.map(({ file, grant }) => (
                  <FileRow
                    key={JSON.stringify([
                      file.source,
                      file.resourceUri,
                      file.location.ref,
                    ])}
                    file={file}
                    grant={grant}
                    narrow={narrow}
                    {...actions}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
