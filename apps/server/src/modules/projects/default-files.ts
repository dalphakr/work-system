import { projects } from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { context } from "../../context.ts";
import { type CommandContext, CommandError } from "../../registry.ts";
import { moveFileChannelsForRenames } from "../file-comments/rename.ts";
import { changedFiles } from "./default-file-changes.ts";
import { recordDefaultPaths } from "./default-path-state.ts";
import { listRepositoryTree, treeReader } from "./file-tree.ts";
import {
  GithubError,
  githubApp,
  installationToken,
  readLinkedRepository,
  request,
} from "./github.ts";
import { resolveCommitTree } from "./plugin-source.ts";

const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const branchHead = z.object({
  object: z.object({ type: z.literal("commit"), sha }),
});

export { readLinkedRepository } from "./github.ts";
export async function readDefaultHead(
  repo: string,
  branch: string,
  token: string,
) {
  const path = branch.split("/").map(encodeURIComponent).join("/");
  try {
    return branchHead.parse(
      await request(`/repos/${repo}/git/ref/heads/${path}`, token),
    ).object.sha;
  } catch (error) {
    // An empty repository has no default ref until the first push.
    if (
      error instanceof GithubError &&
      [404, 409].includes(error.upstreamStatus)
    )
      return null;
    throw error;
  }
}

export async function syncDefaultFiles(
  ctx: CommandContext,
  projectId: string,
  options: { skipLocked?: boolean; token?: string; ref?: string } = {},
) {
  const [project] = await ctx.db
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.id, projectId),
        eq(projects.workspaceId, ctx.actor.workspaceId),
      ),
    )
    .for("no key update", options.skipLocked ? { skipLocked: true } : {});
  if (!project) return null;
  const token =
    options.token ??
    (await installationToken(await githubApp(ctx, project.repository)));
  const remote = await readLinkedRepository(project, token);
  if (
    options.ref !== undefined &&
    options.ref !== `refs/heads/${remote.default_branch}`
  )
    return null;
  const head = await readDefaultHead(
    project.repository,
    remote.default_branch,
    token,
  );
  if (!head && project.filesCommitSha)
    throw new CommandError(
      "github_unreachable",
      "GitHub could not return the default branch.",
      502,
    );
  if (
    head === project.filesCommitSha &&
    remote.default_branch === project.defaultBranch &&
    (!head || project.filePathsIndexed)
  )
    return head;
  let changes: Awaited<ReturnType<typeof changedFiles>> | undefined;
  let initialPaths: string[] | undefined;
  if (head && (!project.filePathsIndexed || !project.filesCommitSha)) {
    const get = (suffix: string) =>
      request(`/repos/${project.repository}/git/${suffix}`, token);
    const root = await resolveCommitTree(get, head);
    const { entries } = await listRepositoryTree(treeReader(get), root);
    initialPaths = entries.map((item) => item.path);
  }
  if (head && head !== project.filesCommitSha) {
    if (project.filesCommitSha)
      changes = await changedFiles(
        project.repository,
        project.filesCommitSha,
        head,
        token,
      );
    else if (initialPaths)
      changes = {
        paths: [...initialPaths].sort(),
        renames: [],
        added: new Set(initialPaths),
        removed: new Set(),
      };
  }
  if (initialPaths || changes)
    await recordDefaultPaths(
      ctx,
      projectId,
      changes ?? { added: [], removed: [] },
      initialPaths,
    );
  if (changes)
    await moveFileChannelsForRenames(ctx, {
      projectId,
      renames: changes.renames,
    });
  await ctx.db
    .update(projects)
    .set({
      filesCommitSha: head,
      defaultBranch: remote.default_branch,
      filePathsIndexed: !!head,
    })
    .where(eq(projects.id, projectId));
  if (changes)
    await ctx.emit(
      "file.treeChanged",
      { projectId, commitSha: head, paths: changes.paths },
      { type: "project", id: projectId },
    );
  return head;
}

export async function syncMergedFiles(ctx: CommandContext, projectId: string) {
  // Keep the events in the caller's order (and behind its held events) and
  // drop them with the savepoint if it fails.
  const events: Parameters<CommandContext["emit"]>[] = [];
  try {
    // A failed comparison or move must roll back its SHA and all path events
    // without rolling back the confirmed merge or its completion receipt.
    await ctx.db.transaction((tx) =>
      syncDefaultFiles(
        {
          ...context(tx, ctx.actor),
          emit: async (...event) => {
            events.push(event);
          },
        },
        projectId,
        { skipLocked: true },
      ),
    );
  } catch {
    // The next poll starts from the last committed tree.
    return;
  }
  for (const event of events) await ctx.emit(...event);
}
