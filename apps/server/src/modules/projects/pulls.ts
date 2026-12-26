import { createHash, createHmac } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { threads } from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullReviewRequests,
  dataPullReviews,
  dataPullStateActivity,
} from "@work-system/db/schema/data-pulls";
import { threadFileMentions } from "@work-system/db/schema/file-comments";
import {
  githubAccounts,
  githubDiscussionPosts,
  inlineComments,
  issueCompletionMerges,
  privatePullDrafts,
  projectIssues,
  projectMembers,
  projectPulls,
  projectReviews,
  projects,
  pullActivities,
} from "@work-system/db/schema/projects";
import type { conversationCommands } from "@work-system/protocol/conversations";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { attachFiles, createMixed } from "@work-system/protocol/mixed-pull";
import { reservePrivatePullPublication } from "@work-system/protocol/private-pull-publication";
import {
  pullCommands as c,
  type IssueStatus,
  issueCommands,
  issueIdentifier,
  type MergeMethod,
  projectFileTypesCommand,
  pullActivityDetails,
  pullFileFolders,
  requestedIdentities,
} from "@work-system/protocol/projects";
import {
  and,
  arrayContains,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import { indexThreadBody } from "../../thread-body-parts.ts";
import {
  missing,
  requireChannel,
  requireThread,
  visiblePost,
} from "../conversations/access.ts";
import {
  actingCloudAgent,
  authenticatedCloudAgent,
  cloudAgentAuthors,
} from "../conversations/cloud-agent-access.ts";
import { saveFileMentions } from "../conversations/file-mention-records.ts";
import {
  activitySource,
  notifyIssueStatus,
  notifyPullActivities,
  notifyReview,
} from "../conversations/pull-notifications.ts";
import { invalid, postThread } from "../conversations/threads.ts";
import { assertRuntimeCaller } from "../plugins/device-runtime.ts";
import { listActiveFileTypes } from "../plugins/releases.js";
import { readableBuiltin } from "../structured-data/builtin-access.ts";
import type { QueryRuntime } from "../structured-data/query.ts";
import {
  type RepositoryInstallation,
  readProject,
  requireGithubRepository,
  requireProject,
} from "./access.ts";
import {
  completionChecks,
  policyBlock,
  readPullRequirements,
  requireMergePermission,
} from "./completion-checks.ts";
import {
  changeDataPull,
  type MixedMergeBlock,
  mergeReviewedData,
  openDataPull,
  prepareFileAttachment,
  prepareMixedData,
  previewDataPullChange,
  previewDataPullTitle,
  readAppliedDataSummary,
  readableOpenDataPull,
  recordDataPullActivity,
  standaloneIssuePull,
  updateDataPullTitle,
} from "./data-only-pulls.ts";
import {
  consumeDataReviewRequest,
  pendingDataReviewers,
} from "./data-pull-review-requests.ts";
import { syncMergedFiles } from "./default-files.ts";
import { signDiscussion } from "./discussion-receipt.ts";
import { emitAfterLocks } from "./emit-after-locks.ts";
import {
  accountWhere,
  type GitHubCredential,
  GithubError,
  githubApp,
  installationToken,
  memberToken,
  request,
} from "./github.ts";
import { bindPublishedPost } from "./github-discussion-posts.ts";
import { refreshDiscussions } from "./github-discussions.ts";
import {
  homeDataPulls,
  latestPullComments,
  publicDataReviewBy,
} from "./home-reviews.ts";
import {
  githubPages,
  reviewAlreadySubmitted,
  submitGithubReview,
} from "./inline-review.ts";
import {
  emitIssue,
  ended,
  issueContext,
  issueStatusContext,
} from "./issues.ts";
import {
  allowedMethods,
  changedPull,
  changeRequesters,
  chooseMethod,
  finishMerges,
  mergeInProgress,
  mergeStatus,
  requesterNames,
  startMerges,
} from "./merge-policy.ts";
import { removeMergedIssueBranch } from "./merged-branch.ts";
import { pullFolderEntries } from "./plugin-source.ts";
import {
  checkPublicationBranch,
  ensurePrivatePullOnGitHub,
  isPendingPrivatePublication,
  publicationMarker,
  requirePublicationAvailable,
} from "./private-pull.ts";
import {
  publicPullBody,
  publicPullMarker,
  readPublicPullMarker,
  selectionReceipt,
} from "./public-pull-marker.ts";
import {
  actorFields,
  githubUser,
  resolveActivityActors,
} from "./pull-activity.ts";
import { binaryPullBlobs } from "./pull-binary-blobs.ts";
import { readCommitActivity } from "./pull-commits.ts";
import { registerPullConflictResolution } from "./pull-conflict-resolution.ts";
import { openGithubPull } from "./pull-create-error.ts";
import { registerPullDescriptions } from "./pull-description.ts";
import { externalReviewMemberships } from "./pull-rdb-access.ts";
import {
  pullReplySummaries,
  reviewerRequestTimes,
} from "./pull-reply-summaries.ts";
import { scheduleSummary } from "./pull-summary.ts";
import {
  requestedProfiles,
  requestedTeam,
  requestedUser,
  resolveTeamAvatars,
  sameReviewer,
} from "./requested-reviewers.ts";
import { prepareDataReviewComments } from "./review-data-comments.ts";

const remotePull = z.object({
  number: z.number(),
  node_id: z.string(),
  html_url: z.url(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
  merged_by: githubUser.nullish(),
  user: githubUser.optional(),
  created_at: z.string().optional(),
  closed_at: z.string().nullish(),
  merged_at: z.string().nullish(),
  draft: z.boolean(),
  head: z.object({
    sha: z.string(),
    ref: z.string(),
    repo: z.object({ id: z.number().optional() }).nullish(),
  }),
  base: z.object({
    ref: z.string(),
    sha: z.string().optional(),
    repo: z.object({ id: z.number().optional() }).nullish(),
  }),
  mergeable_state: z.string().nullable(),
  mergeable: z.boolean().nullish(),
  requested_reviewers: z.array(requestedUser).default([]),
  requested_teams: z.array(requestedTeam).default([]),
  commits: z.number().int().nonnegative().optional(),
  changed_files: z.number(),
  additions: z.number(),
  deletions: z.number(),
  updated_at: z.string(),
});
type Remote = z.infer<typeof remotePull>;
type Pull = typeof projectPulls.$inferSelect;
const prefix = (repo: string) => `/repos/${repo}/pulls`;
const detail = (repo: string, n: number) => `${prefix(repo)}/${n}`;
export async function readRemote(
  repo: string,
  n: number,
  token: GitHubCredential,
) {
  const remote = remotePull.parse(await request(detail(repo, n), token));
  remote.requested_teams = await resolveTeamAvatars(
    remote.requested_teams,
    token,
  );
  return remote;
}
/**
 * Before of the Preview pair is the merge base, as in GitHub's Files changed
 * (07 CF-16). Without it the Diff section keeps the plain diff.
 */
async function pullMergeBase(
  repo: string,
  base: string,
  head: string,
  token: GitHubCredential,
) {
  try {
    const { merge_base_commit } = z
      .object({ merge_base_commit: z.object({ sha: z.string().min(1) }) })
      .parse(
        await request(
          `/repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=1`,
          token,
        ),
      );
    return merge_base_commit.sha;
  } catch {
    return undefined;
  }
}
/**
 * PullRequest.merge_base_sha (03 PT-07) follows the head commit while the pull
 * request is open and keeps the last value once it is merged or closed. It is
 * computed again when the stored value is missing or the head commit or base
 * commit differs from the pair it was computed from. A changed base branch
 * always shows up as a changed base commit unless both branches point at the
 * same commit, which gives the same merge base.
 * `final` is the open pull request this command merged or closed. Its value is
 * computed once under the same conditions.
 * A failed lookup on an open pull request stores null so the next sync tries
 * again. On a final one it keeps the last synced value.
 */
async function syncedMergeBase(
  ctx: CommandContext,
  pull: Pick<Pull, "projectId" | "headSha" | "baseSha" | "mergeBaseSha">,
  remote: Remote,
  final?: Pick<Remote, "base" | "head">,
): Promise<Pick<Pull, "mergeBaseSha" | "baseSha">> {
  const kept = { mergeBaseSha: pull.mergeBaseSha, baseSha: pull.baseSha };
  const source =
    final ?? (remote.state === "open" && !remote.merged ? remote : undefined);
  if (!source?.base.sha) return kept;
  if (
    pull.mergeBaseSha &&
    pull.headSha === source.head.sha &&
    pull.baseSha === source.base.sha
  )
    return kept;
  const [project] = await ctx.db
    .select({ repository: projects.repository })
    .from(projects)
    .where(eq(projects.id, pull.projectId));
  if (!project) return { mergeBaseSha: null, baseSha: null };
  const unavailable = final
    ? kept
    : { mergeBaseSha: null, baseSha: source.base.sha };
  try {
    const mergeBaseSha = await pullMergeBase(
      project.repository,
      source.base.sha,
      source.head.sha,
      await installationToken(await githubApp(ctx, project.repository)),
    );
    return mergeBaseSha
      ? { mergeBaseSha, baseSha: source.base.sha }
      : unavailable;
  } catch {
    // The command may already have changed GitHub. A missing token must not
    // roll it back.
    return unavailable;
  }
}
export async function changedPullFiles(
  repo: string,
  number: number,
  token: string,
  includeBinary = false,
) {
  const list = c.files.output.shape.files;
  const remotePage = list.element
    .omit({ isBinary: true })
    .extend({
      sha: z.string().optional().catch(undefined),
    })
    .array();
  const files: z.infer<typeof list> = [];
  for (let page = 1; page <= 30; page++) {
    const result = remotePage.parse(
      await request(
        detail(repo, number) + "/files?per_page=100&page=" + page,
        token,
      ),
    );
    const binary = includeBinary
      ? await binaryPullBlobs(
          repo,
          token,
          result.filter((f) => !f.patch).map((f) => f.sha),
        )
      : undefined;
    for (const { sha, ...file } of result) {
      files.push(
        !file.patch && sha && binary?.has(sha)
          ? { ...file, isBinary: true }
          : file,
      );
    }
    if (result.length < 100) break;
  }
  return files;
}
function fields(r: Remote) {
  const state: Pull["state"] = r.merged
    ? "merged"
    : r.state === "closed"
      ? "closed"
      : r.draft
        ? "draft"
        : "open";
  return {
    number: r.number,
    nodeId: r.node_id,
    title: r.title,
    url: r.html_url,
    state,
    ...(r.merged && r.merged_at ? { githubMergedAt: r.merged_at } : {}),
    headSha: r.head.sha,
    headBranch: r.head.ref,
    baseBranch: r.base.ref,
    mergeability: r.mergeable_state ?? "unknown",
    reviewers: r.requested_reviewers.map((v) => v.login),
    reviewerProfiles: requestedProfiles(
      r.requested_reviewers,
      r.requested_teams,
    ),
    additions: r.additions,
    deletions: r.deletions,
    changedFiles: r.changed_files,
    updatedAt: r.updated_at,
    lastSyncedAt: new Date().toISOString(),
  };
}
function issueStatusAfterPull(
  current: IssueStatus,
  next: Pull["state"],
): IssueStatus {
  if (next === "files_merged") return current;
  return next === "merged"
    ? "completed"
    : next === "open"
      ? "need_review"
      : next === "draft" || current === "need_review"
        ? "in_progress"
        : current;
}
export async function updateIssueFromPullState(
  ctx: CommandContext,
  issueId: string,
  next: Pull["state"],
  // The PR whose change moved the Issue, and its actor when it came from GitHub.
  pullId: string,
  source?: { actorId: string | null },
  githubActor?: ReturnType<typeof actorFields>,
  shouldNotify = true,
) {
  const [issue] = await ctx.db
    .select()
    .from(projectIssues)
    .where(eq(projectIssues.threadId, issueId));
  if (!issue) return null;
  const value = issueStatusAfterPull(issue.status, next);
  if (value !== issue.status) {
    await ctx.db
      .update(projectIssues)
      .set({
        status: value,
        endedAt: ended(value) ? new Date().toISOString() : null,
      })
      .where(eq(projectIssues.threadId, issueId));
    if (shouldNotify)
      await notifyIssueStatus(ctx, issueId, value, {
        source,
        githubActor,
        eventThreads: [pullId],
      });
    return value;
  }
  return null;
}
export async function authorizePull(
  ctx: CommandContext,
  pullId: string,
  write = false,
) {
  const thread = await requireThread(ctx, pullId);
  const [row] = await ctx.db
    .select()
    .from(projectPulls)
    .where(eq(projectPulls.threadId, pullId));
  if (!row) return missing();
  const project = await requireProject(ctx, row.projectId, write);
  return { pull: row, project, thread };
}

export async function pullAccess(
  ctx: CommandContext,
  pullId: string,
  write = false,
) {
  const {
    pull: row,
    project,
    thread,
  } = await authorizePull(ctx, pullId, write);
  if (!write) return { pull: row, project, thread };
  if (row.dataVersion) await issueContext(ctx, row.issueId, true);
  await ctx.db
    .select({ id: projectIssues.threadId })
    .from(projectIssues)
    .where(eq(projectIssues.threadId, row.issueId))
    .for("update");
  const [pull] = await ctx.db
    .select()
    .from(projectPulls)
    .where(eq(projectPulls.threadId, pullId))
    .for("update");
  return { pull: pull ?? missing(), project, thread };
}

/**
 * Takes the rows GitHub sync may write on a pull request in the order member
 * commands take them: the Issue, the PR, then its posts from the PR down.
 * Creating or deleting a post records its channel event, which takes the
 * workspace sequence row at once (recordChannelEvent), so a row first locked
 * after that waits on a member who holds it and then emits (40P01).
 */
export async function lockPullRows(ctx: CommandContext, pullId: string) {
  const [pull] = await ctx.db
    .select({ issueId: projectPulls.issueId })
    .from(projectPulls)
    .where(eq(projectPulls.threadId, pullId));
  if (!pull) return;
  await ctx.db
    .select({ id: projectIssues.threadId })
    .from(projectIssues)
    .where(eq(projectIssues.threadId, pull.issueId))
    .for("update");
  await ctx.db
    .select({ id: projectPulls.threadId })
    .from(projectPulls)
    .where(eq(projectPulls.threadId, pullId))
    .for("update");
  await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(or(eq(threads.id, pullId), arrayContains(threads.path, [pullId])))
    .orderBy(sql`cardinality(${threads.path})`, threads.id)
    .for("update");
}
async function apply(
  ctx: CommandContext,
  pull: Pull,
  remote: Remote,
  channelId: string,
  mutation: {
    fromIssue?: boolean;
    state?: Pull["state"];
    reviewer?: { login: string; remove: boolean };
    submittedBy?: string;
    checks?: Pick<Pull, "checksState" | "reviewRequired">;
    final?: Pick<Remote, "base" | "head">;
  } = {},
) {
  const values: Omit<ReturnType<typeof fields>, "state"> & {
    state: Pull["state"];
  } = fields(remote);
  if (pull.dataVersion && remote.merged) {
    const [receipt] = await ctx.db
      .select({ version: dataOnlyPulls.version, state: dataOnlyPulls.state })
      .from(dataOnlyPulls)
      .where(eq(dataOnlyPulls.threadId, pull.threadId));
    if (receipt?.version !== pull.dataVersion || receipt.state !== "merged")
      values.state = "files_merged";
  }
  if (
    pull.dataVersion &&
    pull.state !== values.state &&
    values.state !== "merged"
  )
    await ctx.db
      .update(dataOnlyPulls)
      .set({ state: values.state === "files_merged" ? "open" : values.state })
      .where(eq(dataOnlyPulls.threadId, pull.threadId));
  for (const target of values.reviewerProfiles) {
    if (
      target.kind === "team" &&
      remote.requested_teams.find((t) => String(t.id) === target.id)
        ?.avatar_url === undefined
    )
      target.avatarUrl =
        pull.reviewerProfiles.find((p) => sameReviewer(target, p))?.avatarUrl ??
        null;
  }
  const history = await readCommitActivity(ctx, pull, remote);
  const [saved] = await ctx.db
    .update(projectPulls)
    .set({
      ...values,
      ...(await syncedMergeBase(ctx, pull, remote, mutation.final)),
      ...(mutation.checks ??
        (values.headSha !== pull.headSha || values.state !== "open"
          ? { checksState: null, reviewRequired: null }
          : {})),
      pendingCommitBaseSha: history.pendingBase,
      ...(pull.state !== "merged" && values.state === "merged"
        ? { discussionPending: true }
        : {}),
    })
    .where(eq(projectPulls.threadId, pull.threadId))
    .returning();
  if (!saved) return missing();
  if (pull.headSha !== saved.headSha)
    await scheduleSummary(ctx, saved.threadId, saved.headSha, "change");
  if (
    history.changes.length > 0 ||
    pull.updatedAt !== saved.updatedAt ||
    pull.state !== saved.state ||
    pull.headSha !== saved.headSha ||
    pull.mergeability !== saved.mergeability ||
    pull.checksState !== saved.checksState ||
    pull.reviewRequired !== saved.reviewRequired ||
    !isDeepStrictEqual(pull.reviewerProfiles, saved.reviewerProfiles) ||
    pull.reviewers.join() !== saved.reviewers.join()
  ) {
    const activities: (typeof pullActivities.$inferInsert)[] = [];
    const base = {
      pullId: pull.threadId,
      headSha: saved.headSha,
      createdAt: remote.updated_at,
    };
    if (pull.state !== saved.state) {
      const fromMember = mutation.state === saved.state;
      const kind =
        pull.state === "closed" && saved.state !== "merged"
          ? "reopened"
          : saved.state === "open"
            ? "ready"
            : saved.state;
      activities.push({
        ...base,
        id: crypto.randomUUID(),
        kind,
        createdAt:
          saved.state === "merged"
            ? (remote.merged_at ?? remote.updated_at)
            : saved.state === "closed"
              ? (remote.closed_at ?? remote.updated_at)
              : remote.updated_at,
        actorId: fromMember ? ctx.actor.memberId : null,
        details: {
          byIssueStatus: fromMember && mutation.fromIssue ? true : undefined,
          githubActor:
            !fromMember &&
            (saved.state === "merged" || saved.state === "files_merged") &&
            remote.merged_by
              ? actorFields(remote.merged_by)
              : undefined,
          // A member allowed the Agent's request; the Agent is the actor (P-134).
          ...(fromMember &&
            ctx.onBehalfOfCloudAgent && {
              cloudAgentId: ctx.onBehalfOfCloudAgent.id,
              agentAlias: ctx.onBehalfOfCloudAgent.alias,
              allowedBy: ctx.actor.memberId,
            }),
        },
      });
    }
    for (const change of history.changes)
      activities.push({
        id: crypto.randomUUID(),
        pullId: pull.threadId,
        ...change,
      });
    for (const [kind, before, after] of [
      ["review_requested", requestedIdentities(pull), saved.reviewerProfiles],
      [
        "review_request_removed",
        saved.reviewerProfiles,
        requestedIdentities(pull),
      ],
    ] as const) {
      for (const target of after.filter(
        (t) => !before.some((previous) => sameReviewer(previous, t)),
      )) {
        const login = target.login;
        // Submitting a review fulfils the request. Only an explicit removal
        // belongs in the timeline as a cancelled request.
        if (
          target.kind === "user" &&
          kind === "review_request_removed" &&
          login.toLowerCase() === mutation.submittedBy?.toLowerCase()
        )
          continue;
        const requested = mutation.reviewer;
        activities.push({
          ...base,
          id: crypto.randomUUID(),
          kind,
          actorId:
            target.kind === "user" &&
            requested?.login === login &&
            requested.remove === (kind === "review_request_removed")
              ? ctx.actor.memberId
              : null,
          details: { reviewerLogin: login, reviewerProfile: target },
        });
      }
    }
    if (activities.length) {
      await ctx.db.insert(pullActivities).values(activities);
      if (
        activities.some(
          (row) =>
            !row.actorId &&
            !pullActivityDetails.parse(row.details ?? {}).githubActor &&
            row.kind !== "commit",
        )
      ) {
        const [project] = await ctx.db
          .select({
            repository: projects.repository,
            repositoryInstalled: projects.repositoryInstalled,
          })
          .from(projects)
          .where(eq(projects.id, pull.projectId));
        if (project) {
          const resolved = await resolveActivityActors(ctx, project, saved);
          for (const row of activities) {
            const match = resolved.get(row.id);
            if (!match) continue;
            row.kind = match.kind;
            if (match.githubActor)
              row.details = pullActivityDetails.parse({
                ...(typeof row.details === "object" && row.details
                  ? row.details
                  : {}),
                githubActor: match.githubActor,
              });
          }
        }
      }
      await notifyPullActivities(ctx, pull.threadId, activities);
    }
    // After the PR's own notices, so one event tells a member once (05 NT-03).
    if (pull.state !== saved.state && !mutation.fromIssue) {
      const transition = activities[0];
      const transitionGithub = transition
        ? pullActivityDetails.parse(transition.details ?? {}).githubActor
        : undefined;
      await updateIssueFromPullState(
        ctx,
        pull.issueId,
        saved.state,
        pull.threadId,
        transition &&
          (await activitySource(
            ctx,
            transition.actorId ?? null,
            transition.actorId ? undefined : transitionGithub,
          )),
        transition?.actorId ? undefined : transitionGithub,
      );
    }
    if (remote.body !== null) {
      const [updated] = await ctx.db
        .update(threads)
        .set({
          body: remote.body.endsWith(`\n\n${publicationMarker(pull.threadId)}`)
            ? remote.body.slice(
                0,
                -(publicationMarker(pull.threadId).length + 2),
              )
            : publicPullBody(remote.body, pull.threadId),
        })
        .where(eq(threads.id, pull.threadId))
        .returning({ id: threads.id, body: threads.body });
      if (updated) await indexThreadBody(ctx.db, updated.id, updated.body);
    }
    await ctx.emit(
      "projects.pull.updated",
      {
        threadId: pull.threadId,
        issueId: pull.issueId,
        ...(ctx.actor.agentId && mutation.state
          ? {
              memberId: ctx.actor.memberId,
              agentId: ctx.actor.agentId,
              runId: ctx.actor.runId,
            }
          : {}),
      },
      { type: "channel", id: channelId },
    );
    await emitIssue(ctx, pull.issueId, channelId);
  }
  if (
    remote.merged &&
    pull.state !== "merged" &&
    pull.state !== "files_merged"
  ) {
    await syncMergedFiles(ctx, pull.projectId);
    await removeMergedIssueBranch(
      ctx,
      pull.projectId,
      pull.issueId,
      remote.head,
      remote.base.ref,
    );
  }
  return saved;
}
async function draftState(pull: Pull, token: GitHubCredential, draft: boolean) {
  const operation = draft
    ? "convertPullRequestToDraft"
    : "markPullRequestReadyForReview";
  const result = z
    .object({
      errors: z.array(z.unknown()).optional(),
      data: z.unknown().optional(),
    })
    .parse(
      await request("/graphql", token, "POST", {
        query: `mutation($id:ID!){${operation}(input:{pullRequestId:$id}){pullRequest{id}}}`,
        variables: { id: pull.nodeId },
      }),
    );
  if (result.errors?.length || !result.data)
    throw new CommandError(
      "github_error",
      "GitHub could not change the draft state.",
      409,
    );
}
type Confirmation = {
  pullId: string;
  headSha?: string;
  expectedDataVersion?: number;
  method?: MergeMethod;
};
/**
 * A confirmed pull request that this member's Issue completion already merged
 * at the confirmed head. Issue completion merges several pull requests; when a
 * later merge fails the transaction rolls back after GitHub merged the earlier
 * ones, so the retry with the same confirmation must accept them. A merge made
 * on GitHub instead is no longer open and stays pull_request_changed (03 ST-07).
 */
function mergedAsConfirmed(
  remote: Remote,
  confirmed: Confirmation | undefined,
  ownMerges: Map<string, string>,
) {
  return (
    remote.merged &&
    confirmed?.headSha === remote.head.sha &&
    ownMerges.get(confirmed.pullId) === remote.head.sha
  );
}
function directPolicyBlock(
  remote: Remote,
  requirements: Awaited<ReturnType<typeof readPullRequirements>>,
) {
  if (remote.merged || remote.state !== "open")
    return "Only an open pull request can be merged.";
  if (remote.draft) return "Mark the draft pull request ready for review.";
  if (remote.mergeable_state === "dirty")
    return `Conflicts with ${remote.base.ref}`;
  return policyBlock(requirements, remote.base.ref);
}

async function publicChecks(
  nodeId: string,
  headSha: string,
  token: GitHubCredential,
) {
  const { checksState, reviewRequired } = await readPullRequirements(
    nodeId,
    headSha,
    token,
  );
  return { checksState, reviewRequired };
}

async function mergeRemote(
  repo: string,
  remote: Remote,
  token: GitHubCredential,
  method: MergeMethod,
) {
  try {
    const result = z.object({ merged: z.boolean(), message: z.string() }).parse(
      await request(`${detail(repo, remote.number)}/merge`, token, "PUT", {
        merge_method: method,
        sha: remote.head.sha,
        ...(method === "squash"
          ? { commit_title: `${remote.title} (#${remote.number})` }
          : {}),
      }),
    );
    if (!result.merged)
      throw new CommandError("not_mergeable", result.message, 409);
  } catch (error) {
    if (error instanceof GithubError && error.upstreamStatus === 409)
      throw changedPull();
    throw error;
  }
}
function checkVersion(pull: Pull, expected: number | undefined) {
  if ((expected ?? 0) !== pull.dataVersion) throw changedPull();
}
async function pullMemberToken(
  ctx: CommandContext,
  project: RepositoryInstallation,
) {
  requireGithubRepository(project);
  return memberToken(ctx);
}

async function repoMethods(ctx: CommandContext, repo: string) {
  return allowedMethods(
    repo,
    await installationToken(await githubApp(ctx, repo)),
  );
}
function openPulls(ctx: CommandContext, issueId: string) {
  return ctx.db
    .select()
    .from(projectPulls)
    .where(
      and(
        eq(projectPulls.issueId, issueId),
        inArray(projectPulls.state, ["open", "draft", "files_merged"]),
      ),
    )
    .orderBy(projectPulls.number)
    .for("update");
}
// Check the live link under the same issue lock as the update. An earlier
// issue view cannot tell us whether a new pull has since been attached.
export async function requireIssueOnly(
  ctx: CommandContext,
  issueId: string,
  status?: IssueStatus,
) {
  if (status !== "need_review" && status !== "completed" && status !== "closed")
    return;
  const files = await openPulls(ctx, issueId);
  const data = files.length
    ? undefined
    : await standaloneIssuePull(ctx, issueId);
  const affected = (state: string) =>
    status === "need_review"
      ? state === "draft"
      : status === "closed"
        ? state !== "files_merged"
        : true;
  if (
    files.some((pull) => affected(pull.state)) ||
    (data && affected(data.state))
  )
    throw new CommandError(
      "linked_pull_change",
      "This status would also change a linked pull request.",
      409,
    );
}

/**
 * Pull requests an Issue completion merged on GitHub before it rolled back,
 * by pull request ID with the merged head. Only a resend of the same request
 * by the same member accepts them.
 */
async function requestMerges(
  ctx: CommandContext,
  issueId: string,
  requestId: string | undefined,
) {
  if (!requestId) return new Map<string, string>();
  const rows = await ctx.db
    .select({
      pullId: issueCompletionMerges.pullId,
      headSha: issueCompletionMerges.headSha,
    })
    .from(issueCompletionMerges)
    .where(
      and(
        eq(issueCompletionMerges.issueId, issueId),
        eq(issueCompletionMerges.memberId, ctx.actor.memberId),
        eq(issueCompletionMerges.requestId, requestId),
      ),
    );
  return new Map(rows.map((row) => [row.pullId, row.headSha]));
}
/** A sync may have marked those pull requests merged before the resend. */
function mergedPulls(ctx: CommandContext, issueId: string, pullIds: string[]) {
  return ctx.db
    .select()
    .from(projectPulls)
    .where(
      and(
        eq(projectPulls.issueId, issueId),
        eq(projectPulls.state, "merged"),
        inArray(projectPulls.threadId, pullIds),
      ),
    )
    .for("update");
}
async function completionMethods(
  ctx: CommandContext,
  project: RepositoryInstallation,
) {
  requireGithubRepository(project);
  const repo = project.repository;
  try {
    return await repoMethods(ctx, repo);
  } catch (error) {
    if (error instanceof GithubError && error.upstreamStatus === 404)
      throw new CommandError(
        "not_mergeable",
        `GitHub can't access ${repo}`,
        409,
      );
    throw error;
  }
}
async function completionPlan(
  repo: string,
  pulls: Pull[],
  token: GitHubCredential,
  confirmations?: Confirmation[],
  ownMerges = new Map<string, string>(),
  checkData?: (pull: Pull) => Promise<string | null>,
) {
  const plan = [];
  for (const pull of pulls) {
    const remote = await readRemote(repo, pull.number, token);
    const open = remote.state === "open" && !remote.merged;
    const confirmed = confirmations?.find((c) => c.pullId === pull.threadId);
    if (
      confirmations &&
      ((open || mergedAsConfirmed(remote, confirmed, ownMerges)) !==
        !!confirmed ||
        (confirmed &&
          (confirmed.headSha !== remote.head.sha ||
            (confirmed.expectedDataVersion ?? 0) !== pull.dataVersion)))
    )
      throw changedPull();
    if (open) {
      let reason: string | null = null;
      if (remote.draft) reason = "Pull request is still a draft";
      else if (remote.mergeable_state === "dirty")
        reason = `Conflicts with ${remote.base.ref}`;
      else if (pull.dataVersion && checkData) {
        if (remote.head.sha !== pull.headSha) throw changedPull();
        reason = await checkData(pull);
      }
      if (!reason && (await changeRequesters(repo, pull.number, token)).length)
        reason = "Changes requested in review";
      if (!reason)
        reason = await completionChecks(
          remote.node_id,
          remote.head.sha,
          remote.base.ref,
          token,
        );
      if (reason) throw new CommandError("not_mergeable", reason, 409);
    }
    plan.push({ pull, remote });
  }
  return plan;
}
export type DelegatedPullEffects = {
  twoSteps: boolean;
  readyPulls: { pullId: string; number?: number; headSha?: string }[];
  mergePulls: {
    pullId: string;
    number?: number;
    title: string;
    headSha?: string;
    expectedDataVersion?: number;
    method?: MergeMethod;
  }[];
  closePulls: {
    pullId: string;
    number?: number;
    title: string;
    headSha?: string;
  }[];
};

export async function delegatedPullEffects(
  ctx: CommandContext,
  issueId: string,
  project: RepositoryInstallation,
  status?: IssueStatus,
  confirmMerges?: Confirmation[],
  mixedMergeBlock: MixedMergeBlock = async () =>
    "Data changes cannot be applied.",
): Promise<DelegatedPullEffects> {
  const empty: DelegatedPullEffects = {
    twoSteps: false,
    readyPulls: [],
    mergePulls: [],
    closePulls: [],
  };
  if (!status || !["completed", "closed", "need_review"].includes(status))
    return empty;
  const pulls = await openPulls(ctx, issueId);
  const data = !pulls.length && (await standaloneIssuePull(ctx, issueId));
  if (data) {
    const target = {
      pullId: data.threadId,
      title: data.title,
      expectedDataVersion: data.version,
    };
    if (status === "closed")
      return { ...empty, twoSteps: true, closePulls: [target] };
    if (status === "need_review")
      return { ...empty, readyPulls: data.state === "draft" ? [target] : [] };
    await checkStandaloneCompletion(ctx, data, mixedMergeBlock);
    if (confirmMerges) confirmStandalone(data, confirmMerges);
    return { ...empty, twoSteps: true, mergePulls: [target] };
  }
  if (!pulls.length) return empty;
  if (status === "need_review") {
    return {
      ...empty,
      readyPulls: pulls
        .filter((p) => p.state === "draft")
        .map((p) => ({
          pullId: p.threadId,
          number: p.number,
          headSha: p.headSha,
        })),
    };
  }
  if (status === "closed") {
    const closePulls = pulls
      .filter((p) => p.state !== "files_merged")
      .map((p) => ({
        pullId: p.threadId,
        number: p.number,
        title: p.title,
        headSha: p.headSha,
      }));
    return { ...empty, twoSteps: closePulls.length > 0, closePulls };
  }
  if (pulls.some((p) => p.state === "files_merged"))
    throw new CommandError(
      "not_mergeable",
      "Data changes are not applied yet",
      409,
    );
  const methods = await completionMethods(ctx, project);
  const token = await pullMemberToken(ctx, project);
  const plan = await completionPlan(
    project.repository,
    pulls,
    token,
    confirmMerges,
    undefined,
    (pull) => mixedMergeBlock(ctx, pull.threadId, pull.dataVersion, true),
  );
  const mergePulls: DelegatedPullEffects["mergePulls"] = [];
  for (const { pull, remote } of plan) {
    if (remote.state !== "open" || remote.merged) continue;
    const confirmed = confirmMerges?.find((c) => c.pullId === pull.threadId);
    mergePulls.push({
      pullId: pull.threadId,
      number: pull.number,
      title: remote.title,
      headSha: remote.head.sha,
      ...(pull.dataVersion ? { expectedDataVersion: pull.dataVersion } : {}),
      method: chooseMethod(methods, confirmed?.method),
    });
  }
  return { ...empty, twoSteps: mergePulls.length > 0, mergePulls };
}

const approvedMergePulls = z.object({
  mergePulls: z.array(
    z.object({
      pullId: z.string(),
      headSha: z.string().optional(),
      expectedDataVersion: z.number().int().positive().optional(),
      method: z.enum(["squash", "merge", "rebase"]).optional(),
    }),
  ),
});

type StandalonePull = NonNullable<
  Awaited<ReturnType<typeof standaloneIssuePull>>
>;

async function checkStandaloneCompletion(
  ctx: CommandContext,
  pull: StandalonePull,
  check: MixedMergeBlock,
) {
  if (pull.state === "draft")
    throw new CommandError(
      "not_mergeable",
      "Pull request is still a draft",
      409,
    );
  const reason = await check(ctx, pull.threadId, pull.version, true);
  if (reason) throw new CommandError("not_mergeable", reason, 409);
}

function confirmStandalone(
  pull: StandalonePull,
  confirmations?: Confirmation[],
) {
  if (!confirmations?.length)
    throw new CommandError(
      "merge_confirmation_required",
      "Confirm the current pull request before completing this issue.",
      409,
    );
  const [confirmed] = confirmations;
  if (
    confirmations.length !== 1 ||
    confirmed?.pullId !== pull.threadId ||
    confirmed.headSha !== undefined ||
    confirmed.expectedDataVersion !== pull.version
  )
    throw changedPull();
}

export async function applyIssueChange(
  ctx: CommandContext,
  issueId: string,
  project: RepositoryInstallation,
  channelId: string,
  changes: { status?: IssueStatus },
  confirmMerges?: Confirmation[],
  requestId?: string,
  runtime?: QueryRuntime,
  sqlAvailable: () => Promise<boolean> = async () => false,
  checkData: MixedMergeBlock = async () => "Data changes cannot be applied.",
) {
  const effectiveMerges =
    confirmMerges ??
    (changes.status === "completed" &&
    ctx.approvedAction?.command === issueCommands.update.name
      ? approvedMergePulls.safeParse(ctx.approvedAction.effect).data?.mergePulls
      : undefined);
  const repo = project.repository;
  const pulls = await openPulls(ctx, issueId);
  if (
    changes.status === "need_review" ||
    changes.status === "closed" ||
    changes.status === "completed"
  ) {
    const data = !pulls.length && (await standaloneIssuePull(ctx, issueId));
    if (data) {
      if (changes.status === "closed" || changes.status === "need_review") {
        if (changes.status === "closed" || data.state === "draft")
          await changeDataPull(
            ctx,
            data.threadId,
            changes.status === "closed" ? "close" : "ready",
            true,
          );
      } else {
        if (effectiveMerges) confirmStandalone(data, effectiveMerges);
        await checkStandaloneCompletion(ctx, data, checkData);
        confirmStandalone(data, effectiveMerges);
        await mergeReviewedData(
          ctx,
          { pullRequestId: data.threadId, expectedDataVersion: data.version },
          runtime,
          sqlAvailable,
          undefined,
          true,
        );
        await finishMerges(ctx, issueId, [data.threadId], channelId);
      }
      return;
    }
  }
  const ownMerges =
    changes.status === "completed"
      ? await requestMerges(ctx, issueId, requestId)
      : new Map<string, string>();
  if (changes.status === "completed" && effectiveMerges) {
    const missing = [
      ...new Set(
        effectiveMerges
          .map((c) => c.pullId)
          .filter((id) => !pulls.some((p) => p.threadId === id)),
      ),
    ];
    if (missing.some((id) => !ownMerges.has(id))) throw changedPull();
    const resumed = missing.length
      ? await mergedPulls(ctx, issueId, missing)
      : [];
    if (resumed.length !== missing.length) throw changedPull();
    pulls.push(...resumed);
    pulls.sort((a, b) => a.number - b.number);
  }
  if (
    !pulls.length ||
    !["completed", "closed", "need_review"].includes(changes.status ?? "")
  )
    return;
  if (changes.status === "completed") {
    const pullIds = pulls.map((pull) => pull.threadId);
    await startMerges(ctx, issueId, pullIds, channelId);
    const methods = await completionMethods(ctx, project);
    const token = await pullMemberToken(ctx, project);
    const memberId = ctx.actor.memberId;
    const plan = await completionPlan(
      repo,
      pulls,
      token,
      effectiveMerges,
      ownMerges,
      (pull) => checkData(ctx, pull.threadId, pull.dataVersion, true),
    );
    const selected = new Map<string, MergeMethod>();
    const resumed = new Set<string>();
    for (const { pull, remote } of plan) {
      const confirmed = effectiveMerges?.find(
        (c) => c.pullId === pull.threadId,
      );
      if (remote.state !== "open" || remote.merged) {
        if (confirmed && !mergedAsConfirmed(remote, confirmed, ownMerges))
          throw changedPull();
        if (pull.dataVersion && remote.merged && !confirmed)
          throw new CommandError(
            "not_mergeable",
            "Data changes are not applied yet",
            409,
          );
        if (confirmed) checkVersion(pull, confirmed.expectedDataVersion);
        if (confirmed) resumed.add(pull.threadId);
        continue;
      }
      if (!confirmed)
        throw new CommandError(
          effectiveMerges
            ? "pull_request_changed"
            : "merge_confirmation_required",
          "Confirm the current pull requests before completing this issue.",
          409,
        );
      if (confirmed.headSha !== remote.head.sha) throw changedPull();
      checkVersion(pull, confirmed.expectedDataVersion);
      selected.set(pull.threadId, chooseMethod(methods, confirmed.method));
    }
    for (const { pull, remote } of plan) {
      const method = selected.get(pull.threadId);
      const mergeFiles = async () => {
        if (!method) return;
        await mergeRemote(repo, remote, token, method);
        // Committed on its own so a retry after a later rollback accepts it.
        if (requestId)
          await ctx.commitNow?.((db) =>
            db
              .insert(issueCompletionMerges)
              .values({
                pullId: pull.threadId,
                issueId,
                memberId,
                requestId,
                headSha: remote.head.sha,
              })
              .onConflictDoNothing(),
          );
      };
      if (pull.dataVersion && (method || resumed.has(pull.threadId))) {
        await mergeReviewedData(
          ctx,
          {
            pullRequestId: pull.threadId,
            expectedDataVersion: pull.dataVersion,
          },
          runtime,
          sqlAvailable,
          { headSha: remote.head.sha, beforeHistory: mergeFiles },
        );
      } else await mergeFiles();
      await apply(
        ctx,
        pull,
        await readRemote(repo, pull.number, token),
        channelId,
        {
          fromIssue: true,
          state: method || resumed.has(pull.threadId) ? "merged" : undefined,
          final: method ? remote : undefined,
        },
      );
    }
    await finishMerges(ctx, issueId, pullIds, channelId);
    return;
  }
  const token = await pullMemberToken(ctx, project);
  for (const pull of pulls) {
    if (pull.state === "files_merged") continue;
    let remote: Remote;
    try {
      if (changes.status === "need_review" && pull.state === "draft")
        await draftState(pull, token, false);
      if (changes.status === "closed")
        await request(detail(repo, pull.number), token, "PATCH", {
          state: "closed",
        });
      remote = await readRemote(repo, pull.number, token);
    } catch (error) {
      // 03 ST-03: the Issue keeps its status and the reason names the GitHub step.
      // Account failures pass through so the Connect GitHub Dialog opens (GH-07).
      if (
        error instanceof CommandError &&
        ["github_error", "github_unreachable"].includes(error.code)
      )
        throw new CommandError(
          error.code,
          `Couldn't update the pull request on GitHub. ${error.message}`,
          error.status,
        );
      throw error;
    }
    await apply(ctx, pull, remote, channelId, {
      fromIssue: true,
      state:
        changes.status === "closed"
          ? "closed"
          : pull.state === "draft"
            ? "open"
            : undefined,
      // Closing leaves the base and head as they were.
      final: changes.status === "closed" ? remote : undefined,
    });
  }
}
// A merged snapshot moves file channels (path locks) after it emits.
export function refreshPull(
  ctx: CommandContext,
  pullId: string,
  token?: string,
  expectedHeadSha?: string,
) {
  return emitAfterLocks(ctx, (held) =>
    refreshSnapshot(held, pullId, token, expectedHeadSha),
  );
}
export async function refreshProjectOpenPulls(
  ctx: CommandContext,
  project: { id: string; repository: string },
) {
  const open = await ctx.db
    .select({ id: projectPulls.threadId })
    .from(projectPulls)
    .where(
      and(
        eq(projectPulls.projectId, project.id),
        inArray(projectPulls.state, ["draft", "open"]),
      ),
    );
  if (!open.length) return;
  const token = await installationToken(
    await githubApp(ctx, project.repository),
  );
  for (const row of open) await refreshPull(ctx, row.id, token);
}
async function refreshSnapshot(
  ctx: CommandContext,
  pullId: string,
  token?: string,
  expectedHeadSha?: string,
) {
  await lockPullRows(ctx, pullId);
  const { pull, project, thread } = await pullAccess(ctx, pullId);
  if (
    project.archived ||
    (expectedHeadSha !== undefined && pull.headSha !== expectedHeadSha)
  )
    return pull;
  requireGithubRepository(project);
  const credential =
    token ??
    (await installationToken(await githubApp(ctx, project.repository)));
  const remote = await readRemote(project.repository, pull.number, credential);
  if (expectedHeadSha !== undefined && remote.head.sha !== expectedHeadSha)
    return pull;
  let checks: Pick<Pull, "checksState" | "reviewRequired"> | undefined;
  if (remote.state === "open" && !remote.draft && !remote.merged) {
    const observation = publicChecks(
      remote.node_id,
      remote.head.sha,
      credential,
    );
    // A signed checks delivery retries a failed read. Other PR sync can still apply
    // its REST snapshot, retaining a previous observation only for the same head.
    checks =
      expectedHeadSha === undefined
        ? await observation.catch(() => undefined)
        : await observation;
  }
  return apply(ctx, pull, remote, thread.channelId, { checks });
}
export async function saveOpenedPull(
  ctx: CommandContext,
  {
    remote,
    threadId,
    issueId,
    projectId,
    channelId,
    origin,
    attachment,
    saveData,
    onDeferred,
  }: {
    attachment?: { authorId: string | null; dataVersion: number };
    saveData?: (title: string, state: "draft" | "open") => Promise<void>;
    onDeferred?: (notify: (issueWasPublic: boolean) => Promise<void>) => void;
    origin?: {
      memberId: string | null;
      github: ReturnType<typeof actorFields>;
      createdAt: string;
    };
    remote: Remote;
    threadId: string;
    issueId: string;
    projectId: string;
    channelId: string;
  },
) {
  const terminal =
    (origin || saveData || attachment) &&
    (remote.state === "closed" || remote.merged);
  // A cloud Agent opening it is named on the activity row (P-249, #1997).
  const cloudAgent = origin ? undefined : await actingCloudAgent(ctx);
  const [pull] = await ctx.db
    .insert(projectPulls)
    .values({
      ...fields(
        terminal ? { ...remote, state: "open", merged: false } : remote,
      ),
      ...(await syncedMergeBase(
        ctx,
        {
          projectId,
          headSha: remote.head.sha,
          baseSha: null,
          mergeBaseSha: null,
        },
        remote,
        // A pull request first seen merged or closed keeps GitHub's last pair.
        terminal ? remote : undefined,
      )),
      threadId,
      issueId,
      projectId,
      ...(saveData && { dataVersion: 1 }),
      ...(attachment && { dataVersion: attachment.dataVersion }),
      authorId: attachment
        ? attachment.authorId
        : origin
          ? origin.memberId
          : ctx.actor.memberId,
      githubAuthor: origin?.github,
    })
    .returning();
  if (!pull) return missing();
  await saveData?.(pull.title, pull.state === "draft" ? "draft" : "open");
  // A pull request GitHub told about is its author's doing (05 NT-10).
  const source =
    origin && (await activitySource(ctx, origin.memberId, origin.github));
  if (attachment) {
    await lockPullRows(ctx, threadId);
    const activities = await ctx.db
      .select()
      .from(dataPullStateActivity)
      .where(eq(dataPullStateActivity.pullId, threadId));
    if (activities.length)
      await ctx.db
        .insert(pullActivities)
        .values(
          activities.map(({ id, kind, actorId, createdAt, byIssueStatus }) => ({
            id,
            pullId: threadId,
            kind,
            actorId,
            createdAt,
            headSha: pull.headSha,
            details: { byIssueStatus },
          })),
        )
        .onConflictDoNothing();
    // The existing thread receives the pushed commits just as a later push
    // would. Its original author, description and review children stay bound.
    await scheduleSummary(ctx, threadId, pull.headSha, "change");
    await updateIssueFromPullState(
      ctx,
      issueId,
      pull.state,
      threadId,
      source,
      origin?.github,
    );
    const baseSha = pull.mergeBaseSha ?? remote.base.sha;
    if (!baseSha) throw changedPull();
    return apply(
      ctx,
      { ...pull, pendingCommitBaseSha: baseSha },
      remote,
      channelId,
    );
  }
  const opened = {
    id: crypto.randomUUID(),
    pullId: pull.threadId,
    kind: pull.state === "draft" ? "draft_opened" : "opened",
    actorId: origin ? origin.memberId : ctx.actor.memberId,
    createdAt: origin?.createdAt,
    headSha: pull.headSha,
    details: {
      commitCount: remote.commits,
      githubActor: origin?.github,
      ...(cloudAgent && {
        cloudAgentId: cloudAgent.id,
        agentAlias: cloudAgent.alias,
      }),
    },
  };
  await ctx.db.insert(pullActivities).values(opened);
  await scheduleSummary(ctx, threadId, pull.headSha, "create");
  if (onDeferred) {
    const nextStatus = await updateIssueFromPullState(
      ctx,
      issueId,
      pull.state,
      threadId,
      source,
      origin?.github,
      false,
    );
    onDeferred(async (issueWasPublic) => {
      await notifyPullActivities(ctx, threadId, [opened]);
      if (issueWasPublic && nextStatus)
        await notifyIssueStatus(ctx, issueId, nextStatus, {
          source,
          githubActor: origin?.github,
          eventThreads: [threadId],
        });
    });
  } else {
    await notifyPullActivities(ctx, threadId, [opened]);
    await updateIssueFromPullState(
      ctx,
      issueId,
      pull.state,
      threadId,
      source,
      origin?.github,
    );
  }
  if (terminal) return apply(ctx, pull, remote, channelId);
  await emitIssue(ctx, issueId, channelId);
  return pull;
}

async function requirePrivateIssueForPublication(
  ctx: CommandContext,
  issue: typeof projectIssues.$inferSelect,
  thread: typeof threads.$inferSelect,
  post: typeof threads.$inferSelect,
) {
  if (thread.deletedAt || thread.channelId !== post.channelId) return missing();
  if (thread.isPrivate && thread.authorId !== ctx.actor.memberId)
    return missing();
  if (thread.path.length) {
    const [ancestor] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(and(inArray(threads.id, thread.path), eq(threads.isPrivate, true)))
      .limit(1);
    if (ancestor)
      throw new CommandError(
        "issue_private",
        "Publish the parent thread first.",
        409,
      );
  }
  if (ended(issue.status))
    throw new CommandError(
      "issue_not_open",
      "Set an open issue as current before publishing.",
      409,
    );
  const existing = await openPulls(ctx, issue.threadId);
  if (existing.length || (await openDataPull(ctx, issue.threadId)))
    throw new CommandError(
      "open_pull_request_exists",
      "This issue already has an open pull request.",
      409,
    );
}

async function reservePublication(
  ctx: CommandContext,
  input: z.output<typeof reservePrivatePullPublication.input>,
) {
  assertRuntimeCaller(ctx, input);
  const candidate = await requireThread(ctx, input.threadId);
  if (
    !candidate.parentThreadId ||
    candidate.type !== "pr" ||
    candidate.authorId !== ctx.actor.memberId
  )
    return missing();
  // Resolve a missing or expired GitHub connection before checking the
  // repository grant, so the desktop can reconnect and resume the attempt.
  const token = await memberToken(ctx);
  const {
    row: issue,
    thread,
    project,
  } = await issueContext(ctx, candidate.parentThreadId, true);
  const post = await requireThread(ctx, candidate.id, "author");
  if (!issue || project.id !== input.projectId) return missing();
  const [draft] = await ctx.db
    .select()
    .from(privatePullDrafts)
    .where(eq(privatePullDrafts.threadId, post.id))
    .for("update");
  if (!draft || draft.issueId !== issue.threadId) return missing();
  if (!post.isPrivate) {
    if (draft.publicationDeviceId !== input.deviceId) return missing();
    return { publicationId: input.deviceId, published: true };
  }
  await requirePrivateIssueForPublication(ctx, issue, thread, post);
  if (
    draft.branch !== input.branch ||
    issue.branch !== input.branch ||
    (input.paths && !isDeepStrictEqual(input.paths, draft.paths)) ||
    !isDeepStrictEqual(input.dataTargets, draft.dataTargets) ||
    (input.draft !== undefined && input.draft !== draft.draft)
  )
    throw changedPull();
  await requirePublicationAvailable(ctx, issue.threadId, {
    threadId: post.id,
    deviceId: input.deviceId,
  });
  requireGithubRepository(project);
  const [account] = await ctx.db
    .select({ id: githubAccounts.githubId })
    .from(githubAccounts)
    .where(accountWhere(ctx));
  if (!account) return missing();
  await checkPublicationBranch(token, {
    threadId: post.id,
    repository: project.repository,
    baseBranch: project.defaultBranch,
    branch: draft.branch,
    githubUserId: account.id,
  });
  if (!draft.publicationDeviceId)
    await ctx.db
      .update(privatePullDrafts)
      .set({ publicationDeviceId: input.deviceId })
      .where(eq(privatePullDrafts.threadId, post.id));
  return { publicationId: input.deviceId, published: false };
}

// The caller publishes the verified parent and child in this transaction.
export async function publishPrivatePull(
  ctx: CommandContext,
  input: z.output<typeof conversationCommands.publishThread.input>,
  replayOnly = false,
) {
  if (ctx.actor.agentId)
    throw new CommandError(
      "forbidden",
      "Only the author can publish a pull request.",
      403,
    );
  const dataOnly = !!input.data_changes && !input.expectedHeadSha;
  const post = await requireThread(
    ctx,
    input.threadId,
    dataOnly ? "data-author" : "author",
  );
  if (
    post.type !== "pr" ||
    !post.parentThreadId ||
    post.isPrivate === replayOnly
  )
    throw new CommandError(
      "invalid_pull_request",
      "Choose a private pull request.",
      409,
    );
  const {
    row: issue,
    thread,
    project,
  } = await issueContext(
    ctx,
    post.parentThreadId,
    dataOnly ? "data-only" : true,
  );
  if (!issue || thread.deletedAt || thread.channelId !== post.channelId)
    return missing();
  const [selection] = await ctx.db
    .select()
    .from(privatePullDrafts)
    .where(eq(privatePullDrafts.threadId, post.id))
    .for("update");
  if (!selection || selection.issueId !== issue.threadId) return missing();
  if (
    input.data_changes &&
    ((input.issueId !== undefined && input.issueId !== issue.threadId) ||
      (input.expectedMemberId !== undefined &&
        input.expectedMemberId !== ctx.actor.memberId) ||
      (input.expectedWorkspaceId !== undefined &&
        input.expectedWorkspaceId !== ctx.actor.workspaceId))
  )
    throw changedPull();
  if (
    input.expectedPaths !== undefined &&
    !isDeepStrictEqual(input.expectedPaths, selection.paths)
  )
    throw changedPull();
  const changes = input.data_changes;
  if (
    Boolean(input.request_id) !== Boolean(changes) ||
    (!changes && input.recordingProofs)
  )
    throw invalid("Choose a data upload and its request ID together.");
  const ids = new Set(changes?.map((c) => c.targetId));
  if (
    ids.size !== selection.dataTargets.length ||
    selection.dataTargets.some((id) => !ids.has(id))
  )
    throw changedPull();
  if (
    !input.expectedHeadSha &&
    (!changes || selection.paths.length || selection.branch)
  )
    throw invalid("Prepare the pull request changes before publishing.");
  if (!replayOnly) {
    await requirePrivateIssueForPublication(ctx, issue, thread, post);
    if (input.expectedHeadSha && issue.branch !== selection.branch)
      throw changedPull();
    await requirePublicationAvailable(ctx, issue.threadId, {
      threadId: post.id,
      deviceId: input.publicationId,
    });
    if (
      input.publicationId !== undefined &&
      input.publicationId !== selection.publicationDeviceId
    )
      throw changedPull();
  }
  const upload =
    changes && input.request_id
      ? {
          id: post.id,
          issueId: issue.threadId,
          requestId: input.request_id,
          dataChanges: changes,
          recordingProofs: input.recordingProofs,
          headSha: input.expectedHeadSha,
          draft: input.draft,
          scope: input.scope,
          includeWorkLogs: input.includeWorkLogs,
        }
      : undefined;
  const prepared = upload && (await prepareMixedData(ctx, upload, replayOnly));
  const dataUpload = upload && {
    requestId: upload.requestId,
    dataVersion: 1,
    accepted: upload.dataChanges.map(({ id, version }) => ({ id, version })),
  };
  if (replayOnly) {
    if (!prepared?.existing) throw changedPull();
    return { dataUpload };
  }
  if (prepared?.existing) throw changedPull();
  const draft = input.draft ?? selection.draft;
  if (input.draft !== undefined && input.draft !== selection.draft)
    throw changedPull();
  if (!input.expectedHeadSha) {
    if (!prepared) throw changedPull();
    const state = draft ? "draft" : "open";
    await prepared.save(selection.title ?? issue.title, state);
    return {
      dataUpload,
      notifyAfterPublish: async () => {
        await recordDataPullActivity(
          ctx,
          post.id,
          draft ? "draft_opened" : "opened",
        );
        await updateIssueFromPullState(ctx, issue.threadId, state, post.id);
        await emitIssue(ctx, issue.threadId, post.channelId);
      },
    };
  }
  if (!issue.branch) throw changedPull();
  const token = await pullMemberToken(ctx, project);
  const [account] = await ctx.db
    .select({ id: githubAccounts.githubId })
    .from(githubAccounts)
    .where(accountWhere(ctx));
  if (!account) return missing();
  const remote = remotePull.parse(
    await ensurePrivatePullOnGitHub(token, {
      threadId: post.id,
      expectedHeadSha: input.expectedHeadSha,
      draft,
      repository: project.repository,
      baseBranch: project.defaultBranch,
      branch: issue.branch,
      githubUserId: account.id,
      title:
        selection.title ??
        `${issueIdentifier(project.identifier, issue.number)} ${issue.title}`,
      body: post.body,
    }),
  );
  let notifyAfterPublish:
    | ((issueWasPublic: boolean) => Promise<void>)
    | undefined;
  await saveOpenedPull(ctx, {
    remote,
    saveData: prepared?.save,
    threadId: post.id,
    issueId: issue.threadId,
    projectId: project.id,
    channelId: post.channelId,
    onDeferred: (fn) => {
      notifyAfterPublish = fn;
    },
  });
  return { dataUpload, notifyAfterPublish };
}
function expectedPullState(
  action: z.infer<typeof c.change.input>["action"],
  remoteDraft: boolean,
): "draft" | "open" | "closed" {
  if (action === "draft") return "draft";
  if (action === "ready") return "open";
  if (action === "close") return "closed";
  return remoteDraft ? "draft" : "open";
}

export async function submitReview(
  ctx: CommandContext,
  input: z.output<typeof c.review.input>,
  privateComponents?: { root: string; inline: string[]; dataInline?: string[] },
) {
  const { pull, project, thread } = await pullAccess(ctx, input.pullId, true);
  if (
    (input.expectedDataVersion ?? 0) !== pull.dataVersion ||
    (pull.dataVersion && input.headSha !== pull.headSha)
  )
    throw changedPull();
  // A cloud Agent reviews with its own credential; its decision is shown but
  // never counts toward merging (P-260). Delegated runs stay member-only.
  const cloudAgentId = await authenticatedCloudAgent(ctx);
  if (pull.dataVersion && isAgentActor(ctx.actor) && !cloudAgentId)
    throw new CommandError(
      "forbidden",
      "Mixed data reviews require a member session.",
      403,
    );
  if (input.dataComments?.length && !pull.dataVersion) throw changedPull();
  const dataComments = await prepareDataReviewComments(ctx, input);
  const finishReview = async (id: string, eventThreads: string[] = [id]) => {
    if (pull.dataVersion) {
      const [old] = await ctx.db
        .select()
        .from(dataPullReviews)
        .where(eq(dataPullReviews.threadId, id));
      if (
        old &&
        (old.pullId !== pull.threadId ||
          old.version !== pull.dataVersion ||
          old.headSha !== input.headSha ||
          old.verdict !== input.verdict)
      )
        throw changedPull();
      if (!old) {
        if (!cloudAgentId) await consumeDataReviewRequest(ctx, pull.threadId);
        const rdb = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
        const [snapshot] = await ctx.db
          .select({ changes: dataOnlyPulls.changes })
          .from(dataOnlyPulls)
          .where(eq(dataOnlyPulls.threadId, pull.threadId));
        if (!snapshot) throw changedPull();
        await ctx.db.insert(dataPullReviews).values({
          externalMemberships: await externalReviewMemberships(
            ctx,
            snapshot.changes,
          ),
          threadId: id,
          headSha: input.headSha,
          pullId: pull.threadId,
          version: pull.dataVersion,
          verdict: input.verdict,
          rdbMemberAtSubmission: !!rdb?.summary.my_role,
        });
      }
      await dataComments.save(
        id,
        !!old,
        eventThreads,
        privateComponents?.dataInline,
      );
    }
    return { threadId: id };
  };
  const ownPull = cloudAgentId
    ? thread.authorCloudAgentId === cloudAgentId
    : pull.authorId === ctx.actor.memberId;
  if (ownPull && input.verdict !== "comment")
    throw new CommandError(
      "own_pull_request",
      "You can only comment on your own pull request.",
      403,
    );
  if (
    input.verdict !== "approve" &&
    !input.body &&
    !input.comments.length &&
    !input.dataComments?.length
  )
    throw new CommandError(
      "empty_review",
      "Write a review or add an inline comment.",
    );
  const [old] = await ctx.db
    .select()
    .from(projectReviews)
    .where(eq(projectReviews.threadId, input.id));
  if (old) {
    if (old.pullId !== pull.threadId || old.authorId !== ctx.actor.memberId)
      throw new CommandError(
        "conflict",
        "The review identifier is unavailable.",
        409,
      );
    if (pull.dataVersion) {
      if (old.headSha !== input.headSha || old.verdict !== input.verdict)
        throw changedPull();
      const [bound] = await ctx.db
        .select({ id: dataPullReviews.threadId })
        .from(dataPullReviews)
        .where(eq(dataPullReviews.threadId, old.threadId));
      if (bound) return finishReview(old.threadId);
    } else if (
      old.headSha !== input.headSha ||
      (old.verdict !== "dismissed" && old.verdict !== input.verdict)
    )
      throw reviewAlreadySubmitted();
    // Confirm the original signed submission before acknowledging a replay.
    // Sync can also have imported it after the original transaction rolled back.
  }
  if (!old && pull.state === "files_merged") {
    if (privateComponents || input.comments.length)
      throw new CommandError(
        "invalid_input",
        "File comments are closed after the file merge.",
      );
    const [bound] = await ctx.db
      .select()
      .from(dataPullReviews)
      .where(eq(dataPullReviews.threadId, input.id));
    if (bound) {
      const previous = await requireThread(ctx, input.id, "author");
      if (
        previous.parentThreadId !== pull.threadId ||
        previous.body !==
          (input.body ||
            (input.verdict === "approve" ? "Approved" : "Review comments"))
      )
        throw changedPull();
      return finishReview(input.id);
    }
    const [occupied] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, input.id));
    if (occupied) throw changedPull();
    const post = await postThread(ctx, {
      id: input.id,
      channelId: thread.channelId,
      parentThreadId: pull.threadId,
      body:
        input.body ||
        (input.verdict === "approve" ? "Approved" : "Review comments"),
    });
    await notifyReview(ctx, post.id, input.verdict);
    await ctx.emit(
      "projects.pull.updated",
      { threadId: pull.threadId },
      { type: "thread", id: pull.threadId },
    );
    return finishReview(post.id, [post.id]);
  }
  // 03 RV-05: a Comment without inline comments stays a PR comment on GitHub
  // and a reply here. Data reviews never reach GitHub, so they stay reviews.
  const prComment =
    input.verdict === "comment" && !input.comments.length && !pull.dataVersion;
  if (!old && !pull.dataVersion) {
    const [sent] = await ctx.db
      .select({
        id: githubDiscussionPosts.threadId,
        digest: githubDiscussionPosts.remoteDigest,
        deleted: githubDiscussionPosts.deleted,
      })
      .from(githubDiscussionPosts)
      .where(
        and(
          eq(githubDiscussionPosts.threadId, input.id),
          eq(githubDiscussionPosts.pullId, pull.threadId),
          eq(githubDiscussionPosts.kind, "issue_comment"),
          eq(githubDiscussionPosts.memberId, ctx.actor.memberId),
        ),
      );
    if (sent) {
      if (
        !prComment ||
        sent.deleted ||
        sent.digest !== createHash("sha256").update(input.body).digest("hex")
      )
        throw reviewAlreadySubmitted();
      return { threadId: sent.id };
    }
  }
  if (!old && !privateComponents) {
    // A new review needs a local reply. Check the same parent write access
    // as postThread before opening a GitHub review that we may not save.
    const parent = await requireThread(ctx, pull.threadId, "write");
    if (parent.isPrivate) invalid("Make the parent thread public first.");
    const [occupied] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, input.id));
    if (occupied)
      throw new CommandError(
        "conflict",
        "The review identifier is unavailable.",
        409,
      );
  }
  const token = await pullMemberToken(ctx, project),
    remote = await readRemote(project.repository, pull.number, token);
  const [author] = await ctx.db
    .select()
    .from(githubAccounts)
    .where(accountWhere(ctx));
  if (!author) return missing();
  const key = (await githubApp(ctx)).clientSecret;
  if (prComment && !old) {
    if (remote.head.sha !== input.headSha)
      throw new CommandError(
        "head_changed",
        "Refresh the pull request before submitting.",
        409,
      );
    const posted = z.object({ id: z.number().int().positive() }).parse(
      await request(
        `/repos/${project.repository}/issues/${pull.number}/comments`,
        token,
        "POST",
        {
          body: signDiscussion(
            key,
            {
              pullId: pull.threadId,
              kind: "issue_comment",
              githubId: author.githubId,
              memberId: ctx.actor.memberId,
            },
            input.id,
            pull.threadId,
            input.body,
          ),
        },
      ),
    );
    const post = privateComponents
      ? await requireThread(ctx, privateComponents.root, "author")
      : await postThread(ctx, {
          id: input.id,
          parentThreadId: pull.threadId,
          channelId: thread.channelId,
          body: input.body,
        });
    await bindPublishedPost(ctx, {
      pullId: pull.threadId,
      kind: "issue_comment",
      githubId: String(posted.id),
      threadId: post.id,
      parentThreadId: pull.threadId,
      githubAuthorId: author.githubId,
      body: post.body,
    });
    return { threadId: post.id };
  }
  const published = await submitGithubReview(
    input,
    `${detail(project.repository, pull.number)}/reviews`,
    token,
    author.githubId,
    remote,
    (body) =>
      signDiscussion(
        key,
        {
          pullId: pull.threadId,
          kind: "review",
          githubId: author.githubId,
          memberId: ctx.actor.memberId,
        },
        input.id,
        pull.threadId,
        body,
      ),
    dataComments.suffix,
    old?.githubId,
    // GitHub must not count it as an approval or a block either.
    cloudAgentId ? "comment" : input.verdict,
  );
  const [received] = await ctx.db
    .select()
    .from(projectReviews)
    .where(
      and(
        eq(projectReviews.pullId, pull.threadId),
        eq(projectReviews.githubId, String(published.id)),
      ),
    );
  if (received && received.authorId === ctx.actor.memberId)
    return finishReview(received.threadId);
  const post = privateComponents
    ? await requireThread(ctx, privateComponents.root, "author")
    : await postThread(ctx, {
        id: input.id,
        parentThreadId: pull.threadId,
        channelId: thread.channelId,
        body:
          input.body ||
          (input.verdict === "approve" ? "Approved" : "Review comments"),
      });
  await ctx.db.insert(projectReviews).values({
    threadId: post.id,
    githubId: String(published.id),
    authorId: ctx.actor.memberId,
    pullId: pull.threadId,
    verdict: input.verdict,
    headSha: input.headSha,
  });
  // Private review threads flip to public later in thread.publish, which notifies
  // right after onPost so pr_reviewed beats reply (05 NT-03, NT-06).
  if (!privateComponents) await notifyReview(ctx, post.id, input.verdict);
  await bindPublishedPost(ctx, {
    pullId: pull.threadId,
    kind: "review",
    githubId: String(published.id),
    threadId: post.id,
    parentThreadId: pull.threadId,
    githubAuthorId: author.githubId,
    body: post.body,
  });
  const reviewEventThreads = [post.id];
  for (const [index, item] of input.comments.entries()) {
    const original = published.comments[index];
    if (!original) throw new Error("Missing submitted inline comment");
    const reply = privateComponents
      ? await requireThread(
          ctx,
          privateComponents.inline[index] ?? missing(),
          "author",
        )
      : await postThread(ctx, {
          parentThreadId: post.id,
          channelId: thread.channelId,
          body: item.body,
          dedupEventThreads: reviewEventThreads,
        });
    reviewEventThreads.push(reply.id);
    await bindPublishedPost(ctx, {
      pullId: pull.threadId,
      kind: "review_comment",
      remoteParentId: String(published.id),
      githubId: String(original.id),
      threadId: reply.id,
      parentThreadId: post.id,
      githubAuthorId: author.githubId,
      body: item.body,
    });
    await ctx.db.insert(inlineComments).values({
      path: item.path,
      side: item.side,
      line: item.line,
      hunk: item.hunk || original.diff_hunk,
      githubCommentId: String(original.id),
      githubNodeId: original.node_id,
      threadId: reply.id,
      reviewId: post.id,
      headSha: item.headSha ?? input.headSha,
    });
  }
  if (
    pull.reviewers.some(
      (r) => r.toLowerCase() === author.login.toLowerCase(),
    ) ||
    remote.requested_reviewers.some(
      (r) => r.login.toLowerCase() === author.login.toLowerCase(),
    )
  )
    await apply(
      ctx,
      pull,
      await readRemote(project.repository, pull.number, token),
      thread.channelId,
      { submittedBy: author.login },
    );
  await ctx.emit(
    "projects.review.created",
    { pullId: pull.threadId },
    { type: "channel", id: thread.channelId },
  );
  return finishReview(post.id, reviewEventThreads);
}

