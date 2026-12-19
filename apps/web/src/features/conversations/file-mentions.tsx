import { useQueries, useQuery } from "@tanstack/react-query";
import {
  FileChip,
  type MarkdownFileContext,
  MarkdownFileProvider,
  type MarkdownView,
  type TaskCheckboxToggle,
  useMarkdownFiles,
} from "@work-system/markdown";
import { fileMentionTokens } from "@work-system/markdown/file-mentions";
import {
  type ConversationThread,
  conversationCommands,
  type SelectedFileMention,
  type TeamMention,
} from "@work-system/protocol/conversations";
import { fileCommands, projectCommands } from "@work-system/protocol/projects";
import { fileFormatOf } from "@work-system/ui/patterns/files/file-format";
import { type ComponentProps, type ReactNode, useMemo } from "react";
import { copyText } from "../../clipboard";
import type { ScreenProps, Session } from "../../feature";
import type { MentionFile } from "../../file-mentions/context";
import { renderIsolatedFrame } from "../../file-mentions/isolated-frame";
import { FileMentionsProvider } from "../../file-mentions/provider";
import { useFramePlacement } from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { restore } from "../../layout";
import { locationUrl } from "../../location-url";
import {
  useWorkspaceOrigins,
  workspaceOrigin,
  workspaceOrigins,
} from "../../registered-workspaces";
import { readStorage } from "../../storage.ts";
import { createUuid } from "../../uuid";
import {
  fileLoc,
  listing,
  listKey,
  locationOf,
  readPreview,
} from "../local/file-data";
import { fileTargets } from "../local/file-navigation";
import { projectResource } from "../local/file-opening";
import { useInstalledCatalog } from "../plugins/catalog-data";
import { DefaultPluginPreview } from "../plugins/default-preview";
import { fileSurfaces } from "../plugins/entries";
import { projectKey, useData } from "../projects/data";
import { ConversationAttachments } from "./attachment-body";
import { conversationLinks, mayLinkConversation } from "./conversation-link";
import { conversationLinkResolver } from "./conversation-link-resolver";
import { key } from "./data";
import { postedPluginLink } from "./posted-plugin-link";
import {
  type PostedDropdownSelection,
  PostedQueryMarkdown,
} from "./posted-query-markdown";
import { ProjectIssueReference } from "./project-issue-reference";
import type { BodyUploads } from "./upload-queue";

type Access = Pick<ScreenProps, "session" | "command" | "navigate">;
type RenderWidget = (markdown: string) => ReactNode;

function PostedMarkdownView({
  renderWidget,
  linkOrigin,
  post,
  queryPostId,
  framePostId,
  resolveMemberMention,
  ...props
}: ComponentProps<typeof MarkdownView> & {
  renderWidget?: RenderWidget;
  linkOrigin?: Parameters<typeof postedPluginLink>[1];
  post: Access;
  queryPostId?: string;
  framePostId?: string;
  retainedSelection?: PostedDropdownSelection;
  resolveMemberMention?: MarkdownFileContext["resolveMemberMention"];
}) {
  const files = useMarkdownFiles();
  const revision = useMemo(
    () => (framePostId ? createUuid() : undefined),
    [
      post.session.workspace.id,
      post.session.member.id,
      framePostId,
      props.source,
    ],
  );

  return (
    <MarkdownFileProvider
      value={{
        ...files,
        resolveMemberMention:
          resolveMemberMention ?? files?.resolveMemberMention,
        renderConversationLink: mayLinkConversation(props.source)
          ? conversationLinks(post, post.command)
          : files?.renderConversationLink,
        renderIsolatedFrame: revision
          ? (frame) => renderIsolatedFrame(frame, revision)
          : (files?.renderIsolatedFrame ?? renderIsolatedFrame),
        renderProjectIssueReference: (identifier, label) => (
          <ProjectIssueReference
            access={post}
            identifier={identifier}
            label={label}
            source={props.source}
          />
        ),
        renderReference: (ref) => {
          if (renderWidget && ref.kind === "widget")
            return renderWidget(ref.markdown);
          return (
            (linkOrigin && postedPluginLink(ref, linkOrigin)) ??
            files?.renderReference?.(ref)
          );
        },
      }}
    >
      <PostedQueryMarkdown {...props} access={post} threadId={queryPostId} />
    </MarkdownFileProvider>
  );
}

