import { members } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  deferredGithubPulls,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { and, eq, exists, isNotNull, isNull, type SQL } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { readLinkedRepository, syncDefaultFiles } from "./default-files.ts";
import { emitAfterLocks } from "./emit-after-locks.ts";
import { githubApp, installationToken } from "./github.ts";
import { refreshDiscussions } from "./github-discussions.ts";
import { importGithubPull } from "./import-github-pull.ts";
import { syncAccess } from "./membership.ts";
import { refreshPull } from "./pulls.ts";
import { installedRepositoryName } from "./repository-access.ts";

export type GithubWebhookTarget = { projectId: string } & (
  | { event: "push"; ref: string }
  | { event: "repository" | "installation_unavailable"; repositoryId: string }
  | { event: "member"; githubMemberId: string }
  | { event: "check_suite" | "status"; headSha: string }
  | {
      event:
        | "pull_request"
        | "pull_request_review"
        | "pull_request_review_comment"
        | "issue_comment";
      pullNumber: number;
    }
);

// Only the receiver calls this after authenticating the delivery and matching the
// installation and repository. Its receipt and these updates share a transaction.
// A PR delivery refreshes the snapshot (which emits) before it locks replies.
export function syncGithubWebhook(
  ctx: CommandContext,
  input: GithubWebhookTarget,
) {
  return emitAfterLocks(ctx, (held) => syncTarget(held, input));
}

async function syncTarget(ctx: CommandContext, input: GithubWebhookTarget) {
  const owner = ctx.db
    .select({ id: projectMembers.userId })
    .from(projectMembers)
    .innerJoin(members, eq(members.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, ctx.actor.memberId),
        eq(projectMembers.role, "owner"),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    );
  // Only project-level deliveries lock the project row. PR and comment syncs
  // lock Issue/PR/thread rows first (matching sync.ts and projects.issue.create).
  const lockProject =
    "repositoryId" in input ||
    input.event === "member" ||
    input.event === "push";
  const projectQuery = ctx.db
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.id, input.projectId),
        eq(projects.workspaceId, ctx.actor.workspaceId),
        eq(projects.archived, false),
        exists(owner),
      ),
    );
  const [project] = await (lockProject
    ? projectQuery.for("no key update")
    : projectQuery);
  if (!project) return;
  if ("repositoryId" in input) {
    if (input.repositoryId !== project.repositoryId) return;
    // A confirmed suspension or deletion cannot issue an installation token.
    const name =
      input.event === "installation_unavailable"
        ? null
        : await installedRepositoryName(
            project.repositoryId,
            await installationToken(await githubApp(ctx, project.repository)),
          );
    const installed = name !== null;
    const changedName = installed && name !== project.repository;
    if (!changedName && installed === project.repositoryInstalled) return;
    await ctx.db
      .update(projects)
      .set({
        repository: name ?? project.repository,
        repositoryInstalled: installed,
      })
      .where(eq(projects.id, project.id));
    if (changedName || !installed || project.repositoryInstalled === false)
      await ctx.emit(
        "projects.updated",
        { projectId: project.id },
        { type: "project", id: project.id },
      );
    return;
  }
  if (input.event === "member") {
    await syncAccess(ctx, project, undefined, false, {
      githubMemberId: input.githubMemberId,
    });
    return;
  }
  if (input.event === "push") {
    await syncDefaultFiles(ctx, project.id, { ref: input.ref });
    return;
  }

  const token = await installationToken(
    await githubApp(ctx, project.repository),
  );
  const remote = await readLinkedRepository(project, token);
  const linkedPulls = (match: SQL) =>
    ctx.db
      .select({ id: projectPulls.threadId })
      .from(projectPulls)
      .innerJoin(threads, eq(threads.id, projectPulls.threadId))
      .where(
        and(
          eq(projectPulls.projectId, project.id),
          match,
          eq(threads.isPrivate, false),
          isNotNull(threads.publishedAt),
          isNull(threads.deletedAt),
        ),
      )
      .orderBy(projectPulls.threadId);
  if ("headSha" in input) {
    const matches = await linkedPulls(eq(projectPulls.headSha, input.headSha));
    for (const pull of matches)
      await refreshPull(ctx, pull.id, token, input.headSha);
    return;
  }
  const number = input.pullNumber;
  const byNumber = eq(projectPulls.number, number);
  let [pull] = await linkedPulls(byNumber);
  let imported = false;
  if (!pull) {
    const outcome = await importGithubPull(
      ctx,
      project,
      remote.default_branch,
      number,
      token,
    );
    if (outcome === "deferred") {
      await ctx.db
        .insert(deferredGithubPulls)
        .values({ projectId: project.id, number })
        .onConflictDoNothing();
      return;
    }
    imported = outcome === "imported";
    // An importer or the original creator can win the parent-thread lock.
    [pull] = await linkedPulls(byNumber);
    if (!pull) return;
  }
  if (!imported) await refreshPull(ctx, pull.id, token);
  await refreshDiscussions(ctx, pull.id, token);
}
