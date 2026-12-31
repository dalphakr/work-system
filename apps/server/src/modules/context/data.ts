import { events, user, workspaces } from "@work-system/db/schema/account";
import { contextBindings } from "@work-system/db/schema/agent-context-access";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import {
  attachmentRefs,
  attachments,
  channels,
  threads,
  transcriptTurns,
} from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { issueIdentifier } from "@work-system/protocol/projects";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  sql,
} from "drizzle-orm";
import type { CommandContext } from "../../registry.js";
import { unavailableAnswerIds } from "../agent-runs/context-access.ts";
import { requested, type SourcePolicy } from "../agent-runs/context-sources.ts";
import {
  type Channel,
  findThread,
  sharedBranch,
  visiblePost,
} from "../conversations/access.js";
import { projectFolderMains } from "../conversations/folder-main.ts";
import { transcriptByline } from "../conversations/transcript-views.ts";
import { cachedChannel as validatedChannel } from "./channel-cache.ts";
import { type LinkRange, neutralMarkdown } from "./conversation-content.ts";
import { projectLinks } from "./excerpt-links.ts";
import { linkPreview } from "./link-preview.ts";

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
const publicTree = sql<boolean>`${threads.dataReviewRdbId} is null and not ${threads.isPrivate} and not exists (select 1 from ${threads} a where a.id=any(${threads.path}) and (a.is_private or a.data_review_rdb_id is not null))`;
// The same display scope must apply to links and to posts behind an Agent
// answer, even when the member can read their private drafts on desktop.
// liveVersions and channelVersions still enforce all normal access checks.
export function sharedThreadPolicy(
  ctx: CommandContext,
  excludePrivateThreads?: boolean,
): SourcePolicy | undefined {
  if (
    !excludePrivateThreads ||
    ctx.authenticatedMentionAgent ||
    ctx.onBehalfOfCloudAgent
  )
    return;
  const policy: SourcePolicy = async (source) =>
    !!(await findThread(ctx, source.id, true));
  policy.batch = async (ids) => {
    const rows = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(and(requested(ids), sharedBranch(true)));
    return new Set(rows.map((row) => row.id));
  };
  policy.channels = async (ids) => new Set(ids);
  return policy;
}

export async function loadPosts(
  ctx: CommandContext,
  channel: Channel,
  filter: {
    rootIds?: string[];
    publicOnly?: boolean;
    ids?: string[];
    excludePrivateThreads?: boolean;
    policy?: SourcePolicy;
  } = {},
) {
  const loaded = await ctx.db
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
      syncRevision: threads.syncRevision,
      dataReviewRdbId: threads.dataReviewRdbId,
      authorId: threads.authorId,
      author: transcriptByline,
      agent: threads.authorAgent,
      cloudAgentId: threads.authorCloudAgentId,
      kind: threads.agentPostKind,
      type: threads.type,
      public: publicTree,
      isPrivate: threads.isPrivate,
      issueTitle: projectIssues.title,
      issueStatus: projectIssues.status,
      issueNumber: projectIssues.number,
      prTitle: projectPulls.title,
      prState: projectPulls.state,
      prNumber: projectPulls.number,
    })
    .from(threads)
    .leftJoin(user, eq(user.id, threads.authorId))
    .leftJoin(transcriptTurns, eq(transcriptTurns.threadId, threads.id))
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
  // A published answer can still quote content from another channel. Its
  // public visibility in the UI does not make it reusable in workspace memory.
  const rows = loaded.map(({ cloudAgentId: _, isPrivate, ...row }) => ({
    ...row,
    ...(isPrivate &&
      row.authorId === ctx.actor.memberId && { viewerPrivate: true }),
  }));
  const answers = loaded
    .filter((p) => p.agent || p.kind === "answer" || p.cloudAgentId)
    .map((p) => p.id);
  if (!answers.length) return rows;
  const restricted = await unavailableAnswerIds(ctx, answers, "public");
  if (filter.publicOnly) return rows.filter((p) => !restricted.has(p.id));
  const denied = await unavailableAnswerIds(ctx, answers, filter.policy);
  return rows
    .filter((p) => !denied.has(p.id))
    .map((p) =>
      restricted.has(p.id)
        ? { ...p, protectedPublic: p.public, public: false }
        : p,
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
export async function ownAgentPosts(
  ctx: CommandContext,
  channelId: string,
  agentId: string,
  after: number,
) {
  const rows = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.channelId, channelId),
        eq(threads.authorId, ctx.actor.memberId),
        eq(threads.authorAgent, agentId),
        visiblePost(ctx.actor.memberId),
        ctx.pluginPosts,
        sql`greatest(${threads.createdAt},${threads.publishedAt},${threads.editedAt}) >= ${new Date(after).toISOString()}::timestamptz`,
      ),
    );
  return rows.map((r) => r.id);
}

