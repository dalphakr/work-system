import { mime } from "@work-system/protocol/plugin-file-mime";

export { mime };

import { createHash } from "node:crypto";
import { pluginSelectedFiles } from "@work-system/db/schema/plugins";
import { projects } from "@work-system/db/schema/projects";
import {
  listedFileExtension,
  matchingProjectFileTypes,
  pluginCommitSha,
  type pluginFileItem,
  type pluginGlobalFileListInput,
  type pluginRefOrigin,
} from "@work-system/protocol/plugins";
import {
  fileCommands,
  pathsWithFolders,
  relativeFilePath,
} from "@work-system/protocol/projects";
import { isCustomFilePath } from "@work-system/protocol/server-preview";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { listProjects, requireProject } from "../projects/access.ts";
import {
  localFolderRequiredError,
  readProjectFileAtCommit,
} from "../projects/files.ts";
import { listProjectCommitFiles } from "../projects/plugin-source.ts";
import { type FileIndex, projectFileIndex } from "./file-index.ts";
import { listActiveFileTypes, missing } from "./releases.ts";
export async function fileProject(ctx: CommandContext, identifier: string) {
  const [row] = await ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.workspaceId, ctx.actor.workspaceId),
        eq(projects.identifier, identifier),
      ),
    );
  if (!row) throw missing();
  return requireProject(ctx, row.id);
}
export async function selectedPaths(
  ctx: CommandContext,
  id: string | undefined,
  projectId: string,
  source: "local" | "remote",
) {
  if (!id) return [];
  const rows = await ctx.db
    .select({ path: pluginSelectedFiles.path })
    .from(pluginSelectedFiles)
    .where(
      and(
        eq(pluginSelectedFiles.instanceId, id),
        eq(pluginSelectedFiles.projectId, projectId),
        eq(pluginSelectedFiles.source, source),
      ),
    );
  return rows.map((row) => row.path);
}
export async function registered(
  registry: Registry,
  name: string,
  input: unknown,
  ctx: CommandContext,
) {
  const command = registry.commands.get(name);
  if (!command)
    throw new CommandError("not_found", "Host command is unavailable.", 404);
  return command.run(input, ctx);
}
export function fileUri(identifier: string, path: string, ref?: string) {
  return `ws-file://${identifier}/${path.split("/").map(encodeURIComponent).join("/")}${ref ? `?ref=${ref}` : ""}`;
}
export function parseFileUri(uri: string) {
  const match =
    /^ws-file:\/\/([a-zA-Z0-9_-]+)\/([^?#]+)(?:\?ref=([0-9a-f]+))?$/.exec(uri);
  if (!match?.[1] || !match[2]) throw missing();
  let path: string;
  try {
    path = match[2]
      .split("/")
      .map((p) => {
        const v = decodeURIComponent(p);
        if (v.includes("/")) throw missing();
        return v;
      })
      .join("/");
  } catch {
    throw missing();
  }
  if (!relativeFilePath.safeParse(path).success) throw missing();
  if (match[3] && !pluginCommitSha.safeParse(match[3]).success) throw missing();
  return { identifier: match[1], path, ref: match[3] };
}
function matches(path: string, extension: string) {
  return path.toLowerCase().endsWith(`.${extension}`);
}
export type FileKind = {
  kind: "folder" | "file";
  extension: string;
  required: string[];
};
export function roots(paths: string[], types: FileKind[]) {
  const files = pathsWithFolders(paths),
    found = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const root = parts.slice(0, i).join("/");
      if (found.has(root)) break;
      if (
        types.some(
          (t) =>
            matches(root, t.extension) &&
            (t.kind === "folder"
              ? i < parts.length &&
                t.required.every((p) => files.has(`${root}/${p}`))
              : i === parts.length),
        )
      ) {
        found.add(root);
        break;
      }
    }
  }
  return [...found].sort();
}
export type LinkedFile = {
  projectId: string;
  path: string;
  ref?: string;
  refOrigin?: z.infer<typeof pluginRefOrigin>;
  resourceUri: string;
  onlyLinked?: boolean;
  folder?: boolean;
};
const within = (root: string, path: string) =>
  root === path || path.startsWith(`${root}/`);

export async function projectTree(
  registry: Registry,
  ctx: CommandContext,
  projectId: string,
  ref?: string,
) {
  if (ref)
    return {
      paths: await listProjectCommitFiles(ctx, projectId, ref),
      revision: ref,
    };
  return fileCommands.listTree.output.parse(
    await registered(registry, fileCommands.listTree.name, { projectId }, ctx),
  );
}
export async function projectFileViewer(
  ctx: CommandContext,
  filePath: string,
  kind: FileKind["kind"],
  paths: string[],
) {
  const candidates = matchingProjectFileTypes(
    await listActiveFileTypes(ctx),
    filePath,
    kind,
    paths,
  );
  const choice = candidates.find((type) => type.isDefault) ?? candidates[0];
  return choice
    ? {
        pluginId: choice.pluginId,
        releaseId: choice.releaseId,
        preview: choice.preview,
      }
    : null;
}
type FileListQuery = z.output<typeof pluginGlobalFileListInput>;

