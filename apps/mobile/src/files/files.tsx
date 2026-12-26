import { useQuery } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { projectMediaFormat } from "@work-system/protocol/project-media";
import { fileCommands } from "@work-system/protocol/projects";
import {
  CopyIcon,
  DownloadIcon,
  EllipsisVerticalIcon,
  FileAudioIcon,
  FileIcon,
  FileImageIcon,
  FileTextIcon,
  FileVideoIcon,
  FolderClosedIcon,
  GitBranchIcon,
  MessageCircleIcon,
  RefreshCwIcon,
  TextQuoteIcon,
  WrapTextIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DocumentBody, useBlobUrl } from "../body";
import { firstLine, publicThreads, type Route } from "../navigation";
import { More } from "../timeline";
import {
  type AttachmentBytes,
  download,
  exportCopy,
  fileSize,
  fromBase64,
} from "../transfer";
import {
  Empty,
  Filter,
  Group,
  Header,
  IconButton,
  Loading,
  Page,
  Problem,
  Row,
  State,
} from "../ui";
import {
  useApp,
  useCopy,
  useProjects,
  useRead,
  useScreenState,
  useTask,
} from "../workspace";
import { children, inspect } from "./kinds";
import { type ProjectBlob, readProjectMedia } from "./project-media";
import "./files.css";

type FolderRoute = Extract<Route, { kind: "folder" }>;
type ProjectFile = Extract<Route, { kind: "file" }>;
type Attachment = Extract<Route, { kind: "attachment" }>;
type Origin = ProjectFile | Attachment;
const Pdf = lazy(() => import("./pdf"));
const icons = {
  markdown: FileTextIcon,
  text: FileIcon,
  binary: FileIcon,
  image: FileImageIcon,
  audio: FileAudioIcon,
  video: FileVideoIcon,
  pdf: FileTextIcon,
};

export function FileScreen({
  route,
}: {
  route: Origin | FolderRoute | { kind: "files" };
}) {
  if (route.kind === "folder") return <Folder route={route} />;
  if (route.kind === "files") return <Projects />;
  return route.kind === "file" ? (
    <OpenFile route={route} />
  ) : (
    <OpenAttachment route={route} />
  );
}

function Projects() {
  const projects = useProjects(),
    ui = useApp();
  const [term, set] = useScreenState("filter", "");
  const list = projects.data?.projects.filter((p) =>
    p.name.toLowerCase().includes(term.trim().toLowerCase()),
  );
  return (
    <Page className="menu">
      <Filter value={term} onChange={set} placeholder="Find a project" />
      <Group title="Project files">
        <State
          query={projects}
          empty={
            !list?.length &&
            (term ? "No matching projects." : "No joined projects yet.")
          }
        >
          {list?.map((project) => (
            <Row
              key={project.id}
              icon={FolderClosedIcon}
              label={project.name}
              detail={project.defaultBranch}
              arrow
              onClick={() =>
                ui.go({ kind: "folder", projectId: project.id, folder: "" })
              }
            />
          ))}
        </State>
      </Group>
    </Page>
  );
}
function Folder({ route }: { route: FolderRoute }) {
  const { folder, projectId } = route;
  const project = useProjects().data?.projects.find((p) => p.id === projectId);
  const files = useRead(fileCommands.listTree, { projectId }, true, "files");
  const [term, set] = useScreenState("filter", "");
  const [limit, increase] = useScreenState("limit", 120);
  const ui = useApp();
  const items = useMemo(
    () => children(files.data?.paths ?? [], folder, term),
    [folder, files.data?.paths, term],
  );
  const title = folder.split("/").at(-1) || project?.name || "Files";
  return (
    <Page
      header={
        <Header
          title={title}
          context={
            folder
              ? [project?.name, ...folder.split("/").slice(0, -1)].join(" / ")
              : project?.defaultBranch
          }
          action={
            <IconButton
              label="Refresh files"
              icon={RefreshCwIcon}
              disabled={files.isFetching}
              onClick={() => void files.refetch()}
            />
          }
        />
      }
    >
      <Filter
        value={term}
        onChange={(value) => {
          set(value);
          increase(120);
        }}
        placeholder="Search this project"
      />
      <State
        query={files}
        empty={
          !items.length &&
          (term ? "No matching files." : "This folder is empty.")
        }
      >
        <Group>
          {items.slice(0, limit).map((row) => (
            <Row
              key={row.path}
              label={row.name}
              detail={term && row.path !== row.name ? row.path : undefined}
              arrow={row.folder}
              icon={
                row.folder ? FolderClosedIcon : icons[inspect(row.name).kind]
              }
              onClick={() =>
                ui.go(
                  row.folder
                    ? { kind: "folder", projectId, folder: row.path }
                    : { kind: "file", projectId, path: row.path },
                )
              }
            />
          ))}
        </Group>
        {limit < items.length && (
          <More pending={false} load={() => increase(limit + 120)} />
        )}
      </State>
    </Page>
  );
}

