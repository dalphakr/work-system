import { fileCommands } from "@work-system/protocol/projects";
import {
  CopyIcon,
  DownloadIcon,
  FileIcon,
  FileImageIcon,
  FolderOpenIcon,
  GitCommitHorizontalIcon,
  LockIcon,
  MonitorIcon,
  RefreshCwIcon,
  RotateCwIcon,
  WifiOffIcon,
} from "lucide-react";
import { RequestError } from "../api";
import type { Route } from "../navigation";
import { useLargeReaderText } from "../reader-text";
import { fileSize } from "../transfer";
import { Problem } from "../ui";
import { useApp, useCopy, useProjects, useRead } from "../workspace";
import { fileIcon, ReaderState } from "./browser";
import { inspect, nearestFolder } from "./kinds";

type File = Extract<Route, { kind: "file" }>;
export type Progress = { offset: number; total: number };
export type Update = { branch?: string; accept: () => void };

export function VersionNotice({
  name,
  file,
  updated,
}: {
  name: string;
  file: File;
  updated?: Update;
}) {
  const ui = useApp();
  const markdown = inspect(name).kind === "markdown";
  const stacked = useLargeReaderText(markdown && !!updated && !file.ref);
  if (file.ref)
    return (
      <div className="fr-notice">
        <GitCommitHorizontalIcon size={16} strokeWidth={1.75} aria-hidden />
        <span>
          Version <code>{file.ref.slice(0, 7)}</code>. Comments are on the
          latest version.
        </span>
        <button
          type="button"
          onClick={() =>
            ui.go(
              { kind: "file", projectId: file.projectId, path: file.path },
              true,
            )
          }
        >
          Open latest
        </button>
      </div>
    );
  if (!updated) return null;
  return (
    <div className="fr-notice-dock">
      <div
        className="fr-notice"
        role="status"
        data-stacked={stacked || undefined}
      >
        <RefreshCwIcon size={16} strokeWidth={1.75} aria-hidden />
        <span>
          {markdown ? "New version" : `A newer version of ${name} is`}{" "}
          {updated.branch ? `on ${updated.branch}` : "available"}.
        </span>
        <button
          className={markdown ? "fr-button" : undefined}
          type="button"
          onClick={updated.accept}
        >
          Refresh
        </button>
      </div>
    </div>
  );
}

export function Opening({
  name,
  text,
  progress,
}: {
  name: string;
  text?: boolean;
  progress?: Progress;
}) {
  const Icon = fileIcon(name);
  if (text)
    return (
      <div
        className="fr-reading-placeholder"
        role="status"
        aria-label="Opening file"
      >
        {[44, 92, 86, 60, 0, 30, 88, 94, 72, 0, 90, 55].map((width, index) => (
          <i key={width || -index} style={{ width: `${width}%` }} />
        ))}
      </div>
    );
  return (
    <div className="fr-state fr-centered" role="status">
      <Icon size={24} strokeWidth={1.75} aria-hidden />
      <b>{`Opening ${name}`}</b>
      {progress && progress.total > 0 && (
        <>
          <progress
            aria-label="File download"
            value={progress.offset}
            max={progress.total}
          />
          <p>
            {fileSize(progress.offset)} of {fileSize(progress.total)}
          </p>
        </>
      )}
    </div>
  );
}

function MissingFile({
  file,
  retry,
  error,
}: {
  file: File;
  retry: () => void;
  error: unknown;
}) {
  const ui = useApp();
  const { projectId, path } = file;
  const projects = useProjects();
  const project =
    projects.isSuccess &&
    projects.data.projects.find((p) => p.id === projectId);
  const tree = useRead(
    fileCommands.listTree,
    { projectId },
    !!project,
    "files",
  );
  if (!project || tree.isError) return <Problem error={error} retry={retry} />;
  return (
    <div className="fr-state fr-centered" role="alert">
      <FileIcon size={24} strokeWidth={1.75} aria-hidden />
      <b>This file is no longer available</b>
      <p>It was moved, renamed or deleted in {project.name}.</p>
      <button
        className="fr-button"
        type="button"
        disabled={!tree.isSuccess}
        onClick={() => {
          if (tree.isSuccess)
            ui.go({
              kind: "folder",
              projectId,
              folder: nearestFolder(path, tree.data.paths),
            });
        }}
      >
        <FolderOpenIcon size={16} aria-hidden />
        Open folder
      </button>
    </div>
  );
}

