import { isUtf8 } from "node:buffer";
import { matchingProjectFileTypes } from "@work-system/protocol/plugins";
import { projectMediaFormat } from "@work-system/protocol/project-media";
import {
  fileCommands as c,
  relativeFilePath,
} from "@work-system/protocol/projects";
import {
  isCustomFilePath,
  localFolderRequired,
  serverPreviewFormat,
  serverPreviewLimits,
} from "@work-system/protocol/server-preview";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { bindProjectRef } from "../plugins/ref-origin.ts";
import { listActiveFileTypes } from "../plugins/releases.ts";
import { requireProject } from "./access.ts";
import { syncDefaultFiles } from "./default-files.ts";
import {
  type Entry,
  listRepositoryTree,
  regular,
  treeReader,
} from "./file-tree.ts";
import {
  GithubError,
  githubApp,
  installationToken,
  request,
} from "./github.ts";
import { resolveCommitTree } from "./plugin-source.ts";

const missing = () => new CommandError("not_found", "File not found.", 404);

async function remote(ctx: CommandContext, projectId: string) {
  const project = await requireProject(ctx, projectId);
  const token = await installationToken(
    await githubApp(ctx, project.repository),
  );
  const get = (suffix: string) =>
    request(`/repos/${project.repository}/git/${suffix}`, token);
  const readTree = treeReader(get);
  const readEntry = async (sha: string, name: string) =>
    (await readTree(sha)).tree.find((item) => item.path === name);
  const root = project.defaultBranch;
  return { get, readTree, readEntry, root, project, token };
}

type Remote = Awaited<ReturnType<typeof remote>>;
async function findBlob({ readEntry, root }: Remote, path: string) {
  let sha = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    const item = await readEntry(sha, part);
    if (!item) throw missing();
    if (index === parts.length - 1) {
      if (!regular(item)) throw missing();
      return item;
    }
    if (item.type !== "tree" || item.mode !== "040000") throw missing();
    sha = item.sha;
  }
  throw missing();
}

async function blobBytes(repo: Remote, sha: string) {
  const blob = z
    .object({
      content: z.string(),
      encoding: z.literal("base64"),
      size: z.number(),
    })
    .parse(await repo.get(`blobs/${encodeURIComponent(sha)}`));
  return { bytes: Buffer.from(blob.content, "base64"), size: blob.size };
}

// Server-internal reads, such as checking a document's declared references.
// Callers never forward these bytes to a device.
async function readFileInTree(repo: Remote, path: string) {
  const { sha } = await findBlob(repo, path);
  const { bytes } = await blobBytes(repo, sha);
  const binary =
    bytes.includes(0) || /\.(?:pdf|png|jpe?g|gif|webp)$/i.test(path);
  const encoding: "base64" | "utf8" = binary ? "base64" : "utf8";
  return { path, encoding, revision: sha, content: bytes.toString(encoding) };
}

export const localFolderRequiredError = () =>
  new CommandError(
    localFolderRequired,
    "Link a local folder to open this file.",
    409,
  );

// CF-01 and CF-26: a registered custom file, a custom folder root or any file
// inside one.
// Only the tree is read, never the custom file's bytes.
async function insideCustomFile(
  ctx: CommandContext,
  repo: Remote,
  path: string,
) {
  const types = await listActiveFileTypes(ctx, { forProjectPreview: true });
  if (isCustomFilePath(types, path)) return true;
  const folders = types.filter((type) => type.kind === "folder");
  if (!folders.length) return false;
  const parts = path.split("/");
  let sha = repo.root;
  for (const [index, part] of parts.entries()) {
    const item = await repo.readEntry(sha, part);
    if (item?.type !== "tree") return false;
    const prefix = parts.slice(0, index + 1).join("/");
    if (
      folders.some((type) =>
        prefix.toLowerCase().endsWith(`.${type.extension}`),
      )
    ) {
      const { entries } = await listRepositoryTree(repo.readTree, item.sha);
      const paths = entries
        .filter(regular)
        .map((entry) => `${prefix}/${entry.path}`);
      if (matchingProjectFileTypes(folders, prefix, "folder", paths).length)
        return true;
    }
    sha = item.sha;
  }
  return false;
}

// 06 FC-03: a path the default branch confirms as a regular folder has no
// comment pane. Custom folders (FS-16) count as files, and a path that is
// missing or cannot be read is not a confirmed folder.
export async function isConfirmedFolder(
  ctx: CommandContext,
  { projectId, path }: { projectId: string; path: string },
) {
  try {
    const repo = await remote(ctx, projectId);
    let sha = repo.root;
    for (const part of path.split("/")) {
      const item = (await repo.readTree(sha)).tree.find(
        (entry) => entry.path === part,
      );
      if (item?.type !== "tree" || item.mode !== "040000") return false;
      sha = item.sha;
    }
    return !(await insideCustomFile(ctx, repo, path));
  } catch {
    // A failed Git read must not block comments on a file.
    return false;
  }
}

