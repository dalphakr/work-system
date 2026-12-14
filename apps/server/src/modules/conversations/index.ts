import { conversationPreferences } from "@work-system/db/schema/conversations";
import {
  conversationCommands as c,
  createDeviceDataPull,
} from "@work-system/protocol/conversations";
import { eq } from "drizzle-orm";
import { CommandError, type Registry } from "../../registry.ts";
import { postWithFileComment } from "../file-comments/index.ts";
import {
  postTableComment,
  registerTableComments,
} from "../structured-data/table-comments.ts";
import { findThread, missing, requireChannel } from "./access.ts";
import { postAgentMentionReply } from "./agent-mention-reply.ts";
import { registerAttachments } from "./attachments.ts";
import { registerChannelLifecycle } from "./channel-lifecycle.ts";
import { registerChannels } from "./channels.ts";
import {
  actingCloudAgent,
  requireCloudAgentChannel,
  requireCloudAgentRead,
} from "./cloud-agent-access.ts";
import { registerDirect } from "./direct.ts";
import { registerFileMentions } from "./files.ts";
import { registerGroupDirect } from "./group-direct.ts";
import { registerHome } from "./home.ts";
import { registerPrivateSync } from "./private-sync.ts";
import { type PublishReviewReply, registerThreads } from "./threads.ts";
import { threadView } from "./views.ts";

export { requireChannel, requireThread } from "./access.ts";
export { ensureDefaultChannel } from "./channels.ts";
export { postThread } from "./threads.ts";

export function register(
  registry: Registry,
  publishReviewReply: PublishReviewReply = async (ctx, input) => {
    const { publishInlineReviewReply } = await import(
      "../projects/inline-reply.ts"
    );
    return publishInlineReviewReply(ctx, input);
  },
  postDataPull?: typeof import("../projects/data-only-pulls.ts").postDataPullThread,
) {
  registry.register(c.getSendKey, async (_, ctx) => {
    const [row] = await ctx.db
      .select({ sendKey: conversationPreferences.sendKey })
      .from(conversationPreferences)
      .where(eq(conversationPreferences.userId, ctx.actor.memberId));
    return row ?? { sendKey: "enter" as const };
  });
  registry.register(c.setSendKey, async (input, ctx) => {
    await ctx.db
      .insert(conversationPreferences)
      .values({ userId: ctx.actor.memberId, ...input })
      .onConflictDoUpdate({
        target: conversationPreferences.userId,
        set: input,
      });
    await ctx.emit(
      "preference.updated",
      {},
      { type: "member", id: ctx.actor.memberId },
    );
    return input;
  });
  registerChannels(registry);
  registerTableComments(registry);
  registerChannelLifecycle(registry);
  registerAttachments(registry);
  registerDirect(registry);
  registerGroupDirect(registry);
  registerHome(registry);
  registerFileMentions(registry);
  async function createThread(
    input: Parameters<NonNullable<typeof postDataPull>>[1],
    ctx: import("../../registry.ts").CommandContext,
  ) {
    // A cloud Agent starts only a public thread with a plain body, in a
    // channel where it can be called (04 9-17). Replies go through its
    // mention request; files, tables and opening pull requests stay with
    // members. It may review a data pull request it can read, in a channel
    // where it can be called; the review never counts toward merging (P-260).
    const agent = await actingCloudAgent(ctx);
    const extras =
      input.visibility === "private" ||
      input.sendToChannel ||
      input.data_channel ||
      input.row_anchor ||
      input.file ||
      input.fileAnchor ||
      input.file_mentions?.length ||
      input.pull_request ||
      input.issue;
    if (agent && input.review) {
      if (!input.parentThreadId || extras)
        throw new CommandError(
          "forbidden",
          "Cloud agents can only review a pull request here.",
          403,
        );
      const pull = (await findThread(ctx, input.parentThreadId)) ?? missing();
      await requireCloudAgentRead(ctx, agent, pull);
      await requireCloudAgentChannel(
        ctx,
        agent,
        await requireChannel(ctx, pull.channelId, true),
      );
    } else if (agent) {
      if (!input.channelId || input.parentThreadId || extras)
        throw new CommandError(
          "forbidden",
          "Cloud agents can start only public threads in a channel.",
          403,
        );
      await requireCloudAgentChannel(
        ctx,
        agent,
        await requireChannel(ctx, input.channelId, true),
      );
    }
    // A post designated as an Issue as it is created (03, 04 9-4). It is a
    // plain post in a project channel, so files, tables and pull requests are
    // posted separately.
    if (input.issue) {
      if (
        input.data_channel ||
        input.row_anchor ||
        input.file ||
        input.fileAnchor ||
        input.file_mentions?.length ||
        input.pull_request ||
        input.review ||
        input.sendToChannel
      )
        throw new CommandError(
          "invalid_input",
          "Post an issue as a plain post in a project channel.",
        );
      if (!input.body.trim())
        throw new CommandError("invalid_input", "Write the issue.");
      const parent = input.parentThreadId
        ? ((await findThread(ctx, input.parentThreadId)) ?? missing())
        : undefined;
      const channelId = input.channelId ?? parent?.channelId;
      if (!channelId)
        throw new CommandError("invalid_input", "Choose a project channel.");
      const { createIssue } = await import("../projects/issues.ts");
      const created = await createIssue(ctx, {
        ...input.issue,
        id: input.id,
        expectedMemberId: input.expectedMemberId,
        expectedWorkspaceId: input.expectedWorkspaceId,
        channelId,
        parentThreadId: input.parentThreadId,
        visibility: input.visibility,
        body: input.body,
      });
      return {
        ...(await threadView(ctx, created.thread)),
        issue: created.issue,
      };
    }
    if (
      input.data_channel ||
      (input.channelId && /^(dt|ds|dr|dmv)-/.test(input.channelId)) ||
      input.row_anchor
    ) {
      if (
        input.file ||
        input.fileAnchor ||
        input.pull_request ||
        input.review ||
        (input.row_anchor &&
          !input.data_channel &&
          !input.channelId?.startsWith("dt-"))
      )
        throw new CommandError(
          "invalid_input",
          "Choose a table for this comment.",
        );
      return threadView(
        ctx,
        await postTableComment(ctx, {
          ...input,
          isPrivate: input.visibility === "private",
          publishReviewReply,
        }),
      );
    }
    if (input.pull_request || input.review) {
      if (!postDataPull)
        throw new CommandError(
          "rdb_unavailable",
          "Data pull requests are unavailable.",
          503,
        );
      const thread = await threadView(ctx, await postDataPull(ctx, input));
      if (!input.pull_request) return thread;
      return {
        ...thread,
        dataUpload: {
          requestId: thread.id,
          dataVersion: 1,
          accepted: input.pull_request.data_changes.map(({ id, version }) => ({
            id,
            version,
          })),
        },
      };
    }
    return threadView(
      ctx,
      await postWithFileComment(ctx, {
        ...input,
        isPrivate: input.visibility === "private",
        publishReviewReply,
      }),
    );
  }
  registry.register(
    c.replyToAgentMention,
    async ({ requestId, body, parentThreadId }, ctx) =>
      threadView(
        ctx,
        await postAgentMentionReply(ctx, requestId, body, parentThreadId),
      ),
  );
  registry.register(c.createThread, createThread);
  registry.register(createDeviceDataPull, createThread);
  registerThreads(registry, publishReviewReply);
  registerPrivateSync(registry);
}
