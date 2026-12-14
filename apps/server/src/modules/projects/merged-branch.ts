import { projectIssues, projects } from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { githubApp, installationToken, request } from "./github.ts";

const repository = z.object({
  id: z.number(),
  node_id: z.string(),
  default_branch: z.string(),
  delete_branch_on_merge: z.boolean(),
});
const branch = z.object({
  name: z.string(),
  protected: z.boolean(),
  commit: z.object({ sha: z.string() }),
});

export async function removeMergedIssueBranch(
  ctx: CommandContext,
  projectId: string,
  issueId: string,
  head: { ref: string; sha: string; repo?: { id?: number } | null },
  baseRef: string,
) {
  if (
    !head.repo?.id ||
    head.ref === baseRef ||
    !/^[0-9a-f]{40}$/i.test(head.sha)
  )
    return;
  const [owner] = await ctx.db
    .select({
      repository: projects.repository,
      repositoryId: projects.repositoryId,
      branch: projectIssues.branch,
    })
    .from(projectIssues)
    .innerJoin(projects, eq(projects.id, projectIssues.projectId))
    .where(
      and(
        eq(projectIssues.threadId, issueId),
        eq(projects.id, projectId),
        eq(projects.workspaceId, ctx.actor.workspaceId),
      ),
    );
  if (
    !owner ||
    owner.repositoryId !== String(head.repo.id) ||
    owner.branch !== head.ref
  )
    return;

  // GitHub owns automatic deletion when enabled. A branch of the same name
  // may already have been recreated by the time we observe an external merge.
  try {
    const token = await installationToken(
      await githubApp(ctx, owner.repository),
    );
    const repo = `/repos/${owner.repository}`;
    const current = repository.parse(await request(repo, token));
    if (
      String(current.id) !== owner.repositoryId ||
      current.delete_branch_on_merge ||
      head.ref === current.default_branch
    )
      return;
    const candidate = branch.parse(
      await request(`${repo}/branches/${encodeURIComponent(head.ref)}`, token),
    );
    if (
      candidate.protected ||
      candidate.name !== head.ref ||
      candidate.commit.sha !== head.sha
    )
      return;
    // beforeOid is checked by GitHub atomically with deletion. A later push wins.
    await request("/graphql", token, "POST", {
      query: `mutation DeleteMergedIssueBranch($input: UpdateRefsInput!) {
        updateRefs(input: $input) { clientMutationId }
      }`,
      variables: {
        input: {
          repositoryId: current.node_id,
          refUpdates: [
            {
              name: `refs/heads/${head.ref}`,
              beforeOid: head.sha,
              afterOid: "0".repeat(40),
            },
          ],
        },
      },
    });
  } catch {
    // The ref may be missing, protected or no longer accessible. MG-05.4
    // leaves the completed merge intact even when cleanup cannot run.
  }
}
