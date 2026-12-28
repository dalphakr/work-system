import { threads } from "@work-system/db/schema/conversations";
import { pluginThreadOrigins } from "@work-system/db/schema/plugins";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { delegatedRead } from "../../delegated-posts.ts";
import { CommandError, type Registry } from "../../registry.ts";
import { indexThreadBody } from "../../thread-body-parts.ts";
import { postingParent } from "../agent-runs/posting-parent.ts";
import {
  nearestAiRootId,
  saveSideHistory,
  verifySideReplay,
} from "../agent-runs/side-history.ts";
import { promptOrigin } from "../plugins/prompt-origin.ts";
import { bindPluginWidgetResults } from "../plugins/widget-results.ts";
import {
  denied,
  emitThread,
  missing,
  requireChannel,
  requireThread,
  visibleChannel,
  visiblePost,
} from "./access.ts";
import { onPost } from "./activity.ts";
import { bindAttachments } from "./attachments.ts";
import { postThread, requireEditablePost } from "./threads.ts";

const localPostId = z.uuidv7();

function legacyAuthoredAt(id: string) {
  if (!localPostId.safeParse(id).success) return undefined;
  const milliseconds = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
  const authoredAt = new Date(milliseconds);
  return authoredAt.getUTCFullYear() <= 9999
    ? authoredAt.toISOString()
    : undefined;
}

