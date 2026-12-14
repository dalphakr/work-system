import {
  FileMentionChip,
  type FilePickerFile,
} from "@work-system/ui/patterns/files/file-picker";
import type { FileTreeAction } from "@work-system/ui/patterns/files/files-types";
import { createContext, type ReactNode, useContext } from "react";
import type { IsolatedFrame } from "./isolated-frame";
import {
  type FileReference,
  pickerWikiPath,
  resolveFile,
  resolveWikiFile,
} from "./syntax";

export interface MarkdownFileOption extends FilePickerFile {
  projectId?: string;
  line?: number;
  /** An authorized file URL to insert outside a project. */
  href?: string;
}

export interface MarkdownCustomFile {
  icon?: ReactNode;
  /** Supplied by the host from the active plugin's authorized Preview. */
  preview?: ReactNode;
}

export interface MarkdownReference {
  kind: "link" | "image" | "widget";
  target: string;
  markdown: string;
  label?: ReactNode;
  /**
   * An app directive line (06 FM-02, P-313). The host draws its confirmed
   * file chip or thread link inside `card`, and `fallback` (the source line)
   * until then or when the viewer can't open the target.
   */
  directive?: {
    card: (link: ReactNode) => ReactNode;
    fallback: ReactNode;
  };
}

export interface MarkdownMemberMention {
  name: string;
  isSelf?: boolean;
}

export interface ConversationLinkResolution {
  /** Link destination stored immediately (`thread://{id}` or channel URL). */
  href: string;
  /** Label stored until resolution finishes or if resolution fails. */
  placeholder: string;
  /**
   * Resolves the stored label once the host checks access and privacy:
   * - string: replace the placeholder with this label (public thread first line)
   * - null: restore the original link text/URL (public channel address)
   * - undefined: keep the placeholder ("Private conversation")
   */
  resolve: (signal: AbortSignal) => Promise<string | null | undefined>;
}

type FileOpenTarget = "default" | "background" | "drawer";

export interface MarkdownFileContext {
  /**
   * An installed File may attach a result to an editable named SQL fence.
   * `runs` counts ⌘Enter presses in the block, which run it again (08 EV-09).
   */
  renderQueryResult?: (name: string, sql: string, runs: number) => ReactNode;
  renderDocumentBlock?: (source: string) => ReactNode;
  renderDocumentInlineValue?: (source: string) => ReactNode;
  /** The installed File host verifies project picture candidates against the parent revision. */
  projectPictures?: boolean;
  origin?: string;
  currentProjectId?: string;
  /** The project's linked GitHub repository, `owner/repo`, for `#26` and `GH-26`. */
  githubRepository?: string;
  files?: readonly string[];
  aliasesByPath?: import("./syntax").WikiAliasesByPath;
  documentPath?: string;
  localRoot?: string;
  /**
   * Reads a text file of the current project (`files`) for query and base
   * blocks and .base and .canvas embeds (06 FM-02, stage 4). Hosts supply it
   * only where the reader may read the project.
   */
  readProjectText?: (path: string, signal: AbortSignal) => Promise<string>;
  /** Full source listing in channels outside a project, or with custom icons. */
  options?: readonly MarkdownFileOption[];
  /** Recent files already scoped to this source by the host. */
  recents?: readonly MarkdownFileOption[];
  pickerState?: "loading" | "ready" | "error";
  allowDrawer?: boolean;
  onOpenFile?: (file: FileReference, disposition: "tab" | "drawer") => void;
  onFileAction?: (
    file: FileReference,
    action: FileTreeAction | "background",
  ) => void;
  resolveFileLink?: (href: string) => FileReference | undefined;
  resolveCustomFile?: (file: FileReference) => MarkdownCustomFile | undefined;
  onMissingWikiFile?: (name: string) => void;
  resolveImage?: (path: string) => string | undefined;
  onOpenUrl?: (url: string) => void;
  renderReference?: (reference: MarkdownReference) => ReactNode;
  /** Resolves the exact issue ID with the reader's current access. */
  renderProjectIssueReference?: (
    identifier: string,
    label: ReactNode,
  ) => ReactNode;
  /** Reader-authorized IDs used by the installed File's editable surface. */
  projectIssueLinks?: ReadonlySet<string>;
  /**
   * Resolves a `member://{id}` mention (01 M-06) to the member's current
   * display name and whether the mention targets the viewer.
   */
  resolveMemberMention?: (
    memberId: string,
  ) => MarkdownMemberMention | undefined;
  /**
   * Draws a link that may point to a thread or channel (01 T-10, 06 FV-11).
   * The host returns `link` for other targets and until it knows the viewer
   * can't see the target, which then shows the Private conversation chip.
   */
  renderConversationLink?: (target: string, link: ReactNode) => ReactNode;
  /**
   * Recognizes a workspace conversation link inserted into an editor (01 T-10,
   * D-44) and resolves whether its stored label may be updated after insertion.
   */
  resolveConversationLink?: (
    target: string,
  ) => ConversationLinkResolution | undefined;
  /**
   * Shows a `{% html %}` block or an `{% iframe %}` page in a frame the host
   * can load (06 FM-02). Without it the block draws its own sandbox frame.
   */
  renderIsolatedFrame?: (frame: IsolatedFrame) => ReactNode;
}

