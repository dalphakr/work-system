import { events, user, workspaces } from "@work-system/db/schema/account";
import { channelContexts } from "@work-system/db/schema/context";
import {
  attachmentRefs,
  attachments,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { issueIdentifier } from "@work-system/protocol/projects";
import { and, asc, desc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { rewriteConversationLinksForPreview } from "../../agent-private-links.ts";
import type { CommandContext } from "../../registry.js";
import {
  type Channel,
  sharedBranch,
  visiblePost,
} from "../conversations/access.js";
import { projectFolderMains } from "../conversations/folder-main.ts";

import { firstLine } from "./first-line.ts";

export const iso = (s: string | Date | number) => new Date(s).toISOString();
export async function watermark(ctx: CommandContext) {
  const [row] = await ctx.db
    .select({
      seq: workspaces.sequence,
      at: sql<string>`clock_timestamp()::text`,
    })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.actor.workspaceId));
  if (!row) throw new Error("Missing workspace");
  return { cursor: row.seq, asOf: iso(row.at) };
}
// Folder descendants share project visibility. DM and file conversations never become workspace-wide context.
export async function channelScope(ctx: CommandContext, channel: Channel) {
  if (!channel.projectId || channel.type !== "project") return [channel];
  const siblings = await ctx.db
    .select()
    .from(channels)
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.projectId, channel.projectId),
        inArray(channels.type, ["project", "file"]),
      ),
    )
    .orderBy(
      desc(channels.isDefault),
      asc(channels.createdAt),
      asc(channels.id),
    );
  // The folder's main channel (01 C-26) gathers its folder and the folders below.
  const [representative] = await projectFolderMains(ctx, channel.projectId, [
    channel.folderPath,
  ]);
  if (representative?.id !== channel.id) return [channel];
  return [
    channel,
    ...siblings.filter(
      (c) =>
        c.id !== channel.id &&
        ((c.type === "file" && c.folderPath === channel.folderPath) ||
          (c.folderPath !== channel.folderPath &&
            (!channel.folderPath ||
              c.folderPath.startsWith(`${channel.folderPath}/`)))),
    ),
  ];
}
// Cached public summaries may be reused by readers outside the review's RDB.
const publicTree = sql<boolean>`${threads.dataReviewRdbId} is null and not ${threads.isPrivate} and not exists (select 1 from ${threads} a where a.id=any(${threads.path}) and a.is_private)`;
export async function loadPosts(
  ctx: CommandContext,
  channel: Channel,
  filter: {
    rootIds?: string[];
    publicOnly?: boolean;
    ids?: string[];
    excludePrivateThreads?: boolean;
  } = {},
) {
  return ctx.db
    .select({
      id: threads.id,
      channelId: threads.channelId,
      parentId: threads.parentThreadId,
      path: threads.path,
      rootId: threads.rootId,
      body: threads.body,
      createdAt: threads.createdAt,
      publishedAt: threads.publishedAt,
      editedAt: threads.editedAt,
      deletedAt: threads.deletedAt,
      sourceThreadId: threads.sourceThreadId,
      authorId: threads.authorId,
      author: user.name,
      agent: threads.authorAgent,
      kind: threads.agentPostKind,
      type: threads.type,
      public: publicTree,
      issueTitle: projectIssues.title,
      issueStatus: projectIssues.status,
      issueNumber: projectIssues.number,
      prTitle: projectPulls.title,
      prState: projectPulls.state,
      prNumber: projectPulls.number,
    })
    .from(threads)
    .leftJoin(user, eq(user.id, threads.authorId))
    .leftJoin(
      projectIssues,
      and(
        eq(projectIssues.threadId, threads.id),
        eq(projectIssues.projectId, channel.projectId ?? ""),
      ),
    )
    .leftJoin(
      projectPulls,
      and(
        eq(projectPulls.threadId, threads.id),
        eq(projectPulls.projectId, channel.projectId ?? ""),
      ),
    )
    .where(
      and(
        eq(threads.channelId, channel.id),
        filter.publicOnly ? publicTree : undefined,
        sharedBranch(filter.excludePrivateThreads),
        visiblePost(ctx.actor.memberId),
        ctx.pluginPosts,
        filter.rootIds
          ? sql`${threads.rootId}=any(array(select jsonb_array_elements_text(${JSON.stringify(filter.rootIds)}::jsonb)))`
          : undefined,
        filter.ids
          ? sql`${threads.id}=any(array(select jsonb_array_elements_text(${JSON.stringify(filter.ids)}::jsonb)))`
          : undefined,
      ),
    )
    .orderBy(
      asc(sql`coalesce(${threads.publishedAt},${threads.createdAt})`),
      asc(threads.id),
    );
}
export type Post = Awaited<ReturnType<typeof loadPosts>>[number];
export async function recentRoots(
  ctx: CommandContext,
  channelId: string,
  options?: {
    except?: string;
    before?: string;
    after?: string | null;
    publicOnly?: boolean;
    excludePrivateThreads?: boolean;
  },
) {
  const posted = sql`coalesce(${threads.publishedAt},${threads.createdAt})`;
  const { except, before, after } = options ?? {};
  return (
    await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          eq(threads.channelId, channelId),
          isNull(threads.parentThreadId),
          isNull(threads.deletedAt),
          visiblePost(ctx.actor.memberId),
          ctx.pluginPosts,
          options?.publicOnly ? publicTree : undefined,
          sharedBranch(options?.excludePrivateThreads),
          except ? sql`${threads.id} <> ${except}` : undefined,
          // 04 8-4: top-level preceding threads are posted before this post
          // and after the channel Context's covered_until timestamp.
          before
            ? except
              ? sql`(${posted} < ${before} or (${posted} = ${before} and ${threads.id} < ${except}))`
              : sql`${posted} < ${before}`
            : undefined,
          after ? sql`${posted} > ${after}` : undefined,
        ),
      )
      .orderBy(desc(posted), desc(threads.id))
      .limit(10)
  )
    .map((r) => r.id)
    .reverse();
}
// 04 8-8, 13-13: an AI root represents the session already replayed by the
// device. Keep ordinary discussion under its answers, but no side branch.
// Resolve from visible ancestry, even for events outside the ten recent roots.
export async function replayExclusions(
  ctx: CommandContext,
  channelId: string,
  ids: string[],
) {
  const excluded = new Set(ids);
  if (!ids.length) return excluded;
  const rows = await ctx.db
    .select({
      id: threads.id,
      path: threads.path,
      kind: threads.agentPostKind,
      author: threads.authorId,
    })
    .from(threads)
    .where(
      and(
        eq(threads.channelId, channelId),
        visiblePost(ctx.actor.memberId),
        ctx.pluginPosts,
        sql`(${inArray(threads.id, ids)} or ${threads.path} && array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)))`,
      ),
    );
  const sessions = new Set(
    rows
      .filter(
        (r) =>
          r.kind === "thread" &&
          r.author === ctx.actor.memberId &&
          excluded.has(r.id),
      )
      .map((r) => r.id),
  );
  const sides = new Set(
    rows
      .filter(
        (r) => r.kind === "thread" && r.path.some((id) => sessions.has(id)),
      )
      .map((r) => r.id),
  );
  for (const r of rows) {
    if (
      (r.kind && r.path.some((id) => sessions.has(id))) ||
      r.path.some((id) => sides.has(id))
    )
      excluded.add(r.id);
  }
  return excluded;
}

