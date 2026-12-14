import { models } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  privatePullDrafts,
  privateReviewDrafts,
  projectIssues,
} from "@work-system/db/schema/projects";
import { aiModelCommands as models_ } from "@work-system/protocol/ai-model";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
  requireRole,
} from "../../registry.ts";
import { requireChannel, requireThread } from "../conversations/access.ts";
import { hasPullThread, newIssueValues } from "../projects/issues.ts";

// A post is visible to other members only when it and every ancestor are public.
export async function threadIsPublic(
  ctx: CommandContext,
  threadId: string,
  access: "read" | "write" | "author" = "read",
) {
  const current = await requireThread(ctx, threadId);
  // Lock ancestors in parent -> child order before this thread to match
  // thread.publish (with_replies) and lockPullRows.
  const ancestors = await lockAncestorsShare(ctx, current.path);
  const thread =
    access === "read" ? current : await requireThread(ctx, threadId, access);
  return {
    thread,
    isPublic: !thread.isPrivate && !ancestors.some((a) => a.private),
  };
}
async function lockAncestorsShare(ctx: CommandContext, path: string[]) {
  return path.length
    ? ctx.db
        .select({ private: threads.isPrivate })
        .from(threads)
        .where(inArray(threads.id, path))
        .orderBy(sql`cardinality(${threads.path})`, asc(threads.id))
        .for("share")
    : [];
}
async function pathIsPublic(
  ctx: CommandContext,
  thread: { isPrivate: boolean; path: string[] },
) {
  const ancestors = await lockAncestorsShare(ctx, thread.path);
  return !thread.isPrivate && !ancestors.some((a) => a.private);
}

// 04 9-4: an Issue post, whether from projects.issue.create or thread.create
// with an issue input, is a change of the Issue and PR group. A public one in a
// public thread waits for the owner's approval. The command itself checks the
// project channel again when it runs.
async function issueCreation(
  ctx: CommandContext,
  input: Parameters<typeof newIssueValues>[2] & {
    channelId?: string;
    parentThreadId?: string;
    visibility: "public" | "private";
  },
) {
  const parent = input.parentThreadId
    ? await threadIsPublic(ctx, input.parentThreadId)
    : undefined;
  const channelId = input.channelId ?? parent?.thread.channelId;
  if (!channelId)
    throw new CommandError("invalid_input", "Choose a project channel.");
  const channel = await requireChannel(ctx, channelId, true);
  if (!channel.projectId)
    throw new CommandError("thread_not_eligible", "Choose a project channel.");
  const { after, generate } = await newIssueValues(
    ctx,
    channel.projectId,
    input,
  );
  return {
    requiresApproval:
      input.visibility === "public" && (parent?.isPublic ?? true),
    group: "issues_prs" as const,
    effect: {
      channelId: channel.id,
      channelName: channel.name,
      parentThreadId: input.parentThreadId ?? null,
      visibility: input.visibility,
      body: input.body,
      before: null,
      after,
      generate,
    },
  };
}

// Changes that are always visible to other members (04 9-7). The approval card
// shows the proposed input. The command checks the owner's permission when it runs.
const publicChanges = [
  "thread.share",
  "reaction.add",
  "reaction.remove",
  "channel.create",
  "channel.join",
  "channel.leave",
  "channel.update",
  "channel.addMembers",
  "channel.archive",
  "channel.unarchive",
  "channel.move",
  "channel.setMain",
  "dm.createGroup",
  "me.updateProfile",
  "workspace.update",
  "member.setRole",
  "member.reactivate",
  "member.deactivate",
  "invitation.create",
  "invitation.revoke",
  "projects.create",
  "projects.update",
  "projects.join",
  "projects.addMembers",
  "projects.changeMember",
  "projects.github.retryAccess",
  "projects.leave",
  "projects.archive",
  "projects.delete",
  "projects.issue.ensureBranch",
  "projects.pull.create",
  "projects.pull.requestReview",
  "projects.review.submit",
  "projects.review.publishPrivate",
  "plugin.add",
  "plugin.checkForUpdates",
  "plugin.setActiveRelease",
  "plugin.setEnabled",
  "plugin.setRunOn",
  "plugin.restart",
  "plugin.setDefaultForExtension",
  "plugin.remove",
  "context.editChannel",
  "aiModel.setWorkspaceDefault",
  "aiModel.setWorkspaceFallbackOrder",
];