// 06 FS-03: what a device without a linked local folder may read through the
// server. Every other file fails before its blob is requested.
async function readPreviewFile(
  ctx: CommandContext,
  repo: Remote,
  path: string,
) {
  if (await insideCustomFile(ctx, repo, path)) throw localFolderRequiredError();
  const { sha, size } = await findBlob(repo, path);
  const format = serverPreviewFormat(path);
  if (!format) throw localFolderRequiredError();
  const limit = serverPreviewLimits[format];
  // GitHub lists blob sizes in the tree, so an oversize file is refused
  // without requesting its bytes. A tree without sizes is checked after the
  // read, and the bytes are still never returned.
  if (size !== undefined && size > limit) throw localFolderRequiredError();
  const blob = await blobBytes(repo, sha);
  if (size !== undefined && (blob.bytes.length !== size || blob.size !== size))
    throw new CommandError("invalid_file_size", "Unexpected file size.", 502);
  if (blob.bytes.length > limit) throw localFolderRequiredError();
  if (
    format === "text" &&
    (blob.bytes.subarray(0, 8192).includes(0) || !isUtf8(blob.bytes))
  )
    throw localFolderRequiredError();
  const encoding: "base64" | "utf8" = format === "text" ? "utf8" : "base64";
  return {
    path,
    encoding,
    revision: sha,
    content: blob.bytes.toString(encoding),
  };
}

// Callers authorize the commit and its origin before reading any Git bytes.
// `preview` applies the FS-03 boundary for bytes sent to a device.
export async function readProjectFileAtCommit(
  ctx: CommandContext,
  {
    projectId,
    path,
    commitSha,
  }: { projectId: string; path: string; commitSha: string },
  preview = false,
) {
  relativeFilePath.parse(path);
  const repo = await remote(ctx, projectId);
  const root = await resolveCommitTree(repo.get, commitSha);
  return preview
    ? readPreviewFile(ctx, { ...repo, root }, path)
    : readFileInTree({ ...repo, root }, path);
}

type MediaRange = { start: number; end: number };
const blobSha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);

const mediaIndexes = new WeakMap<Registry, Map<string, Entry>>();
const entryLimit = 512;

export function projectMediaIndex(registry: Registry) {
  let index = mediaIndexes.get(registry);
  if (!index) {
    index = new Map();
    mediaIndexes.set(registry, index);
  }
  return index;
}

function entryKey(project: Remote["project"], tree: string, path: string) {
  return JSON.stringify([
    project.workspaceId,
    project.id,
    project.repositoryId,
    tree,
    path,
  ]);
}

function remember(entries: Map<string, Entry>, key: string, item: Entry) {
  if (entries.size >= entryLimit && !entries.has(key)) {
    const first = entries.keys().next();
    if (!first.done) entries.delete(first.value);
  }
  entries.set(key, item);
}

// A refresh must ask the authorized repository for its current root. Once
// that root supplies a directory SHA, a child of that Git tree is immutable.
// Keep single entries, never entire directories, permissions, tokens or bytes.
function mediaPath(repo: Remote, root: string, entries: Map<string, Entry>) {
  const { project, readTree } = repo;
  let top: ReturnType<typeof readTree> | undefined;
  const listed = async (path: string) => {
    const slash = path.indexOf("/");
    if (slash < 0) return;
    top ??= readTree(root);
    const directory = await top;
    const parent = directory.tree.find(
      (item) => item.path === path.slice(0, slash),
    );
    if (parent?.type === "tree" && parent.mode === "040000")
      return entries.get(entryKey(project, directory.sha, path));
  };
  const readEntry = async (sha: string, name: string) => {
    if (sha === root) {
      // The folder-handler check and blob lookup must see the same branch.
      top ??= readTree(root);
      return (await top).tree.find((item) => item.path === name);
    }
    const key = entryKey(project, sha, name);
    const cached = entries.get(key);
    if (cached) return cached;
    const directory = await readTree(sha);
    const item = directory.tree.find((candidate) => candidate.path === name);
    if (
      item &&
      directory.sha === sha &&
      !directory.truncated &&
      blobSha.safeParse(sha).success
    ) {
      remember(entries, key, item);
    }
    return item;
  };
  return { ...repo, root, readEntry, listed };
}

