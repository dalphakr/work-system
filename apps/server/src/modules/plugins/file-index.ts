import { pluginCommitSha } from "@work-system/protocol/plugins";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { requireProject } from "../projects/access.ts";
import { githubApp, installationToken, request } from "../projects/github.ts";
import { listProjectCommitFiles } from "../projects/plugin-source.ts";

export async function projectFileIndex(
  ctx: CommandContext,
  projectId: string,
  ref?: string,
) {
  const project = await requireProject(ctx, projectId);
  const token = await installationToken(
    await githubApp(ctx, project.repository),
  );
  const repo = `/repos/${project.repository}`;
  const branch = project.defaultBranch
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  const commit =
    ref ??
    z
      .object({ object: z.object({ sha: pluginCommitSha }) })
      .parse(await request(`${repo}/git/ref/heads/${branch}`, token)).object
      .sha;
  const paths = await listProjectCommitFiles(ctx, projectId, commit);
  return {
    commit,
    paths,
    async modifiedAt(path: string) {
      const query = new URLSearchParams({ sha: commit, path, per_page: "1" });
      const [last] = z
        .array(
          z.object({
            commit: z.object({
              committer: z.object({ date: z.iso.datetime({ offset: true }) }),
            }),
          }),
        )
        .parse(await request(`${repo}/commits?${query}`, token));
      if (!last)
        throw new CommandError(
          "file_history_unavailable",
          "No modifying commit was returned for this path.",
          502,
        );
      return new Date(last.commit.committer.date).toISOString();
    },
  };
}
export type FileIndex = typeof projectFileIndex;