interface FileScope {
  projectId?: string | null;
  sourceChannelId?: string;
  fileMentionThreadId?: string;
  fromPostId?: string;
  attachmentStates?: ConversationThread["attachmentStates"];
  pendingPost?: boolean;
  documentQueryPostId?: string;
  retainedSelection?: PostedDropdownSelection;
  documentQueryVariables?: ComponentProps<
    typeof MarkdownView
  >["documentQueryVariables"];
  fileMentions?: readonly SelectedFileMention[];
  requireSelectedFiles?: boolean;
}
// #26 and GH-26 link to the project's GitHub repository, which the project
// context below supplies (상세 기획 11).
const githubShortReference = /(?:^|[^\w&/])(?:#|GH-)[1-9]/iu;
// query and base blocks read the project's documents (06 FM-02).
const projectDocumentBlock = /^ {0,3}(?:`{3,}|~{3,})\s*(?:query|base)\s*$/im;
const mentionsFiles = (source: string) =>
  source.includes("[") ||
  source.includes("【F:") ||
  source.includes("/projects/") ||
  // The code-comment app directive links its file (상세 기획 11).
  source.includes("::code-comment{") ||
  githubShortReference.test(source) ||
  projectDocumentBlock.test(source);
/** The file listing of a project, shared by the file menu and Share to. */
export function projectTreeQuery(
  p: Access,
  project: { id: string; role: string | null },
) {
  return {
    queryKey: project.role
      ? listKey(p.session, project.id)
      : [...listKey(p.session, project.id), "read-only"],
    queryFn: async ({ signal }: { signal: AbortSignal }) =>
      project.role
        ? listing(project.id)
        : p.command(fileCommands.listTree, { projectId: project.id }, signal),
    staleTime: 30000,
    retry: false,
  };
}
/** Files opened on this device, newest first (06 FN-01). */
export function recentFiles(session: Session): MentionFile[] {
  const storageKey = `work-system:shell:v1:${JSON.stringify([session.workspace.id, session.member.id])}`;
  const saved = readStorage(storageKey);
  if (!saved) return [];
  const files = new Map<string, MentionFile>();
  for (const entry of [...restore(saved).visits].sort(
    (a, b) => b.time - a.time,
  )) {
    if (
      entry.location.kind !== "file" &&
      entry.location.kind !== "project-files"
    )
      continue;
    const { projectId, path, line } = locationOf(entry.location);
    if (!projectId || !path) continue;
    const id = JSON.stringify([projectId, path]);
    if (!files.has(id)) files.set(id, { projectId, path, line });
  }
  return [...files.values()];
}
export function ConversationFileMentions(
  p: Access &
    FileScope & {
      source: string;
      children?: ReactNode;
      postedBody?: boolean;
      renderWidget?: RenderWidget;
      preferLocalOriginal?: boolean;
      uploads?: BodyUploads;
      teamMentions?: readonly TeamMention[];
      resolveMemberMention?: MarkdownFileContext["resolveMemberMention"];
      onToggleTaskCheckbox?: (toggle: TaskCheckboxToggle) => void;
      taskCheckboxesDisabled?: boolean;
    },
) {
  const active = mentionsFiles(p.source);
  const placement = useFramePlacement();
  const channelId = p.sourceChannelId;
  const original = useQuery({
    queryKey: [...key(p), "file-mention-channel", channelId],
    enabled: active && !!channelId,
    queryFn: ({ signal }) =>
      p.command(
        conversationCommands.getChannel,
        { channelId: channelId ?? "" },
        signal,
      ),
    retry: false,
  });
  const channelProject = channelId ? original.data?.projectId : p.projectId;
  const current = p.requireSelectedFiles ? undefined : channelProject;
  const canLoad = active && (!channelId || original.isSuccess);
  const project = useData(
    p,
    projectCommands.get,
    { projectId: current ?? "" },
    canLoad && !!current,
  );
  const joined = useData(
    p,
    projectCommands.list,
    {},
    canLoad && !current && !p.requireSelectedFiles,
  );
  const projects =
    !canLoad || p.requireSelectedFiles
      ? []
      : current
        ? project.isSuccess
          ? [project.data]
          : []
        : joined.isSuccess
          ? joined.data.projects
          : [];
  const selectedProjects = useQueries({
    queries: [...new Set(p.fileMentions?.map((file) => file.projectId))]
      .filter((id) => !projects.some((project) => project.id === id))
      .map((projectId) => ({
        queryKey: [...projectKey(p), projectCommands.get.name, { projectId }],
        enabled: canLoad,
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          p.command(projectCommands.get, { projectId }, signal),
        retry: false,
      })),
  });
  const hasFileUrl =
    canLoad && !p.requireSelectedFiles && p.source.includes("/projects/");
  const toast = useFrameToastManager();
  // Absolute references can point outside the picker's joined/current projects.
  const visible = useData(
    p,
    projectCommands.browse,
    { archived: false },
    hasFileUrl,
  );
  const archived = useData(
    p,
    projectCommands.browse,
    { archived: true },
    hasFileUrl,
  );
  const treeProjects =
    p.postedBody && p.source.includes("![[")
      ? [
          ...projects,
          ...selectedProjects.flatMap((result) =>
            result.isSuccess ? [result.data] : [],
          ),
        ]
      : projects;
  const trees = useQueries({
    queries: treeProjects.map((project) => projectTreeQuery(p, project)),
  });
  const sources = projects.map((project, i) => ({
    projectId: project.id,
    identifier: project.identifier,
    name: project.name,
    repository: project.repository,
    paths: trees[i]?.error ? [] : (trees[i]?.data?.paths ?? []),
  }));
  const listed = new Set(sources.map((source) => source.projectId));
  const linkedProjects = [
    ...selectedProjects.flatMap((result) =>
      result.isSuccess ? [result.data] : [],
    ),
    ...(hasFileUrl && visible.isSuccess ? visible.data.projects : []),
    ...(hasFileUrl && archived.isSuccess ? archived.data.projects : []),
  ];
  for (const item of linkedProjects) {
    if (listed.has(item.id)) continue;
    listed.add(item.id);
    sources.push({
      projectId: item.id,
      identifier: item.identifier,
      name: item.name,
      repository: item.repository,
      paths: [],
    });
  }
  const allowedMentions = p.fileMentions?.filter(
    (file) => canLoad && listed.has(file.projectId),
  );
  const access = current ? project : joined;
  const failed =
    (channelId && original.isError) ||
    (!p.requireSelectedFiles && access.isError) ||
    (trees.length > 0 && trees.every((tree) => tree.isError));
  const loading =
    !canLoad ||
    (!p.requireSelectedFiles && access.isPending) ||
    trees.some((tree) => tree.isPending);
  const recents = useMemo(
    () => (active ? recentFiles(p.session) : []),
    [active, p.session],
  );
  const embedTokens = useMemo(
    () =>
      p.fromPostId && p.postedBody && p.source.includes("![[")
        ? fileMentionTokens(p.source, workspaceOrigin())
        : [],
    [p.fromPostId, p.postedBody, p.source],
  );
  const candidates = useInstalledCatalog(
    p.session,
    !!p.postedBody && canLoad && active && p.source.includes("!"),
  );
  function resolvePreview(
    file: MentionFile & { heading?: string; block?: string },
  ) {
    const format = fileFormatOf(file.path);
    const index = treeProjects.findIndex(
      (project) => project.id === file.projectId,
    );
    const folderTree = trees[index];
    const folder =
      file.selectedOrdinal !== undefined &&
      folderTree?.isSuccess &&
      folderTree.data.paths.some((path) => path.startsWith(`${file.path}/`));
    const tree = folder || index < projects.length ? folderTree : undefined;
    // PW-01 applies to installed custom file types too. Keep the selection
    // and project access gates before resolving the actual default viewer.
    const custom =
      format === "other" &&
      candidates.isSuccess &&
      candidates.data.some(
        (plugin) =>
          plugin.status === "enabled" &&
          fileSurfaces(plugin, file.path, "file").preview,
      );
    if (!folder && !custom && format !== "pdf" && format !== "markdown") return;
    if (!tree || file.projectId !== current || folder) {
      const selected = allowedMentions?.some(
        (mention) =>
          mention.projectId === file.projectId &&
          mention.path === file.path &&
          (!folder || mention.ordinal === file.selectedOrdinal),
      );
      if ((!folder && !custom && format !== "markdown") || !selected) return;
    }
    if (tree) {
      if (!tree.isSuccess || (!folder && !tree.data.paths.includes(file.path)))
        return;
    } else if (
      !selectedProjects.some(
        (project) => project.isSuccess && project.data.id === file.projectId,
      )
    ) {
      return;
    }
    const local =
      !!tree?.data && "local" in tree.data && tree.data.local === true;
    const resource = projectResource(
      file.projectId,
      file.path,
      local,
      file,
      folder ? "folder" : "file",
    );
    const token =
      (folder || custom) && file.selectedOrdinal !== undefined
        ? embedTokens[file.selectedOrdinal]
        : undefined;
    return {
      preview: (
        <DefaultPluginPreview
          resource={
            format === "markdown"
              ? { ...resource, heading: file.heading, block: file.block }
              : resource
          }
          fromPostId={token ? p.fromPostId : undefined}
          referenceMarkdown={token && p.source.slice(token.start, token.end)}
          session={p.session}
          navigate={p.navigate}
          fallback={<FileChip file={file} />}
        />
      ),
    };
  }
  /** Reads project text for query and base blocks and .base and .canvas embeds. */
  async function readProjectText(file: MentionFile, signal: AbortSignal) {
    const index = treeProjects.findIndex(
      (project) => project.id === file.projectId,
    );
    const tree = trees[index]?.data;
    if (!tree?.paths.includes(file.path))
      throw new Error("The file isn't in this project.");
    const local = "local" in tree && tree.local === true;
    const preview = await readPreview(local, file.projectId, file.path, signal);
    if (preview.kind !== "text") throw new Error("The file isn't text.");
    return preview.content;
  }
  const allowedOrigins = useWorkspaceOrigins();
  const resolveConversationLink = useMemo(
    () =>
      conversationLinkResolver({
        origin: workspaceOrigins,
        command: p.command,
        postedData: true,
      }),
    [p.command],
  );
  return (
    <FileMentionsProvider
      origin={workspaceOrigin()}
      verifiedOrigins={allowedOrigins}
      currentProjectId={current ?? undefined}
      sources={sources}
      recentFiles={recents}
      state={failed ? "error" : loading ? "loading" : "ready"}
      allowDrawer={placement !== "drawer"}
      resolveCustomFile={p.postedBody && canLoad ? resolvePreview : undefined}
      readProjectText={canLoad ? readProjectText : undefined}
      resolveMemberMention={p.resolveMemberMention}
      resolveConversationLink={resolveConversationLink}
      renderConversationLink={p.postedBody ? undefined : conversationLinks(p)}
      onFileAction={(file, action) => {
        const project = sources.find((s) => s.projectId === file.projectId);
        if (!project) return;
        const loc = fileLoc(file.projectId, file.path, file);
        if (fileTargets.has(action)) {
          if (action === "open-in-drawer" && placement === "drawer") return;
          const ordinal = file.selectedOrdinal;
          // Other positions (for example a fixed commit) use the ordinary File visit.
          if (
            p.fileMentionThreadId &&
            ordinal !== undefined &&
            !file.ref &&
            !file.page &&
            !file.heading &&
            !file.block &&
            !file.endLine &&
            allowedMentions?.some(
              (mention) =>
                mention.ordinal === ordinal &&
                mention.projectId === file.projectId &&
                mention.path === file.path &&
                mention.line === file.line,
            )
          ) {
            loc.selectedFileMention = {
              threadId: p.fileMentionThreadId,
              ordinal,
            };
          }
          p.navigate(loc, { element: "file", target: fileTargets.get(action) });
          return;
        }
        switch (action) {
          case "copy-path":
            void copyText(file.path).catch(() =>
              toast?.add({ type: "error", title: "Couldn't copy path." }),
            );
            return;
          case "copy-link":
            void copyText(locationUrl(loc, project.identifier).href).catch(() =>
              toast?.add({ type: "error", title: "Couldn't copy link." }),
            );
            return;
          case "open-comments":
            p.navigate(
              {
                kind: "fileComments",
                id: loc.id,
                title: "Comments",
              },
              { element: "file", target: "drawer" },
            );
            return;
        }
      }}
    >
      <ConversationAttachments {...p}>
        {p.postedBody ? (
          <PostedMarkdownView
            renderWidget={p.renderWidget}
            linkOrigin={
              p.fromPostId && p.source.includes("plugin://")
                ? {
                    session: p.session,
                    navigate: p.navigate,
                    threadId: p.fromPostId,
                  }
                : undefined
            }
            post={p}
            resolveMemberMention={p.resolveMemberMention}
            source={p.source}
            fileMentions={allowedMentions}
            requireSelectedFiles={p.requireSelectedFiles}
            teamMentions={p.teamMentions}
            documentQueryVariables={p.documentQueryVariables}
            framePostId={p.fromPostId}
            queryPostId={p.documentQueryPostId}
            retainedSelection={p.retainedSelection}
            onToggleTaskCheckbox={p.onToggleTaskCheckbox}
            taskCheckboxesDisabled={p.taskCheckboxesDisabled}
          />
        ) : (
          p.children
        )}
      </ConversationAttachments>
    </FileMentionsProvider>
  );
}
export function ConversationMarkdown(
  p: Access &
    FileScope & {
      source: string;
      preferLocalOriginal?: boolean;
      renderWidget?: RenderWidget;
      teamMentions?: readonly TeamMention[];
      resolveMemberMention?: MarkdownFileContext["resolveMemberMention"];
      onToggleTaskCheckbox?: (toggle: TaskCheckboxToggle) => void;
      taskCheckboxesDisabled?: boolean;
    },
) {
  return mentionsFiles(p.source) ? (
    <ConversationFileMentions {...p} postedBody />
  ) : (
    <PostedMarkdownView
      source={p.source}
      renderWidget={p.renderWidget}
      post={p}
      resolveMemberMention={p.resolveMemberMention}
      teamMentions={p.teamMentions}
      documentQueryVariables={p.documentQueryVariables}
      framePostId={p.fromPostId}
      queryPostId={p.documentQueryPostId}
      retainedSelection={p.retainedSelection}
      onToggleTaskCheckbox={p.onToggleTaskCheckbox}
      taskCheckboxesDisabled={p.taskCheckboxesDisabled}
    />
  );
}