export function registerPrivateSync(registry: Registry) {
  registry.register(c.listAgentRoots, async (_, ctx) => {
    const candidates = await ctx.db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.authorId, ctx.actor.memberId),
          eq(threads.agentPostKind, "thread"),
          visiblePost(ctx.actor.memberId),
          isNull(threads.deletedAt),
        ),
      )
      .orderBy(desc(threads.createdAt));
    const found = [];
    const rooms = new Map<string, Awaited<ReturnType<typeof visibleChannel>>>();
    for (const row of candidates) {
      if (!rooms.has(row.channelId))
        rooms.set(
          row.channelId,
          await visibleChannel(ctx.db, ctx.actor, row.channelId),
        );
      const channel = rooms.get(row.channelId);
      if (!channel) continue;
      delegatedRead(ctx)?.record(row.id, row.body);
      found.push({
        id: row.id,
        channelId: row.channelId,
        projectId: channel.projectId,
        body: row.body,
        createdAt: row.publishedAt ?? row.createdAt,
      });
    }
    return { threads: found };
  });
  registry.register(c.syncPrivate, async (input, ctx) => {
    if (
      (input.expectedMemberId &&
        input.expectedMemberId !== ctx.actor.memberId) ||
      (input.expectedWorkspaceId &&
        input.expectedWorkspaceId !== ctx.actor.workspaceId)
    )
      denied("Sign in with the account that owns this Agent.");
    if (
      input.side &&
      (input.kind !== "thread" ||
        !input.parentThreadId ||
        !input.body.trim() ||
        ctx.actor.agentId)
    )
      throw new CommandError(
        "invalid_input",
        "A side conversation needs its own prompt and parent.",
      );
    if (
      input.fillEmptyBody &&
      (input.kind !== "thread" ||
        input.side ||
        !input.body.trim() ||
        ctx.actor.agentId)
    )
      throw new CommandError("invalid_input", "Choose an AI thread body.");
    await requireChannel(ctx, input.channelId, true);
    if (input.aiThreadId && (input.kind === "thread" || !input.parentThreadId))
      throw new CommandError(
        "invalid_input",
        "Specify the AI root only for its replies.",
      );
    if (input.parentThreadId && input.kind !== "thread") {
      const rootId =
        input.aiThreadId ?? (await nearestAiRootId(ctx, input.parentThreadId));
      if (rootId) {
        const root = await requireThread(ctx, rootId, "author");
        if (
          root.channelId !== input.channelId ||
          (input.aiThreadId && root.agentPostKind !== "thread")
        )
          missing();
        await postingParent(ctx, root, input.parentThreadId);
      }
    }
    // A row lock cannot protect the first delivery while the ID does not yet exist.
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${input.id}, 0))`,
    );
    const [existing] = await ctx.db
      .select()
      .from(threads)
      .where(eq(threads.id, input.id))
      .for("update");
    const origin = await promptOrigin(ctx, input, existing);
    if (!existing) {
      const child = await postThread(ctx, {
        ...input,
        isPrivate: true,
        agentPostKind: input.kind,
        authorAgent: input.agentName,
        syncRevision: input.revision,
        createdAt: input.createdAt ?? legacyAuthoredAt(input.id),
      });
      if (origin) await ctx.db.insert(pluginThreadOrigins).values(origin);
      if (input.side) await saveSideHistory(ctx, child, input.side);
      return {
        id: input.id,
        revision: input.revision,
        ...(input.fillEmptyBody && { body: child.body }),
      };
    }
    if (
      existing.authorId !== ctx.actor.memberId ||
      existing.channelId !== input.channelId ||
      existing.parentThreadId !== (input.parentThreadId ?? null)
    )
      missing();
    await requireThread(ctx, input.id, "author");
    if (input.side) await verifySideReplay(ctx, input.id, input.side);
    if (
      existing.agentPostKind === input.kind &&
      existing.syncRevision >= input.revision
    )
      return {
        id: input.id,
        revision: existing.syncRevision,
        ...(input.fillEmptyBody && { body: existing.body }),
      };
    // Publishing the member's edit can beat an already queued fallback.
    if (
      input.fillEmptyBody &&
      existing.agentPostKind === input.kind &&
      !existing.isPrivate &&
      existing.body.trim()
    )
      return { id: input.id, revision: input.revision, body: existing.body };
    // 04 13-8: an edit made on this device while another device published the
    // thread is settled by edit time like any other edit. An upload without
    // its edit time comes from a device before 13-8 and cannot be ordered.
    const published = !existing.isPrivate;
    if (
      (published && !input.changedAt) ||
      existing.sendToChannel ||
      existing.agentPostKind !== input.kind
    )
      throw new CommandError(
        "conflict",
        "This post is no longer available for private synchronization.",
        409,
      );
    // The first run's fallback may arrive after a tool or member edit.
    const body =
      input.fillEmptyBody && existing.body.trim() ? existing.body : input.body;
    // 04 13-8: a member edit made after the device wrote this text keeps the
    // edited body. The device takes it from the acknowledgment.
    if (
      input.changedAt &&
      existing.bodyEditedAt &&
      Date.parse(existing.bodyEditedAt) > Date.parse(input.changedAt)
    ) {
      await ctx.db
        .update(threads)
        .set({ syncRevision: input.revision })
        .where(eq(threads.id, input.id));
      return { id: input.id, revision: input.revision, body: existing.body };
    }
    // After conversion the review editor owns the body. A queued AI fallback
    // can still acknowledge the root text without replacing that review.
    if (!input.fillEmptyBody || body !== existing.body)
      await requireEditablePost(ctx, existing);
    const publishedEdit = published && body !== existing.body;
    if (publishedEdit) {
      const { syncEditedThreadToGitHub } = await import(
        "../projects/github-writeback.ts"
      );
      await syncEditedThreadToGitHub(ctx, existing, body);
    }
    const [updated] = await ctx.db
      .update(threads)
      .set({
        body,
        syncRevision: input.revision,
        // Another device's upload compares against the time this text was written.
        ...(input.changedAt &&
          body !== existing.body && { bodyEditedAt: input.changedAt }),
        // A published post shows the edit like thread.edit does.
        ...(publishedEdit && {
          editedAt: new Date(
            Math.max(
              Date.now(),
              Date.parse(existing.publishedAt ?? existing.createdAt) + 1,
            ),
          ).toISOString(),
        }),
      })
      .where(eq(threads.id, input.id))
      .returning();
    if (!updated) missing();
    if (!input.fillEmptyBody || updated.body !== existing.body) {
      await indexThreadBody(ctx.db, updated.id, updated.body);
      await bindAttachments(ctx, updated);
      await bindPluginWidgetResults(ctx, updated);
      if (publishedEdit) await onPost(ctx, updated, "edited");
      await emitThread(ctx, updated, "thread.updated");
    }
    return {
      id: input.id,
      revision: input.revision,
      ...(input.fillEmptyBody && { body: updated.body }),
    };
  });
}