const FileContext = createContext<MarkdownFileContext | undefined>(undefined);

export function MarkdownFileProvider({
  value,
  children,
}: {
  value: MarkdownFileContext;
  children: ReactNode;
}) {
  return <FileContext value={value}>{children}</FileContext>;
}

export function useMarkdownFiles() {
  return useContext(FileContext);
}

export function pickerFiles(
  context: MarkdownFileContext,
  query: string,
): readonly MarkdownFileOption[] {
  if (context.pickerState === "loading" || context.pickerState === "error")
    return [];
  const term = query.trim().toLowerCase();
  if (!term) return context.recents?.slice(0, 8) ?? [];
  const candidates =
    context.options ?? context.files?.map((path) => ({ path })) ?? [];
  const matchesName = ({ path }: MarkdownFileOption) =>
    (path.split("/").at(-1) ?? path).toLowerCase().includes(term);
  return candidates
    .filter(({ path }) => path.toLowerCase().includes(term))
    .sort(
      (left, right) => Number(matchesName(right)) - Number(matchesName(left)),
    )
    .slice(0, 8);
}

export function pickerWikiTarget(
  file: MarkdownFileOption,
  context: MarkdownFileContext,
) {
  const candidates =
    context.files ?? context.options?.map((option) => option.path) ?? [];
  return pickerWikiPath(file.path, candidates, context.aliasesByPath);
}

export function markdownFileReference(
  context: MarkdownFileContext,
  href: string,
  wiki: boolean,
) {
  return wiki
    ? resolveWikiFile(href, context)
    : (context.resolveFileLink?.(href) ??
        (context.files || context.documentPath || context.localRoot
          ? resolveFile(href, context)
          : undefined));
}

export function FileChip({
  file,
  label,
  icon,
}: {
  file: FileReference;
  label?: string;
  icon?: ReactNode;
}) {
  const context = useMarkdownFiles();
  const name =
    label ??
    (file.line ? `${file.path.split("/").at(-1)}:${file.line}` : undefined);
  // A plugin screen opens a project document through its host, which accepts
  // a query or base result as the link [[path]] (P-315).
  if (
    !context?.onFileAction &&
    !context?.onOpenFile &&
    context?.renderReference &&
    !file.line &&
    /\.(?:md|markdown)$/i.test(file.path)
  ) {
    const markdown = `[[${file.path}]]`;
    const rendered = context.renderReference({
      kind: "link",
      target: markdown,
      markdown,
      label: name,
    });
    if (rendered !== undefined) return rendered;
  }
  if (!context?.onFileAction && !context?.onOpenFile)
    return <span title={file.path}>{name ?? file.path.split("/").at(-1)}</span>;

  function open(target: FileOpenTarget) {
    if (context?.onFileAction) {
      context.onFileAction(
        file,
        target === "default"
          ? "open"
          : target === "drawer"
            ? "open-in-drawer"
            : "background",
      );
    } else {
      context?.onOpenFile?.(file, target === "drawer" ? "drawer" : "tab");
    }
  }

  return (
    <FileMentionChip
      path={file.path}
      label={name}
      icon={icon ?? context.resolveCustomFile?.(file)?.icon}
      openInDrawer={context.allowDrawer ?? Boolean(context.onOpenFile)}
      onOpen={open}
      onAction={(action) => {
        if (context.onFileAction) context.onFileAction(file, action);
        else if (action === "open" || action === "open-in-drawer")
          open(action === "open" ? "default" : "drawer");
      }}
    />
  );
}

export function MarkdownFileEmbed({
  file,
  custom,
}: {
  file: FileReference;
  custom: MarkdownCustomFile;
}) {
  return custom.preview ?? <FileChip file={file} icon={custom.icon} />;
}
