import { isUtf8 } from "node:buffer";
import { basename, extname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { appDirectiveFileTarget } from "@work-system/markdown/app-directive-syntax";
import { remarkWorkMath } from "@work-system/markdown/math-syntax";
import { declaredPictureCandidates } from "@work-system/markdown/picture";
import {
  fileReference,
  matchWikiPath,
  projectResultLink,
  resolveFile,
  sourceOf,
  wikiParts,
} from "@work-system/markdown/syntax";
import {
  matchingProjectFileTypes,
  pluginCommands,
} from "@work-system/protocol/plugins";
import {
  pathsWithFolders,
  projectFileTypesCommand,
  relativeFilePath,
} from "@work-system/protocol/projects";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { z } from "zod";
import { LocalError } from "../http.ts";
import { git } from "../lifetime.ts";
import { safePath } from "../projects.ts";
import { customFileTree } from "./custom-file-tree.ts";
import {
  missing,
  openRegular,
  type PluginFileScope,
  type ReferenceCheck,
  type ResourceRequest,
  resourceRequest,
} from "./file-scope.ts";
import {
  conflict,
  observeFile,
  snapshot,
  type Target,
} from "./file-transaction.ts";
import { pinnedProjectFiles, readPinned } from "./pinned-view.ts";

import { WikiAliases } from "./wiki-aliases.ts";

const markdownParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter)
  .use(remarkWorkMath);
const input = resourceRequest
  .extend({
    etag: z.string().min(1),
    revision: z.int().nonnegative(),
    markdown: z.string().min(1).max(8192),
  })
  .strip();
type Request = z.output<typeof input>;
type Declaration = {
  address: string;
  wiki: boolean;
  embed: boolean;
  fileOnly?: true;
  /** A code-comment directive's file is relative to the repository root. */
  root?: true;
};
type Folder = NonNullable<ReferenceCheck["folder"]>;
type Version = {
  documentUri: string;
  sourceKey: string;
  etag: string;
  revision: number;
};
type Parent = Version & {
  generation: number;
  entries: Map<
    string,
    {
      markdown: string;
      uri: string;
      embed: boolean;
      folder?: Folder;
      fallback: boolean;
    }
  >;
};
function declaration(
  source: string,
  markdown: string,
): Declaration | undefined {
  const doc = markdownParser.parse(source);
  if (markdown.startsWith("picture:")) {
    const address = declaredPictureCandidates(doc, source).get(markdown);
    return address
      ? { address, wiki: false, embed: true, fileOnly: true }
      : undefined;
  }
  function visit(
    node: typeof doc | (typeof doc.children)[number],
  ): Declaration | undefined {
    if (
      (node.type === "image" || node.type === "link") &&
      sourceOf(source, node) === markdown
    )
      return { address: node.url, wiki: false, embed: node.type === "image" };
    if (node.type === "paragraph" && sourceOf(source, node) === markdown) {
      const target = appDirectiveFileTarget(markdown);
      if (target)
        return {
          address: target.slice(1),
          wiki: false,
          embed: false,
          root: true,
        };
    }
    if (node.type === "text") {
      for (const bit of wikiParts(node, source))
        if (typeof bit !== "string" && bit.raw === markdown)
          return { address: bit.path, wiki: true, embed: bit.image };
    }
    if ("children" in node)
      for (const child of node.children) {
        const found = visit(child);
        if (found) return found;
      }
  }
  const found = visit(doc);
  if (found) return found;
  // A query or base result names a document the block found (06 FM-02, P-315).
  const result = projectResultLink(source, markdown);
  return result === undefined
    ? undefined
    : { address: result, wiki: true, embed: false };
}

function selection(folder: Folder) {
  return { pluginId: folder.pluginId, releaseId: folder.releaseId };
}

