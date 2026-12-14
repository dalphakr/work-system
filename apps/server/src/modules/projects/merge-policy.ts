import { user } from "@work-system/db/schema/account";
import { githubAccounts } from "@work-system/db/schema/projects";
import type { MergeMethod } from "@work-system/protocol/projects";
import { and, eq, inArray, type SQLWrapper, sql } from "drizzle-orm";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { type GitHubCredential, request } from "./github.ts";

export function changedPull() {
  return new CommandError(
    "pull_request_changed",
    "The pull request changed. Review the new changes before merging",
    409,
  );
}

export async function allowedMethods(repo: string, token: GitHubCredential) {
  const settings = z
    .object({
      allow_squash_merge: z.boolean().optional(),
      allow_merge_commit: z.boolean().optional(),
      allow_rebase_merge: z.boolean().optional(),
    })
    .parse(await request(`/repos/${repo}`, token));
  const methods: MergeMethod[] = [];
  if (settings.allow_squash_merge) methods.push("squash");
  if (settings.allow_merge_commit) methods.push("merge");
  if (settings.allow_rebase_merge) methods.push("rebase");
  return methods;
}

export function chooseMethod(methods: MergeMethod[], selected = methods[0]) {
  if (!selected || !methods.includes(selected))
    throw new CommandError(
      "not_mergeable",
      "The repository does not allow this merge method.",
      409,
    );
  return selected;
}

const reviewPage = z.array(
  z.object({
    id: z.number().optional(),
    state: z.string(),
    user: z.object({ id: z.number(), login: z.string().optional() }).nullable(),
  }),
);

export async function changeRequesters(
  repo: string,
  number: number,
  token: GitHubCredential,
) {
  const outstanding = new Map<string, string>();
  for (let page = 1; ; page++) {
    const reviews = reviewPage.parse(
      await request(
        `/repos/${repo}/pulls/${number}/reviews?per_page=100&page=${page}`,
        token,
      ),
    );
    for (const { id, state, user } of reviews) {
      const key = user ? String(user.id) : `deleted-${id ?? "user"}`;
      if (state === "CHANGES_REQUESTED")
        outstanding.set(
          key,
          user?.login ??
            (user ? `GitHub user #${user.id}` : "Deleted GitHub user"),
        );
      if (state === "APPROVED" && user) outstanding.delete(key);
    }
    if (reviews.length < 100)
      return Array.from(outstanding, ([id, name]) => ({ id, name })).sort(
        (a, b) => a.id.localeCompare(b.id),
      );
  }
}

export async function requesterNames(
  ctx: CommandContext,
  requesters: { id: string; name: string }[],
) {
  if (!requesters.length) return [];
  const matches = await ctx.db
    .select({ id: githubAccounts.githubId, name: user.name })
    .from(githubAccounts)
    .innerJoin(user, eq(githubAccounts.memberId, user.id))
    .where(
      and(
        eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
        inArray(
          githubAccounts.githubId,
          requesters.map((r) => r.id),
        ),
      ),
    );
  const names = new Map(matches.map((m) => [m.id, m.name]));
  return requesters.map((r) => ({ ...r, name: names.get(r.id) ?? r.name }));
}

// Transaction locks are visible to other connections during the GitHub request
// and PostgreSQL releases them even if the serving process exits.
const lockKey = (pullId: string | SQLWrapper) =>
  sql`hashtextextended(${pullId}, 342)`;
export async function lockMerge(ctx: CommandContext, pullId: string) {
  const [row] = await ctx.db.execute<{ acquired: boolean }>(
    sql`select pg_try_advisory_xact_lock(${lockKey(pullId)}) as acquired`,
  );
  if (!row?.acquired)
    throw new CommandError(
      "merge_in_progress",
      "This pull request is already merging.",
      409,
    );
}
export function mergeInProgress(pullId: string | SQLWrapper) {
  const key = lockKey(pullId);
  return sql<boolean>`exists(select 1 from pg_locks where locktype = 'advisory' and granted
      and database = (select oid from pg_database where datname=current_database())
      and objsubid = 1 and classid = ((${key} >> 32) & 4294967295)::oid
      and objid = (${key} & 4294967295)::oid)`;
}
/**
 * Takes the merge locks and tells the channel's members right away, so other
 * devices show Merging. If the merge fails, the end event follows the rollback
 * that releases the locks.
 */
export async function startMerges(
  ctx: CommandContext,
  issueId: string,
  pullIds: string[],
  channelId: string,
) {
  const audience = { type: "channel", id: channelId } as const;
  for (const pullId of pullIds) await lockMerge(ctx, pullId);
  for (const pullId of pullIds)
    await ctx.emitNow?.(
      "projects.pull.mergeStarted",
      { pullId, issueId },
      audience,
    );
  ctx.onRollback?.(async () => {
    for (const pullId of pullIds)
      await ctx.emitNow?.(
        "projects.pull.mergeFinished",
        { pullId, issueId },
        audience,
      );
  });
}
/** Commits the end events with the transaction that releases the merge locks. */
export async function finishMerges(
  ctx: CommandContext,
  issueId: string,
  pullIds: string[],
  channelId: string,
) {
  for (const pullId of pullIds)
    await ctx.emit(
      "projects.pull.mergeFinished",
      { pullId, issueId },
      { type: "channel", id: channelId },
    );
}
export async function mergeStatus(ctx: CommandContext, pullId: string) {
  const [row] = await ctx.db.execute<{ merging: boolean }>(
    sql`select ${mergeInProgress(pullId)} as merging`,
  );
  return { merging: row?.merging === true };
}
