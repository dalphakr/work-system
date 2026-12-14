import {
  githubAccounts,
  pullActivities,
} from "@work-system/db/schema/projects";
import { pullActivityDetails } from "@work-system/protocol/projects";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import type { RepositoryInstallation } from "./access.ts";
import {
  GithubError,
  githubApp,
  installationToken,
  request,
} from "./github.ts";

export const githubUser = z.object({
  id: z.number().int(),
  login: z.string(),
  avatar_url: z.string().nullish(),
});
export function actorFields(actor: z.infer<typeof githubUser>) {
  return {
    id: String(actor.id),
    login: actor.login,
    avatarUrl: actor.avatar_url ?? null,
  };
}
const event = z.object({
  event: z.string(),
  actor: githubUser.nullish(),
  created_at: z.string().nullish(),
  requested_reviewer: z.object({ login: z.string() }).nullish(),
  requested_team: z.object({ slug: z.string() }).nullish(),
});
const kinds: Record<string, string> = {
  ready_for_review: "ready",
  convert_to_draft: "draft",
  reopened: "reopened",
  closed: "closed",
  merged: "merged",
  review_requested: "review_requested",
  review_request_removed: "review_request_removed",
  head_ref_force_pushed: "force_push",
};
type Pull = { threadId: string; number: number; headSha: string };
type Row = typeof pullActivities.$inferSelect;
type Details = z.infer<typeof pullActivityDetails>;
type Activity = Omit<Row, "details"> & Details;

async function githubHistory(repo: string, number: number, token: string) {
  const history: z.infer<typeof event>[] = [];
  for (let page = 1; ; page++) {
    const batch = z
      .array(z.unknown())
      .parse(
        await request(
          `/repos/${repo}/issues/${number}/timeline?per_page=100&page=${page}`,
          token,
        ),
      );
    for (const raw of batch) {
      const parsed = event.safeParse(raw);
      if (parsed.success && kinds[parsed.data.event]) history.push(parsed.data);
    }
    if (batch.length < 100) return history;
  }
}

async function resolveHistory(
  ctx: CommandContext,
  repo: string,
  pull: Pull,
  rows: Activity[],
) {
  const token = await installationToken(await githubApp(ctx, repo));
  const opening = rows.find(
    (row) =>
      (row.kind === "opened" || row.kind === "draft_opened") &&
      row.commitCount === undefined &&
      row.headSha === pull.headSha,
  );
  if (opening) {
    const remote = z
      .object({
        head: z.object({ sha: z.string() }),
        commits: z.number().int().nonnegative().optional(),
      })
      .parse(await request(`/repos/${repo}/pulls/${pull.number}`, token));
    if (remote.head.sha === opening.headSha && remote.commits !== undefined) {
      opening.commitCount = remote.commits;
      await ctx.db
        .update(pullActivities)
        .set({ details: pullActivityDetails.parse(opening) })
        .where(eq(pullActivities.id, opening.id));
    }
  }
  if (
    !rows.some(
      (row) => !row.actorId && !row.githubActor && row.kind !== "commit",
    )
  )
    return;
  const history = await githubHistory(repo, pull.number, token);
  // Match newest first. A delayed poll can observe a transition long after
  // GitHub recorded it. Never use a later transition to identify an older row.
  for (const row of [...rows].reverse()) {
    if (row.kind === "opened" || row.kind === "draft_opened") continue;
    const idx = history.findLastIndex((e) => {
      const kind = kinds[e.event];
      return (
        (row.kind === kind ||
          (row.kind === "files_merged" && kind === "merged") ||
          (row.kind === "open" && (kind === "ready" || kind === "reopened"))) &&
        (!row.reviewerLogin ||
          row.reviewerLogin ===
            (row.reviewerProfile?.kind === "team"
              ? e.requested_team?.slug
              : e.requested_reviewer?.login)) &&
        !!e.created_at &&
        Date.parse(e.created_at) <= Date.parse(row.createdAt)
      );
    });
    if (idx < 0) continue;
    const [matched] = history.splice(idx, 1);
    if (!matched) continue;
    if (row.kind !== "files_merged")
      row.kind = kinds[matched.event] ?? row.kind;
    const needsActor = !row.actorId && !row.githubActor;
    if (matched.created_at) row.createdAt = matched.created_at;
    if (matched.actor) row.githubActor = actorFields(matched.actor);
    if (matched.requested_reviewer)
      row.reviewerLogin = matched.requested_reviewer.login;
    if (needsActor && row.githubActor) {
      await ctx.db
        .update(pullActivities)
        .set({
          kind: row.kind,
          createdAt: row.createdAt,
          details: pullActivityDetails.parse(row),
        })
        .where(eq(pullActivities.id, row.id));
    }
  }
}

export async function resolveActivityActors(
  ctx: CommandContext,
  project: RepositoryInstallation,
  pull: Pull,
) {
  if (project.repositoryInstalled === false) return new Map<string, Activity>();
  const stored = await ctx.db
    .select()
    .from(pullActivities)
    .where(eq(pullActivities.pullId, pull.threadId))
    .orderBy(asc(pullActivities.createdAt), asc(pullActivities.id));
  const rows: Activity[] = stored.map(({ details, ...row }) => ({
    ...row,
    ...pullActivityDetails.parse(details ?? {}),
  }));
  if (
    rows.some(
      (row) => !row.actorId && !row.githubActor && row.kind !== "commit",
    )
  ) {
    try {
      await resolveHistory(ctx, project.repository, pull, rows);
    } catch {
      // Fall back to the recorded activity rows if GitHub timeline lookup fails.
    }
  }
  return new Map(rows.map((row) => [row.id, row]));
}

export async function readPullActivities(
  ctx: CommandContext,
  project: RepositoryInstallation,
  pull: Pull,
) {
  const stored = await ctx.db
    .select()
    .from(pullActivities)
    .where(eq(pullActivities.pullId, pull.threadId))
    .orderBy(asc(pullActivities.createdAt), asc(pullActivities.id));
  const rows: Activity[] = stored.map(({ details, ...row }) => ({
    ...row,
    ...pullActivityDetails.parse(details ?? {}),
  }));
  if (
    project.repositoryInstalled !== false &&
    rows.some(
      (row) =>
        (!row.actorId && !row.githubActor && row.kind !== "commit") ||
        ((row.kind === "opened" || row.kind === "draft_opened") &&
          row.commitCount === undefined &&
          row.headSha === pull.headSha),
    )
  ) {
    try {
      await resolveHistory(ctx, project.repository, pull, rows);
    } catch (error) {
      // Keep the locally recorded timeline if the installation lost access.
      if (
        !(error instanceof GithubError) ||
        ![403, 404, 410].includes(error.upstreamStatus)
      )
        throw error;
    }
  }
  const ids = [
    ...new Set(
      rows.flatMap((row) => (row.githubActor ? [row.githubActor.id] : [])),
    ),
  ];
  if (ids.length) {
    const linked = await ctx.db
      .select({
        id: githubAccounts.githubId,
        memberId: githubAccounts.memberId,
      })
      .from(githubAccounts)
      .where(
        and(
          eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
          inArray(githubAccounts.githubId, ids),
        ),
      );
    const members = new Map(linked.map((a) => [a.id, a.memberId]));
    for (const row of rows) {
      if (!row.actorId && row.githubActor)
        row.actorId = members.get(row.githubActor.id) ?? null;
    }
  }
  return rows;
}
