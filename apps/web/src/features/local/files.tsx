import {
  type UseQueryResult,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { MarkdownView } from "@work-system/markdown";
import { fileCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { DiscardUnsavedFileDialog } from "@work-system/ui/patterns/files/file-dialogs";
import {
  type FileBanner,
  type FileBannerAction,
  FileTabBody,
  type FileTabContent,
  FileTabHeader,
  type FileTreeAction,
  type FileTreeTarget,
  fileFormatOf,
  fileNameOf,
} from "@work-system/ui/patterns/files/index";
import { FolderClosed } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { CommandError, callCommand } from "../../api";
import type { ScreenProps } from "../../feature";
import { attachmentFileLocation } from "../../frame-file-page";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { AttachmentFile } from "./attachment-file";
import { useBuiltinMedia } from "./builtin-media";
import {
  canWriteProjectFiles,
  hasProjectRuntime,
  LocalCommandError,
  msg,
  type Project,
} from "./client";
import { useCurrentFileIssue } from "./current-file-issue";
import { DocumentMentions } from "./document-mentions";
import { useFileActions } from "./file-actions";
import { useFileComments } from "./file-comment-state";
import {
  fileLoc,
  fileProjectQuery,
  fileTreeQuery,
  listing,
  listKey,
  locationOf,
  type Preview,
  previewOf,
  readKey,
  readPreview,
} from "./file-data";
import { useRemoteFileEvents } from "./file-events";
import type { FilePosition } from "./file-navigation";
import { projectResource } from "./file-opening";
import { FileTextSurface } from "./file-text-surface";
import {
  DefaultFileEntry,
  FileOpenWith,
  useFileTypes,
} from "./file-view-choice";
import { isLocalFolderRequired } from "./folder-required";
import { useLinkFolder } from "./link-folder-required";
import {
  type EditorActions,
  type EditorStatus,
  LocalDocument,
} from "./local-document";
import { recordFileOpen } from "./recent-files";

export { FilesSidebar } from "./files-sidebar";

function failure(e: unknown) {
  return e instanceof LocalCommandError || e instanceof CommandError
    ? e.code
    : undefined;
}
export function FilesScreen(p: ScreenProps) {
  useRemoteFileEvents(p.session);
  const attachment = attachmentFileLocation(p.location);
  if (attachment?.attachmentSource === "local")
    return <AttachmentFile {...p} id={attachment.attachmentId} local />;
  return attachment ? (
    <DefaultFileEntry
      {...p}
      renderOpening={(opening) => (
        <AttachmentFile {...p} id={attachment.attachmentId} opening={opening} />
      )}
      resource={{
        attachmentId: attachment.attachmentId,
        page: attachment.page,
        name: p.location.title ?? "Attachment",
      }}
    >
      <AttachmentFile {...p} id={attachment.attachmentId} />
    </DefaultFileEntry>
  ) : (
    <RepositoryFiles {...p} />
  );
}
function RepositoryFiles(p: ScreenProps) {
  const at = locationOf(p.location);
  const project = useQuery(fileProjectQuery(p.session, at.projectId));
  if (!at.projectId)
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyTitle>Choose a project</EmptyTitle>
        </EmptyHeader>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            window.dispatchEvent(new Event("work-system:open-project-files"))
          }
        >
          <FolderClosed data-icon="inline-start" />
          Open Project Files
        </Button>
      </Empty>
    );
  if (!project.data || project.isError)
    return (
      <FileTabBody
        path={at.path}
        source="remote"
        content={{
          kind: project.error
            ? ["forbidden", "not_found"].includes(failure(project.error) ?? "")
              ? "no-access"
              : "error"
            : "loading",
        }}
        onRetry={() => void project.refetch()}
      />
    );
  if (at.ref)
    return (
      <PinnedFileEntry
        {...p}
        project={project.data}
        path={at.path}
        position={{ ...at, ref: at.ref }}
        jump={at.jump}
      />
    );
  return (
    <ProjectBody
      key={JSON.stringify([
        p.session.workspace.id,
        p.session.member.id,
        project.data.id,
        at.path,
        at.ref,
      ])}
      {...p}
      project={project.data}
      path={at.path}
      jump={at.jump}
      position={at}
    />
  );
}
// 06 FS-03: a device with a linked folder opens the pinned commit from its own
// Git, so the File view waits until the folder's state is known.
function PinnedFileEntry(
  p: ScreenProps & {
    project: Project;
    path: string;
    position: FilePosition & { ref: string };
    jump?: string;
  },
) {
  const tree = useQuery(fileTreeQuery(p.session, p.project.id));
  if (tree.isPending)
    return (
      <FileTabBody
        path={p.path}
        source="remote"
        content={{ kind: "loading" }}
      />
    );
  return (
    <DefaultFileEntry
      {...p}
      resource={projectResource(
        p.project.id,
        p.path,
        !!tree.data?.local,
        p.position,
      )}
    >
      <PinnedFileView {...p} />
    </DefaultFileEntry>
  );
}
function ProjectBody(
  p: ScreenProps & {
    project: Project;
    path: string;
    jump?: string;
    position: FilePosition;
  },
) {
  const { session, project, path, navigate } = p,
    cache = useQueryClient();
  const q = useQuery({
    queryKey: listKey(session, project.id),
    queryFn: () => listing(project.id),
    refetchInterval: (q) => (q.state.data?.local ? 2000 : false),
  });
  const actions = useFileActions(
    project,
    !!q.data?.local,
    q.data?.branch ?? project.defaultBranch,
    session,
    navigate,
  );
  useEffect(() => {
    function moved(e: Event) {
      if (!(e instanceof CustomEvent) || e.detail.projectId !== project.id)
        return;
      const { from, to } = e.detail;
      if (path === from || path.startsWith(`${from}/`))
        navigate(fileLoc(project.id, to + path.slice(from.length)), {
          target: "current",
        });
    }
    window.addEventListener("work-system:file-moved", moved);
    return () => window.removeEventListener("work-system:file-moved", moved);
  }, [navigate, project.id, path]);
  if (q.error) {
    const missingFolder = [
      "not_connected",
      "folder_missing",
      "local_folder_required",
    ].includes(failure(q.error) ?? "");
    return (
      <>
        <Empty role="alert" className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              {missingFolder
                ? "Local folder unavailable"
                : "Couldn't load files."}
            </EmptyTitle>
            <EmptyDescription className="wrap-anywhere">
              {msg(q.error)}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {missingFolder && hasProjectRuntime() ? (
              <Button variant="outline" onClick={() => void actions.link()}>
                Reconnect folder
              </Button>
            ) : (
              !missingFolder && (
                <RetryButton
                  pending={q.isFetching}
                  onClick={() => void q.refetch({ cancelRefetch: false })}
                />
              )
            )}
          </EmptyContent>
        </Empty>
        {actions.dialogs}
      </>
    );
  }
  if (!q.data)
    return (
      <FileTabBody path={path} source="remote" content={{ kind: "loading" }} />
    );
  if (!path)
    return (
      <>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              {q.data.paths.length ? "Choose a file" : "No files yet"}
            </EmptyTitle>
            {q.data.paths.length > 0 && (
              <EmptyDescription>
                Choose a file in the project tree.
              </EmptyDescription>
            )}
          </EmptyHeader>
        </Empty>
        {actions.dialogs}
      </>
    );
  const src = q.data.local ? "local" : "remote";
  return (
    <>
      <DefaultFileEntry
        {...p}
        paths={q.data.paths}
        resource={projectResource(
          project.id,
          path,
          q.data.local,
          p.position,
          q.data.paths.some((file) => file.startsWith(`${path}/`))
            ? "folder"
            : "file",
        )}
      >
        <FileView
          {...p}
          local={q.data.local}
          branch={q.data.branch ?? project.defaultBranch}
          data={q.data}
          onAction={actions.act}
          refresh={() => {
            void cache.invalidateQueries({
              queryKey: readKey(session, src === "local", project.id, path),
            });
            void actions.refresh();
          }}
        />
      </DefaultFileEntry>
      {actions.dialogs}
    </>
  );
}
type FileViewProps = ScreenProps & {
  project: Project;
  path: string;
  jump?: string;
  position: FilePosition;
  branch: string;
  local: boolean;
  data?: Awaited<ReturnType<typeof listing>>;
  onAction: (
    a: FileTreeAction,
    t: FileTreeTarget,
    position?: FilePosition,
  ) => void;
  refresh: () => void;
};
function FileView(p: FileViewProps) {
  const read = useQuery({
    queryKey: readKey(p.session, p.local, p.project.id, p.path),
    queryFn: ({ signal }) => readPreview(p.local, p.project.id, p.path, signal),
    refetchInterval: (q) =>
      p.local && q.state.data?.kind === "text" ? 2000 : false,
  });
  return <FileViewContent {...p} read={read} />;
}