export function registerPublicActions(registry: Registry) {
  for (const name of publicChanges)
    registry.onAgentAction(name, async (input) => ({
      requiresApproval: true,
      effect: { command: name, input },
    }));

  // 04 9-7: publishing a PR thread or review uses the issues_prs action group;
  // other threads use posts.
  registry.onAgentAction(c.publishThread.name, async (raw, ctx) => {
    const input = c.publishThread.input.parse(raw);
    const [post] = await ctx.db
      .select({ type: threads.type })
      .from(threads)
      .where(eq(threads.id, input.threadId));
    const [pullDraft] = await ctx.db
      .select({ threadId: privatePullDrafts.threadId })
      .from(privatePullDrafts)
      .where(eq(privatePullDrafts.threadId, input.threadId));
    const [reviewDraft] = await ctx.db
      .select({ id: privateReviewDrafts.id })
      .from(privateReviewDrafts)
      .where(eq(privateReviewDrafts.id, input.threadId));
    const isPullOrReview = post?.type === "pr" || !!pullDraft || !!reviewDraft;
    const group = isPullOrReview ? "issues_prs" : "posts";
    return {
      requiresApproval: true,
      group,
      effect: {
        command: c.publishThread.name,
        input,
        ...(isPullOrReview && { group }),
      },
    };
  });

  registry.onAgentAction(c.createThread.name, async (raw, ctx) => {
    const input = c.createThread.input.parse(raw);
    if (input.issue) return issueCreation(ctx, { ...input, ...input.issue });
    const parent = input.parentThreadId
      ? await threadIsPublic(ctx, input.parentThreadId)
      : undefined;
    return {
      requiresApproval:
        input.visibility === "public" && (parent?.isPublic ?? true),
      effect: {
        channelId: parent?.thread.channelId ?? input.channelId ?? null,
        parentThreadId: input.parentThreadId ?? null,
        visibility: input.visibility,
        body: input.body,
      },
    };
  });

  registry.onAgentAction(issueCommands.create.name, (raw, ctx) =>
    issueCreation(ctx, issueCommands.create.input.parse(raw)),
  );

  registry.onAgentAction(c.deleteThread.name, async (raw, ctx, mode) => {
    const { threadId } = c.deleteThread.input.parse(raw);
    if (mode === "replay") {
      // A call resent after it deleted the owner's thread. The thread is gone,
      // so the owner's access is checked on its channel (#651).
      const [deleted] = await ctx.db
        .select()
        .from(threads)
        .where(eq(threads.id, threadId));
      if (deleted?.deletedAt && deleted.authorId === ctx.actor.memberId) {
        await requireChannel(ctx, deleted.channelId);
        return {
          requiresApproval: await pathIsPublic(ctx, deleted),
          effect: { threadId, channelId: deleted.channelId },
        };
      }
    }
    const { thread, isPublic } = await threadIsPublic(ctx, threadId, "author");
    // D-57: deleting an Issue thread also removes its Issue (03 IS-18), so the
    // effect names it. An Issue with pull requests can't be deleted, so the
    // call is refused before a token or card (9-5, 9-7).
    const [issue] = await ctx.db
      .select({ number: projectIssues.number, title: projectIssues.title })
      .from(projectIssues)
      .where(eq(projectIssues.threadId, threadId));
    if (issue && (await hasPullThread(ctx, threadId)))
      throw new CommandError(
        "issue_has_pull_requests",
        "This issue has pull requests and can't be deleted.",
        409,
      );
    return {
      requiresApproval: isPublic,
      effect: {
        threadId,
        channelId: thread.channelId,
        before: thread.body,
        ...(issue && { removesIssue: issue }),
      },
    };
  });

  registry.onAgentAction(issueCommands.remove.name, async (raw, ctx) => {
    const { threadId } = issueCommands.remove.input.parse(raw);
    const { thread, isPublic } = await threadIsPublic(ctx, threadId, "write");
    return {
      requiresApproval: isPublic,
      effect: { threadId, channelId: thread.channelId },
    };
  });

  registry.onAgentAction(contextCommands.editThread.name, async (raw, ctx) => {
    const input = contextCommands.editThread.input.parse(raw);
    const { isPublic } = await threadIsPublic(ctx, input.threadId);
    return { requiresApproval: isPublic, effect: input };
  });

  registry.onAgentAction(contextCommands.refresh.name, async (raw, ctx) => {
    const input = contextCommands.refresh.input.parse(raw);
    // A channel Context is shared with its members, a thread's follows the thread.
    const isPublic = input.threadId
      ? (await threadIsPublic(ctx, input.threadId)).isPublic
      : true;
    return { requiresApproval: isPublic, effect: input };
  });

  // 04 9-7, 9-8: personal models run automatically; workspace models require
  // approval in the workspace group. Credentials and server logins are
  // forbidden on delegated calls.
  registry.onAgentAction(models_.create.name, async (raw) => {
    const input = models_.create.input.parse(raw);
    if (
      input.apiKey !== undefined ||
      input.grant !== undefined ||
      input.loginId !== undefined ||
      (input.scope === "workspace" && input.method === "subscription")
    )
      throw new CommandError(
        "forbidden",
        "Agents cannot supply model credentials or server login IDs.",
        403,
      );
    if (input.scope === "personal" && input.baseUrl !== undefined)
      throw new CommandError(
        "private_credentials",
        "Keep personal endpoints and credentials on your device.",
      );
    if (input.scope === "workspace" && input.method === "api_key")
      throw new CommandError("credentials_required", "Enter the API key.");
    return {
      requiresApproval: input.scope === "workspace",
      effect: {
        command: models_.create.name,
        scope: input.scope,
        provider: input.provider,
        method: input.method,
        ...(input.baseUrl && { baseUrl: input.baseUrl }),
        models: input.models,
        ...(input.monthlyLimit !== undefined && {
          monthlyLimit: input.monthlyLimit,
        }),
      },
    };
  });

  registry.onAgentAction(models_.connect.name, async (raw) => {
    const input = models_.connect.input.parse(raw);
    if (input.apiKey !== undefined)
      throw new CommandError(
        "forbidden",
        "Agents cannot supply model credentials.",
        403,
      );
    if (input.method === "api_key")
      throw new CommandError("credentials_required", "Enter the API key.");
    return {
      requiresApproval: true,
      effect: {
        command: models_.connect.name,
        scope: input.scope,
        provider: input.provider,
        method: input.method,
        ...(input.baseUrl && { baseUrl: input.baseUrl }),
        ...(input.modelId && { modelId: input.modelId }),
      },
    };
  });

  registry.onAgentAction(models_.update.name, async (raw, ctx) => {
    const input = models_.update.input.parse(raw);
    if (input.apiKey !== undefined || input.grant !== undefined)
      throw new CommandError(
        "forbidden",
        "Agents cannot supply model credentials.",
        403,
      );
    const [model] = await ctx.db
      .select({
        id: models.id,
        scope: models.scope,
        alias: models.alias,
        creatorId: models.creatorId,
      })
      .from(models)
      .where(
        and(
          eq(models.id, input.aiModelId),
          eq(models.workspaceId, ctx.actor.workspaceId),
        ),
      );
    if (
      !model ||
      (model.scope === "personal" && model.creatorId !== ctx.actor.memberId)
    )
      throw new CommandError("not_found", "Model not found.", 404);
    if (model.creatorId !== ctx.actor.memberId)
      requireRole(ctx.actor, "owner", "admin");
    const targetScope = input.scope ?? model.scope;
    return {
      requiresApproval:
        model.scope === "workspace" || targetScope === "workspace",
      effect: {
        command: models_.update.name,
        id: model.id,
        alias: model.alias,
        scope: targetScope,
        ...(input.models && { models: input.models }),
        ...(input.monthlyLimit !== undefined && {
          monthlyLimit: input.monthlyLimit,
        }),
        ...(input.baseUrl && { baseUrl: input.baseUrl }),
      },
    };
  });

  for (const command of [models_.refresh, models_.remove])
    registry.onAgentAction(command.name, async (raw, ctx, mode) => {
      const { aiModelId: id } = command.input.parse(raw);
      const [model] = await ctx.db
        .select({
          scope: models.scope,
          alias: models.alias,
          creatorId: models.creatorId,
        })
        .from(models)
        .where(
          and(eq(models.id, id), eq(models.workspaceId, ctx.actor.workspaceId)),
        );
      // A remove resent after it removed the model. Nothing is left to check.
      if (!model && mode === "replay" && command === models_.remove)
        return {
          requiresApproval: false,
          effect: { command: command.name, id },
        };
      if (
        !model ||
        (model.scope === "personal" && model.creatorId !== ctx.actor.memberId)
      )
        throw new CommandError("not_found", "Model not found.", 404);
      if (model.creatorId !== ctx.actor.memberId)
        requireRole(ctx.actor, "owner", "admin");
      return {
        requiresApproval: model.scope === "workspace",
        effect: { command: command.name, id, alias: model.alias },
      };
    });
}
