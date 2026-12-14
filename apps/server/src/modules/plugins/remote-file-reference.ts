import { appDirectiveFileTarget } from "@work-system/markdown/app-directive-syntax";
import { readWikiAliases } from "@work-system/markdown/frontmatter";
import { remarkWorkMath } from "@work-system/markdown/math-syntax";
import { declaredPictureCandidates } from "@work-system/markdown/picture";
import { isProjectDocumentEmbed } from "@work-system/markdown/project-document-path";
import {
  fileFragmentPosition,
  fileReference,
  isBareWikiName,
  matchWikiPath,
  projectResultLink,
  resolveFile,
  sourceOf,
  wikiParts,
} from "@work-system/markdown/syntax";
import {
  matchingProjectFileTypes,
  type pluginOpenInput,
} from "@work-system/protocol/plugins";
import { pathsWithFolders } from "@work-system/protocol/projects";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { z } from "zod";
import type { CommandContext, Registry } from "../../registry.ts";
import { hiddenWikiTarget, wikiAliasReader } from "../../wiki-aliases.ts";
import { readProjectFileAtCommit } from "../projects/files.ts";
import type { FileScope } from "./bridge.ts";
import { projectFileIndex } from "./file-index.ts";
import { readableFile } from "./file-scope.ts";
import { fileUri, parseFileUri, projectFileViewer } from "./files.ts";
import {
  installation,
  missing,
  recognizedTypes,
  releaseInfo,
} from "./releases.ts";

const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter)
  .use(remarkWorkMath);
type Parent = FileScope & { parentScopes: FileScope[] };
// A code-comment directive's file is relative to the repository root.
type EmbedAddress = { address: string; wiki: boolean; root?: true };
function declaredAddress(source: string, markdown: string, embed: boolean) {
  const doc = parser.parse(source);
  if (embed && markdown.startsWith("picture:")) {
    const address = declaredPictureCandidates(doc, source).get(markdown);
    return address ? { address, wiki: false } : undefined;
  }
  function visit(
    node: typeof doc | (typeof doc.children)[number],
  ): EmbedAddress | undefined {
    if (
      node.type === (embed ? "image" : "link") &&
      sourceOf(source, node) === markdown
    )
      return { address: node.url, wiki: false };
    if (
      !embed &&
      node.type === "paragraph" &&
      sourceOf(source, node) === markdown
    ) {
      const target = appDirectiveFileTarget(markdown);
      if (target) return { address: target.slice(1), wiki: false, root: true };
    }
    if (node.type === "text") {
      for (const part of wikiParts(node, source))
        if (
          typeof part !== "string" &&
          part.image === embed &&
          part.raw === markdown
        )
          return { address: part.path, wiki: true };
    }
    if ("children" in node)
      for (const child of node.children) {
        const address = visit(child);
        if (address) return address;
      }
  }
  const found = visit(doc);
  if (found || embed) return found;
  // A query or base result names a document the block found (06 FM-02, P-315).
  const result = projectResultLink(source, markdown);
  return result === undefined ? undefined : { address: result, wiki: true };
}

// Only the host resolves the declaration. Normal frame reads keep their own scope.
async function resolveDeclaration(
  registry: Registry,
  ctx: CommandContext,
  parent: Parent,
  markdown: string,
  embed: boolean,
  revision?: string,
) {
  const { input, t } = parent;
  const file = t.file;
  const picture = embed && markdown.startsWith("picture:");
  if (
    ctx.actor.agentId ||
    !input.instanceId ||
    !input.originSession ||
    !file ||
    input.fileSource === "local" ||
    file.folder ||
    !/\.(md|markdown)$/i.test(file.path) ||
    !(
      markdown.startsWith(embed ? "![" : "[") ||
      picture ||
      (!embed && markdown.startsWith("::"))
    )
  )
    throw missing();
  const { projectId } = file;
  const { commit, paths } = await projectFileIndex(ctx, projectId, file.ref);
  // The parent document is checked within the same FS-03 boundary as a read.
  const source = await readProjectFileAtCommit(
    ctx,
    { projectId, path: file.path, commitSha: commit },
    true,
  );
  if (
    source.encoding !== "utf8" ||
    Buffer.byteLength(source.content) > 2 * 1024 * 1024 ||
    (revision && revision !== source.revision)
  )
    throw missing();
  const declared = declaredAddress(source.content, markdown, embed);
  if (!declared) throw missing();
  const all = pathsWithFolders(paths);
  const id = parseFileUri(file.resourceUri).identifier;
  async function allowed(path: string) {
    try {
      for (const scope of parent.parentScopes)
        await readableFile(
          registry,
          ctx,
          scope,
          fileUri(id, path, file?.ref),
          "remote",
          "reference",
        );
      return true;
    } catch (error) {
      if (hiddenWikiTarget(error)) return false;
      throw error;
    }
  }
  async function resolveWiki(address: string, documentPath: string) {
    const reference = fileReference(address);
    if (!reference) return;
    if (/^(?:\.\.?\/|\/)/.test(reference.path))
      return resolveFile(address, { documentPath });

    const readAliases = isBareWikiName(reference.path)
      ? await wikiAliasReader(ctx, projectId, commit, paths)
      : undefined;
    const documents = new Set(paths.filter((p) => /\.(md|markdown)$/i.test(p)));
    const folder = (p: string) =>
      p.slice(0, p.lastIndexOf("/") + 1).toLowerCase();
    const currentFolder = folder(documentPath);
    // FM-07 ranks names and aliases together. Check visibility before reading
    // alias metadata and stop as soon as the highest-ranked match is known.
    const ranked = [...all].sort(
      (a, b) =>
        Number(folder(b) === currentFolder) -
          Number(folder(a) === currentFolder) ||
        a.length - b.length ||
        (a < b ? -1 : a > b ? 1 : 0),
    );
    const folded = reference.path.toLowerCase();
    for (const path of ranked) {
      const named = !!matchWikiPath(reference.path, [path]);
      if (!named && !(readAliases && documents.has(path))) continue;
      if (!(await allowed(path))) continue;
      if (!named && readAliases) {
        const aliases =
          path === documentPath
            ? readWikiAliases(source.content)
            : await readAliases(path);
        if (!aliases.some((alias) => alias.toLowerCase() === folded)) continue;
      }
      return { ...reference, path, ...fileFragmentPosition(address, path) };
    }
  }
  const destination = declared.wiki
    ? await resolveWiki(declared.address, file.path)
    : resolveFile(declared.address, {
        documentPath: declared.root ? undefined : file.path,
      });
  if (
    !destination ||
    !(picture ? paths.includes(destination.path) : all.has(destination.path)) ||
    !(await allowed(destination.path))
  )
    return null;
  const { path, page } = destination;
  const kind = paths.includes(path) ? ("file" as const) : ("folder" as const);
  const resourceUri = fileUri(id, path, file.ref);
  return {
    projectId,
    filePath: path,
    kind,
    page,
    resourceUri,
    paths,
    revision: source.revision,
  };
}

