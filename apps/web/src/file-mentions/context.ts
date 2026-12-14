import type {
  FileReference,
  MarkdownFileContext,
  MarkdownFileOption,
} from "@work-system/markdown";
import type { FileTreeAction } from "@work-system/ui/patterns/files/files-types";
import { parseFileLink } from "../file-route.ts";
import type { RefOrigin } from "../pinned-file";

export type ProjectFiles = {
  projectId: string;
  identifier: string;
  name: string;
  /** The linked GitHub repository, `owner/repo`. */
  repository?: string;
  paths: readonly string[];
  aliasesByPath?: MarkdownFileContext["aliasesByPath"];
};

export type MentionFile = FileReference & {
  projectId: string;
  refOrigin?: RefOrigin;
};
type FileAction = FileTreeAction | "background";

interface ContextOptions {
  origin: string;
  /** Additional A-63 1 cryptographically verified origins of the same server. */
  verifiedOrigins?: readonly string[];
  /** Each entry is a project and source the viewer is authorized to use. */
  sources: readonly ProjectFiles[];
  currentProjectId?: string;
  documentPath?: string;
  localRoot?: string;
  recentFiles?: readonly MentionFile[];
  /** The owner supplies actions from the current file frame and permissions. */
  onFileAction: (file: MentionFile, action: FileAction) => void;
  allowDrawer?: boolean;
  state?: MarkdownFileContext["pickerState"];
  resolveCustomFile?: (
    file: MentionFile,
  ) => ReturnType<NonNullable<MarkdownFileContext["resolveCustomFile"]>>;
  resolveImage?: (file: MentionFile) => string | undefined;
  readProjectText?: (file: MentionFile, signal: AbortSignal) => Promise<string>;
  onMissingWikiFile?: (name: string) => void;
  resolveMemberMention?: MarkdownFileContext["resolveMemberMention"];
  renderConversationLink?: MarkdownFileContext["renderConversationLink"];
  resolveConversationLink?: MarkdownFileContext["resolveConversationLink"];
}

function fileUrl(origin: string, project: ProjectFiles, path: string) {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return new URL(
    `/projects/${encodeURIComponent(project.identifier)}/files/${encoded}`,
    origin,
  ).href;
}

function fromFileUrl(
  origins: readonly string[],
  raw: string,
  sources: readonly ProjectFiles[],
): MentionFile | undefined {
  if (!/^https?:\/\//i.test(raw) && !raw.startsWith("/projects/")) return;
  const primary = origins[0];
  if (!primary) return;
  try {
    const url = new URL(raw, primary);
    if (!origins.includes(url.origin) || url.username || url.password) return;
    const parsed = parseFileLink(url);
    if (!parsed || parsed.comments) return;
    const project = sources.find(
      (source) => source.identifier.toUpperCase() === parsed.identifier,
    );
    if (!project) return;
    const { path, line, endLine, page, ref, refOrigin } = parsed.address;
    return {
      projectId: project.projectId,
      path,
      ...(ref && { ref, refOrigin }),
      ...(line && { line }),
      ...(endLine && { endLine }),
      ...(page && { page }),
    };
  } catch {
    return;
  }
}

export function createFileMentionContext(
  options: ContextOptions,
): MarkdownFileContext {
  const origin = new URL(options.origin).origin;
  const allowedOrigins = [
    origin,
    ...(options.verifiedOrigins ?? []).flatMap((item) => {
      try {
        const normalized = new URL(item).origin;
        return normalized === origin ? [] : [normalized];
      } catch {
        return [];
      }
    }),
  ];
  const current = options.sources.find(
    ({ projectId }) => projectId === options.currentProjectId,
  );
  const readText = options.readProjectText;
  const sources = options.currentProjectId
    ? current
      ? [current]
      : []
    : options.sources;
  const byId = new Map(sources.map((project) => [project.projectId, project]));
  const authorized = new Set(options.sources.map(({ projectId }) => projectId));
  const paths = new Map(
    sources.map((project) => [project.projectId, new Set(project.paths)]),
  );
  const nameCounts = new Map<string, number>();
  for (const { name } of sources)
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);

  function option(
    project: ProjectFiles,
    path: string,
    line?: number,
  ): MarkdownFileOption {
    const ref = { projectId: project.projectId, path };
    return {
      ...ref,
      ...(line && { line }),
      ...(options.currentProjectId
        ? {}
        : {
            project:
              (nameCounts.get(project.name) ?? 0) > 1
                ? `${project.name} (${project.identifier})`
                : project.name,
            href: fileUrl(origin, project, path),
          }),
      icon: options.resolveCustomFile?.(ref)?.icon,
    };
  }

  function scoped(file: FileReference): MentionFile | undefined {
    const projectId = file.projectId ?? current?.projectId;
    if (projectId && authorized.has(projectId)) return { ...file, projectId };
  }

  return {
    origin,
    currentProjectId: current?.projectId,
    githubRepository: current?.repository,
    files: current?.paths,
    aliasesByPath: current?.aliasesByPath,
    options: sources.flatMap((project) =>
      project.paths.map((path) => option(project, path)),
    ),
    recents: options.recentFiles?.flatMap(({ projectId, path, line }) => {
      const project = byId.get(projectId);
      return project && paths.get(projectId)?.has(path)
        ? [option(project, path, line)]
        : [];
    }),
    documentPath: current ? options.documentPath : undefined,
    localRoot: current ? options.localRoot : undefined,
    pickerState: options.state,
    allowDrawer: options.allowDrawer,
    resolveMemberMention: options.resolveMemberMention,
    renderConversationLink: options.renderConversationLink,
    resolveConversationLink: options.resolveConversationLink,
    resolveFileLink: (href) =>
      fromFileUrl(allowedOrigins, href, options.sources),
    onFileAction: (file, action) => {
      const ref = scoped(file);
      if (ref) options.onFileAction(ref, action);
    },
    resolveCustomFile:
      options.resolveCustomFile &&
      ((file) => {
        const ref = scoped(file);
        return ref && options.resolveCustomFile?.(ref);
      }),
    resolveImage:
      current && options.resolveImage
        ? (path) =>
            options.resolveImage?.({ projectId: current.projectId, path })
        : undefined,
    readProjectText:
      current && readText
        ? (path, signal) =>
            readText({ projectId: current.projectId, path }, signal)
        : undefined,
    onMissingWikiFile: options.onMissingWikiFile,
  };
}
