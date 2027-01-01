import { createHash } from "node:crypto";
import type { threads } from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  githubDiscussionPosts,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import {
  applyGitHubReplyChange,
  postGitHubReply,
} from "../conversations/github-replies.ts";
import { type GitHubCredential, GithubError, request } from "./github.ts";
import { actorFields, githubUser } from "./pull-activity.ts";

const date = z.iso.datetime({ offset: true });
export const remoteComment = z.object({
  id: z.number().int().positive(),
  user: githubUser,
  body: z.string(),
  created_at: date,
  updated_at: date,
});
type Binding = typeof githubDiscussionPosts.$inferSelect;

export async function memberFor(ctx: CommandContext, githubId: string) {
  const [row] = await ctx.db
    .select({ id: githubAccounts.memberId })
    .from(githubAccounts)
    .where(
      and(
        eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
        eq(githubAccounts.githubId, githubId),
      ),
    );
  return row?.id ?? null;
}

async function confirmedMissing(path: string, token: GitHubCredential) {
  try {
    await request(path, token);
    return false;
  } catch (error) {
    if (error instanceof GithubError && error.upstreamStatus === 404)
      return true;
    throw error;
  }
}

function bodyDigest(body: string) {
  return createHash("sha256").update(body).digest("hex");
}

// The digest belongs to one bound remote post. Keep generated summaries
// distinct from authored text, even when the two have identical content.
const summaryPrefix = "data-review-summary:";
export function isGeneratedReviewSummary(digest: string | null, body: string) {
  return (
    digest?.startsWith(summaryPrefix) &&
    digest === summaryPrefix + bodyDigest(body)
  );
}

function remoteBodyDigest(body: string, generatedSummary?: boolean) {
  return (generatedSummary ? summaryPrefix : "") + bodyDigest(body);
}

function contentDigest(digest: string) {
  return digest.startsWith(summaryPrefix)
    ? digest.slice(summaryPrefix.length)
    : digest;
}

async function updateComment(
  ctx: CommandContext,
  saved: Binding,
  row: z.infer<typeof remoteComment>,
  generatedSummary?: boolean,
) {
  const remoteDigest = remoteBodyDigest(row.body, generatedSummary);
  if (
    saved.deleted ||
    saved.githubAuthorId !== String(row.user.id) ||
    Date.parse(row.updated_at) < Date.parse(saved.remoteUpdatedAt) ||
    (Date.parse(row.updated_at) === Date.parse(saved.remoteUpdatedAt) &&
      remoteDigest === saved.remoteDigest)
  )
    return;
  if (contentDigest(remoteDigest) !== contentDigest(saved.remoteDigest))
    await applyGitHubReplyChange(ctx, {
      threadId: saved.threadId,
      parentThreadId: saved.parentThreadId,
      author: { githubId: saved.githubAuthorId, memberId: saved.memberId },
      change: { kind: "edit", body: row.body, updatedAt: row.updated_at },
    });
  await ctx.db
    .update(githubDiscussionPosts)
    .set({ remoteUpdatedAt: row.updated_at, remoteDigest })
    .where(eq(githubDiscussionPosts.threadId, saved.threadId));
}

export async function discussionBindings(
  ctx: CommandContext,
  pullId: string,
  kind: Binding["kind"],
) {
  const saved = await ctx.db
    .select()
    .from(githubDiscussionPosts)
    .where(
      and(
        eq(githubDiscussionPosts.pullId, pullId),
        eq(githubDiscussionPosts.kind, kind),
      ),
    );
  return new Map(saved.map((item) => [item.githubId, item]));
}

export async function saveDiscussionPost(
  ctx: CommandContext,
  input: {
    pullId: string;
    kind: Binding["kind"];
    parentThreadId: string;
    bindings: Map<string, Binding>;
    row: z.infer<typeof remoteComment>;
    native?: typeof threads.$inferSelect;
    recoveredId?: string;
    generatedSummary?: boolean;
    remoteParentId?: string;
  },
) {
  const { pullId, kind, parentThreadId, row, native, bindings } = input;
  const githubId = String(row.id);
  const github = actorFields(row.user);
  const existing = bindings.get(githubId);
  if (existing) {
    if (
      existing.githubAuthorId !== github.id ||
      existing.parentThreadId !== parentThreadId ||
      existing.deleted ||
      (existing.remoteParentId &&
        existing.remoteParentId !== input.remoteParentId)
    )
      return;
    await updateComment(ctx, existing, row, input.generatedSummary);
    return existing;
  }
  const memberId = await memberFor(ctx, github.id);
  if (
    native &&
    (native.isPrivate ||
      native.deletedAt ||
      native.parentThreadId !== parentThreadId ||
      (native.githubAuthor
        ? native.githubAuthor.id !== github.id
        : !memberId || native.authorId !== memberId))
  )
    return;
  const post =
    native ??
    (await postGitHubReply(ctx, {
      id: input.recoveredId ?? crypto.randomUUID(),
      parentThreadId,
      type: "thread",
      body: row.body,
      createdAt: row.created_at,
      author: { memberId, github },
    }));
  const [binding] = await ctx.db
    .insert(githubDiscussionPosts)
    .values({
      pullId,
      kind,
      githubId,
      threadId: post.id,
      parentThreadId,
      remoteParentId: input.remoteParentId,
      githubAuthorId: github.id,
      memberId: native?.authorId ?? memberId,
      remoteDigest: remoteBodyDigest(
        native?.body ?? row.body,
        !native && input.generatedSummary,
      ),
      remoteUpdatedAt: row.updated_at,
    })
    .returning();
  if (!binding) throw Error("Missing GitHub discussion binding");
  bindings.set(githubId, binding);
  if (native) await updateComment(ctx, binding, row, input.generatedSummary);
  return binding;
}

export async function removeMissing(
  ctx: CommandContext,
  bindings: Map<string, Binding>,
  seen: Set<string>,
  comments: string,
  listing: string,
  token: GitHubCredential,
) {
  const missing: Binding[] = [];
  for (const item of bindings.values()) {
    if (
      !item.deleted &&
      !seen.has(item.githubId) &&
      (await confirmedMissing(`${comments}/${item.githubId}`, token))
    )
      missing.push(item);
  }
  if (!missing.length) return;
  // A token which just lost repository access also receives a 404.
  await request(`${listing}?per_page=1&page=1`, token);
  for (const item of missing) {
    await applyGitHubReplyChange(ctx, {
      threadId: item.threadId,
      parentThreadId: item.parentThreadId,
      author: { githubId: item.githubAuthorId, memberId: item.memberId },
      change: { kind: "delete", deletedAt: new Date().toISOString() },
    });
    await ctx.db
      .update(githubDiscussionPosts)
      .set({ deleted: true })
      .where(eq(githubDiscussionPosts.threadId, item.threadId));
  }
}

// Record the upstream receipt before committing a native post. Subsequent edits
// still belong to this member even if they disconnect their GitHub account.
export async function bindPublishedPost(
  ctx: CommandContext,
  input: {
    pullId: string;
    kind: Binding["kind"];
    githubId: string;
    threadId: string;
    parentThreadId: string;
    githubAuthorId: string;
    remoteParentId?: string;
    body: string;
    generatedSummary?: boolean;
  },
) {
  const { body, generatedSummary, ...ids } = input;
  await ctx.db.insert(githubDiscussionPosts).values({
    ...ids,
    memberId: ctx.actor.memberId,
    remoteDigest: remoteBodyDigest(body, generatedSummary),
    remoteUpdatedAt: new Date(0).toISOString(),
  });
}
