import { useQuery } from "@tanstack/react-query";
import { projectMediaFormat } from "@work-system/protocol/project-media";
import { fileCommands } from "@work-system/protocol/projects";
import { FileIcon } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { RequestError } from "../api";
import { DocumentBody, useBlobUrl } from "../body";
import type { Route } from "../navigation";
import {
  type AttachmentBytes,
  download,
  exportCopy,
  fileSize,
  fromBase64,
} from "../transfer";
import { Empty, Loading, Page, Problem } from "../ui";
import {
  useApp,
  useProjects,
  useRead,
  useScreenState,
  useTask,
} from "../workspace";
import { FileHeader } from "./actions";
import { Folder, Projects } from "./browser";
import { remoteSource } from "./document-data";
import { inspect } from "./kinds";
import { AudioPlayer, Picture, VideoFailure, VideoPlayer } from "./player";
import { type ProjectBlob, readProjectMedia } from "./project-media";
import { TextFile } from "./source";
import "./files.css";
import "./source.css";

type FolderRoute = Extract<Route, { kind: "folder" }>;
type ProjectFile = Extract<Route, { kind: "file" }>;
type Attachment = Extract<Route, { kind: "attachment" }>;
type Origin = ProjectFile | Attachment;
const Pdf = lazy(() => import("./pdf"));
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

function OpenFile({ route }: { route: ProjectFile }) {
  const { projectId, path, ref, refOrigin } = route;
  const { api } = useApp();
  const project = useProjects().data?.projects.find((p) => p.id === projectId);
  const media = projectMediaFormat(path) !== null;
  const [progress, set] = useState("");
  const remote = useQuery({
    queryKey: ["files", "project-media", projectId, path, ref, refOrigin],
    enabled: media,
    gcTime: 0,
    queryFn: ({ signal, client, queryKey }) =>
      readProjectMedia(
        api,
        { projectId, path, ref, refOrigin },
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
    { projectId, path, ref: ref ?? "", refOrigin },
    !!ref && !media,
    "files",
  );
  const query = media ? remote : ref ? snapshot : latest;
  const bytes = useMemo(() => {
    if (!query.isSuccess || !query.data) return;
    if ("bytes" in query.data) return query.data.bytes;
    return query.data.encoding === "base64"
      ? fromBase64(query.data.content)
      : new TextEncoder().encode(query.data.content);
  }, [query.data, query.isSuccess]);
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
      bytes={query.isSuccess ? query.data.bytes : undefined}
      progress={progress}
    />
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
  const [wrap, set] = useScreenState("wrap", /\.(mdx|txt|log)$/i.test(name));
  const file = useMemo(() => inspect(name, bytes), [name, bytes]);
  const url = useBlobUrl(bytes, file.kind === "pdf" ? undefined : file.mime);
  const saveTask = useTask();
  const save = () =>
    saveTask.run(async () => {
      if (bytes && query.isSuccess && (await exportCopy(name, bytes)))
        ui.toast("Copy saved");
    });
  const refresh = () => void query.refetch();
  const header = (
    <FileHeader
      origin={origin}
      title={name}
      context={context}
      bytes={query.isSuccess ? bytes : undefined}
      revision={revision}
      wrap={wrap}
      toggle={file.kind === "text" ? () => set(!wrap) : undefined}
      save={save}
      pending={saveTask.pending}
      refresh={refresh}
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
        {file.kind === "video" &&
        (!(query.error instanceof RequestError) || query.error.status === 0) ? (
          <VideoFailure name={name} retry={refresh} />
        ) : (
          <Problem error={query.error} retry={refresh} />
        )}
      </Page>
    );
  return (
    <Page header={header} className={`m-file m-file-${file.kind}`}>
      <Problem error={saveTask.error} />
      {!bytes.length ? (
        <Empty>This file is empty.</Empty>
      ) : file.kind === "text" ? (
        <TextFile
          text={file.text ?? ""}
          wrap={wrap}
          endLine={origin.kind === "file" ? origin.endLine : undefined}
          line={origin.kind === "file" ? origin.line : undefined}
        />
      ) : file.kind === "markdown" ? (
        <Markdown text={file.text ?? ""} origin={origin} revision={revision} />
      ) : file.kind === "pdf" ? (
        <Suspense fallback={<Loading label="Opening PDF…" />}>
          <Pdf key={revision} bytes={bytes} page={origin.page} />
        </Suspense>
      ) : file.kind === "binary" ? (
        <Empty icon={FileIcon}>
          No preview available.
          <button type="button" className="m-outline" onClick={save}>
            Save a copy
          </button>
        </Empty>
      ) : url ? (
        <Media
          key={url}
          retry={refresh}
          size={bytes.length}
          url={url}
          kind={file.kind}
          name={name}
          origin={origin}
        />
      ) : (
        <Loading />
      )}
    </Page>
  );
}
function Markdown({
  text,
  origin,
  revision,
}: {
  text: string;
  origin: Origin;
  revision?: string;
}) {
  const projectId = origin.kind === "file" ? origin.projectId : undefined;
  const files = useRead(
    fileCommands.listTree,
    { projectId: projectId ?? "" },
    !!projectId && origin.kind === "file" && !origin.ref,
    "files",
  );
  return (
    <div className="m-file-document">
      <DocumentBody
        source={text}
        binding={
          origin.kind === "file" ? remoteSource(origin, revision) : undefined
        }
        refOrigin={origin.kind === "file" ? origin.refOrigin : undefined}
        files={
          files.isSuccess && origin.kind === "file" && !origin.ref
            ? files.data.paths
            : undefined
        }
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
  size,
  retry,
  kind,
  name,
  origin,
}: {
  url: string;
  size: number;
  retry: () => void;
  kind: "image" | "video" | "audio";
  name: string;
  origin: Origin;
}) {
  const projectId = origin.kind === "file" ? origin.projectId : "";
  const ref = origin.kind === "file" ? origin.ref : undefined;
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
  const current = useRead(
    fileCommands.read,
    { projectId, path },
    mayHaveCaptions && files.data?.paths.includes(path) === true,
    "files",
  );
  const pinned = useRead(
    fileCommands.readAtRef,
    {
      projectId,
      path,
      ref: ref ?? "",
      refOrigin: origin.kind === "file" ? origin.refOrigin : undefined,
    },
    !!ref && kind !== "image",
    "files",
  );
  const sidecar = ref ? pinned : current;
  const captions = useMemo(() => {
    if (
      (ref || (files.isSuccess && files.data.paths.includes(path))) &&
      sidecar.isSuccess &&
      sidecar.data.encoding === "utf8" &&
      sidecar.data.content.startsWith("WEBVTT")
    ) {
      return new TextEncoder().encode(sidecar.data.content);
    }
    return undefined;
  }, [ref, files.isSuccess, files.data, path, sidecar.isSuccess, sidecar.data]);
  const track = useBlobUrl(captions, "text/vtt");
  if (kind === "image") return <Picture name={name} url={url} />;
  const Player = kind === "audio" ? AudioPlayer : VideoPlayer;
  return (
    <Player name={name} size={size} url={url} track={track} retry={retry} />
  );
}
