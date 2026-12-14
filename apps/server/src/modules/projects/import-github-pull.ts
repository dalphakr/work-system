import { threads } from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  projectIssues,
  projectPulls,
  type projects,
} from "@work-system/db/schema/projects";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { postGitHubReply } from "../conversations/github-replies.ts";
import { syncMergedFiles } from "./default-files.ts";
import { emitAfterLocks } from "./emit-after-locks.ts";
import { githubApp } from "./github.ts";
import { isPendingPrivatePublication } from "./private-pull.ts";
import { publicPullBody, readPublicPullMarker } from "./public-pull-marker.ts";
import { actorFields } from "./pull-activity.ts";
import { readRemote, saveOpenedPull } from "./pulls.ts";

type ImportedProject = Pick<
  typeof projects.$inferSelect,
  "id" | "repositoryId" | "repository"
>;

export function importGithubPull(
  ctx: CommandContext,
  project: ImportedProject,
  defaultBranch: string,
  number: number,
  token: string,
) {
  return emitAfterLocks(ctx, (held) =>
    importPull(held, project, defaultBranch, number, token),
  );
}

// The poller uses the same parent lock as public creation and private publication.
async function importPull(
  ctx: CommandContext,
  project: ImportedProject,
  defaultBranch: string,
  number: number,
  token: string,
) {
  const remote = await readRemote(project.repository, number, token);
  if (
    remote.number !== number ||
    String(remote.head.repo?.id) !== project.repositoryId ||
    String(remote.base.repo?.id) !== project.repositoryId ||
    remote.base.ref !== defaultBranch
  )
    return;
  const [candidate] = await ctx.db
    .select({ id: projectIssues.threadId })
    .from(projectIssues)
    .innerJoin(threads, eq(threads.id, projectIssues.threadId))
    .where(
      and(
        eq(projectIssues.projectId, project.id),
        eq(projectIssues.branch, remote.head.ref),
        isNull(threads.deletedAt),
      ),
    );
  if (!candidate) return;
  // Issue writes and generation lock threads before project_issues (issues.ts,
  // issue-generation-jobs.ts). Lock both before posting the PR (workspaces).
  const [issue] = await ctx.db
    .select({
      id: threads.id,
      channelId: threads.channelId,
      path: threads.path,
      isPrivate: threads.isPrivate,
    })
    .from(threads)
    .where(and(eq(threads.id, candidate.id), isNull(threads.deletedAt)))
    .for("update");
  if (!issue) return;
  const [lockedIssue] = await ctx.db
    .select({ threadId: projectIssues.threadId })
    .from(projectIssues)
    .where(
      and(
        eq(projectIssues.threadId, issue.id),
        eq(projectIssues.projectId, project.id),
        eq(projectIssues.branch, remote.head.ref),
      ),
    )
    .for("update");
  if (!lockedIssue) return;
  const [existing] = await ctx.db
    .select({ id: projectPulls.threadId })
    .from(projectPulls)
    .where(
      and(
        eq(projectPulls.projectId, project.id),
        eq(projectPulls.number, number),
      ),
    );
  if (existing) return;
  if (issue.isPrivate) return "deferred";
  if (issue.path.length) {
    const ancestors = await ctx.db
      .select({ private: threads.isPrivate, deletedAt: threads.deletedAt })
      .from(threads)
      .where(inArray(threads.id, issue.path));
    if (ancestors.some((row) => row.deletedAt)) return;
    if (ancestors.some((row) => row.private)) return "deferred";
  }
  if (!remote.user || !remote.created_at)
    throw new CommandError(
      "github_error",
      "GitHub omitted the pull request author or creation time.",
      502,
    );
  const github = actorFields(remote.user);
  const [account] = await ctx.db
    .select({ id: githubAccounts.memberId })
    .from(githubAccounts)
    .where(
      and(
        eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
        eq(githubAccounts.githubId, github.id),
      ),
    );
  const author = { memberId: account?.id ?? null, github };
  if (
    await isPendingPrivatePublication(
      ctx,
      remote.body,
      issue.id,
      remote.head.ref,
      author.memberId,
    )
  )
    return "deferred";
  const body = remote.body ?? "";
  const signed =
    account &&
    readPublicPullMarker(body, (await githubApp(ctx)).clientSecret, {
      projectId: project.id,
      issueId: issue.id,
      githubId: github.id,
      memberId: account.id,
    });
  // Recover the authenticated device payload before importing a mixed publication.
  if (signed?.dataReceipt) return "deferred";
  // A pasted marker may refer to a different, already imported PR.
  const [occupied] = signed
    ? await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.id, signed.id))
    : [];
  const original = occupied ? undefined : signed;
  const id = original?.id ?? crypto.randomUUID();
  // Posting the PR takes the workspace row (recordChannelEvent). A PR first
  // seen merged moves file channels (path locks) on the default branch, so
  // that happens first and the merge in saveOpenedPull finds it done.
  if (remote.merged) await syncMergedFiles(ctx, project.id);
  const post = await postGitHubReply(ctx, {
    id,
    parentThreadId: issue.id,
    type: "pr",
    body: publicPullBody(body, id),
    sendToChannel: original?.sendToChannel ?? false,
    createdAt: remote.created_at,
    author,
  });
  await saveOpenedPull(ctx, {
    remote,
    threadId: post.id,
    issueId: issue.id,
    projectId: project.id,
    channelId: post.channelId,
    origin: { ...author, createdAt: remote.created_at },
  });
  return "imported";
}
