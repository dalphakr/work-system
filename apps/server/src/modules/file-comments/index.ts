import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  fileChannels,
  fileCommentAnchors,
} from "@work-system/db/schema/file-comments";
import {
  type FileAddress,
  type FileAnchor,
  fileAnchor,
  fileCommentCommands,
} from "@work-system/protocol/file-comments";
import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { sharedBranch, visiblePost } from "../conversations/access.ts";
import {
  type PostInput,
  postedAt,
  postThread,
} from "../conversations/threads.ts";
import { requireProject } from "../projects/access.ts";
import { readDefaultPathState } from "../projects/default-path-state.ts";
import { isConfirmedFolder } from "../projects/files.ts";
import { registerFileActivity } from "./activity.ts";
import { fileParents } from "./parents.ts";

import { lockFilePaths } from "./rename.ts";

const posting = new WeakMap<CommandContext, string>();
export const isPostingFileChannel = (ctx: CommandContext, id: string) =>
  posting.get(ctx) === id;

// 06 FC-03: a new comment pane is refused on a confirmed regular folder.
async function refuseFolder(ctx: CommandContext, file: FileAddress) {
  if (await isConfirmedFolder(ctx, file))
    throw new CommandError(
      "invalid_input",
      "Folders don't have file comments.",
    );
}

// Hints let an immediately following id-only thread.create resolve its address.
// Clients can supply the same address explicitly across process restarts.
const issued = new Map<string, FileAddress>();
async function availableId(ctx: CommandContext, file: FileAddress) {
  const address = [ctx.actor.workspaceId, file.projectId, file.path];
  for (let edition = 0; ; edition++) {
    const id =
      "fc-" +
      createHash("sha256")
        .update(JSON.stringify(edition ? [...address, edition] : address))
        .digest("hex");
    const [existing] = await ctx.db
      .select({ path: fileChannels.path })
      .from(fileChannels)
      .where(eq(fileChannels.channelId, id));
    if (!existing || existing.path === file.path) return id;
  }
}
async function mapping(ctx: CommandContext, file: FileAddress) {
  const [row] = await ctx.db
    .select()
    .from(fileChannels)
    .where(
      and(
        eq(fileChannels.projectId, file.projectId),
        eq(fileChannels.path, file.path),
      ),
    );
  return row;
}
export function register(registry: Registry) {
  registerFileActivity(registry);
  registry.register(fileCommentCommands.ensure, async (file, ctx) => {
    await requireProject(ctx, file.projectId, true);
    const existing = await mapping(ctx, file);
    if (!existing) await refuseFolder(ctx, file);
    const channelId = existing?.channelId ?? (await availableId(ctx, file));
    issued.delete(channelId);
    issued.set(channelId, file);
    if (issued.size > 8192) {
      const oldest = issued.keys().next();
      if (!oldest.done) issued.delete(oldest.value);
    }
    return { channelId };
  });
  registry.register(fileCommentCommands.get, async (input, ctx) => {
    const { excludePrivateThreads, ...file } = input;
    const project = await requireProject(ctx, file.projectId);
    const pathState = await readDefaultPathState(ctx, file);
    const canPost =
      !!project.role && !project.archived && project.access === "granted";
    const row = await mapping(ctx, file);
    const parentChannels = await fileParents(ctx, file);
    const empty = {
      canPost,
      pathState,
      channelId: null,
      threadCount: 0,
      parents: parentChannels,
      anchors: [],
    };
    if (!row) return empty;
    const visible = and(
      eq(threads.channelId, row.channelId),
      isNull(threads.deletedAt),
      visiblePost(ctx.actor.memberId),
      sharedBranch(excludePrivateThreads),
    );
    const root = and(visible, isNull(threads.parentThreadId));
    const [total] = await ctx.db
      .select({ value: count() })
      .from(threads)
      .where(root);
    if (!total?.value) {
      // FC-11 counts live roots. A deleted root can still lead to a visible
      // reply (T-22). Keep its channel reachable without restoring the quote.
      const [survivor] = await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(visible)
        .limit(1);
      return survivor ? { ...empty, channelId: row.channelId } : empty;
    }
    const anchors = await ctx.db
      .select({
        threadId: threads.id,
        authorId: threads.authorId,
        githubAuthor: threads.githubAuthor,
        isPrivate: threads.isPrivate,
        postedAt: sql`${postedAt}`.mapWith(threads.createdAt),
        raw: fileCommentAnchors.anchor,
      })
      .from(threads)
      .innerJoin(
        fileCommentAnchors,
        eq(fileCommentAnchors.threadId, threads.id),
      )
      .where(root)
      .orderBy(asc(postedAt), asc(threads.createdAt), asc(threads.id));
    return {
      channelId: row.channelId,
      canPost,
      pathState,
      threadCount: total.value,
      parents: parentChannels,
      anchors: anchors.map(({ raw, postedAt: at, ...rest }) => ({
        ...rest,
        postedAt: new Date(at).toISOString(),
        anchor: fileAnchor.parse(raw),
      })),
    };
  });
}

export async function postWithFileComment(
  ctx: CommandContext,
  input: PostInput & { file?: FileAddress; fileAnchor?: FileAnchor },
) {
  const id = input.channelId;
  if (!input.file && !id?.startsWith("fc-")) {
    if (input.fileAnchor)
      throw new CommandError(
        "invalid_input",
        "Only top-level file comments can have a quote.",
      );
    return postThread(ctx, input);
  }
  if (
    (id && !id.startsWith("fc-")) ||
    (input.parentThreadId && input.fileAnchor)
  )
    throw new CommandError("invalid_input", "Invalid file comment.");
  const [known] =
    id && !input.file
      ? await ctx.db
          .select()
          .from(fileChannels)
          .where(eq(fileChannels.channelId, id))
      : [];
  const file = input.file ?? known ?? (id && issued.get(id));
  if (!file)
    throw new CommandError(
      "file_address_required",
      "Resolve the file location before posting.",
      409,
    );
  await requireProject(ctx, file.projectId, true);
  await lockFilePaths(ctx, file.projectId, [file.path]);
  const existing = await mapping(ctx, file);
  if (!existing) await refuseFolder(ctx, file);
  const channelId = existing?.channelId ?? (await availableId(ctx, file));
  if (id && id !== channelId)
    throw new CommandError("not_found", "File location not found.", 404);
  if (!existing) {
    await ctx.db.insert(channels).values({
      id: channelId,
      workspaceId: ctx.actor.workspaceId,
      projectId: file.projectId,
      creatorId: ctx.actor.memberId,
      type: "file",
      name: file.path,
      folderPath: file.path.split("/").slice(0, -1).join("/"),
    });
    await ctx.db
      .insert(fileChannels)
      .values({ channelId, projectId: file.projectId, path: file.path });
  }
  const [prior] = input.id
    ? await ctx.db
        .select({ id: threads.id, anchor: fileCommentAnchors.anchor })
        .from(threads)
        .leftJoin(
          fileCommentAnchors,
          eq(fileCommentAnchors.threadId, threads.id),
        )
        .where(eq(threads.id, input.id))
    : [];
  posting.set(ctx, channelId);
  try {
    const row = await postThread(ctx, { ...input, channelId });
    if (prior) {
      if (!isDeepStrictEqual(prior.anchor, input.fileAnchor ?? null))
        throw new CommandError(
          "conflict",
          "The original quote cannot be changed.",
          409,
        );
    } else if (input.fileAnchor) {
      await ctx.db
        .insert(fileCommentAnchors)
        .values({ threadId: row.id, anchor: input.fileAnchor });
    }
    return row;
  } finally {
    posting.delete(ctx);
  }
}
