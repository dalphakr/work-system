import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { requireProject } from "./access.ts";
import { githubApp, installationToken, request } from "./github.ts";

const packageLimit = 100 * 1024 * 1024;
const objectId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const entry = z.object({
  path: z.string(),
  sha: objectId,
  type: z.string(),
  mode: z.string(),
  size: z.number().int().nonnegative().optional(),
});
const gitTree = z.object({ truncated: z.boolean(), tree: z.array(entry) });
type TreeEntry = z.infer<typeof entry>;
export interface ProjectPluginSource {
  projectId: string;
  path: string;
  commitSha: string;
  treeSha: string;
  files: Array<{ path: string; bytes: Uint8Array }>;
}

function isFile(e: TreeEntry) {
  return e.type === "blob" && ["100644", "100755"].includes(e.mode);
}
function isDirectory(e: TreeEntry) {
  return e.type === "tree" && e.mode === "040000";
}
function tooLarge(): never {
  throw new CommandError(
    "package_too_large",
    "The package exceeds 100 MB.",
    413,
  );
}
export async function resolveCommitTree(
  get: (suffix: string) => Promise<unknown>,
  revision: string,
) {
  const commitSha = objectId.parse(revision);
  const commit = z
    .object({ sha: objectId, tree: z.object({ sha: objectId }) })
    .parse(await get(`commits/${commitSha}`));
  if (commit.sha !== commitSha)
    throw new CommandError(
      "revision_changed",
      "GitHub returned a different commit.",
      409,
    );
  return commit.tree.sha;
}
async function repositoryTree(
  ctx: CommandContext,
  projectId: string,
  revision?: string,
) {
  const project = await requireProject(ctx, projectId);
  if (project.archived)
    throw new CommandError(
      "project_archived",
      "This project is archived.",
      409,
    );
  const token = await installationToken(
    await githubApp(ctx, project.repository),
  );
  const get = (suffix: string) =>
    request(`/repos/${project.repository}/git/${suffix}`, token);
  const commitSha =
    revision === undefined
      ? z
          .object({ object: z.object({ sha: objectId }) })
          .parse(
            await get(
              `ref/heads/${project.defaultBranch.split("/").map(encodeURIComponent).join("/")}`,
            ),
          ).object.sha
      : revision;
  return commitTree(get, commitSha);
}
async function commitTree(
  get: (suffix: string) => Promise<unknown>,
  commitSha: string,
) {
  const root = await resolveCommitTree(get, commitSha);
  const readTree = async (sha: string, recursive = false) =>
    gitTree.parse(await get(`trees/${sha}${recursive ? "?recursive=1" : ""}`));
  return { get, readTree, commitSha, root };
}
type TreeReader = Awaited<ReturnType<typeof repositoryTree>>;
async function directChildren(repo: TreeReader, sha: string) {
  const result = await repo.readTree(sha);
  if (result.truncated)
    throw new CommandError(
      "tree_too_large",
      "GitHub could not return the complete directory.",
      422,
    );
  return result.tree.filter(
    (item) =>
      !item.path.includes("/") && relativeFilePath.safeParse(item.path).success,
  );
}
async function filesInTree(repo: TreeReader, treeSha: string) {
  const result = await repo.readTree(treeSha, true);
  if (!result.truncated)
    return result.tree.filter(
      (e) => isFile(e) && relativeFilePath.safeParse(e.path).success,
    );
  const files: TreeEntry[] = [],
    queue = [{ prefix: "", sha: treeSha }];
  for (const dir of queue) {
    for (const e of await directChildren(repo, dir.sha)) {
      const path = dir.prefix + e.path;
      if (isDirectory(e)) queue.push({ prefix: `${path}/`, sha: e.sha });
      if (isFile(e)) files.push({ ...e, path });
    }
  }
  return files;
}
export async function listProjectPluginCandidates(
  ctx: CommandContext,
  projectId: string,
): Promise<string[]> {
  const repo = await repositoryTree(ctx, projectId);
  const candidates = new Set<string>();
  for (const item of await filesInTree(repo, repo.root)) {
    const parts = item.path.split("/");
    if (parts.pop() !== "plugin.json") continue;
    if (parts.at(-1) === ".codex-plugin") parts.pop();
    candidates.add(parts.join("/"));
  }
  return [...candidates].sort();
}
type SourceInput = { projectId: string; path: string; commitSha?: string };
async function locatePluginFolder(ctx: CommandContext, input: SourceInput) {
  const { projectId, path, commitSha } = input;
  if (path !== "" && !relativeFilePath.safeParse(path).success)
    throw new CommandError(
      "invalid_path",
      "Choose a folder inside the project.",
    );
  const repo = await repositoryTree(ctx, projectId, commitSha);
  let treeSha = repo.root;
  for (const part of path ? path.split("/") : []) {
    const next = (await directChildren(repo, treeSha)).find(
      (e) => isDirectory(e) && e.path === part,
    );
    if (!next)
      throw new CommandError(
        "not_found",
        "Plugin source folder not found.",
        404,
      );
    treeSha = next.sha;
  }
  return { repo, treeSha };
}
export async function projectPluginVersion(
  ctx: CommandContext,
  input: SourceInput,
) {
  const { repo, treeSha } = await locatePluginFolder(ctx, input);
  return { commitSha: repo.commitSha, treeSha };
}
// The caller authorizes the PR before supplying its repository-scoped Git reader.
export async function pullFolderEntries(
  get: (suffix: string) => Promise<unknown>,
  commitSha: string,
  roots: ReadonlySet<string>,
) {
  const repo = await commitTree(get, commitSha);
  const files = await filesInTree(repo, repo.root);
  return files.flatMap(({ path }) => {
    for (
      let end = path.indexOf("/");
      end >= 0;
      end = path.indexOf("/", end + 1)
    )
      if (roots.has(path.slice(0, end))) return [path];
    return [];
  });
}
export async function listProjectCommitFiles(
  ctx: CommandContext,
  projectId: string,
  commitSha: string,
): Promise<string[]> {
  const repo = await repositoryTree(ctx, projectId, commitSha);
  return (await filesInTree(repo, repo.root)).map((item) => item.path);
}
export async function readProjectPluginSource(
  ctx: CommandContext,
  input: SourceInput,
): Promise<ProjectPluginSource> {
  const { projectId, path } = input,
    { repo, treeSha } = await locatePluginFolder(ctx, input);
  const entries = await filesInTree(repo, treeSha);
  if (entries.reduce((sum, e) => sum + (e.size ?? 0), 0) > packageLimit)
    tooLarge();
  let size = 0;
  const files: ProjectPluginSource["files"] = [];
  for (const e of entries.sort((a, b) => a.path.localeCompare(b.path))) {
    const blob = z
      .object({
        sha: objectId,
        size: z.number().int().nonnegative(),
        encoding: z.literal("base64"),
        content: z.string(),
      })
      .parse(await repo.get(`blobs/${e.sha}`));
    if (blob.sha !== e.sha || (e.size !== undefined && blob.size !== e.size))
      throw new CommandError(
        "invalid_blob",
        "GitHub returned an inconsistent file.",
        502,
      );
    size += blob.size;
    if (size > packageLimit) tooLarge();
    const encoded = blob.content.replace(/\s/g, "");
    if (encoded.length !== 4 * Math.ceil(blob.size / 3))
      throw new CommandError(
        "invalid_blob",
        "GitHub returned incomplete file content.",
        502,
      );
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length !== blob.size)
      throw new CommandError(
        "invalid_blob",
        "GitHub returned incomplete file content.",
        502,
      );
    files.push({ path: e.path, bytes });
  }
  return { projectId, path, commitSha: repo.commitSha, treeSha, files };
}