async function declaredRemoteFile(
  registry: Registry,
  ctx: CommandContext,
  parent: Parent,
  markdown: string,
  revision?: string,
) {
  const result = await resolveDeclaration(
    registry,
    ctx,
    parent,
    markdown,
    true,
    revision,
  );
  if (!result) throw missing();
  return result;
}

export async function remoteDocumentLink(
  registry: Registry,
  ctx: CommandContext,
  parent: Parent,
  markdown: string,
) {
  const result = await resolveDeclaration(
    registry,
    ctx,
    parent,
    markdown,
    false,
  );
  if (!result) return { found: false as const };
  return {
    found: true as const,
    uri: result.resourceUri,
    filePath: result.filePath,
    name: result.filePath.split("/").at(-1) ?? result.filePath,
    kind: result.kind,
  };
}

export async function remoteFileReference(
  registry: Registry,
  ctx: CommandContext,
  parent: Parent,
  markdown: string,
) {
  const { projectId, filePath, kind, page, resourceUri, paths, revision } =
    await declaredRemoteFile(registry, ctx, parent, markdown);
  const viewer = await projectFileViewer(ctx, filePath, kind, paths);
  if (!viewer) throw missing();
  return {
    projectId,
    filePath,
    resourceUri,
    viewer,
    page,
    remoteFileEmbed: { kind, markdown, revision, releaseId: viewer.releaseId },
  };
}

export async function requireRemoteFileEmbed(
  registry: Registry,
  ctx: CommandContext,
  parent: Parent,
  declaration: NonNullable<z.output<typeof pluginOpenInput>["remoteFileEmbed"]>,
  target: { resourceUri: string; projectId: string; page?: number },
  pluginId: string,
  existing: boolean,
) {
  const { projectId, filePath, kind, page, resourceUri, paths } =
    await declaredRemoteFile(
      registry,
      ctx,
      parent,
      declaration.markdown,
      declaration.revision,
    );
  if (
    kind !== declaration.kind ||
    (kind === "file" && page !== target.page) ||
    projectId !== target.projectId ||
    resourceUri !== target.resourceUri
  )
    throw missing();
  if (!existing) {
    const viewer = await projectFileViewer(ctx, filePath, kind, paths);
    if (
      !viewer?.preview ||
      viewer.pluginId !== pluginId ||
      viewer.releaseId !== declaration.releaseId
    )
      throw missing();
    return;
  }
  // Existing views retain their release and may survive a default change (PE-11).
  const plugin = await installation(ctx, pluginId);
  if (!plugin.enabled) throw missing();
  const { catalog } = await releaseInfo(ctx, plugin, declaration.releaseId);
  const types = await recognizedTypes(ctx, plugin, catalog.metadata.fileTypes);
  if (!matchingProjectFileTypes(types, filePath, kind, paths).length)
    throw missing();
}

/**
 * A declared .canvas or .base embed that the host previews itself (P-315). No
 * plugin opens these files, so the result names the file without a viewer.
 */
export async function remoteDocumentEmbed(
  registry: Registry,
  ctx: CommandContext,
  parent: Parent,
  markdown: string,
) {
  const { projectId, filePath, kind, resourceUri } = await declaredRemoteFile(
    registry,
    ctx,
    parent,
    markdown,
  );
  if (kind !== "file" || !isProjectDocumentEmbed(filePath)) throw missing();
  return { projectId, filePath, resourceUri };
}
