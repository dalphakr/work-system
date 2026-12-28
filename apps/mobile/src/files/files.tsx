import { useQuery, useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { projectMediaFormat } from "@work-system/protocol/project-media";
import { fileCommands } from "@work-system/protocol/projects";
import { FileIcon } from "lucide-react";
import {
  lazy,
  Suspense,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { RequestError } from "../api";
import { DocumentBody, useBlobUrl } from "../body";
import { isDirect, nameOf, type Route } from "../navigation";
import {
  type AttachmentBytes,
  download,
  exportCopy,
  fromBase64,
} from "../transfer";
import { Page, Problem } from "../ui";
import {
  useApp,
  useProjects,
  useRead,
  useScreenState,
  useTask,
} from "../workspace";
import { type FileAction, FileHeader } from "./actions";
import { Folder, Projects, ReaderState } from "./browser";
import { documentScope, remoteSource } from "./document-data";
import {
  FileError,
  NoPreview,
  Opening,
  type Progress,
  type Update,
  VersionNotice,
} from "./file-states";
import { inspect } from "./kinds";
import { AudioPlayer, Picture, VideoPlayer } from "./player";
import { type ProjectBlob, readProjectMedia } from "./project-media";
import { ReportFile } from "./report-screen";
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
    <OpenFile key={JSON.stringify(route)} route={route} />
  ) : (
    <OpenAttachment key={route.id} route={route} />
  );
}