export function listedFileTypes(types: FileKind[], query: FileListQuery) {
  const declared =
    "extension" in query
      ? types.filter((type) => type.extension === query.extension)
      : types;
  const kind =
    query.kind ??
    (declared.some((type) => type.kind === "folder") ? "folder" : "file");
  return declared.filter((type) => type.kind === kind);
}

export async function listCustomFiles(
  ctx: CommandContext,
  query: FileListQuery,
  index: FileIndex = projectFileIndex,
  overlay?: FileKind[],
  linked?: LinkedFile,
) {
  if (
    linked?.refOrigin?.kind === "local-head" ||
    ("extensions" in query && (!overlay || linked))
  )
    return { items: [] };
  const types = overlay ?? (await listActiveFileTypes(ctx));
  const supported = listedFileTypes(types, query);
  const kind = supported[0]?.kind;
  const items: z.infer<typeof pluginFileItem>[] = [];
  if (!kind) return { items };
  const extensions = new Set(supported.map((type) => type.extension));
  const visibleProjects = await listProjects(ctx, false, false);
  for (const project of visibleProjects) {
    if (linked?.onlyLinked && linked.projectId !== project.id) continue;
    const ref = linked?.onlyLinked ? linked.ref : undefined;
    const files = await index(ctx, project.id, ref);
    const candidates =
      kind === "file"
        ? files.paths
        : roots(
            files.paths,
            types.filter((t) => t.kind === "folder"),
          );
    const paths = candidates.filter(
      (path) =>
        extensions.has(listedFileExtension(path)) &&
        (!linked?.onlyLinked ||
          path === linked.path ||
          (linked.folder && within(linked.path, path))),
    );
    const rows: typeof items = [];
    for (let start = 0; start < paths.length; start += 4) {
      rows.push(
        ...(await Promise.all(
          paths.slice(start, start + 4).map(async (path) => ({
            projectId: project.id,
            projectIdentifier: project.identifier,
            projectName: project.name,
            path,
            name: path.split("/").at(-1) ?? path,
            kind,
            resourceUri: fileUri(project.identifier, path, ref),
            source: "remote" as const,
            modifiedAt: await files.modifiedAt(path),
            location: {
              type: "file" as const,
              projectId: project.id,
              path,
              source: "remote" as const,
              ...(ref ? { ref, refOrigin: linked?.refOrigin } : {}),
            },
          })),
        )),
      );
    }
    rows.sort(
      (a, b) =>
        Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt) ||
        Buffer.from(a.path.normalize("NFC")).compare(
          Buffer.from(b.path.normalize("NFC")),
        ),
    );
    items.push(...rows);
  }
  // Repository calls may outlast a membership change.
  const current = new Map(
    (await listProjects(ctx, false, false)).map((p) => [p.id, p]),
  );
  return {
    items: items.flatMap((row) => {
      const project = current.get(row.projectId);
      return project && project.identifier === row.projectIdentifier
        ? [{ ...row, projectName: project.name }]
        : [];
    }),
  };
}
async function read(
  registry: Registry,
  ctx: CommandContext,
  projectId: string,
  path: string,
  ref?: string,
) {
  const project = ref ? undefined : await requireProject(ctx, projectId);
  // Both reads apply the FS-03 server preview boundary.
  const raw = ref
    ? await readProjectFileAtCommit(
        ctx,
        { projectId, path, commitSha: ref },
        true,
      )
    : fileCommands.read.output.parse(
        await registered(
          registry,
          fileCommands.read.name,
          { projectId, path },
          ctx,
        ),
      );
  const bytes = Buffer.from(
    raw.content,
    raw.encoding === "utf8" ? "utf8" : "base64",
  );
  return {
    raw,
    size: bytes.length,
    etag: createHash("sha256")
      .update(
        JSON.stringify([
          ctx.actor.workspaceId,
          projectId,
          path,
          ref ?? project?.defaultBranch,
          "remote",
        ]),
      )
      .update(bytes)
      .digest("hex"),
  };
}
// CF-26: a custom file's root and inner files are read only from a local folder.
function inCustomFile(
  { paths, allowed }: { paths: string[]; allowed: Set<string> },
  types: FileKind[],
  path: string,
) {
  return (
    isCustomFilePath(types, path) ||
    [...allowed].some(
      (root) =>
        within(root, path) && paths.some((p) => p.startsWith(`${root}/`)),
    )
  );
}
// For PR views, the linked root is the entire grant and every read uses its commit.
export async function scopedTree(
  registry: Registry,
  ctx: CommandContext,
  projectId: string,
  types: FileKind[],
  file?: LinkedFile,
  instanceId?: string,
) {
  if (
    file?.refOrigin?.kind === "local-head" ||
    (file?.onlyLinked && file.projectId !== projectId)
  )
    throw missing();
  const { paths, revision } = await projectTree(
    registry,
    ctx,
    projectId,
    file?.ref,
  );
  const allowed = file?.onlyLinked ? [] : roots(paths, types);
  if (file?.projectId === projectId) allowed.push(file.path);
  const selected = new Set(
    await selectedPaths(ctx, instanceId, projectId, "remote"),
  );
  const rootSet = new Set(allowed);
  const visible = paths.filter((path) => {
    if (file?.onlyLinked)
      return (
        path === file.path ||
        (!!file.folder && path.startsWith(`${file.path}/`))
      );
    if (selected.has(path)) return true;
    let prefix = "";
    for (const part of path.split("/")) {
      prefix = prefix ? `${prefix}/${part}` : part;
      if (rootSet.has(prefix)) return true;
    }
    return false;
  });
  return { paths: visible, allowed: rootSet, revision };
}

