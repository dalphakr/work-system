import { members, user } from "@work-system/db/schema/account";
import { threadFollows, threads } from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  projectIssues,
  projects,
} from "@work-system/db/schema/projects";
import type { ConversationNotificationEvent } from "@work-system/protocol/conversations";
import type { dataChange } from "@work-system/protocol/data-pulls";
import type { githubAuthor } from "@work-system/protocol/github-author";
import {
  issueIdentifier,
  type issueStatus,
  pullActivityDetails,
  type RequestedReviewer,
} from "@work-system/protocol/projects";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import {
  externalPullAccess,
  externalPullSchemas,
} from "../projects/pull-rdb-access.ts";
import { readableBuiltin } from "../structured-data/builtin-access.ts";
import type { Thread } from "./access.ts";
import { type DataNoticeTarget, notifyOnce } from "./activity.ts";

type Source = { actorId: string | null } | undefined;
type GithubAuthor = z.infer<typeof githubAuthor>;
type PullActivity = Extract<
  ConversationNotificationEvent,
  { type: "pr_activity" }
>["activity"];

// Activity rows of 03 PT-06 that notify PR followers (05 NT-02). A sync that
// records several rows at once is one event, named by its first row here.
const pullActivities: Record<string, PullActivity> = {
  merged: "merged",
  files_merged: "files_merged",
  closed: "closed",
  reopened: "reopened",
  ready: "ready_for_review",
  open: "ready_for_review",
  draft: "converted_to_draft",
  force_push: "force_pushed",
  data_updated: "data_updated",
  review_requested: "review_requested",
  review_request_removed: "review_request_removed",
  opened: "opened",
  draft_opened: "draft_opened",
};
const activityOrder: PullActivity[] = [
  "merged",
  "files_merged",
  "closed",
  "reopened",
  "ready_for_review",
  "converted_to_draft",
  "force_pushed",
  "pushed",
  "data_updated",
  "review_requested",
  "review_request_removed",
  "opened",
  "draft_opened",
];

const statusLabels: Record<z.infer<typeof issueStatus>, string> = {
  backlog: "Backlog",
  todo: "To-do",
  in_progress: "In progress",
  need_review: "Need review",
  completed: "Completed",
  closed: "Closed",
};

const reviewResults = {
  approve: "approved",
  request_changes: "changes_requested",
  comment: "commented",
} as const;

/** Members following the thread: the record nearest to it wins (05 FW-05). */
async function followers(ctx: CommandContext, thread: Thread) {
  const branch = [...thread.path, thread.id];
  const rows = await ctx.db
    .select()
    .from(threadFollows)
    .where(inArray(threadFollows.threadId, branch));
  const nearest = new Map<string, { depth: number; following: boolean }>();
  for (const row of rows) {
    const depth = branch.indexOf(row.threadId);
    const seen = nearest.get(row.userId);
    if (!seen || depth > seen.depth)
      nearest.set(row.userId, { depth, following: row.following });
  }
  return [...nearest].filter(([, f]) => f.following).map(([id]) => id);
}

async function linkedMember(
  ctx: CommandContext,
  account: { id?: string | null; login?: string },
) {
  if (!account.id && !account.login) return null;
  const [row] = await ctx.db
    .select({ id: githubAccounts.memberId })
    .from(githubAccounts)
    .where(
      and(
        eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
        or(
          account.id ? eq(githubAccounts.githubId, account.id) : undefined,
          account.login
            ? sql`lower(${githubAccounts.login}) = lower(${account.login})`
            : undefined,
        ),
      ),
    );
  return row?.id ?? null;
}

/**
 * The member acting in this command is the actor as usual. A row from GitHub
 * (or a sync) names its GitHub account, the member it's linked to if any
 * (05 NT-10, 03 PT-06).
 */
export async function activitySource(
  ctx: CommandContext,
  actorId: string | null,
  github?: GithubAuthor,
): Promise<Source> {
  if (actorId && actorId === ctx.actor.memberId) return undefined;
  return {
    actorId: actorId ?? (github ? await linkedMember(ctx, github) : null),
  };
}

async function readThread(ctx: CommandContext, id: string) {
  const [row] = await ctx.db.select().from(threads).where(eq(threads.id, id));
  return row && !row.deletedAt ? row : undefined;
}