function OpenFile({ route }: { route: ProjectFile }) {
  const { projectId, path, ref } = route;
  const { api } = useApp();
  const project = useProjects().data?.projects.find((p) => p.id === projectId);
  const media = projectMediaFormat(path) !== null;
  const [progress, set] = useState("");
  const remote = useQuery({
    queryKey: ["files", "project-media", projectId, path, ref],
    enabled: media,
    gcTime: 0,
    queryFn: ({ signal, client, queryKey }) =>
      readProjectMedia(
        api,
        { projectId, path, ref },
        signal,
        (offset, total) => set(`${fileSize(offset)} / ${fileSize(total)}`),
        client.getQueryData<ProjectBlob>(queryKey),
      ),
  });
  const latest = useRead(
    fileCommands.read,
    { projectId, path },
    !ref && !media,
    "files",
  );
  const snapshot = useRead(
    fileCommands.readAtRef,
    { projectId, path, ref: ref ?? "" },
    !!ref && !media,
    "files",
  );
  const query = media ? remote : ref ? snapshot : latest;
  const bytes = useMemo(() => {
    if (!query.data) return;
    if ("bytes" in query.data) return query.data.bytes;
    return query.data.encoding === "base64"
      ? fromBase64(query.data.content)
      : new TextEncoder().encode(query.data.content);
  }, [query.data]);
  const name = path.split("/").at(-1) ?? path;
  const context = [project?.name, ...path.split("/").slice(0, -1)]
    .filter(Boolean)
    .join(" / ");
  return (
    <Viewer
      origin={route}
      name={name}
      context={context}
      query={query}
      bytes={bytes}
      progress={media ? progress : undefined}
      revision={query.data?.revision}
    />
  );
}
function OpenAttachment({ route }: { route: Attachment }) {
  const { api } = useApp();
  const [progress, set] = useState("");
  const query = useQuery({
    queryKey: ["files", "attachment", route.id],
    gcTime: 0,
    queryFn: ({ signal, client, queryKey }) =>
      download(
        api,
        route.id,
        signal,
        (offset, total) => set(`${fileSize(offset)} / ${fileSize(total)}`),
        client.getQueryData<AttachmentBytes>(queryKey),
      ),
  });
  return (
    <Viewer
      origin={route}
      name={query.data?.name ?? route.name}
      context="Attachment"
      query={query}
      bytes={query.data?.bytes}
      progress={progress}
    />
  );
}
function Mentions({ origin }: { origin: ProjectFile }) {
  const ui = useApp();
  const mentions = useRead(c.fileMentions, {
    projectId: origin.projectId,
    path: origin.path,
  });
  const items = publicThreads(mentions.data?.threads);
  return (
    <State query={mentions} empty={!items.length && "No mentions yet."}>
      <Group>
        {items.map((v) => (
          <Row
            key={v.id}
            label={firstLine(v.body)}
            icon={MessageCircleIcon}
            onClick={() => ui.go({ kind: "thread", id: v.id })}
          />
        ))}
      </Group>
    </State>
  );
}
function FileConversation({ origin }: { origin: ProjectFile }) {
  const ui = useApp();
  const query = useRead(fileCommentCommands.get, {
    projectId: origin.projectId,
    path: origin.path,
  });
  const id = query.data?.channelId;
  return (
    <Group title="Conversation">
      <State query={query}>
        {id && (
          <Row
            label="Comments"
            icon={MessageCircleIcon}
            trail={<small>{query.data?.threadCount}</small>}
            onClick={() => ui.go({ kind: "channel", id })}
          />
        )}
      </State>
      <Row
        icon={TextQuoteIcon}
        label="Mentions"
        onClick={() =>
          ui.show("File mentions", <Mentions origin={origin} />, {
            nested: true,
          })
        }
      />
    </Group>
  );
}
function FileMenu({
  origin,
  bytes,
  name,
  refresh,
  revision,
  wrap,
  toggle,
}: {
  origin: Origin;
  bytes: Uint8Array<ArrayBuffer>;
  name: string;
  refresh: () => void;
  revision?: string;
  wrap: boolean;
  toggle?: (next: boolean) => void;
}) {
  const ui = useApp(),
    task = useTask(),
    copy = useCopy();
  return (
    <>
      <Group>
        <Row
          icon={DownloadIcon}
          label="Save a copy"
          detail={fileSize(bytes.length)}
          disabled={task.pending}
          onClick={() =>
            task.run(async () => {
              const saved = await exportCopy(name, bytes);
              if (saved) {
                ui.close();
                ui.toast("Copy saved");
              }
            })
          }
        />
        <Problem error={task.error} />
        {toggle && (
          <Row
            icon={WrapTextIcon}
            label="Wrap lines"
            selected={wrap}
            onClick={() => {
              toggle(!wrap);
              ui.close();
            }}
          />
        )}
        {origin.kind === "file" && (
          <Row
            icon={CopyIcon}
            label="Copy file path"
            onClick={() => {
              copy(origin.path);
              ui.close();
            }}
          />
        )}
        {revision && (
          <Row
            icon={GitBranchIcon}
            label="Copy revision"
            detail={revision}
            onClick={() => {
              copy(revision);
              ui.close();
            }}
          />
        )}
        <Row
          icon={RefreshCwIcon}
          label="Reload"
          onClick={() => {
            ui.close();
            refresh();
          }}
        />
      </Group>
      {origin.kind === "file" && !origin.ref && (
        <FileConversation origin={origin} />
      )}
    </>
  );
}
function Viewer({
  origin,
  name,
  context,
  bytes,
  query,
  progress,
  revision,
}: {
  origin: Origin;
  name: string;
  context: string;
  bytes?: Uint8Array<ArrayBuffer>;
  progress?: string;
  revision?: string;
  query: {
    isPending: boolean;
    isSuccess: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
  };
}) {
  const ui = useApp();
  const [wrap, set] = useScreenState("wrap", false);
  const file = useMemo(() => inspect(name, bytes), [name, bytes]);
  const url = useBlobUrl(bytes, file.kind === "pdf" ? undefined : file.mime);
  const save = useTask(),
    copy = useCopy();
  const inProject = origin.kind === "file";
  const appleMenu = bytes
    ? [
        [
          {
            title: "Save a copy",
            image: "square.and.arrow.down",
            disabled: save.pending,
            run: () =>
              save.run(async () => {
                if (await exportCopy(name, bytes)) ui.toast("Copy saved");
              }),
          },
        ],
        [
          ...(file.kind === "text"
            ? [
                {
                  title: "Wrap lines",
                  image: "text.alignleft",
                  selected: wrap,
                  run: () => set(!wrap),
                },
              ]
            : []),
          ...(inProject
            ? [
                {
                  title: "Copy file path",
                  image: "doc.on.doc",
                  run: () => copy(origin.path),
                },
              ]
            : []),
          ...(revision
            ? [
                {
                  title: "Copy revision",
                  image: "point.3.connected.trianglepath.dotted",
                  run: () => copy(revision),
                },
              ]
            : []),
          {
            title: "Reload",
            image: "arrow.clockwise",
            run: () => void query.refetch(),
          },
        ],
        inProject && !origin.ref
          ? [
              {
                title: "Discussion and mentions",
                image: "bubble.left.and.bubble.right",
                run: () => ui.show(name, <FileConversation origin={origin} />),
              },
            ]
          : [],
      ]
    : undefined;
  const menu = () =>
    bytes &&
    ui.show(
      name,
      <FileMenu
        name={name}
        bytes={bytes}
        origin={origin}
        revision={revision}
        refresh={() => void query.refetch()}
        wrap={wrap}
        toggle={file.kind === "text" ? set : undefined}
      />,
    );
  const header = (
    <Header
      title={name}
      context={context}
      menu={appleMenu}
      action={
        <IconButton
          label="File menu"
          icon={EllipsisVerticalIcon}
          disabled={!query.isSuccess}
          onClick={menu}
        />
      }
    />
  );
  if (query.isPending)
    return (
      <Page header={header}>
        <Loading label={progress || "Opening file…"} />
      </Page>
    );
  if (!query.isSuccess || !bytes)
    return (
      <Page header={header}>
        <Problem error={query.error} retry={() => void query.refetch()} />
      </Page>
    );
  return (
    <Page header={header} className={`m-file m-file-${file.kind}`}>
      <Problem error={save.error} />
      {!bytes.length ? (
        <Empty>This file is empty.</Empty>
      ) : file.kind === "text" ? (
        <TextFile
          text={file.text ?? ""}
          wrap={wrap}
          line={origin.kind === "file" ? origin.line : undefined}
        />
      ) : file.kind === "markdown" ? (
        <Markdown text={file.text ?? ""} origin={origin} />
      ) : file.kind === "pdf" ? (
        <Suspense fallback={<Loading label="Opening PDF…" />}>
          <Pdf bytes={bytes} page={origin.page} />
        </Suspense>
      ) : file.kind === "binary" ? (
        <Empty icon={FileIcon}>
          No preview available.
          <button type="button" className="m-outline" onClick={menu}>
            File options
          </button>
        </Empty>
      ) : url ? (
        <Media url={url} kind={file.kind} name={name} origin={origin} />
      ) : (
        <Loading />
      )}
    </Page>
  );
}
function TextFile({
  text,
  line,
  wrap,
}: {
  text: string;
  line?: number;
  wrap: boolean;
}) {
  const el = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const port = el.current?.closest(".m-scroll");
    if (port && line && line > 1 && port.scrollTop === 0)
      port.scrollTop = 22 * (line - 1);
  }, [line]);
  return (
    <pre className="m-text-file" ref={el} data-wrap={wrap || undefined}>
      {text}
    </pre>
  );
}
function Markdown({ text, origin }: { text: string; origin: Origin }) {
  const projectId = origin.kind === "file" ? origin.projectId : undefined;
  const files = useRead(
    fileCommands.listTree,
    { projectId: projectId ?? "" },
    !!projectId,
    "files",
  );
  return (
    <div className="m-file-document">
      <DocumentBody
        source={text}
        files={files.data?.paths}
        projectId={projectId}
        path={origin.kind === "file" ? origin.path : origin.name}
        line={origin.kind === "file" ? origin.line : undefined}
        version={origin.kind === "file" ? origin.ref : undefined}
      />
    </div>
  );
}
function Media({
  url,
  kind,
  name,
  origin,
}: {
  url: string;
  kind: "image" | "video" | "audio";
  name: string;
  origin: Origin;
}) {
  const projectId = origin.kind === "file" ? origin.projectId : "";
  const path =
    origin.kind === "file" ? origin.path.replace(/\.[^./]+$/, ".vtt") : "";
  const mayHaveCaptions =
    !!projectId && kind !== "image" && origin.kind === "file" && !origin.ref;
  const files = useRead(
    fileCommands.listTree,
    { projectId },
    mayHaveCaptions,
    "files",
  );
  const sidecar = useRead(
    fileCommands.read,
    { projectId, path },
    mayHaveCaptions && files.data?.paths.includes(path) === true,
    "files",
  );
  const captions = useMemo(() => {
    if (
      sidecar.isSuccess &&
      sidecar.data.encoding === "utf8" &&
      sidecar.data.content.startsWith("WEBVTT")
    ) {
      return new TextEncoder().encode(sidecar.data.content);
    }
    return undefined;
  }, [sidecar.isSuccess, sidecar.data]);
  const track = useBlobUrl(captions, "text/vtt");
  const [broken, set] = useState(false);
  const [zoom, enlarge] = useState(false);
  useEffect(() => {
    set(false);
    enlarge(false);
  }, [url]);
  if (broken)
    return (
      <Empty>
        Can’t preview this format on this device. Use the file menu to save a
        copy.
      </Empty>
    );
  return (
    <div className="m-media" data-zoom={zoom || undefined}>
      {kind === "image" ? (
        <button
          type="button"
          aria-label="Zoom image"
          aria-pressed={zoom}
          onClick={() => enlarge(!zoom)}
        >
          <img src={url} alt={name} onError={() => set(true)} />
        </button>
      ) : kind === "audio" ? (
        <>
          <FileAudioIcon size={36} />
          <strong>{name}</strong>
          {/* biome-ignore lint/a11y/useMediaCaption: Show the adjacent WebVTT track only when it exists. */}
          <audio
            controls
            src={url}
            preload="metadata"
            aria-label={name}
            onError={() => set(true)}
          >
            {track && <track kind="captions" label="Captions" src={track} />}
          </audio>
        </>
      ) : (
        /* biome-ignore lint/a11y/useMediaCaption: Show the adjacent WebVTT track only when it exists. */
        <video
          src={url}
          controls
          playsInline
          aria-label={name}
          preload="metadata"
          onError={() => set(true)}
        >
          {track && <track kind="captions" label="Captions" src={track} />}
        </video>
      )}
    </div>
  );
}