function FileDenied({ file, retry }: { file: File; retry: () => void }) {
  const projects = useProjects();
  const name = projects.isSuccess
    ? projects.data.projects.find((project) => project.id === file.projectId)
        ?.name
    : undefined;
  return (
    <div className="fr-centered">
      <ReaderState
        alert
        icon={LockIcon}
        title="You don't have access to this file"
        text={`Ask a project admin for access${name ? ` to ${name}` : ""}, then try again.`}
        retry={retry}
      />
    </div>
  );
}

export function FileError({
  error,
  file,
  retry,
}: {
  error: unknown;
  file?: File;
  retry: () => void;
}) {
  const copy = useCopy();
  if (error instanceof RequestError) {
    if (
      file &&
      !file.ref &&
      error.code === "not_found" &&
      error.message === "File not found."
    )
      return <MissingFile file={file} error={error} retry={retry} />;
    // Project removal is deliberately indistinguishable from a missing
    // project. Keep missing blobs, revisions and older media servers separate.
    if (
      file &&
      (error.code === "forbidden" ||
        (error.code === "not_found" &&
          error.message ===
            "This page doesn't exist or you don't have access."))
    )
      return <FileDenied file={file} retry={retry} />;
    const old =
      error.status === 404 &&
      error.code === "http_error" &&
      error.message === "Update your workspace server to read this file.";
    if (file && (error.code === "too_large" || old)) {
      const Icon = old ? MonitorIcon : FileIcon;
      const name = file.path.split("/").at(-1) ?? file.path;
      const size = error.byteSize;
      return (
        <div className="fr-state fr-centered" role="alert">
          <Icon size={24} strokeWidth={1.75} aria-hidden />
          <b>
            {old
              ? "Ask a workspace admin to update the server"
              : "This file is too large to open on mobile"}
          </b>
          <p>
            {old
              ? "Until then, project PDF, audio and video files open on desktop. Attached to a message, they open here."
              : size !== undefined
                ? `${name} is ${fileSize(size)}. Open it on desktop.`
                : `Open ${name} on desktop.`}
          </p>
          <button
            className="fr-button"
            type="button"
            onClick={() => copy(file.path)}
          >
            <CopyIcon size={16} aria-hidden />
            Copy file path
          </button>
        </div>
      );
    }
  }
  if (
    (error instanceof RequestError &&
      error.status === 0 &&
      error.code !== "invalid_media") ||
    !navigator.onLine
  )
    return (
      <div className="fr-centered">
        <ReaderState
          icon={WifiOffIcon}
          alert
          title="Couldn't open this file"
          text="Can't reach the server."
          retry={retry}
        />
      </div>
    );
  return <Problem error={error} retry={retry} />;
}

export function NoPreview({
  name,
  size,
  save,
  pending,
  retry,
}: {
  name: string;
  size: number;
  save: () => void;
  pending: boolean;
  retry?: () => void;
}) {
  const Icon = retry ? FileImageIcon : fileIcon(name);
  const format = name.split(".").at(-1)?.toUpperCase();
  const message = retry
    ? `${name} may be damaged, or its contents aren't a ${format} image. Try again, or save a copy to open it in another app.`
    : `${name} · ${fileSize(size)}`;
  return (
    <div className="fr-state fr-centered" role={retry ? "alert" : "status"}>
      <Icon size={24} strokeWidth={1.75} aria-hidden />
      <b>{retry ? "Couldn't read this image" : "No preview available"}</b>
      <p>{message}</p>
      <div>
        {retry && (
          <button type="button" className="fr-button" onClick={retry}>
            <RotateCwIcon size={16} aria-hidden />
            Try again
          </button>
        )}
        <button
          type="button"
          className="fr-button"
          disabled={pending}
          onClick={save}
        >
          <DownloadIcon size={16} aria-hidden />
          Save a copy
        </button>
      </div>
    </div>
  );
}