// Thread events reach the thread's readers (05 DM-16), so their channel comes
// from the payload. Older rows and channel events keep it in the audience.
const eventChannel = sql<string>`case when ${events.audience}->>'type'='thread' then ${events.payload}->>'channelId' else ${events.audience}->>'id' end`;
export async function activity(
  ctx: CommandContext,
  scope: Channel[],
  after: number,
  until: number,
  limit?: number,
  excluded?: ReadonlySet<string>,
) {
  const ids = scope.map((c) => c.id);
  // 04 8-3: an event line names the channel, not its ID.
  const names = new Map(scope.map((c) => [c.id, c.name]));
  const childIds = ids.slice(1);
  const threadEvent = and(
    inArray(events.type, [
      "thread.created",
      "thread.published",
      "thread.deleted",
    ]),
    publicTree,
    excluded?.size
      ? sql`${threads.id} <> all(array(select jsonb_array_elements_text(${JSON.stringify([...excluded])}::jsonb)))`
      : undefined,
    // 05 DM-16: a thread from before a participant's start doesn't exist for them.
    visiblePost(ctx.actor.memberId),
    sql`${eventChannel}=${threads.channelId}`,
  );
  const childEvent = childIds.length
    ? and(
        eq(events.type, "context.channelUpdated"),
        // Failure signals UI state, not new material. Older ones lack updatedAt.
        sql`${events.payload}->>'state' is distinct from 'failed'`,
        sql`${events.payload}->>'updatedAt' is not null`,
        sql`${events.audience}->>'id' in ${childIds}`,
      )
    : undefined;
  const terms = childEvent
    ? sql`(${threadEvent} or ${childEvent})`
    : threadEvent;
  const q = ctx.db
    .select({
      total: sql<number>`count(*) over()::integer`,
      sequence: events.sequence,
      type: events.type,
      payload: events.payload,
      channelId: sql<string>`${eventChannel}`,
      threadId: threads.id,
      author: user.name,
      authorId: threads.authorId,
      createdAt: threads.createdAt,
      publishedAt: threads.publishedAt,
      deletedAt: threads.deletedAt,
      parentId: threads.parentThreadId,
    })
    .from(events)
    .leftJoin(threads, sql`${threads.id}=${events.payload}->>'threadId'`)
    .leftJoin(user, eq(user.id, threads.authorId))
    .where(
      and(
        eq(events.workspaceId, ctx.actor.workspaceId),
        gt(events.sequence, after),
        lte(events.sequence, until),
        sql`${events.audience}->>'type' in ('channel','thread') and ${eventChannel} in ${ids}`,
        terms,
      ),
    )
    .orderBy(desc(events.sequence));
  const rows = await (limit ? q.limit(limit) : q);
  return rows.reverse().map((r) => ({
    total: r.total,
    sequence: r.sequence,
    at: iso(
      r.type === "context.channelUpdated"
        ? String(r.payload.updatedAt)
        : r.type === "thread.deleted"
          ? (r.deletedAt ?? r.createdAt ?? 0)
          : (r.publishedAt ?? r.createdAt ?? 0),
    ),
    channelId: r.channelId,
    channelName: names.get(r.channelId) ?? null,
    threadId: r.threadId,
    parentId: r.type === "context.channelUpdated" ? null : r.parentId,
    author: r.author ?? r.authorId ?? "Work System",
    action:
      r.type === "context.channelUpdated"
        ? "updated context"
        : r.type === "thread.deleted"
          ? "deleted"
          : r.type === "thread.published"
            ? "published"
            : r.parentId
              ? "replied"
              : "posted",
  }));
}
type Fact = Awaited<ReturnType<typeof activity>>[number];
export async function describeEvents(ctx: CommandContext, facts: Fact[]) {
  const ids = [
    ...new Set(
      facts.flatMap((e) =>
        e.threadId && e.action !== "deleted" && e.action !== "updated context"
          ? [e.threadId]
          : [],
      ),
    ),
  ];
  const posts = ids.length
    ? await ctx.db
        .select({
          id: threads.id,
          channelId: threads.channelId,
          body: threads.body,
          title: sql<
            string | null
          >`coalesce(${projectPulls.title},${projectIssues.title})`,
          issueNumber: projectIssues.number,
          pullNumber: projectPulls.number,
          projectIdentifier: projects.identifier,
        })
        .from(threads)
        .innerJoin(channels, eq(channels.id, threads.channelId))
        .leftJoin(projects, eq(projects.id, channels.projectId))
        .leftJoin(
          projectIssues,
          and(
            eq(projectIssues.threadId, threads.id),
            eq(projectIssues.projectId, channels.projectId),
          ),
        )
        .leftJoin(
          projectPulls,
          and(
            eq(projectPulls.threadId, threads.id),
            eq(projectPulls.projectId, channels.projectId),
          ),
        )
        .where(
          and(
            inArray(threads.id, ids),
            eq(channels.workspaceId, ctx.actor.workspaceId),
            isNull(threads.deletedAt),
            publicTree,
            visiblePost(ctx.actor.memberId),
          ),
        )
    : [];
  const attachmentPosts = posts
    .filter((p) => p.body.includes("attachment://"))
    .map((p) => p.id);
  const metadata = {
    id: attachments.id,
    name: attachments.name,
    preview: attachments.preview,
  };
  const ready = and(
    eq(attachments.workspaceId, ctx.actor.workspaceId),
    eq(attachments.ready, true),
  );
  const files = attachmentPosts.length
    ? await ctx.db
        .select({ ...metadata, postId: attachments.threadId })
        .from(attachments)
        .where(and(ready, inArray(attachments.threadId, attachmentPosts)))
        .unionAll(
          ctx.db
            .select({ ...metadata, postId: attachmentRefs.postId })
            .from(attachmentRefs)
            .innerJoin(
              attachments,
              eq(attachments.id, attachmentRefs.attachmentId),
            )
            .where(and(ready, inArray(attachmentRefs.postId, attachmentPosts))),
        )
    : [];
  const fileKey = (postId: string | null, attachmentId: string) =>
    JSON.stringify([postId, attachmentId]);
  const references = new Map(
    files.map((file) => [fileKey(file.postId, file.id), file]),
  );
  const snippets = new Map<
    string,
    {
      channelId: string;
      title: string | null;
      titlePrefix: string | null;
      preview: string;
    }
  >();
  // 01 D-45: rewrite conversation links before the body becomes plain text.
  const previews = await rewriteConversationLinksForPreview(
    ctx,
    posts.map((p) => p.body),
  );
  for (const p of posts) {
    // 04 8-3: an Issue or a pull request line starts with its type and number.
    const titlePrefix =
      p.pullNumber !== null
        ? `pull request #${p.pullNumber}`
        : p.issueNumber !== null && p.projectIdentifier
          ? `issue ${issueIdentifier(p.projectIdentifier, p.issueNumber)}`
          : null;
    snippets.set(p.id, {
      channelId: p.channelId,
      title: p.title,
      titlePrefix: p.title ? titlePrefix : null,
      preview: firstLine(previews.get(p.body) ?? p.body, (id) =>
        references.get(fileKey(p.id, id)),
      ),
    });
  }
  return facts.map((e) => {
    const post =
      e.threadId && e.action !== "deleted" && e.action !== "updated context"
        ? snippets.get(e.threadId)
        : undefined;
    const visible = post?.channelId === e.channelId ? post : undefined;
    return {
      ...e,
      preview: visible?.preview ?? "",
      title: visible?.title ?? null,
      titlePrefix: visible?.titlePrefix ?? null,
    };
  });
}
export type Activity = Awaited<ReturnType<typeof describeEvents>>[number];
export async function cachedChannel(ctx: CommandContext, scope: Channel[]) {
  const id = scope[0]?.id;
  if (!id) return null;
  const [row] = await ctx.db
    .select()
    .from(channelContexts)
    .where(eq(channelContexts.channelId, id));
  if (!row?.sourceIds.length) return row ?? null;
  const [live] = await ctx.db
    .select({ n: sql<number>`count(*)::int` })
    .from(threads)
    .where(
      and(
        inArray(
          threads.channelId,
          scope.map((c) => c.id),
        ),
        sql`${threads.id}=any(array(select jsonb_array_elements_text(${JSON.stringify(row.sourceIds)}::jsonb)))`,
        publicTree,
        isNull(threads.deletedAt),
      ),
    );
  return live?.n === row.sourceIds.length ? row : null;
}

export async function changedIds(
  ctx: CommandContext,
  after: number,
  until: number,
  posts: Map<string, Post>,
) {
  if (!posts.size) return new Set<string>();
  const allowed = [...posts.keys()];
  const rows = await ctx.db
    .selectDistinct({ id: sql<string>`${events.payload}->>'threadId'` })
    .from(events)
    .where(
      and(
        eq(events.workspaceId, ctx.actor.workspaceId),
        gt(events.sequence, after),
        lte(events.sequence, until),
        inArray(events.type, [
          "thread.created",
          "thread.published",
          "thread.updated",
          "thread.deleted",
        ]),
        sql`(${events.audience}->>'type' in ('channel','thread') or (${events.audience}->>'type'='member' and ${events.audience}->>'id'=${ctx.actor.memberId}))`,
        sql`${events.payload}->>'threadId' in(select jsonb_array_elements_text(${JSON.stringify(allowed)}::jsonb))`,
      ),
    );
  return new Set(rows.map((r) => r.id));
}