export async function replayExclusions(
  ctx: CommandContext,
  channelId: string,
  ids: string[],
  branches: string[] = [],
) {
  const excluded = new Set([...ids, ...branches]);
  if (!excluded.size) return excluded;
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
        sql`(${inArray(threads.id, [...excluded])} or ${threads.path} && array(select jsonb_array_elements_text(${JSON.stringify([...excluded])}::jsonb)))`,
      ),
    );
  const closed = new Set(branches);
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
      r.path.some((id) => closed.has(id)) ||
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
  plannedRootId?: string,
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
    ctx.pluginPosts,
    excluded?.size
      ? sql`${threads.id} <> all(array(select jsonb_array_elements_text(${JSON.stringify([...excluded])}::jsonb)))`
      : undefined,
    // Filter before the 200-event window. A busy planned discussion must
    // neither hide unrelated channel updates nor duplicate its own posts.
    plannedRootId ? sql`${threads.rootId} <> ${plannedRootId}` : undefined,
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
  const window = and(
    eq(events.workspaceId, ctx.actor.workspaceId),
    gt(events.sequence, after),
    lte(events.sequence, until),
    sql`${events.audience}->>'type' in ('channel','thread') and ${eventChannel} in ${ids}`,
    terms,
  );
  const join = sql`${threads.id}=${events.payload}->>'threadId'`;
  const q = ctx.db
    .select({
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
    .leftJoin(threads, join)
    .leftJoin(user, eq(user.id, threads.authorId))
    .where(window)
    .orderBy(desc(events.sequence));
  const rows = await (limit ? q.limit(limit + 1) : q);
  let older = 0;
  if (limit && rows.length > limit) {
    rows.pop();
    const oldest = rows.at(-1);
    if (!oldest) return [];
    // Count only events the viewer could have received. SQL groups ordinary
    // activity into one number and returns only candidate assistant IDs for
    // the same live authorization used for snippets. No older body is loaded.
    const guarded = sql<string | null>`case when
      ${threads.authorAgent} is not null or ${threads.authorCloudAgentId} is not null
      or ${threads.agentPostKind} = 'answer'
      or exists (select from ${agentRuns} r where r.answer_id=${threads.id} and not r.retired)
      or exists (select from ${contextBindings} b where b.answer_id=${threads.id})
      then ${threads.id} end`;
    const counts = await ctx.db
      .select({ id: guarded, count: sql<number>`count(*)::integer` })
      .from(events)
      .leftJoin(threads, join)
      .where(and(window, lt(events.sequence, oldest.sequence)))
      .groupBy(guarded);
    const denied = await unavailableAnswerIds(
      ctx,
      counts.flatMap((row) => (row.id ? [row.id] : [])),
      "public",
    );
    for (const { id, count } of counts)
      if (!id || !denied.has(id)) older += count;
  }
  return rows.reverse().map((r) => ({
    total: rows.length + older,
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
export async function describeEvents(
  ctx: CommandContext,
  source: Fact[],
  live?: Set<string>,
  eventLinks?: Map<number, LinkRange[]>,
  policy?: SourcePolicy,
  excluded?: ReadonlySet<string>,
) {
  const protectedIds = await unavailableAnswerIds(
    ctx,
    [
      ...new Set(
        source.flatMap((e) =>
          [e.threadId, e.parentId].filter((id): id is string => !!id),
        ),
      ),
    ],
    "public",
  );
  const facts = source.filter(
    (e) => !e.threadId || !protectedIds.has(e.threadId),
  );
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
            ctx.pluginPosts,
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
      links: LinkRange[];
    }
  >();
  // 01 D-45: rewrite conversation links before the body becomes plain text.
  const project = await projectLinks(
    ctx,
    posts.flatMap((p) => [p.body, p.title ?? ""]),
    policy,
    excluded,
  );
  for (const p of posts) {
    // 04 8-3: an Issue or a pull request line starts with its type and number.
    const titlePrefix =
      p.pullNumber !== null
        ? `pull request #${p.pullNumber}`
        : p.issueNumber !== null && p.projectIdentifier
          ? `issue ${issueIdentifier(p.projectIdentifier, p.issueNumber)}`
          : null;
    const title = p.title ? project(p.title) : undefined;
    const { preview, links } = linkPreview(project(p.body), (id) =>
      references.get(fileKey(p.id, id)),
    );
    snippets.set(p.id, {
      channelId: p.channelId,
      title: title?.text ?? null,
      titlePrefix: title?.text ? titlePrefix : null,
      preview,
      links: [...links, ...(title?.links ?? [])],
    });
  }
  return facts.map((e) => {
    const post =
      e.threadId && e.action !== "deleted" && e.action !== "updated context"
        ? snippets.get(e.threadId)
        : undefined;
    const visible = post?.channelId === e.channelId ? post : undefined;
    if (visible && e.threadId) live?.add(e.threadId);
    if (visible?.links.length) eventLinks?.set(e.sequence, visible.links);
    return {
      ...e,
      parentId:
        e.parentId &&
        (protectedIds.has(e.parentId) || excluded?.has(e.parentId))
          ? null
          : e.parentId,
      preview: visible?.preview ?? "",
      title: visible?.title ?? null,
      titlePrefix: visible?.titlePrefix ?? null,
    };
  });
}
export type Activity = Awaited<ReturnType<typeof describeEvents>>[number];
// Device exports are reusable outside this command. An editor's permissions
// must not become an offline reader's authorization to reuse a link label.
export async function cachedChannel(ctx: CommandContext, scope: Channel[]) {
  const saved = await validatedChannel(ctx, scope);
  if (!saved) return null;
  return { ...saved, summary: neutralMarkdown(saved.summary) };
}