/**
 * Notifies newly recorded PR activity rows (05 NT-02, NT-10): the PR's
 * followers get one `pr_activity`, requested reviewers `review_requested`.
 * Callers pass only rows they just inserted, so a webhook, a poll or a retry
 * that sees the same transition again notifies nobody.
 */
export async function notifyPullActivities(
  ctx: CommandContext,
  pullId: string,
  rows: {
    id: string;
    kind: string;
    actorId?: string | null;
    details?: unknown;
    reviewerMember?: { id: string; name: string };
  }[],
) {
  const pull = await readThread(ctx, pullId);
  if (!pull || pull.isPrivate) return;
  const parsed = rows.map((row) => ({
    ...row,
    ...pullActivityDetails.parse(row.details ?? {}),
  }));
  const notices = parsed.flatMap((row) => {
    const activity = pullActivities[row.kind];
    return activity
      ? [{ row, activity, commits: undefined as number | undefined }]
      : [];
  });
  // One push is one notice whatever its commits. A force push already says it.
  const commits = parsed.filter((row) => row.kind === "commit");
  const lastCommit = commits.at(-1);
  if (lastCommit && !parsed.some((row) => row.kind === "force_push"))
    notices.push({
      row: lastCommit,
      activity: "pushed",
      commits: commits.length,
    });
  notices.sort(
    (a, b) =>
      activityOrder.indexOf(a.activity) - activityOrder.indexOf(b.activity),
  );
  const watching = await followers(ctx, pull);
  for (const { row, activity, commits } of notices) {
    const source = await activitySource(
      ctx,
      row.actorId ?? null,
      row.actorId ? undefined : row.githubActor,
    );
    const reviewer = row.reviewerProfile;
    const reviewerName =
      row.reviewerMember?.name ??
      (reviewer ? await reviewerLabel(ctx, reviewer) : undefined);
    const shown = {
      activityId: row.id,
      ...(row.githubActor && { githubActor: row.githubActor }),
    };
    const event = {
      type: "pr_activity" as const,
      activity,
      ...(commits ? { commits } : {}),
      ...(reviewerName && { reviewer: reviewerName }),
      ...shown,
    };
    if (activity === "review_requested") {
      const recipients = row.reviewerMember
        ? [row.reviewerMember.id]
        : reviewer
          ? await requestedMembers(ctx, reviewer)
          : [];
      for (const userId of recipients)
        await notifyOnce(
          ctx,
          pull,
          userId,
          "review_requested",
          { type: "review_requested", ...shown },
          { source },
        );
    }
    for (const userId of watching)
      await notifyOnce(ctx, pull, userId, "pr_activity", event, {
        source,
        skipNotified: activity === "opened" || activity === "draft_opened",
      });
  }
}

function uniqueDataTargets(
  workspaceId: string,
  targets: DataNoticeTarget[],
): DataNoticeTarget[] {
  const deduped = new Map<string, DataNoticeTarget>();
  for (const target of targets) {
    const normalized: DataNoticeTarget =
      target.rdbId === workspaceId
        ? { rdbId: target.rdbId }
        : {
            rdbId: target.rdbId,
            ...(target.schemaName ? { schemaName: target.schemaName } : {}),
          };
    deduped.set(
      `${normalized.rdbId}:${normalized.schemaName ?? ""}`,
      normalized,
    );
  }
  return [...deduped.values()];
}

/**
 * Notifies PR followers about uploaded data changes (05 NT-02·05·10, 08 DR-05·21,
 * D-25). Only followers who can read both the PR and at least one updated RDB
 * target receive a single `pr_activity` (`data_updated`) notice. An external
 * RDB's readers also read the schemas the uploaded changes create (DX-03).
 */
