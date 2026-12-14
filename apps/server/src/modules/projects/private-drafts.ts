import { isDeepStrictEqual } from "node:util";
import type { Transaction } from "@work-system/db";
import { threads } from "@work-system/db/schema/conversations";
import { privatePullDrafts } from "@work-system/db/schema/projects";
import {
  pullCommands as c,
  issueIdentifier,
} from "@work-system/protocol/projects";
import { eq } from "drizzle-orm";
import { CommandError, type Registry } from "../../registry.ts";
import { emitThread, missing, requireThread } from "../conversations/access.ts";
import { saveFileMentions } from "../conversations/file-mention-records.ts";
import { postThread } from "../conversations/threads.ts";
import { ended, issueContext } from "./issues.ts";
import {
  conversionParent,
  conversionSource,
  ineligible,
} from "./thread-conversion.ts";

type Draft = typeof privatePullDrafts.$inferInsert;
function savePrivateSelection(db: Transaction, draft: Draft) {
  return db
    .insert(privatePullDrafts)
    .values({ ...draft, paths: [...new Set(draft.paths)] });
}

export function registerPrivatePullDrafts(registry: Registry) {
  registry.register(c.createPrivate, async (input, ctx) => {
    // A data-only draft does not need a checkout or an Issue Git branch.
    const dataOnly =
      !input.branch && !input.paths.length && !!input.data_targets?.length;
    const { row, thread } = await issueContext(
      ctx,
      input.issueId,
      dataOnly ? "data-only" : true,
    );
    if (!row || thread.deletedAt) return missing();
    const [existing] = await ctx.db
      .select()
      .from(threads)
      .where(eq(threads.id, input.id));
    if (existing) {
      if (
        existing.authorId !== ctx.actor.memberId ||
        existing.type !== "pr" ||
        existing.parentThreadId !== thread.id ||
        existing.deletedAt
      )
        return missing();
      const [draft] = await ctx.db
        .select()
        .from(privatePullDrafts)
        .where(eq(privatePullDrafts.threadId, input.id));
      if (!draft) return missing();
      if (input.title !== undefined && input.title !== draft.title)
        throw new CommandError(
          "conflict",
          "The private pull request title changed.",
          409,
        );
      if (
        input.data_targets &&
        (!existing.isPrivate ||
          draft.branch !== input.branch ||
          draft.dataTargets.length !== input.data_targets.length ||
          !input.data_targets.every((id) => draft.dataTargets.includes(id)))
      )
        throw new CommandError(
          "conflict",
          "The private pull request selection changed.",
          409,
        );
      if (input.file_mentions?.length)
        await saveFileMentions(
          ctx,
          existing.id,
          row.projectId,
          existing.body,
          input.file_mentions,
          undefined,
          true,
        );
      return { threadId: existing.id };
    }
    if (
      ended(row.status) ||
      (!dataOnly && (!input.branch || row.branch !== input.branch))
    )
      throw new CommandError(
        "issue_not_open",
        "Set the open issue as current before creating a pull request.",
        409,
      );
    const post = await postThread(
      ctx,
      {
        id: input.id,
        parentThreadId: thread.id,
        channelId: thread.channelId,
        type: "pr",
        isPrivate: true,
        body: input.body,
        file_mentions: input.file_mentions,
      },
      dataOnly ? "data-only" : true,
    );
    await savePrivateSelection(ctx.db, {
      threadId: post.id,
      issueId: row.threadId,
      paths: input.paths,
      branch: input.branch,
      dataTargets: input.data_targets ?? [],
      draft: input.draft,
      title: input.title,
    });
    return { threadId: post.id };
  });
  registry.register(
    c.fromThread,
    async ({ threadId, pull_request: selection }, ctx) => {
      const issueId = await conversionParent(ctx, threadId);
      const paths = [...new Set(selection.included_paths)];
      const targets = selection.data_targets ?? [];
      const dataOnly = !selection.branch && !paths.length && targets.length > 0;
      const { row: issue, thread: parent } = await issueContext(
        ctx,
        issueId,
        dataOnly ? "data-only" : true,
      );
      if (!issue || parent.deletedAt) return ineligible();
      const source = await conversionSource(ctx, threadId, issueId, dataOnly);
      const branch = dataOnly ? "" : (selection.branch ?? issue.branch);
      if (source.type === "pr") {
        const [saved] = await ctx.db
          .select()
          .from(privatePullDrafts)
          .where(eq(privatePullDrafts.threadId, threadId));
        if (
          saved?.issueId === issueId &&
          saved.draft === selection.draft &&
          saved.branch === branch &&
          saved.title === (selection.title ?? null) &&
          isDeepStrictEqual(saved.paths, paths) &&
          isDeepStrictEqual(saved.dataTargets, targets)
        )
          return { threadId };
        throw new CommandError(
          "conflict",
          "This thread is already a pull request.",
          409,
        );
      }
      if (
        ended(issue.status) ||
        branch === null ||
        (!dataOnly && (!branch || branch !== issue.branch))
      )
        throw new CommandError(
          "issue_not_open",
          "Set the open issue as current before including files.",
          409,
        );
      if (!source.body.trim())
        throw new CommandError(
          "invalid_input",
          "Write the pull request description in the thread first.",
        );
      await savePrivateSelection(ctx.db, {
        threadId,
        issueId,
        branch,
        paths,
        draft: selection.draft,
        title: selection.title,
        dataTargets: targets,
      });
      const [converted] = await ctx.db
        .update(threads)
        .set({ type: "pr" })
        .where(eq(threads.id, threadId))
        .returning();
      if (!converted) return missing();
      await emitThread(ctx, converted, "thread.updated");
      return { threadId };
    },
  );
  registry.register(c.privateDraft, async ({ threadId }, ctx) => {
    const thread = await requireThread(ctx, threadId);
    if (
      !thread.isPrivate ||
      thread.type !== "pr" ||
      thread.authorId !== ctx.actor.memberId ||
      !thread.parentThreadId ||
      thread.deletedAt
    )
      return missing();
    const [draft] = await ctx.db
      .select()
      .from(privatePullDrafts)
      .where(eq(privatePullDrafts.threadId, threadId));
    const { row, project } = await issueContext(ctx, thread.parentThreadId);
    if (!draft || !row || draft.issueId !== row.threadId) return missing();
    return {
      projectId: project.id,
      issueId: row.threadId,
      branch: draft.branch,
      title:
        draft.title ??
        `${issueIdentifier(project.identifier, row.number)} ${row.title}`,
      paths: draft.paths,
      ...(draft.dataTargets.length && { data_targets: draft.dataTargets }),
      draft: draft.draft,
    };
  });
}
