import { members, user } from "@work-system/db/schema/account";
import {
  attachmentRefs,
  attachments,
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { previewText } from "@work-system/markdown/first-line";
import type { DmLatestPost } from "@work-system/protocol/conversations";
import { and, desc, eq, inArray, isNull, ne, type SQL, sql } from "drizzle-orm";
import {
  type Conversation,
  rewriteConversationLinksForPreview,
} from "../../agent-private-links.ts";
import { delegatedRead } from "../../delegated-posts.ts";
import type { CommandContext } from "../../registry.ts";
import {
  direct,
  findThread,
  type Thread,
  visibleChannel,
  visiblePost,
} from "./access.ts";
import { cloudAgentAuthors } from "./cloud-agent-access.ts";

const postedAt = sql`coalesce(${threads.publishedAt}, ${threads.createdAt})`;
// A share of a share shows the first original with words. The chain is
// followed only this far, so a long chain reads `Shared a thread`.
const shareDepth = 10;
const blankBody = sql`btrim(${threads.body}) = ''`;

// 05 DM-24: a public post the viewer can see, excluding activity lines. Deletion is checked separately so
// a deleted post can be compared with the one that replaced it.
function publicPost(viewer: string) {
  return and(
    ne(threads.type, "activity"),
    eq(threads.isPrivate, false),
    sql`not exists (select 1 from ${threads} a where a.id = any(${threads.path}) and a.is_private)`,
    visiblePost(viewer),
  );
}

/** The viewer's latest post in a DM, ordered like 01 UR-01. */
export async function latestPostRow(
  ctx: CommandContext,
  channelId: string,
  scope?: SQL,
): Promise<Thread | undefined> {
  const [post] = await ctx.db
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.channelId, channelId),
        publicPost(ctx.actor.memberId),
        isNull(threads.deletedAt),
        scope,
      ),
    )
    .orderBy(desc(postedAt), desc(threads.createdAt), desc(threads.id))
    .limit(1);
  return post;
}

async function attachmentsOf(ctx: CommandContext, postId: string) {
  const metadata = {
    id: attachments.id,
    name: attachments.name,
    preview: attachments.preview,
  };
  const ready = and(
    eq(attachments.workspaceId, ctx.actor.workspaceId),
    eq(attachments.ready, true),
  );
  const rows = await ctx.db
    .select(metadata)
    .from(attachments)
    .where(and(ready, eq(attachments.threadId, postId)))
    .unionAll(
      ctx.db
        .select(metadata)
        .from(attachmentRefs)
        .innerJoin(attachments, eq(attachments.id, attachmentRefs.attachmentId))
        .where(and(ready, eq(attachmentRefs.postId, postId))),
    );
  return new Map(rows.map((row) => [row.id, row]));
}

// A plugin view reads only its PB-07 range. A channel counts as in range when
// one of its posts is, so a link to an empty channel stays hidden there.
function scopedConversation(ctx: CommandContext, scope: SQL) {
  return async ({ kind, id }: Conversation) => {
    const [row] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          kind === "thread" ? eq(threads.id, id) : eq(threads.channelId, id),
          scope,
        ),
      )
      .limit(1);
    return !!row;
  };
}

// 05 DM-25: plain words for this viewer. Conversation links the viewer can't
// see are relabeled before the Markdown becomes words (01 T-10, D-45).
async function preview(ctx: CommandContext, post: Thread, scope?: SQL) {
  const inScope = scope ? scopedConversation(ctx, scope) : undefined;
  const access = delegatedRead(ctx);
  let source = post;
  access?.record(post.id, post.body);
  for (let depth = 0; !source.body.trim() && source.sourceThreadId; depth++) {
    // A share without added words shows the original only to its readers.
    const original =
      depth < shareDepth
        ? await findThread(ctx, source.sourceThreadId)
        : undefined;
    if (
      !original ||
      original.deletedAt ||
      (inScope && !(await inScope({ kind: "thread", id: original.id })))
    )
      return "Shared a thread";
    await access?.check([original.id]);
    if (access?.hidden(original.id)) return "Shared a thread";
    access?.record(original.id, original.body);
    source = original;
  }
  const previews = await rewriteConversationLinksForPreview(
    ctx,
    [source.body],
    inScope,
  );
  const files = await attachmentsOf(ctx, source.id);
  return previewText(previews.get(source.body) ?? source.body, (id) =>
    files.get(id),
  );
}