// The host verifies the session, signed view, PR ref and size limit on each
// HTTP request. Only this request-scoped reader holds the installation token.
export async function resolveProjectMedia(
  ctx: CommandContext,
  { projectId, path, ref }: { projectId: string; path: string; ref?: string },
  entries?: Map<string, Entry>,
) {
  relativeFilePath.parse(path);
  const repo = await remote(ctx, projectId);
  const root =
    ref === undefined ? repo.root : await resolveCommitTree(repo.get, ref);
  const media = entries && mediaPath(repo, root, entries);
  const source = media ?? { ...repo, root };
  if (await insideCustomFile(ctx, source, path))
    throw localFolderRequiredError();
  const item = (await media?.listed(path)) ?? (await findBlob(source, path));
  const sha = blobSha.parse(item.sha);
  if (item.size === undefined)
    throw new CommandError(
      "media_metadata_unavailable",
      "GitHub did not return the file size.",
      502,
    );
  const size = item.size;
  return {
    size,
    sha,
    async open(range?: MediaRange | null, signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (
        range &&
        (!Number.isSafeInteger(range.start) ||
          !Number.isSafeInteger(range.end) ||
          range.start < 0 ||
          range.end < range.start ||
          range.end >= size)
      )
        throw new CommandError(
          "invalid_range",
          "The requested range is outside this file.",
          416,
        );
      const project = await requireProject(ctx, projectId);
      if (project.repositoryId !== repo.project.repositoryId) throw missing();
      const response = await fetch(
        `https://api.github.com/repos/${project.repository}/git/blobs/${sha}`,
        {
          headers: {
            Accept: "application/vnd.github.raw+json",
            Authorization: `Bearer ${repo.token}`,
            // Node fetch requests identity encoding automatically with Range.
            ...(range
              ? { Range: `bytes=${range.start}-${range.end}` }
              : { "Accept-Encoding": "identity" }),
          },
          redirect: "error",
          signal,
        },
      );
      const expectedLength =
        response.status === 206 && range ? range.end - range.start + 1 : size;
      const length = response.headers.get("content-length");
      const encoding = response.headers.get("content-encoding");
      if (
        (response.status === 200 || response.status === 206) &&
        (encoding === null || encoding === "identity") &&
        (length === null || length === String(expectedLength)) &&
        (response.status === 200 ||
          (range &&
            response.headers.get("content-range") ===
              `bytes ${range.start}-${range.end}/${size}`))
      )
        return response;
      await response.body?.cancel();
      if (response.status === 404) throw missing();
      if (!response.ok) throw new GithubError(response.status);
      throw new CommandError(
        "invalid_media_response",
        "GitHub returned an invalid byte range or size.",
        502,
      );
    },
  };
}

export function registerFiles(registry: Registry) {
  registry.register(c.verifyAccess, async ({ projectId }, ctx) => {
    const { id, repository } = await requireProject(ctx, projectId);
    return {
      id,
      repository,
      workspaceId: ctx.actor.workspaceId,
      memberId: ctx.actor.memberId,
    };
  });
  registry.register(c.listTree, async ({ projectId }, ctx) => {
    const repo = await remote(ctx, projectId);
    const commit = await syncDefaultFiles(ctx, projectId, {
      token: repo.token,
    });
    if (!commit) return { paths: [], revision: "" };
    const root = await resolveCommitTree(repo.get, commit);
    const { sha, entries } = await listRepositoryTree(repo.readTree, root);
    // A file opened from the list need not pay for every directory level
    // again. A branch lookup can report the commit ID, while a lookup by
    // tree ID reports that tree. Both IDs name the same verified contents.
    const index = mediaIndexes.get(registry);
    if (index && root === sha) {
      let slots = entryLimit / 2;
      for (const item of entries) {
        if (
          !regular(item) ||
          item.size === undefined ||
          !item.path.includes("/") ||
          !projectMediaFormat(item.path)
        )
          continue;
        remember(index, entryKey(repo.project, sha, item.path), item);
        remember(index, entryKey(repo.project, commit, item.path), item);
        if (--slots === 0) break;
      }
    }
    return {
      revision: sha,
      paths: entries
        .filter(regular)
        .map((item) => item.path)
        .sort(),
    };
  });
  registry.register(c.read, async ({ projectId, path }, ctx) => {
    return readPreviewFile(ctx, await remote(ctx, projectId), path);
  });
  registry.register(c.readAtRef, async (input, ctx) => {
    const origin = await bindProjectRef(ctx, input);
    if (!origin || (input.refOrigin && input.refOrigin.kind !== origin.kind))
      throw missing();
    const file = await readProjectFileAtCommit(
      ctx,
      {
        projectId: input.projectId,
        path: input.path,
        commitSha: input.ref,
      },
      true,
    );
    // Recheck the same origin after the upstream read. Membership or the PR's
    // visibility may have changed while GitHub was returning the blob.
    const confirmed = await bindProjectRef(ctx, {
      ...input,
      refOrigin: origin,
    });
    if (confirmed?.kind !== origin.kind) throw missing();
    return file;
  });
}
