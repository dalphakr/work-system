import { members } from "@work-system/db/schema/account";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelMembers,
  notifications,
  threadFollows,
  threadMentions,
  threadReactions,
  threads,
} from "@work-system/db/schema/conversations";
import type {
  ConversationNotificationEvent,
  TeamMention,
} from "@work-system/protocol/conversations";
import type { githubAuthor } from "@work-system/protocol/github-author";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as plainText } from "mdast-util-to-string";
import type { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { actingAgentName } from "../agent-runs/acting-agent.ts";
import {
  saveTeamMentions,
  teamKey,
  teamMemberIds,
} from "../projects/github-teams.ts";
import { direct, findThread, requireChannel, type Thread } from "./access.ts";
import { bindAgentMentions } from "./agent-mention-request.ts";
import {
  authenticatedCloudAgent,
  requestCloudAgentMentions,
} from "./cloud-agent-access.ts";
import { mentionable } from "./people.ts";

// GitHub's team mention: @{organization login}/{team slug} (01 M-06).
const teamMentionPattern =
  /(?<![\w@./-])@([A-Za-z\d](?:[A-Za-z\d-]{0,38}))\/([\w-]+)/gu;

export function markdownText(body: string) {
  const tree = fromMarkdown(body);
  const mentions = new Set<string>();
  const agents = new Set<string>();
  const teams = new Map<string, TeamMention>();
  function walk(
    node:
      | ReturnType<typeof fromMarkdown>
      | ReturnType<typeof fromMarkdown>["children"][number],
    inLink: boolean,
  ) {
    if (
      node.type === "link" &&
      node.url.startsWith("member://") &&
      plainText(node).startsWith("@")
    )
      mentions.add(node.url.slice(9));
    // A cloud Agent is mentioned by its stable ID: [@alias](agent://{id}).
    if (
      node.type === "link" &&
      node.url.startsWith("agent://") &&
      plainText(node).startsWith("@")
    )
      agents.add(node.url.slice(8));
    // Code keeps the text literal (01 M-03), so only plain text is read.
    if (node.type === "text" && !inLink)
      for (const [, organization, slug] of node.value.matchAll(
        teamMentionPattern,
      ))
        if (organization && slug) {
          const team = { organization, slug };
          teams.set(teamKey(team), team);
        }
    if ("children" in node)
      for (const child of node.children)
        walk(child, inLink || node.type === "link");
  }
  walk(tree, false);
  return {
    text: tree.children
      .filter((child) => child.type !== "definition")
      .map((child) => plainText(child))
      .join("\n"),
    mentions,
    agents,
    teams: [...teams.values()],
  };
}
export async function setFollow(
  ctx: CommandContext,
  threadId: string,
  userId: string,
  following: boolean,
) {
  await ctx.db
    .insert(threadFollows)
    .values({ threadId, userId, following })
    .onConflictDoUpdate({
      target: [threadFollows.userId, threadFollows.threadId],
      set: { following },
    });
}
export type DataNoticeTarget = {
  rdbId: string;
  schemaName?: string;
};

export type StoredNotificationEvent = ConversationNotificationEvent & {
  activityId?: string;
  githubActor?: z.infer<typeof githubAuthor>;
  dataTargets?: DataNoticeTarget[];
};

type NoticeType = typeof notifications.$inferSelect.type;

// 05 NT-02's table, highest first.
const ranking: NoticeType[] = [
  "mention",
  "dm",
  "pr_reviewed",
  "review_requested",
  "reply",
  "issue_assigned",
  "pr_activity",
  "thread_activity",
  "issue_status_changed",
  "channel_thread",
  "agent_run",
  "reaction",
  "share",
];

/**
 * One notice per member and event, of the highest type (05 NT-03). A command
 * or a sync runs in one transaction, so its notices share now(). `eventThreads`
 * are the event's other threads, like the PR of an Issue status change.
 * `skipNotified` keeps a creation row off anyone the new post already told
 * (NT-10).
 */
export async function notifyOnce(
  ctx: CommandContext,
  thread: Thread,
  userId: string,
  type: NoticeType,
  detail: string | StoredNotificationEvent = "",
  options: {
    source?: { actorId: string | null };
    eventThreads?: string[];
    skipNotified?: boolean;
    mentionOrigin?: "edit" | "post";
  } = {},
) {
  const prior = await ctx.db
    .select({ id: notifications.id, type: notifications.type })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        inArray(notifications.threadId, [
          thread.id,
          ...(options.eventThreads ?? []),
        ]),
        // Bound dedup to notices inserted in this exact SQL transaction
        // (immune to subtransaction xmin after SAVEPOINT and same-ms commands).
        sql`${notifications.id} = any(string_to_array(coalesce(nullif(current_setting('work_system.notice_ids', true), ''), ''), ','))`,
      ),
    );
  if (
    prior.length &&
    (options.skipNotified ||
      prior.some((p) => ranking.indexOf(p.type) <= ranking.indexOf(type)))
  )
    return;
  if (prior.length)
    await ctx.db.delete(notifications).where(
      inArray(
        notifications.id,
        prior.map((p) => p.id),
      ),
    );
  await notify(
    ctx,
    thread,
    userId,
    type,
    detail,
    options.source,
    options.mentionOrigin,
  );
}