export async function latestPostView(
  ctx: CommandContext,
  post: Thread | undefined,
  scope?: SQL,
): Promise<DmLatestPost | null> {
  if (!post) return null;
  const [author] = post.authorId
    ? await ctx.db
        .select({ name: user.name })
        .from(members)
        .innerJoin(user, eq(user.id, members.id))
        .where(
          and(
            eq(members.workspaceId, ctx.actor.workspaceId),
            eq(members.id, post.authorId),
          ),
        )
    : [];
  const cloudAgentAuthor = await cloudAgentAuthors(ctx, [
    post.authorCloudAgentId,
  ]);
  return {
    id: post.id,
    authorId: post.authorId,
    authorName: author?.name ?? post.githubAuthor?.login ?? "",
    ...cloudAgentAuthor(post.authorCloudAgentId, post.authorAgent),
    // A cloud Agent posts under its connector, but the post is the Agent's (P-249).
    mine:
      post.authorId === ctx.actor.memberId &&
      !post.authorAgent &&
      !post.authorCloudAgentId,
    postedAt: new Date(post.publishedAt ?? post.createdAt).toISOString(),
    preview: await preview(ctx, post, scope),
  };
}

const sortKey = (post: Thread) => [
  Date.parse(post.publishedAt ?? post.createdAt),
  Date.parse(post.createdAt),
];

function later(a: Thread, b: Thread) {
  const [aPosted = 0, aCreated = 0] = sortKey(a);
  const [bPosted = 0, bCreated = 0] = sortKey(b);
  return aPosted - bPosted || aCreated - bCreated || a.id.localeCompare(b.id);
}

/**
 * 05 DM-26: after a post changes, tell each participant whose latest post it
 * is now, or was before it was deleted. A share without added words shows
 * its original, so a changed original also updates those shares.
 */
export async function emitDmLatest(ctx: CommandContext, changed: Thread) {
  if (changed.isPrivate || changed.type === "activity") return;
  // Shares without added words, and shares of those, show this post.
  const shown: Thread[] = [];
  let sources = [changed.id];
  for (let depth = 0; depth < shareDepth && sources.length; depth++) {
    const next = await ctx.db
      .select()
      .from(threads)
      .where(
        and(
          inArray(threads.sourceThreadId, sources),
          blankBody,
          isNull(threads.deletedAt),
        ),
      );
    shown.push(...next);
    sources = next.map((share) => share.id);
  }
  for (const post of [changed, ...shown]) {
    const [channel] = await ctx.db
      .select()
      .from(channels)
      .where(eq(channels.id, post.channelId));
    if (!channel || !direct(channel)) continue;
    const participants = await ctx.db
      .select({ id: members.id, role: members.role })
      .from(channelMembers)
      .innerJoin(members, eq(members.id, channelMembers.userId))
      .where(
        and(
          eq(channelMembers.channelId, channel.id),
          eq(members.workspaceId, ctx.actor.workspaceId),
          eq(members.active, true),
        ),
      );
    for (const participant of participants) {
      const reader: CommandContext = {
        ...ctx,
        actor: {
          memberId: participant.id,
          workspaceId: ctx.actor.workspaceId,
          role: participant.role,
        },
      };
      const latest = await latestPostRow(reader, channel.id);
      let affected = latest?.id === post.id;
      // A share card shows a changed original only to the original's
      // readers. Others keep `Shared a thread`, so nothing changed for them.
      // A deleted original turns every card into `Shared a thread`, and its
      // readers can't be told apart any more, so everyone showing it hears.
      if (affected && post.id !== changed.id && !changed.deletedAt) {
        const [readable] = await ctx.db
          .select({ id: threads.id })
          .from(threads)
          .where(and(eq(threads.id, changed.id), publicPost(participant.id)));
        affected =
          !!readable &&
          !!(await visibleChannel(ctx.db, reader.actor, changed.channelId));
      }
      if (!affected && post.deletedAt) {
        const [counted] = await ctx.db
          .select({ id: threads.id })
          .from(threads)
          .where(and(eq(threads.id, post.id), publicPost(participant.id)));
        affected = !!counted && (!latest || later(post, latest) > 0);
      }
      if (affected)
        await ctx.emit(
          "dm.updated",
          {
            channelId: channel.id,
            latestPost: await latestPostView(reader, latest),
          },
          { type: "member", id: participant.id },
        );
    }
  }
}