export async function scopedFileCommand(
  registry: Registry,
  ctx: CommandContext,
  name: string,
  input: Record<string, unknown>,
  types: FileKind[],
  file?: LinkedFile,
  instanceId?: string,
) {
  if (input.ref !== undefined && input.ref !== file?.ref) throw missing();
  const { projectId } = fileCommands.listTree.input.parse(input);
  await requireProject(ctx, projectId);
  const scope = await scopedTree(
    registry,
    ctx,
    projectId,
    types,
    file,
    instanceId,
  );
  if (name === fileCommands.listTree.name) {
    return { paths: scope.paths, revision: scope.revision };
  }
  const { path } = fileCommands.read.input.parse(input);
  if (!scope.paths.includes(path)) throw missing();
  if (inCustomFile(scope, types, path)) throw localFolderRequiredError();
  return (await read(registry, ctx, projectId, path, file?.ref)).raw;
}
// The File grant already identifies this regular file. Reading its exact path
// reuses the FS-03 size/custom-file checks and the resource's revision hash.
export async function readBoundMarkdown(
  registry: Registry,
  ctx: CommandContext,
  file: LinkedFile,
  expectedBlob?: string,
) {
  if (file.folder || !/\.(?:md|markdown)$/i.test(file.path)) throw missing();
  const { raw, etag } = await read(
    registry,
    ctx,
    file.projectId,
    file.path,
    file.ref,
  );
  if (raw.encoding !== "utf8") throw missing();
  if (expectedBlob !== undefined && raw.revision !== expectedBlob)
    throw new CommandError("conflict", "The document has changed.", 409);
  return { body: raw.content, etag };
}

export async function hostResource(
  registry: Registry,
  ctx: CommandContext,
  uri: string,
  types: FileKind[],
  file?: LinkedFile,
  instanceId?: string,
) {
  const { identifier, path, ref } = parseFileUri(uri);
  if (ref && ref !== file?.ref) throw missing();
  const canonical = fileUri(identifier, path, file?.ref);
  const row = await fileProject(ctx, identifier);
  if (file?.ref && (row.id !== file.projectId || !within(file.path, path)))
    throw missing();
  const { paths, allowed } = await scopedTree(
    registry,
    ctx,
    row.id,
    types,
    file,
    instanceId,
  );
  const scope = { paths, allowed };
  if (inCustomFile(scope, types, path)) throw localFolderRequiredError();
  if (!paths.includes(path)) throw missing();
  const { raw, etag } = await read(registry, ctx, row.id, path, file?.ref);
  return {
    contents: [
      {
        uri: canonical,
        mimeType: mime(path),
        etag,
        _meta: { etag, revision: 0, editVersion: 0 },
        ...(raw.encoding === "base64"
          ? { blob: raw.content }
          : { text: raw.content }),
      },
    ],
  };
}

export async function checkRemoteFile(
  registry: Registry,
  ctx: CommandContext,
  projectId: string,
  path: string,
  types: FileKind[],
  ref?: string,
  dev = false,
) {
  const { paths } = await projectTree(registry, ctx, projectId, ref);
  const folder = !paths.includes(path);
  // A Dev ticket can bind an explicit regular file without a registered file type.
  if (dev && !folder && !types.some((t) => matches(path, t.extension)))
    return false;
  if (
    !matchingProjectFileTypes(types, path, folder ? "folder" : "file", paths)
      .length
  )
    throw missing();
  return folder;
}
