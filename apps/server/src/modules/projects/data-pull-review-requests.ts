import { members, user } from "@work-system/db/schema/account";
import {
  dataOnlyPulls,
  dataPullReviewRequests,
} from "@work-system/db/schema/data-pulls";
import { projectIssues, projectMembers } from "@work-system/db/schema/projects";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { missing } from "../conversations/access.ts";
import { notifyPullActivities } from "../conversations/pull-notifications.ts";

const requests = dataPullReviewRequests;
const byMember = (pullId: string, memberId: string) =>
  and(eq(requests.pullId, pullId), eq(requests.memberId, memberId));

function eligibleMembers(ctx: CommandContext, projectId: string) {
  return ctx.db
    .select({ id: members.id, name: user.name })
    .from(projectMembers)
    .innerJoin(members, eq(members.id, projectMembers.userId))
    .innerJoin(user, eq(user.id, members.id))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    )
    .orderBy(asc(members.id));
}

export async function pendingDataReviewers(
  ctx: CommandContext,
  pullIds: string[],
) {
  const result = new Map<string, string[]>();
  if (!pullIds.length) return result;
  const rows = await ctx.db
    .select({ pullId: requests.pullId, id: requests.memberId })
    .from(requests)
    .innerJoin(dataOnlyPulls, eq(dataOnlyPulls.threadId, requests.pullId))
    .innerJoin(projectIssues, eq(projectIssues.threadId, dataOnlyPulls.issueId))
    .innerJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projectIssues.projectId),
        eq(projectMembers.userId, requests.memberId),
      ),
    )
    .innerJoin(
      members,
      and(
        eq(members.id, requests.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    )
    .where(and(inArray(requests.pullId, pullIds), isNull(requests.endedAt)))
    .orderBy(asc(requests.requestedAt), asc(requests.id));
  for (const row of rows) {
    const ids = result.get(row.pullId) ?? [];
    ids.push(row.id);
    result.set(row.pullId, ids);
  }
  return result;
}

export async function readDataReviewRequests(
  ctx: CommandContext,
  pullId: string,
  projectId: string,
  authorId: string | null,
  canManage: boolean,
) {
  const people = await eligibleMembers(ctx, projectId);
  const active = new Set(people.map(({ id }) => id));
  const rows = await ctx.db
    .select()
    .from(requests)
    .where(eq(requests.pullId, pullId))
    .orderBy(asc(requests.requestedAt), asc(requests.id));
  const activities = rows.flatMap((row) => [
    {
      id: row.id,
      memberId: row.memberId,
      actorId: row.requestedBy,
      kind: "review-requested" as const,
      createdAt: row.requestedAt,
    },
    ...(row.removedBy && row.endedAt
      ? [
          {
            id: `${row.id}:removed`,
            memberId: row.memberId,
            actorId: row.removedBy,
            kind: "review-request-removed" as const,
            createdAt: row.endedAt,
          },
        ]
      : []),
  ]);
  activities.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return {
    canManage,
    candidates: canManage
      ? people.filter(({ id }) => id !== authorId).map(({ id }) => id)
      : [],
    pending: rows
      .filter((row) => !row.endedAt && active.has(row.memberId))
      .map((row) => ({ memberId: row.memberId, requestId: row.id })),
    activities,
  };
}

export async function consumeDataReviewRequest(
  ctx: CommandContext,
  pullId: string,
) {
  await ctx.db
    .update(requests)
    .set({ endedAt: new Date().toISOString() })
    .where(and(byMember(pullId, ctx.actor.memberId), isNull(requests.endedAt)));
}

export async function changeDataReviewRequest(
  ctx: CommandContext,
  projectId: string,
  {
    pullRequestId,
    memberId,
    requestId,
    remove,
  }: {
    pullRequestId: string;
    memberId: string;
    requestId: string;
    remove: boolean;
  },
) {
  const actorId = ctx.actor.memberId;
  // The caller holds the Issue and PR locks, including while a review fulfils
  // a request. Removal is tied to the displayed request; an old removal or
  // a review redelivery cannot clear a subsequent request for the same member.
  const [row] = remove
    ? await ctx.db
        .update(requests)
        .set({ endedAt: new Date().toISOString(), removedBy: actorId })
        .where(
          and(
            eq(requests.id, requestId),
            byMember(pullRequestId, memberId),
            isNull(requests.endedAt),
          ),
        )
        .returning({ id: requests.id })
    : await insertRequest(ctx, projectId, pullRequestId, memberId, requestId);
  if (!row) return { ok: true as const };
  const [person] = await ctx.db
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, memberId));
  await notifyPullActivities(ctx, pullRequestId, [
    {
      id: remove ? `${row.id}:removed` : row.id,
      kind: remove ? "review_request_removed" : "review_requested",
      actorId,
      reviewerMember: { id: memberId, name: person?.name ?? "Member" },
    },
  ]);
  await ctx.emit(
    "projects.pull.updated",
    { threadId: pullRequestId },
    { type: "thread", id: pullRequestId },
  );
  return { ok: true as const };
}

async function insertRequest(
  ctx: CommandContext,
  projectId: string,
  pullId: string,
  memberId: string,
  requestId: string,
) {
  const [eligible] = await ctx.db
    .select({ id: projectMembers.userId })
    .from(projectMembers)
    .innerJoin(members, eq(members.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    );
  if (!eligible) throw missing();
  return ctx.db
    .insert(requests)
    .values({
      id: requestId,
      pullId,
      memberId,
      requestedBy: ctx.actor.memberId,
    })
    .onConflictDoNothing()
    .returning({ id: requests.id });
}