async function declaredFolder(
  scope: PluginFileScope,
  target: Target,
  path: string,
  files: string[],
): Promise<Folder | undefined> {
  if (!extname(path)) return;
  const { types } = projectFileTypesCommand.output.parse(
    await scope.post(projectFileTypesCommand.name, {
      projectId: target.grant.projectId,
    }),
  );
  const candidates = matchingProjectFileTypes(types, path, "folder", files);
  candidates.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  for (const type of candidates) {
    // A pinned commit's tree lists only its regular files, so it is final.
    if (target.grant.ref)
      return {
        pluginId: type.pluginId,
        releaseId: type.releaseId,
        required: type.required,
      };
    // Git's index may still name deleted children or children replaced by symlinks.
    const verified = await customFileTree(
      target.root,
      type.extension,
      "folder",
      [type.required],
      path,
    );
    if (verified.some((entry) => entry.path === path))
      return {
        pluginId: type.pluginId,
        releaseId: type.releaseId,
        required: type.required,
      };
  }
}

async function declaredFile(
  scope: PluginFileScope,
  target: Target,
  ref: Declaration,
  cache: WikiAliases,
  denied: ReadonlySet<string>,
) {
  const reference = fileReference(ref.address);
  if (!reference) throw missing();
  const context = {
    documentPath: ref.root ? undefined : target.grant.filePath,
    localRoot: target.root,
  };
  const wiki = ref.wiki && !/^(?:\.{1,2}\/|\/)/u.test(reference.path);
  const pinned = target.grant.ref
    ? await pinnedProjectFiles(scope, target)
    : undefined;
  const files = pinned
    ? [...pinned.entries.keys()]
    : (
        await git(
          target.root,
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
          "--",
          ".",
        )
      )
        .split("\0")
        .filter(Boolean);
  const aliases = new Map<string, string[]>();
  if (
    wiki &&
    !reference.path.includes("/") &&
    reference.path.lastIndexOf(".") <= 0
  ) {
    for (const path of files) {
      if (
        !/\.(md|markdown)$/i.test(path) ||
        !relativeFilePath.safeParse(path).success
      )
        continue;
      scope.signal.throwIfAborted();
      let names: string[];
      if (pinned) {
        const object = pinned.entries.get(path);
        if (!object) continue;
        names = await cache.forVersion(object, () =>
          pinned.readAliases(object),
        );
      } else {
        names = await cache.working(target.root, path);
      }
      if (names.length) aliases.set(path, names);
    }
  }
  const regularPaths = new Set(files);
  let names = [...pathsWithFolders(files)].filter((path) => !denied.has(path));
  // A tracked but deleted path (or a symlink) cannot shadow a real Wiki match.
  for (;;) {
    const path = wiki
      ? matchWikiPath(reference.path, names, context.documentPath, aliases)
      : resolveFile(ref.address, context)?.path;
    if (
      !path ||
      !relativeFilePath.safeParse(path).success ||
      (ref.fileOnly && !regularPaths.has(path)) ||
      !names.includes(path)
    )
      return;
    const regular =
      regularPaths.has(path) && !target.grant.ref
        ? await openRegular(safePath(target.root, path)).catch(() => null)
        : null;
    if (regular) await regular.file.close();
    const folder = !regularPaths.has(path)
      ? await declaredFolder(scope, target, path, files)
      : undefined;
    if (regular || folder || (target.grant.ref && regularPaths.has(path))) {
      const uri = new URL(target.grant.resourceUri);
      uri.pathname = `/${path.split("/").map(encodeURIComponent).join("/")}`;
      return {
        uri: uri.href,
        filePath: path,
        name: basename(path),
        ...(folder && { kind: "folder" as const, folder }),
      };
    }
    if (!wiki) return;
    names = names.filter((name) => name !== path);
  }
}