async function createFilePull(
  input: z.output<typeof c.create.input>,
  ctx: CommandContext,
  mixed?: {
    headSha: string;
    hash: string;
    existing?: boolean;
    save?: (title: string, state: "draft" | "open") => Promise<void>;
    attachment?: {
      authorId: string | null;
      dataVersion: number;
      title: string;
    };
  },
) {
  const { id, issueId, body, draft, sendToChannel } = input;
  const { row, thread, project } = await issueContext(ctx, issueId, true);
  if (!row) return missing();
  const [priorRequest] = await ctx.db
    .select()
    .from(projectPulls)
    .where(eq(projectPulls.threadId, id));
  if (priorRequest) {
    if (mixed && !mixed.existing) throw changedPull();
    if (
      priorRequest.issueId !== issueId ||
      priorRequest.authorId !== ctx.actor.memberId
    )
      throw new CommandError(
        "conflict",
        "Pull request ID is unavailable.",
        409,
      );
    const mentions = input.file_mentions;
    const existing = await requireThread(
      ctx,
      id,
      mentions?.length ? "author" : "read",
    );
    if (mentions?.length) {
      if (existing.body !== body)
        throw new CommandError(
          "conflict",
          "The pull request body changed.",
          409,
        );
      let replay = true;
      if (existing.githubAuthor) {
        const [stored] = await ctx.db
          .select({ ordinal: threadFileMentions.ordinal })
          .from(threadFileMentions)
          .where(eq(threadFileMentions.threadId, id))
          .limit(1);
        if (!stored) {
          // Discovery can import the GitHub PR before its author retries.
          // Only the signed original selections may fill that imported post.
          const remote = await readRemote(
            project.repository,
            priorRequest.number,
            await pullMemberToken(ctx, project),
          );
          const key = (await githubApp(ctx)).clientSecret;
          const marker = readPublicPullMarker(remote.body ?? "", key, {
            projectId: project.id,
            issueId,
            githubId: existing.githubAuthor.id,
            memberId: ctx.actor.memberId,
          });
          if (
            marker?.id !== id ||
            marker.fileReceipt !== selectionReceipt(key, id, mentions)
          )
            throw new CommandError(
              "conflict",
              "The original file selections differ.",
              409,
            );
          replay = false;
        }
      }
      await saveFileMentions(
        ctx,
        id,
        project.id,
        body,
        mentions,
        undefined,
        replay,
      );
    }
    return priorRequest;
  }
  if (ended(row.status) || !row.branch)
    throw new CommandError(
      "issue_not_open",
      "Set an open issue as current before opening a pull request.",
      409,
    );
  const [privateParent] = thread.path.length
    ? await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(inArray(threads.id, thread.path), eq(threads.isPrivate, true)),
        )
        .limit(1)
    : [];
  if (thread.isPrivate || privateParent)
    throw new CommandError("issue_private", "Publish the issue first.", 409);
  await requireThread(ctx, issueId, "write");
  const [existing] = await ctx.db
    .select()
    .from(projectPulls)
    .where(
      and(
        eq(projectPulls.issueId, issueId),
        inArray(projectPulls.state, ["open", "draft", "files_merged"]),
      ),
    );
  await requirePublicationAvailable(ctx, issueId);
  const data = await openDataPull(ctx, issueId);
  if (existing || (mixed?.attachment ? data?.id !== id : !!data)) {
    throw new CommandError(
      "open_pull_request_exists",
      "This issue already has an open pull request.",
      409,
    );
  }
  const token = await pullMemberToken(ctx, project),
    base = prefix(project.repository),
    key = issueIdentifier(project.identifier, row.number);
  const author =
    (await ctx.db.select().from(githubAccounts).where(accountWhere(ctx)))[0] ??
    missing();
  const who = {
    projectId: project.id,
    issueId,
    githubId: author.githubId,
    memberId: ctx.actor.memberId,
  };
  const keyForMarker = (await githubApp(ctx)).clientSecret;
  const fileReceipt = selectionReceipt(keyForMarker, id, input.file_mentions);
  const dataReceipt = mixed
    ? createHmac("sha256", keyForMarker).update(mixed.hash).digest("hex")
    : undefined;
  const owner = project.repository.split("/")[0];
  const params = new URLSearchParams({
    state: mixed ? "all" : "open",
    head: `${owner}:${row.branch}`,
    base: project.defaultBranch,
  });
  const candidate = z.object({
    number: z.number(),
    user: z.object({ id: z.number() }),
    head: z.object({ repo: z.object({ full_name: z.string() }) }),
    state: z.enum(["open", "closed"]).optional(),
    body: z.string().nullish(),
  });
  const path = `${base}?${params}`;
  const candidates = mixed
    ? await githubPages(path, token, candidate)
    : z.array(candidate).parse(await request(path, token));
  const matches = candidates.filter(
    (v) =>
      v.head.repo.full_name.toLowerCase() === project.repository.toLowerCase(),
  );
  const saved = mixed
    ? matches.find(
        (v) =>
          String(v.user.id) === author.githubId &&
          readPublicPullMarker(v.body ?? "", keyForMarker, who)?.id === id,
      )
    : undefined;
  const prior = saved ?? matches.find((v) => v.state !== "closed");
  if (prior && String(prior.user.id) !== author.githubId)
    throw new CommandError(
      "open_pull_request_exists",
      "An open GitHub pull request already uses this branch.",
      409,
    );
  const postDescription = (markdown: string, toChannel: boolean) =>
    postThread(ctx, {
      id,
      body: markdown,
      file_mentions: input.file_mentions,
      sendToChannel: toChannel,
      channelId: thread.channelId,
      parentThreadId: thread.id,
      type: "pr",
    });
  // Validate and stage selected targets in this transaction before creating
  // a remote PR. A rejected upstream request rolls the thread back.
  const prepared =
    !prior && input.file_mentions?.length
      ? await postDescription(body, sendToChannel)
      : undefined;
  if (mixed && !prior) {
    const ref = z
      .object({ object: z.object({ sha: z.string() }) })
      .parse(
        await request(
          `/repos/${project.repository}/git/ref/heads/${row.branch.split("/").map(encodeURIComponent).join("/")}`,
          token,
        ),
      );
    if (ref.object.sha !== mixed.headSha) throw changedPull();
  }
  const number =
    prior?.number ??
    z.object({ number: z.number() }).parse(
      await openGithubPull(base, token, {
        // 03 PR-08: a command may name the GitHub title; otherwise it is "{Issue ID} {Issue title}".
        title: mixed?.attachment?.title ?? input.title ?? `${key} ${row.title}`,
        body:
          body +
          publicPullMarker(
            keyForMarker,
            who,
            id,
            sendToChannel,
            fileReceipt,
            dataReceipt,
          ),
        head: row.branch,
        base: project.defaultBranch,
        draft,
      }),
    ).number;
  const remote = await readRemote(project.repository, number, token);
  if (
    prior &&
    (await isPendingPrivatePublication(
      ctx,
      remote.body,
      issueId,
      row.branch,
      ctx.actor.memberId,
    ))
  )
    throw new CommandError(
      "open_pull_request_exists",
      "Publish the existing private pull request first.",
      409,
    );
  if (
    mixed &&
    (remote.head.sha !== mixed.headSha ||
      remote.base.ref !== project.defaultBranch ||
      remote.head.ref !== row.branch)
  )
    throw changedPull();
  const original = readPublicPullMarker(remote.body ?? "", keyForMarker, who);
  if (original && original.id !== id)
    throw new CommandError(
      "open_pull_request_exists",
      "This pull request belongs to an earlier request.",
      409,
    );
  if (
    original?.fileReceipt !== fileReceipt ||
    original?.dataReceipt !== dataReceipt
  )
    throw new CommandError(
      "conflict",
      "The original file selections differ.",
      409,
    );
  const post =
    (mixed?.attachment ? { id } : undefined) ??
    prepared ??
    (await postDescription(
      publicPullBody(remote.body ?? body, id),
      prior ? (original?.sendToChannel ?? false) : sendToChannel,
    ));
  // 03 RV-13, GH-06: reviews requested while the PR held only data follow it
  // to GitHub once it has files, under the account of the member adding them.
  const requestedIds = mixed?.attachment
    ? ((await pendingDataReviewers(ctx, [id])).get(id) ?? [])
    : [];
  const requestedLogins = requestedIds.length
    ? (
        await ctx.db
          .select({ login: githubAccounts.login })
          .from(githubAccounts)
          .where(
            and(
              eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
              inArray(githubAccounts.memberId, requestedIds),
              ne(githubAccounts.memberId, ctx.actor.memberId),
            ),
          )
      ).map(({ login }) => login)
    : [];
  let opened = remote;
  if (requestedLogins.length) {
    try {
      await request(
        `${detail(project.repository, number)}/requested_reviewers`,
        token,
        "POST",
        { reviewers: requestedLogins },
      );
      opened = await readRemote(project.repository, number, token);
    } catch (error) {
      // GitHub refusing a reviewer (not a collaborator) must not undo the PR
      // it already opened. The request stays in the app and can be sent again.
      if (!(error instanceof GithubError)) throw error;
    }
  }
  return saveOpenedPull(ctx, {
    remote: opened,
    threadId: post.id,
    issueId,
    projectId: project.id,
    channelId: thread.channelId,
    saveData: mixed?.save,
    attachment: mixed?.attachment,
  });
}
export function registerPulls(
  registry: Registry,
  activeRuntime?: () => QueryRuntime | undefined,
  sqlAvailable: () => Promise<boolean> = async () => false,
  mixedMergeBlock: MixedMergeBlock = async () =>
    "Data changes cannot be applied.",
) {
  registerPullDescriptions(registry);
  registry.register(reservePrivatePullPublication, (input, ctx) =>
    reservePublication(ctx, input),
  );
  registry.register(projectFileTypesCommand, async ({ projectId }, ctx) => {
    await requireProject(ctx, projectId);
    return { types: await listActiveFileTypes(ctx) };
  });
  registry.register(issueCommands.merging, async ({ threadIds }, ctx) => {
    if (threadIds?.length === 0) return { threadIds: [] };
    const candidates = await ctx.db
      .select({
        threadId: projectPulls.issueId,
        projectId: projectPulls.projectId,
      })
      .from(projectPulls)
      .innerJoin(threads, eq(threads.id, projectPulls.issueId))
      .innerJoin(projects, eq(projects.id, projectPulls.projectId))
      .where(
        and(
          eq(projects.workspaceId, ctx.actor.workspaceId),
          threadIds ? inArray(projectPulls.issueId, threadIds) : undefined,
          visiblePost(ctx.actor.memberId),
          isNull(threads.deletedAt),
          mergeInProgress(projectPulls.threadId),
        ),
      );
    const data = await ctx.db
      .select({
        threadId: dataOnlyPulls.issueId,
        projectId: projectIssues.projectId,
      })
      .from(dataOnlyPulls)
      .innerJoin(
        projectIssues,
        eq(projectIssues.threadId, dataOnlyPulls.issueId),
      )
      .innerJoin(threads, eq(threads.id, dataOnlyPulls.issueId))
      .innerJoin(projects, eq(projects.id, projectIssues.projectId))
      .where(
        and(
          eq(projects.workspaceId, ctx.actor.workspaceId),
          threadIds ? inArray(dataOnlyPulls.issueId, threadIds) : undefined,
          visiblePost(ctx.actor.memberId),
          isNull(threads.deletedAt),
          mergeInProgress(dataOnlyPulls.threadId),
        ),
      );
    const visible = new Set<string>();
    for (const item of [...candidates, ...data])
      if (await readProject(ctx.db, ctx.actor, item.projectId))
        visible.add(item.threadId);
    return { threadIds: [...visible] };
  });
  registry.register(issueCommands.completion, async ({ threadId }, ctx) => {
    const { project, row } = await issueStatusContext(ctx, threadId);
    if (!row) return missing();
    const pulls = await openPulls(ctx, threadId);
    const data = !pulls.length && (await standaloneIssuePull(ctx, threadId));
    if (data) {
      await checkStandaloneCompletion(ctx, data, mixedMergeBlock);
      return {
        pulls: [
          {
            pullId: data.threadId,
            title: data.title,
            branch:
              row.branch || issueIdentifier(project.identifier, row.number),
            baseBranch: "Original",
            dataOnly: true,
            expectedDataVersion: data.version,
          },
        ],
      };
    }
    if (!pulls.length) return { pulls: [] };
    if (pulls.some((p) => p.state === "files_merged"))
      throw new CommandError(
        "not_mergeable",
        "Data changes are not applied yet",
        409,
      );
    const methods = await completionMethods(ctx, project);
    const plan = await completionPlan(
      project.repository,
      pulls,
      await pullMemberToken(ctx, project),
      undefined,
      undefined,
      (pull) => mixedMergeBlock(ctx, pull.threadId, pull.dataVersion, true),
    );
    chooseMethod(methods);
    return {
      pulls: plan
        .filter(({ remote }) => remote.state === "open" && !remote.merged)
        .map(({ pull, remote }) => ({
          pullId: pull.threadId,
          number: pull.number,
          title: remote.title,
          methods,
          expectedDataVersion: pull.dataVersion || undefined,
          branch: remote.head.ref,
          baseBranch: remote.base.ref,
          headSha: remote.head.sha,
        })),
    };
  });
  registry.register(c.create, (input, ctx) => createFilePull(input, ctx));
  registry.register(attachFiles, (input, ctx) =>
    emitAfterLocks(ctx, async (held) => {
      const staged = await prepareFileAttachment(
        held,
        input,
        activeRuntime?.(),
      );
      if (staged.replay) return staged.replay;
      const pull = await createFilePull(
        {
          id: input.pullId,
          issueId: input.issueId,
          body: staged.thread.body,
          draft: staged.pull.state === "draft",
          sendToChannel: false,
        },
        held,
        {
          hash: staged.hash,
          headSha: input.headSha,
          attachment: {
            dataVersion: staged.dataVersion,
            authorId: staged.thread.authorId,
            title: staged.pull.title,
          },
        },
      );
      if (!staged.dataUpload)
        await held.emit(
          "projects.pull.updated",
          { threadId: pull.threadId },
          { type: "thread", id: pull.threadId },
        );
      return {
        pullId: pull.threadId,
        headSha: input.headSha,
        number: pull.number,
        dataVersion: staged.dataVersion,
        ...(staged.dataUpload && { dataUpload: staged.dataUpload }),
      };
    }),
  );
  registry.register(createMixed, async (input, ctx) => {
    const runtime = activeRuntime?.();
    if (!runtime || runtime.workspaceId !== ctx.actor.workspaceId)
      throw new CommandError(
        "rdb_unavailable",
        "Data uploads are unavailable.",
        503,
      );
    return runtime.run(crypto.randomUUID(), async () => {
      const issue = await issueContext(ctx, input.issueId, true);
      if (!issue.row) return missing();
      const receipt = await prepareMixedData(ctx, input);
      await createFilePull(input, ctx, {
        headSha: input.headSha,
        ...receipt,
      });

      return {
        pullId: input.id,
        headSha: input.headSha,
        dataUpload: {
          requestId: input.requestId,
          dataVersion: 1,
          accepted: input.dataChanges.map(({ id, version }) => ({
            id,
            version,
          })),
        },
      };
    });
  });
  registerPullConflictResolution(registry);
  registry.register(c.get, async ({ pullId }, ctx) => {
    const { pull: row, project, thread } = await authorizePull(ctx, pullId);
    const pending = row.dataVersion
      ? (await pendingDataReviewers(ctx, [pullId])).get(pullId)
      : undefined;
    const reviewerRequestedAt =
      (await reviewerRequestTimes(ctx, [pullId])).get(pullId) ?? {};
    const pull = {
      ...row,
      ...(pending && { requestedMemberIds: pending }),
      reviewerRequestedAt,
    };
    if (
      pull.state !== "open" ||
      project.repositoryInstalled === false ||
      project.archived ||
      thread.isPrivate ||
      !thread.publishedAt
    )
      return pull;
    try {
      const token = await installationToken(
        await githubApp(ctx, project.repository),
      );
      return {
        ...pull,
        ...(await publicChecks(pull.nodeId, pull.headSha, token)),
      };
    } catch {
      // Keep the last synchronized PR readable even when GitHub is unavailable.
      return pull;
    }
  });
  registry.register(c.refresh, ({ pullId }, ctx) =>
    // The snapshot emits before the discussion sync locks replies.
    emitAfterLocks(ctx, async (held) => {
      const pull = await refreshPull(held, pullId);
      await refreshDiscussions(held, pullId);
      return pull;
    }),
  );
  registry.onAgentAction(c.change.name, async (raw, ctx, mode) => {
    const { pullId, action } = c.change.input.parse(raw);
    const dataPreview = await previewDataPullChange(ctx, pullId, action, mode);
    if (dataPreview) return dataPreview;
    const { pull, project } = await pullAccess(ctx, pullId, true);
    const target = {
      projectId: project.id,
      pullId,
      issueId: pull.issueId,
      number: pull.number,
    };
    // Only published GitHub PRs have a projectPulls row.
    if (mode === "replay") return { requiresApproval: true, effect: target };
    const [issue] = await ctx.db
      .select({ status: projectIssues.status })
      .from(projectIssues)
      .where(eq(projectIssues.threadId, pull.issueId));
    if (!issue) return missing();
    if (pull.state === "merged" || pull.state === "files_merged")
      throw new CommandError(
        "already_merged",
        "A merged pull request cannot be changed.",
        409,
      );
    const remote = await readRemote(
      project.repository,
      pull.number,
      await pullMemberToken(ctx, project),
    );
    const { state, headSha } = fields(remote);
    if (state === "merged")
      throw new CommandError(
        "already_merged",
        "A merged pull request cannot be changed.",
        409,
      );
    if (
      (action === "draft" || action === "ready") &&
      state !== "open" &&
      state !== "draft"
    )
      throw new CommandError(
        "pull_closed",
        "Only an open pull request can change draft state.",
        409,
      );
    if (action === "close" && state !== "open" && state !== "draft")
      throw new CommandError(
        "pull_closed",
        "Only an open pull request can be closed.",
        409,
      );
    if (action === "reopen" && state !== "closed")
      throw new CommandError(
        "invalid_input",
        "Only a closed pull request can be reopened.",
        409,
      );
    if (state !== pull.state || headSha !== pull.headSha) throw changedPull();
    const next = expectedPullState(action, remote.draft);
    return {
      requiresApproval: true,
      effect: {
        ...target,
        headSha,
        dataVersion: pull.dataVersion,
        before: { pullState: state, issueStatus: issue.status },
        after: {
          pullState: next,
          issueStatus:
            next === state
              ? issue.status
              : issueStatusAfterPull(issue.status, next),
        },
      },
    };
  });
  registry.register(c.change, async ({ pullId, action }, ctx) => {
    const dataResult = await changeDataPull(ctx, pullId, action);
    if (dataResult) return dataResult;
    const { pull, project, thread } = await pullAccess(ctx, pullId, true);
    if (ctx.actor.agentId) {
      if (ctx.approvedAction?.command !== c.change.name)
        throw new CommandError(
          "approval_required",
          "Approve this pull request change first.",
          403,
        );
      if (
        (action === "draft" && pull.state === "draft") ||
        (action === "ready" && pull.state === "open") ||
        (action === "close" && pull.state === "closed")
      )
        return pull;
    }
    const token = await pullMemberToken(ctx, project);
    if (pull.state === "merged" || pull.state === "files_merged")
      throw new CommandError(
        "already_merged",
        "A merged pull request cannot be changed.",
        409,
      );
    if (action === "reopen") {
      // 03 PR-13, PR-10: an Issue has one open pull request, a data PR included.
      await requirePublicationAvailable(ctx, pull.issueId);
      const [openFiles] = await ctx.db
        .select({ id: projectPulls.threadId })
        .from(projectPulls)
        .where(
          and(
            eq(projectPulls.issueId, pull.issueId),
            ne(projectPulls.threadId, pull.threadId),
            inArray(projectPulls.state, ["draft", "open"]),
          ),
        )
        .limit(1);
      const [openData] = await ctx.db
        .select({ id: dataOnlyPulls.threadId })
        .from(dataOnlyPulls)
        .where(
          and(
            eq(dataOnlyPulls.issueId, pull.issueId),
            ne(dataOnlyPulls.threadId, pull.threadId),
            inArray(dataOnlyPulls.state, ["draft", "open"]),
          ),
        )
        .limit(1);
      if (openFiles || openData)
        throw new CommandError(
          "open_pull_request_exists",
          "This issue already has an open pull request.",
          409,
        );
    }
    if (action === "ready" || action === "draft")
      await draftState(pull, token, action === "draft");
    else
      await request(detail(project.repository, pull.number), token, "PATCH", {
        state: action === "close" ? "closed" : "open",
      });
    const remote = await readRemote(project.repository, pull.number, token);
    if (
      ctx.actor.agentId &&
      (remote.head.sha !== pull.headSha ||
        fields(remote).state !== expectedPullState(action, remote.draft))
    )
      throw changedPull();
    return apply(ctx, pull, remote, thread.channelId, {
      state:
        action === "draft"
          ? "draft"
          : action === "close"
            ? "closed"
            : action === "reopen" && pull.state === "closed" && remote.draft
              ? "draft"
              : "open",
      // Closing leaves the base and head as they were.
      final: action === "close" ? remote : undefined,
    });
  });
  registry.onAgentAction(c.update.name, async (raw, ctx, mode) => {
    const input = c.update.input.parse(raw);
    const { pullRequestId } = input;
    const candidate = await requireThread(ctx, pullRequestId);
    if (candidate.isPrivate) {
      const thread = await requireThread(ctx, pullRequestId, "data-author");
      const [draft] = await ctx.db
        .select()
        .from(privatePullDrafts)
        .where(eq(privatePullDrafts.threadId, pullRequestId));
      if (!draft) return missing();
      if (
        !thread.isPrivate ||
        thread.type !== "pr" ||
        !thread.parentThreadId ||
        thread.deletedAt
      )
        return missing();
      if (draft.branch || input.paths?.length)
        await requireChannel(ctx, thread.channelId, true);
      return {
        requiresApproval: false,
        group: "issues_prs",
        effect: {
          pullRequestId,
          private: true,
          before: {
            draft: draft.draft,
            ...(input.title !== undefined && { title: draft.title }),
            paths: draft.paths,
            ...(input.data_targets && { data_targets: draft.dataTargets }),
            ...(input.body !== undefined && { body: thread.body }),
          },
          after: {
            ...(input.title !== undefined && { title: input.title }),
            draft: input.draft ?? draft.draft,
            paths: input.paths ? [...new Set(input.paths)] : draft.paths,
            ...(input.data_targets && { data_targets: input.data_targets }),
            ...(input.body !== undefined && { body: input.body }),
          },
        },
      };
    }
    if (
      input.title === undefined ||
      input.body !== undefined ||
      input.draft !== undefined ||
      input.paths !== undefined ||
      input.data_targets !== undefined
    )
      throw invalid(
        "Published pull requests only update title here. Use thread.update for description and projects.pull.change for draft state.",
      );
    const dataPreview = await previewDataPullTitle(
      ctx,
      pullRequestId,
      input.title,
      mode,
    );
    if (dataPreview) return dataPreview;
    const { pull, project } = await pullAccess(ctx, pullRequestId, true);
    const target = {
      projectId: project.id,
      pullRequestId,
      issueId: pull.issueId,
      number: pull.number,
    };
    if (mode === "replay")
      return { requiresApproval: true, group: "issues_prs", effect: target };
    return {
      requiresApproval: true,
      group: "issues_prs",
      effect: {
        ...target,
        before: { title: pull.title },
        after: { title: input.title },
      },
    };
  });
  registry.register(c.update, async (input, ctx) => {
    const { pullRequestId } = input;
    const candidate = await requireThread(ctx, pullRequestId);
    if (candidate.isPrivate) {
      const thread = await requireThread(ctx, pullRequestId, "data-author");
      const [draft] = await ctx.db
        .select()
        .from(privatePullDrafts)
        .where(eq(privatePullDrafts.threadId, pullRequestId));
      if (!draft) return missing();
      if (
        !thread.isPrivate ||
        thread.type !== "pr" ||
        !thread.parentThreadId ||
        thread.deletedAt
      )
        return missing();
      const { row, project } = await issueContext(ctx, thread.parentThreadId);
      if (!row || draft.issueId !== row.threadId) return missing();
      const nextTitle = input.title ?? draft.title;
      const nextDraft = input.draft ?? draft.draft;
      const nextPaths = input.paths ? [...new Set(input.paths)] : draft.paths;
      const nextBody = input.body ?? thread.body;
      const nextTargets = input.data_targets ?? draft.dataTargets;
      const branch =
        input.paths && !nextPaths.length && nextTargets.length
          ? ""
          : draft.branch || (nextPaths.length ? row.branch : "");
      if (!branch && !nextTargets.length)
        throw invalid("Choose files or data changes to include.");
      if (branch === null)
        throw invalid("Set the Issue as current before including files.");
      if (branch || draft.branch) await requireProject(ctx, project.id, true);
      const selectionChanged =
        branch !== draft.branch ||
        nextDraft !== draft.draft ||
        nextTitle !== draft.title ||
        !isDeepStrictEqual(nextPaths, draft.paths) ||
        !isDeepStrictEqual(nextTargets, draft.dataTargets);
      if (selectionChanged) {
        if (draft.publicationDeviceId)
          await requirePublicationAvailable(ctx, draft.issueId);
        await ctx.db
          .update(privatePullDrafts)
          .set({
            draft: nextDraft,
            title: nextTitle,
            paths: nextPaths,
            branch,
            dataTargets: nextTargets,
          })
          .where(eq(privatePullDrafts.threadId, pullRequestId));
      }
      if (input.body !== undefined && input.body !== thread.body) {
        await ctx.db
          .update(threads)
          .set({ body: nextBody })
          .where(eq(threads.id, pullRequestId));
        await indexThreadBody(ctx.db, pullRequestId, nextBody);
      }
      if (selectionChanged || nextBody !== thread.body)
        await ctx.emit(
          "projects.pull.updated",
          { threadId: thread.id },
          { type: "member", id: ctx.actor.memberId },
        );
      return {
        private: true as const,
        threadId: thread.id,
        issueId: row.threadId,
        projectId: project.id,
        branch,
        title:
          nextTitle ??
          `${issueIdentifier(project.identifier, row.number)} ${row.title}`,
        body: nextBody,
        paths: nextPaths,
        ...(nextTargets.length && { data_targets: nextTargets }),
        draft: nextDraft,
      };
    }
    if (
      input.title === undefined ||
      input.body !== undefined ||
      input.draft !== undefined ||
      input.paths !== undefined ||
      input.data_targets !== undefined
    )
      throw invalid(
        "Published pull requests only update title here. Use thread.update for description and projects.pull.change for draft state.",
      );
    const dataUpdated = await updateDataPullTitle(
      ctx,
      pullRequestId,
      input.title,
    );
    if (dataUpdated) return dataUpdated;
    const { pull, project, thread } = await pullAccess(
      ctx,
      pullRequestId,
      true,
    );
    if (ctx.actor.agentId && ctx.approvedAction?.command !== c.update.name)
      throw new CommandError(
        "approval_required",
        "Approve this pull request update first.",
        403,
      );
    const token = await pullMemberToken(ctx, project);
    await request(detail(project.repository, pull.number), token, "PATCH", {
      title: input.title,
    });
    const remote = await readRemote(project.repository, pull.number, token);
    return apply(ctx, pull, remote, thread.channelId);
  });
  registry.register(c.mergeStatus, async ({ pullId }, ctx) => {
    await authorizePull(ctx, pullId);
    return mergeStatus(ctx, pullId);
  });
  registry.register(c.mergeOptions, async ({ pullId }, ctx) => {
    const { pull, project } = await authorizePull(ctx, pullId, true);
    const token = await pullMemberToken(ctx, project);
    const [remote, methods, requesters] = await Promise.all([
      readRemote(project.repository, pull.number, token),
      repoMethods(ctx, project.repository),
      changeRequesters(project.repository, pull.number, token),
    ]);
    const requirements = await readPullRequirements(
      remote.node_id,
      remote.head.sha,
      token,
    );
    const gitBlock = !requirements.canWrite
      ? "You don't have permission to merge"
      : remote.merged && pull.state === "files_merged"
        ? null
        : !methods.length
          ? "Merge methods are unavailable"
          : directPolicyBlock(remote, requirements);
    const mergeBlockReason =
      gitBlock ??
      (pull.dataVersion
        ? remote.head.sha !== pull.headSha
          ? "The pull request changed."
          : // A cloud Agent reads the revision only to ask for the merge.
            // The member who allows it is checked when the merge runs
            // (P-134), and row conflicts are inspected for members only.
            (await authenticatedCloudAgent(ctx))
            ? null
            : await mixedMergeBlock(ctx, pullId, pull.dataVersion)
        : null);
    return {
      headSha: remote.head.sha,
      dataVersion: pull.dataVersion,
      mergeAllowed: mergeBlockReason === null,
      mergeBlockReason,
      methods,
      requesters: await requesterNames(ctx, requesters),
    };
  });
  const mergePull = async (
    {
      pullId,
      headSha,
      expectedDataVersion,
      method,
      confirmedRequesters = [],
    }: z.output<typeof c.merge.input>,
    ctx: CommandContext,
    onlyData = false,
  ) => {
    const authorized = await authorizePull(ctx, pullId, true);
    await startMerges(
      ctx,
      authorized.pull.issueId,
      [pullId],
      authorized.thread.channelId,
    );
    const { pull, project, thread } = await pullAccess(ctx, pullId, true);
    const token = await pullMemberToken(ctx, project);
    const remote = await readRemote(project.repository, pull.number, token);
    if (onlyData && (!pull.dataVersion || !remote.merged)) throw changedPull();
    if (remote.head.sha !== headSha) throw changedPull();
    if ((expectedDataVersion ?? 0) !== pull.dataVersion) throw changedPull();
    const checkAndMerge = async () => {
      if (remote.merged) {
        requireMergePermission(
          (await readPullRequirements(remote.node_id, remote.head.sha, token))
            .canWrite,
        );
        return;
      }
      if (remote.state !== "open" || remote.draft)
        throw new CommandError(
          "not_mergeable",
          "Only an open pull request can be merged.",
          409,
        );
      const selected = chooseMethod(
        await repoMethods(ctx, project.repository),
        method,
      );
      const requesters = await changeRequesters(
        project.repository,
        pull.number,
        token,
      );
      const confirmed = new Set(confirmedRequesters);
      if (
        requesters.some(({ id }) => !confirmed.has(id)) ||
        confirmed.size !== requesters.length
      )
        throw new CommandError(
          "merge_confirmation_required",
          "Review the current change requests before merging.",
          409,
        );
      const requirements = await readPullRequirements(
        remote.node_id,
        remote.head.sha,
        token,
      );
      requireMergePermission(requirements.canWrite);
      const reason = directPolicyBlock(remote, requirements);
      if (reason) throw new CommandError("not_mergeable", reason, 409);
      await mergeRemote(project.repository, remote, token, selected);
    };
    if (pull.dataVersion) {
      if (
        !expectedDataVersion ||
        pull.dataVersion !== expectedDataVersion ||
        pull.headSha !== headSha
      )
        throw changedPull();
      let confirmedRemote = remote.merged;
      try {
        await ctx.db.transaction(async (tx) =>
          mergeReviewedData(
            { ...ctx, db: tx },
            { pullRequestId: pullId, expectedDataVersion },
            activeRuntime?.(),
            sqlAvailable,
            {
              headSha,
              beforeHistory: async () => {
                await checkAndMerge();
                confirmedRemote = true;
              },
            },
          ),
        );
      } catch (error) {
        // A failed history commit after the GitHub PUT leaves only the files applied.
        if (!remote.merged && confirmedRemote) {
          const terminal = await readRemote(
            project.repository,
            pull.number,
            token,
          );
          if (terminal.merged && terminal.head.sha === headSha) {
            const pending = await apply(ctx, pull, terminal, thread.channelId, {
              final: remote,
            });
            await finishMerges(ctx, pull.issueId, [pullId], thread.channelId);
            return pending;
          }
        }
        throw error;
      }
    } else await checkAndMerge();
    const result = await apply(
      ctx,
      pull,
      await readRemote(project.repository, pull.number, token),
      thread.channelId,
      {
        state:
          remote.merged && pull.state !== "files_merged" ? undefined : "merged",
        final: remote.merged ? undefined : remote,
      },
    );
    await finishMerges(ctx, pull.issueId, [pullId], thread.channelId);
    return result;
  };
  registry.onAgentAction(c.merge.name, async (raw, ctx, mode) => {
    const {
      pullId,
      headSha,
      expectedDataVersion,
      method,
      confirmedRequesters = [],
    } = c.merge.input.parse(raw);
    const { pull, project } = await authorizePull(ctx, pullId, true);
    const target = {
      projectId: project.id,
      pullId,
      issueId: pull.issueId,
      number: pull.number,
      headSha,
      dataVersion: pull.dataVersion,
    };
    if (mode === "replay")
      return { requiresApproval: true, group: "issues_prs", effect: target };
    const [issue] = await ctx.db
      .select({ status: projectIssues.status })
      .from(projectIssues)
      .where(eq(projectIssues.threadId, pull.issueId));
    if (!issue) return missing();
    const token = await pullMemberToken(ctx, project);
    const remote = await readRemote(project.repository, pull.number, token);
    if (remote.head.sha !== headSha) throw changedPull();
    if ((expectedDataVersion ?? 0) !== pull.dataVersion) throw changedPull();
    let selected: MergeMethod | undefined = method;
    let requesters: { id: string }[] = [];
    if (!remote.merged) {
      if (remote.state !== "open" || remote.draft)
        throw new CommandError(
          "not_mergeable",
          "Only an open pull request can be merged.",
          409,
        );
      selected = chooseMethod(
        await repoMethods(ctx, project.repository),
        method,
      );
      requesters = await changeRequesters(
        project.repository,
        pull.number,
        token,
      );
      const confirmed = new Set(confirmedRequesters);
      if (
        requesters.some(({ id }) => !confirmed.has(id)) ||
        confirmed.size !== requesters.length
      )
        throw new CommandError(
          "merge_confirmation_required",
          "Review the current change requests before merging.",
          409,
        );
      const requirements = await readPullRequirements(
        remote.node_id,
        remote.head.sha,
        token,
      );
      requireMergePermission(requirements.canWrite);
      const reason = directPolicyBlock(remote, requirements);
      if (reason) throw new CommandError("not_mergeable", reason, 409);
    } else {
      requireMergePermission(
        (await readPullRequirements(remote.node_id, remote.head.sha, token))
          .canWrite,
      );
    }
    if (pull.dataVersion) {
      if (
        !expectedDataVersion ||
        pull.dataVersion !== expectedDataVersion ||
        pull.headSha !== headSha
      )
        throw changedPull();
      const reason = await mixedMergeBlock(ctx, pullId, pull.dataVersion);
      if (reason) throw new CommandError("not_mergeable", reason, 409);
    }
    return {
      requiresApproval: true,
      group: "issues_prs",
      effect: {
        ...target,
        title: pull.title,
        headBranch: remote.head.ref,
        baseBranch: remote.base.ref,
        ...(selected && { method: selected }),
        ...(requesters.length > 0 && {
          confirmedRequesters: requesters.map((r) => r.id),
        }),
        before: { pullState: pull.state, issueStatus: issue.status },
        after: { pullState: "merged", issueStatus: "completed" },
      },
    };
  });
  registry.register(c.merge, (input, ctx) => mergePull(input, ctx));
  registry.onAgentAction(
    dataPullCommands.apply.name,
    async (raw, ctx, mode) => {
      const input = dataPullCommands.apply.input.parse(raw);
      const { pull, project } = await authorizePull(
        ctx,
        input.pullRequestId,
        true,
      );
      const target = {
        projectId: project.id,
        pullRequestId: input.pullRequestId,
        issueId: pull.issueId,
        number: pull.number,
        headSha: input.headSha ?? pull.headSha,
        expectedDataVersion: input.expectedDataVersion,
      };
      if (mode === "replay")
        return { requiresApproval: true, group: "issues_prs", effect: target };
      if (
        !pull.dataVersion ||
        pull.dataVersion !== input.expectedDataVersion ||
        (pull.state !== "files_merged" && pull.state !== "merged") ||
        (input.headSha && input.headSha !== pull.headSha)
      )
        throw changedPull();
      if (pull.state === "files_merged") {
        const reason = await mixedMergeBlock(
          ctx,
          input.pullRequestId,
          input.expectedDataVersion,
        );
        if (reason) throw new CommandError("not_mergeable", reason, 409);
      }
      return {
        requiresApproval: true,
        group: "issues_prs",
        effect: {
          ...target,
          before: { pullState: pull.state },
          after: { pullState: "merged", issueStatus: "completed" },
        },
      };
    },
  );
  registry.register(dataPullCommands.apply, async (input, ctx) => {
    // A client can apply by version alone once GitHub has fixed the merged head.
    let headSha = input.headSha;
    if (!headSha) {
      const { pull } = await authorizePull(ctx, input.pullRequestId, true);
      if (pull.state !== "files_merged" && pull.state !== "merged")
        throw changedPull();
      headSha = pull.headSha;
    }
    const result = await mergePull(
      {
        pullId: input.pullRequestId,
        headSha,
        expectedDataVersion: input.expectedDataVersion,
        confirmedRequesters: [],
      },
      ctx,
      true,
    );
    const summary = await readAppliedDataSummary(ctx, result.threadId);
    return dataPullCommands.apply.output.parse({
      ...summary,
      state: result.state === "merged" ? "merged" : "files_merged",
    });
  });
  registry.register(c.files, async ({ pullId, includeFolderEntries }, ctx) => {
    const { pull, project } = await pullAccess(ctx, pullId);
    requireGithubRepository(project);
    const token = await installationToken(
      await githubApp(ctx, project.repository),
    );
    const snapshot = await readRemote(project.repository, pull.number, token),
      head = snapshot.head.sha;
    const items = await changedPullFiles(
      project.repository,
      pull.number,
      token,
      true,
    );
    const types = (await listActiveFileTypes(ctx)).filter(
      (t) => t.kind === "folder",
    );
    const roots = new Set<string>();
    const extensions = new Set(types.map((type) => type.extension));
    for (const file of items) {
      for (const path of [file.filename, file.previous_filename]) {
        if (!path) continue;
        const parts = path.split("/");
        const index = parts.slice(0, -1).findIndex((part) => {
          const dot = part.lastIndexOf(".");
          if (dot < 0 || dot === part.length - 1) return false;
          return (
            includeFolderEntries ||
            extensions.has(part.slice(dot + 1).toLowerCase())
          );
        });
        if (index >= 0) roots.add(parts.slice(0, index + 1).join("/"));
      }
    }
    const entries: { before: string[]; after: string[] } = {
      before: [],
      after: [],
    };
    if (roots.size) {
      if (!snapshot.base.sha)
        throw new CommandError(
          "revision_missing",
          "GitHub did not return the base commit. Refresh the pull request.",
          502,
        );
      const get = (suffix: string) =>
        request(`/repos/${project.repository}/git/${suffix}`, token);
      [entries.before, entries.after] = await Promise.all([
        pullFolderEntries(get, snapshot.base.sha, roots),
        pullFolderEntries(get, head, roots),
      ]);
    }
    const latest = await readRemote(project.repository, pull.number, token);
    if (latest.head.sha !== head || latest.base.sha !== snapshot.base.sha)
      throw new CommandError(
        "head_changed",
        "The pull request changed. Refresh the diff.",
        409,
      );
    // The stored value belongs to the head and base commits it was synced with.
    const stored =
      pull.headSha === head && pull.baseSha === snapshot.base.sha
        ? (pull.mergeBaseSha ?? undefined)
        : undefined;
    return {
      headSha: head,
      mergeBaseSha:
        snapshot.state === "open" && snapshot.base.sha
          ? (stored ??
            (await pullMergeBase(
              project.repository,
              snapshot.base.sha,
              head,
              token,
            )))
          : (pull.mergeBaseSha ?? undefined),
      files: items,
      folders: pullFileFolders(items, types, entries),
      folderEntries: includeFolderEntries ? entries : undefined,
    };
  });
  registry.register(c.review, (input, ctx) => submitReview(ctx, input));
  registry.register(c.reviewers, async ({ pullId, memberId, remove }, ctx) => {
    const { pull, project, thread } = await pullAccess(ctx, pullId, true);
    const [reviewer] = await ctx.db
      .select({ login: githubAccounts.login })
      .from(githubAccounts)
      .innerJoin(
        projectMembers,
        and(
          eq(projectMembers.userId, githubAccounts.memberId),
          eq(projectMembers.projectId, project.id),
        ),
      )
      .where(accountWhere(ctx, memberId));
    if (!reviewer) return missing();
    const token = await pullMemberToken(ctx, project);
    await request(
      `${detail(project.repository, pull.number)}/requested_reviewers`,
      token,
      remove ? "DELETE" : "POST",
      { reviewers: [reviewer.login] },
    );
    // A request made while the PR held only data ends with the GitHub one (RV-13).
    if (remove)
      await ctx.db
        .update(dataPullReviewRequests)
        .set({
          endedAt: new Date().toISOString(),
          removedBy: ctx.actor.memberId,
        })
        .where(
          and(
            eq(dataPullReviewRequests.pullId, pullId),
            eq(dataPullReviewRequests.memberId, memberId),
            isNull(dataPullReviewRequests.endedAt),
          ),
        );
    return apply(
      ctx,
      pull,
      await readRemote(project.repository, pull.number, token),
      thread.channelId,
      { reviewer: { login: reviewer.login, remove } },
    );
  });
  registry.register(c.list, async (input, ctx) => {
    const { issueId, section, includeDataPull, includeHomeReviews } = input;
    const scope = issueId ? await issueContext(ctx, issueId) : undefined;
    const homeToReview = !!includeHomeReviews && section === "toReview";
    const byGitHubId = sql`exists (
      select 1 from jsonb_array_elements(${projectPulls.reviewerProfiles}) as profile
      where profile->>'kind' = 'user' and profile->>'id' = ${githubAccounts.githubId}
    )`;
    // Old rows can contain only logins. Keep those rows eligible and let the
    // Web use its legacy identity lookup if the request cannot be classified.
    const reviewerLoginsWithoutId = sql`
      from unnest(${projectPulls.reviewers}) as requested(login)
      where not exists (
        select 1 from jsonb_array_elements(${projectPulls.reviewerProfiles}) as profile
        where profile->>'kind' = 'user' and profile->>'id' is not null
          and lower(profile->>'login') = lower(requested.login)
      )
    `;
    const rows = await ctx.db
      .select({
        pull: getTableColumns(projectPulls),
        authorCloudAgentId: threads.authorCloudAgentId,
        authorAgent: threads.authorAgent,
        parentId: threads.parentThreadId,
        kind: threads.type,
        private: threads.isPrivate,
        viewerGitHubReviewRequested: homeToReview
          ? sql<boolean | null>`case
              when ${githubAccounts.githubId} is null then false
              when ${byGitHubId} then true
              when exists (select 1 ${reviewerLoginsWithoutId}) then null
              else false
            end`
          : sql<null>`null`,
        merging:
          scope && !section
            ? mergeInProgress(projectPulls.threadId)
            : sql<boolean>`false`,
      })
      .from(projectPulls)
      .innerJoin(projects, eq(projectPulls.projectId, projects.id))
      .innerJoin(threads, eq(projectPulls.threadId, threads.id))
      .leftJoin(githubAccounts, homeToReview ? accountWhere(ctx) : sql`false`)
      .leftJoin(
        projectMembers,
        and(
          eq(projectMembers.projectId, projects.id),
          eq(projectMembers.userId, ctx.actor.memberId),
        ),
      )
      .where(
        and(
          eq(projects.workspaceId, ctx.actor.workspaceId),
          isNull(threads.deletedAt),
          visiblePost(ctx.actor.memberId),
          issueId ? eq(projectPulls.issueId, issueId) : undefined,
          section
            ? and(
                isNotNull(projectMembers.userId),
                eq(projects.archived, false),
              )
            : or(
                isNotNull(projectMembers.userId),
                and(
                  eq(projects.visibility, "public"),
                  eq(projects.archived, false),
                ),
              ),
          section === "created"
            ? eq(projectPulls.authorId, ctx.actor.memberId)
            : section === "toReview"
              ? and(
                  includeHomeReviews
                    ? inArray(projectPulls.state, ["open", "files_merged"])
                    : eq(projectPulls.state, "open"),
                  includeHomeReviews
                    ? sql`${projectPulls.authorId} is distinct from ${ctx.actor.memberId} and (
                        ${byGitHubId}
                        or exists (
                          select 1 ${reviewerLoginsWithoutId}
                          and lower(${githubAccounts.login}) = lower(requested.login))
                        or exists (select 1 from ${projectReviews} r join ${threads} as review on review.id=r.thread_id
                          where r.pull_id=${projectPulls.threadId} and r.author_id=${ctx.actor.memberId}
                            and review.parent_thread_id=${projectPulls.threadId} and not review.is_private
                            and review.deleted_at is null and review.author_cloud_agent_id is null)
                        or exists(select 1 from ${dataPullReviewRequests} d where d.pull_id=${projectPulls.threadId} and d.member_id=${ctx.actor.memberId} and d.ended_at is null)
                        or ${publicDataReviewBy(projectPulls.threadId, ctx.actor.memberId)})`
                    : sql`${projectPulls.authorId} is distinct from ${ctx.actor.memberId} and (exists(select 1 from ${githubAccounts} a where a.workspace_id=${ctx.actor.workspaceId} and a.member_id=${ctx.actor.memberId} and a.login=any(${projectPulls.reviewers})) or exists(select 1 from ${projectReviews} r where r.pull_id=${projectPulls.threadId} and r.author_id=${ctx.actor.memberId}))`,
                )
              : undefined,
        ),
      )
      .orderBy(desc(projectPulls.updatedAt));
    const author = await cloudAgentAuthors(
      ctx,
      rows.map((r) => r.authorCloudAgentId),
    );
    const pending = await pendingDataReviewers(
      ctx,
      rows.filter((r) => r.pull.dataVersion).map((r) => r.pull.threadId),
    );
    const requestTimes = await reviewerRequestTimes(
      ctx,
      rows.map((r) => r.pull.threadId),
    );
    const pulls = rows.map((r) => ({
      ...r.pull,
      ...(r.viewerGitHubReviewRequested !== null && {
        viewerGitHubReviewRequested: r.viewerGitHubReviewRequested,
      }),
      ...(pending.has(r.pull.threadId) && {
        requestedMemberIds: pending.get(r.pull.threadId),
      }),
      reviewerRequestedAt: requestTimes.get(r.pull.threadId) ?? {},
      ...(r.authorCloudAgentId && author(r.authorCloudAgentId, r.authorAgent)),
    }));
    if (includeHomeReviews && section && !issueId)
      return {
        pulls,
        homeReviews: {
          dataPulls: await homeDataPulls(ctx, section),
          commentActivity: await latestPullComments(
            ctx,
            pulls.map((pull) => pull.threadId),
          ),
        },
      };
    if (!scope?.row || section) return { pulls };
    const replySummaries = await pullReplySummaries(
      ctx,
      scope.row.threadId,
      scope.project,
      rows
        .filter(
          (r) =>
            r.kind === "pr" && !r.private && r.parentId === scope.row?.threadId,
        )
        .map((r) => ({
          ...r,
          pull: {
            ...r.pull,
            requestedMemberIds: pending.get(r.pull.threadId),
            reviewerRequestedAt: requestTimes.get(r.pull.threadId),
          },
        })),
    );
    return {
      pulls,
      replySummaries,
      ...(includeDataPull && {
        dataPull: await readableOpenDataPull(ctx, scope.thread),
      }),
    };
  });
}