export async function notify(
  ctx: CommandContext,
  thread: Thread,
  userId: string,
  type: NoticeType,
  detail: string | StoredNotificationEvent = "",
  source?: { actorId: string | null },
  mentionOrigin?: "edit" | "post",
) {
  // An action a member allowed on a cloud Agent's request card is the Agent's
  // (P-269). The member who allowed it already knows, so they aren't told.
  const allowed = source ? undefined : ctx.onBehalfOfCloudAgent;
  if (allowed && userId === ctx.actor.memberId) return;
  const [connector] = allowed
    ? await ctx.db
        .select({ memberId: cloudAgents.memberId })
        .from(cloudAgents)
        .where(eq(cloudAgents.id, allowed.id))
    : [];
  const actorId = source
    ? source.actorId
    : (connector?.memberId ?? ctx.actor.memberId);
  // A cloud Agent's post, reaction or share notifies the member who connected
  // it like anyone else (P-249): the member didn't do it.
  const actorCloudAgentId = source
    ? undefined
    : (allowed?.id ?? (await authenticatedCloudAgent(ctx)));
  if (
    (userId === actorId &&
      type !== "agent_run" &&
      !(thread.authorCloudAgentId && !source) &&
      !actorCloudAgentId) ||
    (thread.isPrivate && userId !== thread.authorId)
  )
    return;
  const [member] = await ctx.db
    .select({ role: members.role })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.id, userId),
        eq(members.active, true),
      ),
    );
  if (!member) return;
  if (
    !(await findThread(
      {
        ...ctx,
        actor: {
          memberId: userId,
          workspaceId: ctx.actor.workspaceId,
          role: member.role,
        },
      },
      thread.id,
    ))
  )
    return;
  const noticeId = crypto.randomUUID();
  await ctx.db.insert(notifications).values({
    id: noticeId,
    userId,
    actorId,
    threadId: thread.id,
    type,
    detail: typeof detail === "string" ? detail : "",
    eventData: mentionOrigin
      ? {
          mentionOrigin,
          ...(typeof detail !== "string" &&
            detail.type === "mention" &&
            detail.team && { team: detail.team }),
        }
      : typeof detail === "string"
        ? null
        : detail,
    actorAgent: source
      ? null
      : (allowed?.alias ??
        (await actingAgentName(ctx)) ??
        (thread.authorId === ctx.actor.memberId ? thread.authorAgent : null)),
    actorCloudAgentId,
  });
  await ctx.db.execute(
    sql`select set_config('work_system.notice_ids', concat_ws(',', nullif(current_setting('work_system.notice_ids', true), ''), ${noticeId}::text), true)`,
  );
  // The target can lose project access before reconnecting. Re-read notices with current ACLs.
  await ctx.emit("notification.created", {}, { type: "member", id: userId });
}
export async function onPost(
  ctx: CommandContext,
  thread: Thread,
  action: "created" | "edited" | "published",
  importedChannel?: Awaited<ReturnType<typeof requireChannel>>,
  dedupEventThreads?: string[],
) {
  if (thread.type === "activity" || thread.deletedAt) return;
  if (
    ctx.resolveAgentMentions &&
    !importedChannel &&
    !thread.isPrivate &&
    thread.type === "thread" &&
    !thread.agentPostKind &&
    !thread.authorAgent &&
    !ctx.actor.agentId &&
    thread.authorId === ctx.actor.memberId
  ) {
    await bindAgentMentions(
      ctx,
      thread,
      await ctx.resolveAgentMentions({
        id: thread.id,
        channelId: thread.channelId,
        body: thread.body,
      }),
    );
  }
  // A cloud Agent's post doesn't make the member who connected it follow.
  const humanAuthor =
    thread.authorId && !importedChannel && !thread.authorCloudAgentId
      ? thread.authorId
      : null;
  if (action !== "edited" && humanAuthor)
    await setFollow(ctx, thread.id, humanAuthor, true);
  const body = importedChannel ? null : markdownText(thread.body);
  const teams = body
    ? await saveTeamMentions(ctx, thread.id, body.teams)
    : { current: [], added: [] };
  if (thread.isPrivate) return;
  const channel =
    importedChannel ?? (await requireChannel(ctx, thread.channelId));
  if (body)
    await requestCloudAgentMentions(ctx, thread, channel, body.agents, action);
  let people = await mentionable(ctx, channel);
  // 05 NT-05, 08 DR-21: members who cannot read a data review comment's RDB
  // never receive mentions, follows or notifications from it or its replies.
  if (thread.dataReviewRdbId) {
    const readers = await ctx.db.execute<{ member_id: string }>(
      sql`select member_id from work_system_internal.data_review_readers where workspace_id = ${thread.dataReviewRdbId}::uuid`,
    );
    const allowed = new Set(readers.map((row) => row.member_id));
    people = people.filter((person) => allowed.has(person.id));
  }
  const mentions = body?.mentions ?? new Set<string>();
  const previous = await ctx.db
    .select()
    .from(threadMentions)
    .where(eq(threadMentions.threadId, thread.id));
  const tagged = people.filter((person) => mentions.has(person.id));
  const fresh = tagged.filter(
    (person) => !previous.some((t) => t.userId === person.id),
  );
  await ctx.db
    .delete(threadMentions)
    .where(eq(threadMentions.threadId, thread.id));
  if (tagged.length)
    await ctx.db
      .insert(threadMentions)
      .values(tagged.map((m) => ({ threadId: thread.id, userId: m.id })));
  const reasons = new Map<string, typeof notifications.$inferSelect.type>();
  if (action !== "edited") {
    const joined = await ctx.db
      .select()
      .from(channelMembers)
      .where(eq(channelMembers.channelId, channel.id));
    if (!direct(channel) && (!thread.parentThreadId || thread.sendToChannel))
      for (const m of joined)
        if (m.notificationLevel === "all")
          reasons.set(m.userId, "channel_thread");
    if (thread.parentThreadId) {
      if (humanAuthor)
        await setFollow(ctx, thread.parentThreadId, humanAuthor, true);
      const follow = await ctx.db
        .select()
        .from(threadFollows)
        .where(inArray(threadFollows.threadId, thread.path));
      for (const person of people) {
        const value = thread.path.findLast((id) =>
          follow.some((f) => f.threadId === id && f.userId === person.id),
        );
        if (
          follow.some(
            (f) =>
              f.userId === person.id && f.threadId === value && f.following,
          )
        )
          reasons.set(person.id, "thread_activity");
      }
      const [parent] = await ctx.db
        .select({ author: threads.authorId })
        .from(threads)
        .where(eq(threads.id, thread.parentThreadId));
      if (parent?.author && reasons.get(parent.author) === "thread_activity")
        reasons.set(parent.author, "reply");
    } else if (direct(channel)) {
      for (const m of joined) {
        await setFollow(ctx, thread.id, m.userId, true);
        reasons.set(m.userId, "dm");
      }
    }
  }
  for (const person of fresh) {
    await setFollow(ctx, thread.id, person.id, true);
    reasons.set(person.id, "mention");
  }
  // Team members get one mention notice, and a direct mention in the same
  // post replaces it (05 NT-18). A publish notifies every recorded team.
  const mentionedTeam = new Map<string, TeamMention>();
  for (const team of action === "edited" ? teams.added : teams.current) {
    const memberIds = new Set(await teamMemberIds(ctx, team));
    for (const person of people)
      if (
        memberIds.has(person.id) &&
        !mentions.has(person.id) &&
        !mentionedTeam.has(person.id)
      ) {
        mentionedTeam.set(person.id, team);
        await setFollow(ctx, thread.id, person.id, true);
        reasons.set(person.id, "mention");
      }
  }
  const muted = direct(channel)
    ? new Set(
        (
          await ctx.db
            .select({ id: channelMembers.userId })
            .from(channelMembers)
            .where(
              and(
                eq(channelMembers.channelId, channel.id),
                eq(channelMembers.notificationLevel, "muted"),
              ),
            )
        ).map((m) => m.id),
      )
    : new Set<string>();
  for (const person of people) {
    const reason = reasons.get(person.id);
    if (muted.has(person.id) && reason !== "mention") continue;
    const team = mentionedTeam.get(person.id);
    if (reason) {
      const detail = team
        ? { type: "mention" as const, location: "", team }
        : "";
      const source = importedChannel ? { actorId: thread.authorId } : undefined;
      const mentionOrigin =
        reason === "mention"
          ? action === "edited"
            ? ("edit" as const)
            : ("post" as const)
          : undefined;
      if (dedupEventThreads?.length)
        await notifyOnce(ctx, thread, person.id, reason, detail, {
          source,
          eventThreads: dedupEventThreads,
          mentionOrigin,
        });
      else
        await notify(
          ctx,
          thread,
          person.id,
          reason,
          detail,
          source,
          mentionOrigin,
        );
    }
  }
}