function PinnedFileView(
  p: ScreenProps & {
    project: Project;
    path: string;
    position: FilePosition & { ref: string };
    jump?: string;
  },
) {
  const { session, project, path, position } = p;
  const commit = position.ref;
  const input = {
    projectId: project.id,
    path,
    ref: commit,
    refOrigin: position.refOrigin,
  };
  // 06 FS-03: a device with a linked folder reads the commit from its own Git
  // clone. Other devices read it through the server.
  const tree = useQuery(fileTreeQuery(session, project.id));
  const local = !!tree.data?.local;
  const read = useQuery({
    queryKey: [
      "file-at-ref",
      session.workspace.id,
      session.member.id,
      local,
      input,
    ],
    enabled: !tree.isPending,
    queryFn: async ({ signal }) =>
      local
        ? readPreview(true, project.id, path, signal, commit)
        : previewOf(
            path,
            await callCommand(fileCommands.readAtRef, input, signal),
          ),
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  const actions = useFileActions(project, false, commit, session, p.navigate);
  const folder = useLinkFolder(session, project.id, () => void read.refetch());
  if (!read.isSuccess || read.fetchStatus !== "idle") {
    if (read.error instanceof CommandError && read.error.code === "too_large")
      return (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>This file is too large to preview</EmptyTitle>
          </EmptyHeader>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void actions.act(
                "open-on-github",
                { kind: "file", path },
                position,
              )
            }
          >
            Open on GitHub
          </Button>
        </Empty>
      );
    if (isLocalFolderRequired(read.error))
      return (
        <>
          {folder.error && <p role="alert">{folder.error}</p>}
          <FileTabBody
            path={path}
            source="remote"
            content={{ kind: "link-folder" }}
            onLinkFolder={folder.link}
          />
        </>
      );
    const denied =
      read.error instanceof CommandError &&
      [401, 403, 404].includes(read.error.status);
    return (
      <FileTabBody
        path={path}
        source="remote"
        content={{
          kind: read.error ? (denied ? "no-access" : "error") : "loading",
        }}
        onRetry={() => void read.refetch()}
      />
    );
  }
  return (
    <>
      <FileViewContent
        {...p}
        branch={commit}
        local={false}
        read={read}
        onAction={actions.act}
        refresh={() => void read.refetch()}
      />
      {actions.dialogs}
    </>
  );
}

function FileViewContent(p: FileViewProps & { read: UseQueryResult<Preview> }) {
  const { read } = p;
  const { session, navigate, project, path, local, branch } = p,
    source = local ? "local" : "remote",
    ref = { projectId: project.id, path },
    placement = useFramePlacement(),
    layout = frameLayouts(placement),
    format = fileFormatOf(path);
  const cache = useQueryClient();
  const maySave = () => {
    const query = cache.getQueryState<Project>(
      fileProjectQuery(session, project.id).queryKey,
    );
    return !query?.error && canWriteProjectFiles(query?.data);
  };
  const types = useFileTypes(session, project.id);
  // Linking refreshes the project tree, which reopens this tab from the local folder.
  const folder = useLinkFolder(session, project.id);
  const issues = useCurrentFileIssue(
    session,
    project.id,
    branch,
    local && !!p.data?.branch,
  );
  const comments = useFileComments(session, ref, local),
    editor = useRef<EditorActions | null>(null),
    [status, setStatus] = useState<EditorStatus>({ dirty: false, error: null }),
    [editedBranches, setEditedBranches] = useState<ReadonlySet<string>>(
      () => new Set(),
    ),
    [dismiss, setDismiss] = useState(false),
    [retryingSave, setRetryingSave] = useState(false),
    [discardEdits, setDiscardEdits] = useState(false),
    [error, setError] = useState("");
  const f = read.data,
    blob = f?.kind === "binary" ? f.blob : undefined;
  const media = useBuiltinMedia(
    path,
    p.position.ref ? undefined : blob,
    p.position.page,
  );
  const opened = read.isSuccess;
  useEffect(() => {
    if (opened && !p.position.ref) recordFileOpen(session, project.id, path);
  }, [opened, session, project.id, path, p.position.ref]);
  const { setTitle } = p;
  // 06 FV-07: the app's own view names the tab after the file, with the icon of
  // its format, also when the tab opened from an address without a title.
  useEffect(() => {
    setTitle(fileNameOf(path), "file");
  }, [setTitle, path]);
  const change = p.data?.changes.find((c) => c.path === path);
  const missing =
    failure(read.error) === "not_found" || change?.status === "deleted";
  const onAction = (action: FileTreeAction, target: FileTreeTarget) =>
    p.onAction(
      action,
      target,
      target.kind === "file" && target.path === path ? p.position : undefined,
    );
  const banners: FileBanner[] = [];
  if (status.dirty && missing) banners.push({ kind: "deleted-on-disk" });
  else if (retryingSave || status.error === "save-failed")
    banners.push({ kind: "save-failed", retrying: retryingSave });
  else if (status.error) banners.push({ kind: status.error });
  if (
    local &&
    p.data?.branch &&
    editedBranches.has(branch) &&
    issues.isSuccess &&
    issues.data === null &&
    !dismiss
  )
    banners.push({
      kind: "editing-without-issue",
      branch,
      defaultBranch: branch === project.defaultBranch,
    });
  async function banner(action: FileBannerAction) {
    try {
      if (action === "try-again" && !retryingSave) {
        setRetryingSave(true);
        try {
          await editor.current?.save();
        } finally {
          setRetryingSave(false);
        }
      }
      if (action === "reload-from-disk") await editor.current?.reload();
      if (action === "keep-my-changes") await editor.current?.keep();
      if (action === "discard") setDiscardEdits(true);
      if (action === "choose-issue")
        navigate({ kind: "project-issues", id: project.id, title: "Issues" });
      if (action === "dismiss") setDismiss(true);
    } catch (e) {
      setError(msg(e));
    }
  }
  function content(): FileTabContent {
    if (missing && !status.dirty)
      return {
        kind: "not-found",
        branch,
        hasComments: !!comments.data?.threadCount,
      };
    if (isLocalFolderRequired(read.error)) return { kind: "link-folder" };
    if (read.error && !status.dirty)
      return {
        kind: ["forbidden", "unauthorized"].includes(failure(read.error) ?? "")
          ? "no-access"
          : "error",
      };
    if (!f) return { kind: "loading" };
    if (f.kind === "no-preview" || f.kind === "too-large")
      return { kind: f.kind, size: f.size };
    if (f.kind === "text") {
      if (format === "markdown" && p.data)
        return {
          kind: "markdown",
          editor: (
            <DocumentMentions
              session={session}
              project={project}
              path={path}
              data={p.data}
              navigate={navigate}
              onError={setError}
            >
              {local && canWriteProjectFiles(project) ? (
                <LocalDocument
                  file={f}
                  maySave={maySave}
                  workspaceId={session.workspace.id}
                  projectId={project.id}
                  path={path}
                  memberId={session.member.id}
                  onEdit={() => {
                    if (p.data?.branch && !editedBranches.has(branch))
                      setEditedBranches((previous) =>
                        new Set(previous).add(branch),
                      );
                  }}
                  onStatus={setStatus}
                  actions={editor}
                  onSaved={p.refresh}
                />
              ) : (
                <MarkdownView source={f.content} />
              )}
            </DocumentMentions>
          ),
        };
      return {
        kind: "code",
        contents: f.content,
        lines: p.position.line
          ? {
              start: p.position.line,
              end: Math.max(
                p.position.line,
                p.position.endLine ?? p.position.line,
              ),
            }
          : undefined,
      };
    }
    return p.position.ref ? { kind: "no-preview", size: f.size } : media;
  }
  const host = useRef<HTMLDivElement>(null);
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (
      !e.defaultPrevented &&
      (e.metaKey || e.ctrlKey) &&
      e.shiftKey &&
      e.key.toLowerCase() === "m"
    ) {
      e.preventDefault();
      if (!e.repeat) onAction("open-comments", { kind: "file", path });
    }
  });
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    el.addEventListener("keydown", shortcut);
    return () => el.removeEventListener("keydown", shortcut);
  }, []);
  const visibleContent = content();
  const panel = (
    <FileTabBody
      path={path}
      source={source}
      narrow={layout.body === "narrow"}
      banners={banners}
      onBannerAction={(a) => void banner(a)}
      content={visibleContent}
      onAction={onAction}
      onRetry={() => void read.refetch()}
      onLinkFolder={folder.link}
    />
  );
  return (
    <div className="flex h-full min-h-0 flex-col" ref={host} tabIndex={-1}>
      <DiscardUnsavedFileDialog
        open={discardEdits && status.dirty && missing}
        onOpenChange={setDiscardEdits}
        fileName={fileNameOf(path)}
        path={path}
        onDiscard={() => {
          setDiscardEdits(false);
          editor.current?.discard();
          setStatus({ dirty: false, error: null });
          p.refresh();
        }}
      />
      <FrameHeader>
        <FileTabHeader
          menuItems={
            <FileOpenWith
              session={session}
              confirmSwitch={(open) => {
                const frameId = host.current
                  ?.closest("[data-frame]")
                  ?.getAttribute("data-frame");
                if (
                  !frameId ||
                  document.dispatchEvent(
                    new CustomEvent("work-system:before-close-frame", {
                      cancelable: true,
                      detail: { frameId, close: open },
                    }),
                  )
                )
                  open();
              }}
              menu="dropdown"
              resource={projectResource(project.id, path, local, p.position)}
              types={types.data?.types ?? []}
              paths={p.data?.paths ?? [path]}
              navigate={navigate}
            />
          }
          layout={layout.header}
          projectName={project.name}
          path={path}
          source={source}
          client={hasProjectRuntime() ? "desktop" : "runtime-disconnected"}
          branch={branch}
          commitSha={p.position.ref}
          hasCurrentIssue={!!issues.data}
          change={change}
          commentCount={
            comments.error ? null : (comments.data?.threadCount ?? null)
          }
          onOpenFolder={(folder) =>
            navigate(
              {
                kind: "project-files",
                id: JSON.stringify({ projectId: project.id, folder }),
                title: project.name,
              },
              { element: "file" },
            )
          }
          onAction={onAction}
        />
      </FrameHeader>
      {(error || folder.error) && <p role="alert">{error || folder.error}</p>}
      {f?.kind === "text" ? (
        <FileTextSurface
          workingCopy={local}
          file={ref}
          pinned={!!p.position.ref}
          defaultBranch={project.defaultBranch}
          session={session}
          source={f.content}
          navigate={navigate}
          jump={p.jump}
          line={p.position.line}
          codePosition={
            visibleContent.kind === "code" && format !== "markdown"
              ? { revision: f.revision, focused: p.focused === true }
              : undefined
          }
          canWrite={comments.data?.canPost === true}
        >
          {panel}
        </FileTextSurface>
      ) : (
        panel
      )}
    </div>
  );
}