function OpenFile({ route }: { route: ProjectFile }) {
  const { projectId, path, ref, refOrigin } = route;
  const { api, toast } = useApp();
  const project = useProjects().data?.projects.find((p) => p.id === projectId);
  const media = projectMediaFormat(path) !== null;
  const [progress, set] = useState<Progress>();
  const remote = useQuery({
    queryKey: ["files", "project-media", projectId, path, ref, refOrigin],
    enabled: media,
    gcTime: 0,
    queryFn: ({ signal, client, queryKey }) =>
      readProjectMedia(
        api,
        { projectId, path, ref, refOrigin },
        signal,
        (offset, total) => set({ offset, total }),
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
  // A newer document may arrive while reading. Keep the visible revision,
  // including its copy action, until Refresh. Forget it immediately on lost access.
  const [reading, setReading] = useState<ProjectBlob>();
  const current =
    !ref &&
    bytes &&
    query.isSuccess &&
    query.data.revision &&
    (inspect(name).kind === "markdown" || /\.pdf$/i.test(name))
      ? { bytes, revision: query.data.revision }
      : undefined;
  if (reading && !current) setReading(undefined);
  if (!reading && current) setReading(current);
  const changed = current && reading && current.revision !== reading.revision;
  return (
    <Viewer
      origin={route}
      name={name}
      updated={
        changed
          ? {
              branch: project?.defaultBranch,
              accept: () => {
                setReading(current);
                toast("Reloaded");
              },
            }
          : undefined
      }
      context={context}
      query={query}
      bytes={current && reading ? reading.bytes : bytes}
      progress={media ? progress : undefined}
      revision={current && reading ? reading.revision : query.data?.revision}
    />
  );
}
function OpenAttachment({ route }: { route: Attachment }) {
  const { api, me } = useApp();
  const [progress, set] = useState<Progress>();
  const query = useQuery({
    queryKey: ["files", "attachment", route.id],
    gcTime: 0,
    queryFn: ({ signal, client, queryKey }) =>
      download(
        api,
        route.id,
        signal,
        (offset, total) => set({ offset, total }),
        client.getQueryData<AttachmentBytes>(queryKey),
      ),
  });
  // Only a post already visible to this member can supply an origin. Direct
  // attachment links have no source. Do not infer one by searching the workspace.
  const room = useRead(
    c.getChannel,
    { channelId: route.channelId ?? "" },
    query.isSuccess && !!route.channelId,
  );
  const channel =
    query.isSuccess && room.isSuccess && route.channelId === room.data.id
      ? room.data
      : undefined;
  const context =
    channel &&
    ["workspace", "project", "dm", "group_dm", "self"].includes(channel.type)
      ? `Attachment in ${isDirect(channel) ? "" : "# "}${nameOf(channel, me.member.id)}`
      : "Attachment";
  return (
    <Viewer
      origin={route}
      name={query.data?.name ?? route.name}
      context={context}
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
  updated,
}: {
  origin: Origin;
  name: string;
  context: string;
  bytes?: Uint8Array<ArrayBuffer>;
  progress?: Progress;
  revision?: string;
  updated?: Update;
  query: {
    isPending: boolean;
    isSuccess: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => Promise<{
      isSuccess: boolean;
      data?: { revision?: string } | { bytes: Uint8Array };
    }>;
  };
}) {
  const ui = useApp();
  const [wrap, set] = useScreenState("wrap", /\.(mdx|txt|log)$/i.test(name));
  const file = useMemo(() => inspect(name, bytes), [name, bytes]);
  const url = useBlobUrl(bytes, file.kind === "pdf" ? undefined : file.mime);
  const [tools, setTools] = useState<FileAction[]>();
  const saveTask = useTask();
  const save = () =>
    saveTask.run(async () => {
      if (bytes && query.isSuccess && (await exportCopy(name, bytes)))
        ui.toast("Copy saved");
    });
  const cache = useQueryClient();
  const projectFile = origin.kind === "file" ? origin : undefined;
  const refreshId = useRef(0);
  useLayoutEffect(
    () => () => {
      refreshId.current++;
    },
    [],
  );
  const refresh =
    updated?.accept ??
    (async () => {
      const request = ++refreshId.current;
      const result = await query.refetch();
      // Only acknowledge an explicit, successful refresh in this viewer.
      // A new revision of an open document still needs the reader's consent.
      if (request !== refreshId.current || !result.isSuccess || !result.data)
        return;
      const unchanged =
        "revision" in result.data
          ? !!revision && result.data.revision === revision
          : "bytes" in result.data && result.data.bytes === bytes;
      const held =
        projectFile &&
        !projectFile.ref &&
        (file.kind === "markdown" || file.kind === "pdf") &&
        !!revision;
      if (bytes && (unchanged || !held))
        ui.toast(unchanged ? "Already up to date" : "Reloaded");
      if (projectFile && file.kind === "markdown" && unchanged) {
        const binding = remoteSource(projectFile, revision);
        if (binding)
          void cache.invalidateQueries({
            queryKey: [
              "data",
              "document",
              documentScope(
                ui.me.workspace.id,
                ui.me.member.id,
                binding,
                ui.connection,
              ),
            ],
          });
      }
    });
  const notice =
    projectFile &&
    bytes?.length &&
    (file.kind === "markdown" || file.kind === "pdf") ? (
      <VersionNotice file={projectFile} name={name} updated={updated} />
    ) : null;
  const empty = (
    <div className="fr-centered">
      <ReaderState icon={FileIcon} title="This file is empty" />
    </div>
  );
  const header = (
    <FileHeader
      origin={origin}
      title={name}
      context={context}
      bytes={query.isSuccess ? bytes : undefined}
      discussWhileOpening={
        query.isPending ||
        (query.error instanceof RequestError &&
          query.error.code === "too_large")
      }
      revision={revision}
      wrap={wrap}
      tools={bytes && file.kind === "pdf" ? tools : undefined}
      toggle={file.kind === "text" ? () => set(!wrap) : undefined}
      save={save}
      pending={saveTask.pending}
      refresh={refresh}
    />
  );
  if (query.isPending)
    return (
      <Page header={header}>
        <Opening
          name={name}
          text={
            !!projectFile &&
            (file.kind === "markdown" || file.kind === "text") &&
            !/\.(zip|xlsx|docx|pptx)$/i.test(name)
          }
          progress={progress}
        />
      </Page>
    );
  if (!query.isSuccess || !bytes)
    return (
      <Page header={header}>
        <FileError file={projectFile} error={query.error} retry={refresh} />
      </Page>
    );
  if (file.kind === "markdown")
    return (
      <ReportFile header={header} key={revision}>
        <Problem error={saveTask.error} />
        {notice}
        {bytes.length ? (
          <Markdown
            text={file.text ?? ""}
            origin={origin}
            revision={revision}
          />
        ) : (
          empty
        )}
      </ReportFile>
    );
  return (
    <Page header={header} className={`m-file m-file-${file.kind}`}>
      <Problem error={saveTask.error} />
      {!bytes.length ? (
        empty
      ) : file.kind === "text" ? (
        <TextFile
          text={file.text ?? ""}
          wrap={wrap}
          endLine={origin.kind === "file" ? origin.endLine : undefined}
          line={origin.kind === "file" ? origin.line : undefined}
        />
      ) : file.kind === "pdf" ? (
        <>
          {notice}
          <Suspense fallback={<Opening name={name} />}>
            <Pdf
              key={revision}
              bytes={bytes}
              page={origin.page}
              name={name}
              save={save}
              pending={saveTask.pending}
              setTools={setTools}
            />
          </Suspense>
        </>
      ) : file.kind === "binary" ? (
        <NoPreview
          name={name}
          size={bytes.length}
          save={save}
          pending={saveTask.pending}
        />
      ) : url ? (
        <Media
          key={url}
          save={save}
          pending={saveTask.pending}
          retry={refresh}
          bytes={bytes}
          url={url}
          kind={file.kind}
          name={name}
          origin={origin}
        />
      ) : (
        <Opening name={name} progress={progress} />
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
  save,
  pending,
  url,
  bytes,
  retry,
  kind,
  name,
  origin,
}: {
  save: () => void;
  pending: boolean;
  url: string;
  bytes: Uint8Array;
  retry: () => void;
  kind: "image" | "video" | "audio";
  name: string;
  origin: Origin;
}) {
  const size = bytes.length;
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
  if (kind === "image")
    return (
      <Picture
        name={name}
        url={url}
        save={save}
        pending={pending}
        size={size}
        retry={retry}
      />
    );
  const props = { name, size, url, track, retry };
  return kind === "audio" ? (
    <AudioPlayer {...props} bytes={bytes} />
  ) : (
    <VideoPlayer {...props} />
  );
}