type Device = { deviceId: string; deviceKey: string };
function sameVersion(a: Version, b: Version) {
  return (
    a.documentUri === b.documentUri &&
    a.sourceKey === b.sourceKey &&
    a.etag === b.etag &&
    a.revision === b.revision
  );
}
export class DocumentReferences {
  private readonly aliases = new WikiAliases();
  private readonly parents = new Map<string, Parent>();
  private readonly scope: PluginFileScope;
  private readonly device: Device;
  private readonly version: (
    r: ResourceRequest,
    source: string,
  ) => number | undefined;
  constructor(
    scope: PluginFileScope,
    device: Device,
    version: (r: ResourceRequest, source: string) => number | undefined,
  ) {
    this.scope = scope;
    this.device = device;
    this.version = version;
  }
  close(viewId: string) {
    this.parents.delete(viewId);
  }
  private confirm(
    viewId: string,
    parent: Parent,
    targets: {
      uri: string;
      embed: boolean;
      folder?: Pick<Folder, "pluginId" | "releaseId">;
    }[],
  ) {
    const { generation, sourceKey, etag, revision, documentUri } = parent;
    return this.scope.post(pluginCommands.confirmLocalReferences.name, {
      viewId,
      ...this.device,
      documentUri,
      sourceKey,
      etag,
      revision,
      generation,
      targets,
    });
  }
  private async retire(viewId: string, parent: Parent) {
    if (this.parents.get(viewId) !== parent) return;
    const next: Parent = {
      ...parent,
      generation: parent.generation + 1,
      entries: new Map(),
    };
    this.parents.set(viewId, next);
    await this.confirm(viewId, next, []).catch(() => {});
  }
  async changed(
    viewId: string,
    uri: string,
    etag: string | null,
    revision: number,
    source: string,
  ) {
    const parent = this.parents.get(viewId);
    if (
      parent?.documentUri === uri &&
      parent.entries.size &&
      (parent.etag !== etag ||
        parent.revision !== revision ||
        parent.sourceKey !== source)
    )
      await this.retire(viewId, parent);
  }
  private async inspect(
    r: Request,
    checkAncestors: boolean,
    linkOnly = false,
    denied: ReadonlySet<string> = new Set(),
  ) {
    const target = await this.scope.resolve(
      r,
      await this.scope.authorize(r, "read"),
      checkAncestors,
    );
    if (
      target.grant.resourceUri !== r.uri ||
      ![".markdown", ".md"].includes(extname(target.path).toLowerCase())
    )
      throw missing();
    const revision = this.version(r, target.source);
    if (revision === undefined) {
      const previous = this.parents.get(r.viewId);
      if (
        previous?.documentUri === r.uri &&
        previous.sourceKey !== target.source
      )
        await this.retire(r.viewId, previous);
      throw conflict();
    }
    // A pinned commit's content cannot change, so only the working tree's
    // snapshot is observed again below.
    const working = target.grant.ref
      ? undefined
      : await snapshot(target, 2 * 1024 * 1024);
    const file = target.grant.ref
      ? await readPinned(this.scope, target, 2 * 1024 * 1024)
      : working;
    await this.changed(
      r.viewId,
      r.uri,
      file?.etag ?? null,
      revision,
      target.source,
    );
    if (revision !== r.revision) throw conflict();
    if (!file || file.etag !== r.etag) throw conflict();
    if (!isUtf8(file.bytes) || file.bytes.includes(0)) throw missing();
    const ref = declaration(file.bytes.toString("utf8"), r.markdown);
    if (!ref || (linkOnly && ref.embed)) throw missing();
    const dest = await declaredFile(
      this.scope,
      target,
      ref,
      this.aliases,
      denied,
    );
    // ls-files and server verification can overlap a folder/branch switch or a save.
    const current = await this.scope.resolve(
      r,
      await this.scope.authorize(r, "read"),
      checkAncestors,
    );
    if (
      current.source !== target.source ||
      current.path !== target.path ||
      this.version(r, current.source) !== revision ||
      (working &&
        (await observeFile(current, working, this.scope.signal))?.etag !==
          working.etag)
    )
      throw conflict();
    this.scope.check(r.viewId);
    return {
      dest,
      embed: ref.embed,
      projectId: target.grant.projectId,
      version: {
        sourceKey: target.source,
        etag: file.etag,
        revision,
        documentUri: r.uri,
      },
    };
  }
  private async select(r: Request, ancestors: boolean, linkOnly: boolean) {
    const denied = new Set<string>();
    let inspected = await this.inspect(r, ancestors, linkOnly, denied);
    const { version, embed, projectId } = inspected;
    const previous = this.parents.get(r.viewId);
    const parent: Parent =
      previous && sameVersion(previous, version)
        ? previous
        : {
            ...version,
            generation: (previous?.generation ?? 0) + 1,
            entries: new Map(),
          };
    while (inspected.dest) {
      const { dest } = inspected;
      let confirmed: unknown;
      try {
        confirmed = await this.confirm(r.viewId, parent, [
          {
            uri: dest.uri,
            embed,
            ...(dest.folder && { folder: selection(dest.folder) }),
          },
        ]);
      } catch (error) {
        if (
          !(error instanceof LocalError) ||
          !["not_found", "forbidden"].includes(error.code) ||
          ![403, 404].includes(error.status)
        )
          throw error;
        // Verify the parent alone with the same device and generation. A closed
        // or expired confirmation scope can still have a readable document.
        this.scope.check(r.viewId);
        await this.confirm(r.viewId, parent, []);
        denied.add(dest.filePath);
        inspected = await this.inspect(r, ancestors, linkOnly, denied);
        if (
          !sameVersion(version, inspected.version) ||
          this.parents.get(r.viewId) !== previous
        )
          throw conflict();
        continue;
      }
      const { items } =
        pluginCommands.confirmLocalReferences.output.parse(confirmed);
      const item = items[0];
      if (
        items.length !== 1 ||
        !item ||
        item.resourceUri !== dest.uri ||
        item.filePath !== dest.filePath ||
        item.projectId !== projectId ||
        !isDeepStrictEqual(item.folder, dest.folder)
      )
        throw missing();
      return { parent, previous, dest, embed, version, item, denied };
    }
  }
  async resolve(raw: unknown, linkOnly = false) {
    const r = input.parse(raw);
    const bound = this.parents.get(r.viewId);
    if (bound && bound.documentUri !== r.uri) throw missing();
    const result = await this.select(r, true, linkOnly);
    if (!result) {
      if (linkOnly) return { found: false };
      throw missing();
    }
    const { previous, parent, dest, embed, version, item, denied } = result;
    this.scope.check(r.viewId);
    if (this.parents.get(r.viewId) !== previous) throw conflict();
    this.parents.set(r.viewId, parent);
    try {
      const latest = await this.inspect(r, true, linkOnly, denied);
      if (linkOnly && !latest.dest && sameVersion(latest.version, version)) {
        await this.retire(r.viewId, parent);
        return { found: false };
      }
      if (
        latest.dest?.uri !== dest.uri ||
        !isDeepStrictEqual(latest.dest.folder, dest.folder) ||
        !sameVersion(latest.version, version)
      )
        throw conflict();
    } catch (error) {
      await this.retire(r.viewId, parent);
      throw error;
    }
    if (this.parents.get(r.viewId) !== parent) throw conflict();
    if (embed || !parent.entries.get(item.referenceId)?.embed)
      parent.entries.set(item.referenceId, {
        markdown: r.markdown,
        uri: dest.uri,
        embed,
        folder: dest.folder,
        fallback: denied.size > 0,
      });
    return {
      ...dest,
      ...(linkOnly && { found: true, kind: dest.kind ?? "file" }),
      ...(dest.folder && { folder: selection(dest.folder) }),
      referenceId: item.referenceId,
    };
  }
  async recheck(check: ReferenceCheck) {
    const parent = this.parents.get(check.parentViewId);
    const entry = parent?.entries.get(check.referenceId);
    if (
      !parent ||
      !sameVersion(parent, check) ||
      check.generation !== parent.generation ||
      !entry?.embed ||
      entry.uri !== check.targetUri ||
      !isDeepStrictEqual(entry.folder, check.folder)
    )
      throw missing();
    try {
      const request = {
        viewId: check.parentViewId,
        uri: parent.documentUri,
        etag: parent.etag,
        revision: parent.revision,
        markdown: entry.markdown,
      };
      const resolved = entry.fallback
        ? await this.select(request, false, false)
        : await this.inspect(request, false);
      if (!resolved) throw missing();
      const { dest, embed, version } = resolved;
      if (
        !embed ||
        dest?.uri !== check.targetUri ||
        !isDeepStrictEqual(dest.folder, entry.folder) ||
        !sameVersion(parent, version) ||
        this.parents.get(check.parentViewId) !== parent
      )
        throw missing();
    } catch {
      await this.retire(check.parentViewId, parent);
      throw missing();
    }
  }
}
