import { contextCommands as c } from "@work-system/protocol/context";
import { CommandError, type Registry } from "../../registry.js";
import {
  readThread,
  requireChannel,
  requireThread,
} from "../conversations/access.js";
import {
  assemble,
  channelInfo,
  parts,
  precedingMaterial,
  summaryBylines,
  summaryMarkdown,
} from "./assemble.js";
import { loadPosts, watermark } from "./data.js";
import { dataChannelLocation } from "./location.ts";
import { rememberPreceding } from "./preceding.ts";
import {
  bodySummary,
  covered,
  editSummary,
  editThread,
  refreshChannel,
  resetThread,
  threadSummaries,
} from "./summaries.js";

export function register(registry: Registry) {
  registry.register(c.assemble, (input, ctx) => assemble(ctx, input));
  registry.register(c.getChannel, async ({ channelId }, ctx) =>
    channelInfo(
      ctx,
      await requireChannel(ctx, channelId),
      (await watermark(ctx)).cursor,
    ),
  );
  registry.register(
    c.getThread,
    async (
      { threadId, parts: requested, excludePrivateThreads, summariesOnly },
      ctx,
    ) => {
      const thread = await readThread(ctx, threadId, excludePrivateThreads);
      const channel = await requireChannel(ctx, thread.channelId);
      const info =
        !thread.parentThreadId && requested.includes("preceding")
          ? await channelInfo(ctx, channel, (await watermark(ctx)).cursor)
          : undefined;
      const deadline = Date.now() + 20000;
      const { result, summaries, edited } = await parts(
        ctx,
        channel,
        threadId,
        deadline,
        { coveredUntil: info?.coveredUntil, excludePrivateThreads },
      );
      let preceding: {
        summary: string;
        editedBy: string | null;
        updatedAt: string;
        sources: string[];
        changesSinceEdit: number;
        bylines?: ReturnType<typeof summaryBylines>;
      } | null = null;
      if (requested.includes("preceding")) {
        const material = await precedingMaterial(
          ctx,
          channel,
          threadId,
          deadline,
        );
        const sources = [...new Set(material.flatMap((p) => p.ids))];
        const builtAt = edited
          ? null
          : await rememberPreceding(ctx, threadId, material);
        preceding = edited
          ? {
              summary: edited.row.text,
              editedBy: edited.row.editedBy,
              updatedAt: edited.row.updatedAt.toISOString(),
              sources,
              changesSinceEdit: edited.changes,
            }
          : {
              summary: summariesOnly
                ? summaryMarkdown(material)
                : material.map((p) => p.text).join("\n"),
              editedBy: null,
              updatedAt: (builtAt ?? new Date()).toISOString(),
              sources,
              changesSinceEdit: 0,
              ...(summariesOnly && excludePrivateThreads
                ? { bylines: summaryBylines(material) }
                : {}),
            };
      }
      const output: {
        threadId: string;
        location: Awaited<ReturnType<typeof dataChannelLocation>>;
        preceding?: string;
        body?: string;
        following?: string;
        summaries: Partial<typeof summaries> & {
          preceding?: typeof preceding;
        };
      } = {
        threadId,
        location: await dataChannelLocation(ctx, channel),
        summaries: {
          ...(requested.includes("body") ? { body: summaries.body } : {}),
          ...(requested.includes("following")
            ? { following: summaries.following }
            : {}),
          ...(requested.includes("preceding") ? { preceding } : {}),
        },
      };
      if (summariesOnly) return output;
      for (const key of requested)
        output[key] = result[key].map((p) => p.text).join("\n");
      return output;
    },
  );
  registry.register(c.editThread, async (input, ctx) => {
    const target = await requireThread(ctx, input.threadId);
    const channel = await requireChannel(ctx, target.channelId, true);
    if ("reset" in input) {
      await resetThread(ctx, channel, input.threadId, input.part, input.reset);
      return null;
    }
    const material =
      input.part === "preceding"
        ? await precedingMaterial(
            ctx,
            channel,
            input.threadId,
            Date.now() + 20000,
          )
        : [];
    return editThread(
      ctx,
      channel,
      input.threadId,
      target.rootId,
      input.part,
      input.summary,
      material,
    );
  });
  registry.register(c.editChannel, async ({ channelId, summary }, ctx) => {
    const channel = await requireChannel(ctx, channelId, true);
    await editSummary(ctx, channel, summary);
    return channelInfo(ctx, channel, (await watermark(ctx)).cursor);
  });
  registry.register(c.refresh, async ({ channelId, threadId }, ctx) => {
    const now = Date.now() + 20000;
    if (threadId) {
      const target = await requireThread(ctx, threadId);
      if (channelId && target.channelId !== channelId)
        throw new CommandError("not_found", "Thread not found.", 404);
      const channel = await requireChannel(ctx, target.channelId);
      if (target.isPrivate) {
        await ctx.emit(
          "context.threadUpdated",
          { channelId: channel.id, threadId, state: "unavailable" },
          { type: "member", id: ctx.actor.memberId },
        );
        return { state: "unavailable" as const, updatedAt: null };
      }
      const posts = await loadPosts(ctx, channel, {
        rootIds: [target.rootId],
        publicOnly: true,
      });
      const found = posts.filter((p) => p.id === threadId);
      const cache = await threadSummaries(ctx, posts, found, now);
      const row = cache.get(threadId);
      const post = found[0],
        replies = posts.filter(
          (r) => !r.deletedAt && r.path.includes(threadId),
        );
      const longFollowing =
        replies.length > 30 ||
        replies.reduce((n, r) => n + r.body.length, 0) > 24000;
      const ready =
        post &&
        (post.body.length <= 12000 || bodySummary(row, post)) &&
        (!longFollowing || covered(row, replies));
      await ctx.emit(
        "context.threadUpdated",
        { channelId: channel.id, threadId, state: ready ? "ready" : "failed" },
        post
          ? { type: "thread", id: threadId }
          : { type: "member", id: ctx.actor.memberId },
      );
      return {
        state: ready ? ("ready" as const) : ("unavailable" as const),
        updatedAt: row?.updatedAt.toISOString() ?? null,
      };
    }
    if (!channelId)
      throw new CommandError("invalid_input", "Choose a channel.");
    const channel = await requireChannel(ctx, channelId);
    const row = await refreshChannel(ctx, channel, {
      force: true,
      deadline: now,
    });
    return {
      state:
        row?.state === "ready" ? ("ready" as const) : ("unavailable" as const),
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  });
}