export async function reactionNotice(ctx: CommandContext, thread: Thread) {
  const actorCloudAgentId = await authenticatedCloudAgent(ctx);
  if (
    !thread.authorId ||
    thread.isPrivate ||
    (thread.authorId === ctx.actor.memberId && !actorCloudAgentId)
  )
    return;
  const reactions = await ctx.db
    .select()
    .from(threadReactions)
    .where(
      and(
        eq(threadReactions.threadId, thread.id),
        ne(threadReactions.userId, thread.authorId),
      ),
    );
  const [current] = await ctx.db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.threadId, thread.id),
        eq(notifications.userId, thread.authorId),
        eq(notifications.type, "reaction"),
        eq(notifications.read, false),
      ),
    );
  if (!reactions.length) {
    if (current)
      await ctx.db
        .delete(notifications)
        .where(eq(notifications.id, current.id));
  } else {
    const detail = [...new Set(reactions.map((r) => r.emoji))].join(" ");
    if (!current)
      await notify(ctx, thread, thread.authorId, "reaction", detail);
    else
      await ctx.db
        .update(notifications)
        .set({
          detail,
          createdAt: new Date().toISOString(),
          actorId: ctx.actor.memberId,
          actorAgent: await actingAgentName(ctx),
          actorCloudAgentId: actorCloudAgentId ?? null,
        })
        .where(eq(notifications.id, current.id));
  }
  if (current)
    await ctx.emit(
      "notification.updated",
      {},
      { type: "member", id: thread.authorId },
    );
}
