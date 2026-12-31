import { createHash } from "node:crypto";
import { members, user } from "@work-system/db/schema/account";
import type { ContextEdit } from "@work-system/db/schema/context";
import { threads, transcriptTurns } from "@work-system/db/schema/conversations";
import { projectIssues, projectPulls } from "@work-system/db/schema/projects";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.js";
import { unavailableAnswerIds } from "../agent-runs/context-access.ts";
import {
  type Channel,
  direct,
  visibleChannel,
  visiblePost,
} from "../conversations/access.js";
import { transcriptByline } from "../conversations/transcript-views.ts";
import type { Post } from "./data.js";

export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const eligible = (p: Post) =>
  p.public && !p.deletedAt && !p.dataReviewRdbId;
export const maySummarize = (channel: Channel) =>
  !direct(channel) && !isDataChannel(channel.type) && !channel.rdbId;

// Neither a caller's earlier channel object nor a prepared model request is
// authorization. This check also runs inside scheduled provider transactions.
export async function currentChannel(ctx: CommandContext, id: string) {
  const [member] = await ctx.db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.id, ctx.actor.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
        // A managed agent can have a deliberately reduced workspace role.
        ctx.actor.agentId ? undefined : eq(members.role, ctx.actor.role),
      ),
    );
  return member ? visibleChannel(ctx.db, ctx.actor, id) : null;
}

// Do not follow shares, dereference attachments, or carry legacy Agent work logs.
export function publicBody(p: Post) {
  return p.kind === "answer"
    ? p.body.replace(
        /^<details><summary>Work summary<\/summary>\s*[\s\S]*?<\/details>\s*/,
        "",
      )
    : p.body;
}

type Revision = Omit<
  Post,
  "body" | "path" | "public" | "deletedAt" | "dataReviewRdbId"
>;
function digest(p: Revision, contentHash: string) {
  return hash(
    JSON.stringify([
      p.id,
      p.channelId,
      p.rootId,
      p.parentId,
      p.sourceThreadId,
      p.createdAt,
      p.publishedAt,
      p.editedAt,
      p.syncRevision,
      p.authorId,
      p.author,
      p.agent,
      p.kind,
      p.type,
      p.issueNumber,
      p.issueTitle,
      p.issueStatus,
      p.prNumber,
      p.prTitle,
      p.prState,
      contentHash,
    ]),
  );
}
export const version = (p: Post) => digest(p, hash(p.body));
export const fingerprint = (posts: Post[]) =>
  hash(JSON.stringify(posts.map(version)));

export function validEdit(
  edit: ContextEdit | null | undefined,
  versions: ReadonlyMap<string, string>,
) {
  return edit &&
    edit.ids.length === edit.versions.length &&
    edit.ids.every(
      (id, i) => versions.has(id) && versions.get(id) === edit.versions[i],
    )
    ? edit
    : null;
}

// Validate a whole coverage set with one query, including child channels of
// the same project. Hash in PostgreSQL so a hit never downloads large bodies.
export async function liveSources(
  ctx: CommandContext,
  scope: Channel[],
  ids: string[],
) {
  const parent = scope[0];
  if (!parent || !ids.length) return [];
  const channels = scope.filter(
    (c) =>
      c.workspaceId === ctx.actor.workspaceId &&
      (c.id === parent.id ||
        (parent.type === "project" &&
          parent.projectId &&
          c.projectId === parent.projectId &&
          (c.type === "project" || c.type === "file"))),
  );
  const rows = await ctx.db
    .select({
      id: threads.id,
      channelId: threads.channelId,
      rootId: threads.rootId,
      parentId: threads.parentThreadId,
      sourceThreadId: threads.sourceThreadId,
      createdAt: threads.createdAt,
      publishedAt: threads.publishedAt,
      editedAt: threads.editedAt,
      syncRevision: threads.syncRevision,
      authorId: threads.authorId,
      author: transcriptByline,
      agent: threads.authorAgent,
      cloud: threads.authorCloudAgentId,
      kind: threads.agentPostKind,
      type: threads.type,
      issueTitle: projectIssues.title,
      issueNumber: projectIssues.number,
      issueStatus: projectIssues.status,
      prNumber: projectPulls.number,
      prTitle: projectPulls.title,
      prState: projectPulls.state,
      contentHash: sql<string>`encode(sha256(convert_to(${threads.body}, 'UTF8')), 'hex')`,
    })
    .from(threads)
    .leftJoin(user, eq(user.id, threads.authorId))
    .leftJoin(transcriptTurns, eq(transcriptTurns.threadId, threads.id))
    .leftJoin(
      projectIssues,
      and(
        eq(projectIssues.threadId, threads.id),
        eq(projectIssues.projectId, parent.projectId ?? ""),
      ),
    )
    .leftJoin(
      projectPulls,
      and(
        eq(projectPulls.threadId, threads.id),
        eq(projectPulls.projectId, parent.projectId ?? ""),
      ),
    )
    .where(
      and(
        sql`${threads.channelId}=any(array(select jsonb_array_elements_text(${JSON.stringify(channels.map((c) => c.id))}::jsonb)))`,
        sql`${threads.id}=any(array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)))`,
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        isNull(threads.dataReviewRdbId),
        sql`not exists (select 1 from ${threads} a where a.id=any(${threads.path}) and (a.is_private or a.data_review_rdb_id is not null))`,
        visiblePost(ctx.actor.memberId),
        ctx.pluginPosts,
      ),
    );
  const answers = rows
    .filter((r) => r.cloud || r.kind === "answer" || r.agent)
    .map((r) => r.id);
  const unavailable = answers.length
    ? await unavailableAnswerIds(ctx, answers, "public")
    : new Set<string>();
  return rows
    .filter((r) => !unavailable.has(r.id))
    .map((r) => ({
      id: r.id,
      version: digest(r, r.contentHash),
      editedAt: r.editedAt,
      syncRevision: r.syncRevision,
    }));
}

export async function checkSources(
  ctx: CommandContext,
  scope: Channel[],
  ids: string[],
  versions: string[],
) {
  if (ids.length !== versions.length) return false;
  const live = new Map(
    (await liveSources(ctx, scope, ids)).map((r) => [r.id, r.version]),
  );
  return (
    live.size === ids.length &&
    ids.every((id, i) => live.get(id) === versions[i])
  );
}

export async function checkPosts(
  ctx: CommandContext,
  channelId: string,
  posts: Post[],
) {
  const channel = await currentChannel(ctx, channelId);
  return (
    !!channel &&
    maySummarize(channel) &&
    posts.every((p) => eligible(p) && p.channelId === channel.id) &&
    checkSources(
      ctx,
      [channel],
      posts.map((p) => p.id),
      posts.map(version),
    )
  );
}
export async function lock(ctx: CommandContext, resource: string) {
  const [row] = await ctx.db.execute<{ locked: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${`context:${resource}`},0)) as locked`,
  );
  return row?.locked === true;
}