export async function notifyPullDataUpdated(
  ctx: CommandContext,
  pullId: string,
  requestId: string,
  targets: DataNoticeTarget[],
  changes: readonly z.output<typeof dataChange>[],
) {
  const unique = uniqueDataTargets(ctx.actor.workspaceId, targets);
  if (!unique.length) return;
  const pull = await readThread(ctx, pullId);
  if (!pull || pull.isPrivate) return;
  const watching = (await followers(ctx, pull)).filter(
    (id) => id !== ctx.actor.memberId,
  );
  if (!watching.length) return;
  const activeMembers = await ctx.db
    .select({ id: members.id, role: members.role })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
        inArray(members.id, watching),
      ),
    );
  for (const recipient of activeMembers) {
    const recipientActor = {
      memberId: recipient.id,
      workspaceId: ctx.actor.workspaceId,
      role: recipient.role,
    };
    let builtinAllowed: boolean | undefined;
    const externalCache = new Map<
      string,
      Awaited<ReturnType<typeof externalPullAccess>>
    >();
    const readable: DataNoticeTarget[] = [];
    for (const target of unique) {
      if (target.rdbId === ctx.actor.workspaceId) {
        builtinAllowed ??= !!(await readableBuiltin(
          { db: ctx.db, actor: recipientActor },
          target.rdbId,
          false,
        ));
        if (builtinAllowed) readable.push(target);
      } else {
        if (!externalCache.has(target.rdbId))
          externalCache.set(
            target.rdbId,
            await externalPullAccess(ctx, target.rdbId, recipient.id),
          );
        const access = externalCache.get(target.rdbId);
        if (
          access &&
          access.status !== "archived" &&
          (!target.schemaName ||
            externalPullSchemas(
              access.included_schemas,
              changes,
              target.rdbId,
            ).has(target.schemaName))
        )
          readable.push(target);
      }
    }
    if (!readable.length) continue;
    await notifyOnce(
      ctx,
      pull,
      recipient.id,
      "pr_activity",
      {
        type: "pr_activity",
        activity: "data_updated",
        activityId: requestId,
        dataTargets: readable,
      },
      {},
    );
  }
}

async function reviewerLabel(ctx: CommandContext, reviewer: RequestedReviewer) {
  if (reviewer.kind === "user") {
    const [row] = await ctx.db
      .select({ name: user.name })
      .from(githubAccounts)
      .innerJoin(user, eq(user.id, githubAccounts.memberId))
      .where(
        and(
          eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
          or(
            reviewer.id ? eq(githubAccounts.githubId, reviewer.id) : undefined,
            reviewer.login
              ? sql`lower(${githubAccounts.login}) = lower(${reviewer.login})`
              : undefined,
          ),
        ),
      );
    if (row?.name) return row.name;
  }
  return reviewer.name || reviewer.login;
}

async function requestedMembers(
  ctx: CommandContext,
  reviewer: RequestedReviewer,
) {
  if (reviewer.kind !== "user") return [];
  const member = await linkedMember(ctx, {
    id: reviewer.id,
    login: reviewer.login,
  });
  return member ? [member] : [];
}

/**
 * Tells the Issue's assignee and followers its status changed (05 NT-02),
 * except those the same event already told (NT-03): a merge's `pr_activity`
 * or the PR post's `reply` covers it.
 */
export async function notifyIssueStatus(
  ctx: CommandContext,
  issueId: string,
  status: z.infer<typeof issueStatus>,
  options: {
    source?: Source;
    githubActor?: GithubAuthor;
    eventThreads?: string[];
  } = {},
) {
  const [row] = await ctx.db
    .select({
      assigneeId: projectIssues.assigneeId,
      number: projectIssues.number,
      prefix: projects.identifier,
    })
    .from(projectIssues)
    .innerJoin(projects, eq(projects.id, projectIssues.projectId))
    .where(eq(projectIssues.threadId, issueId));
  const issue = await readThread(ctx, issueId);
  if (!row || !issue || issue.isPrivate) return;
  const people = new Set(await followers(ctx, issue));
  if (row.assigneeId) people.add(row.assigneeId);
  for (const userId of people)
    await notifyOnce(
      ctx,
      issue,
      userId,
      "issue_status_changed",
      {
        type: "issue_status_changed",
        issueId: issueIdentifier(row.prefix, row.number),
        status: statusLabels[status],
        ...(options.githubActor && { githubActor: options.githubActor }),
      },
      options,
    );
}

/** A review posted on a PR tells the PR's author (05 NT-02 `pr_reviewed`). */
export async function notifyReview(
  ctx: CommandContext,
  reviewId: string,
  verdict: "comment" | "approve" | "request_changes" | "dismissed",
  github?: { actorId: string | null; account: GithubAuthor },
) {
  if (verdict === "dismissed") return;
  const review = await readThread(ctx, reviewId);
  const pull = review?.parentThreadId
    ? await readThread(ctx, review.parentThreadId)
    : undefined;
  if (!review || !pull?.authorId) return;
  await notifyOnce(
    ctx,
    review,
    pull.authorId,
    "pr_reviewed",
    {
      type: "pr_reviewed",
      result: reviewResults[verdict],
      ...(github && { githubActor: github.account }),
    },
    { source: github && { actorId: github.actorId } },
  );
}
