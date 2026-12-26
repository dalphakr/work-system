import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { externalTableChannels } from "@work-system/db/schema/table-comments";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { and, eq, inArray, isNull, type SQLWrapper, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { listProjects } from "../projects/access.ts";
import {
  channelRdbId,
  readableDataRdbs,
} from "../structured-data/data-channel-access.ts";
import { direct, visiblePost } from "./access.ts";

export async function accessibleChannels(ctx: CommandContext) {
  const all = await ctx.db
    .select()
    .from(channels)
    .where(eq(channels.workspaceId, ctx.actor.workspaceId));
  const projects = new Set(
    [
      ...(await listProjects(ctx, false, false)),
      ...(await listProjects(ctx, true, false)),
    ].map((row) => row.id),
  );
  const mine = new Set(
    (
      await ctx.db
        .select({ id: channelMembers.channelId })
        .from(channelMembers)
        .where(eq(channelMembers.userId, ctx.actor.memberId))
    ).map((m) => m.id),
  );
  const hasData = all.some((c) => isDataChannel(c.type));
  const rdbs = hasData ? await readableDataRdbs(ctx) : new Map();
  const externalTableIds = hasData
    ? all
        .filter(
          (c) =>
            c.type === "table" &&
            channelRdbId(c) !== ctx.actor.workspaceId &&
            rdbs.has(channelRdbId(c)),
        )
        .map((c) => c.id)
    : [];
  const externalTableSchemas = externalTableIds.length
    ? new Map(
        (
          await ctx.db
            .select({
              channelId: externalTableChannels.channelId,
              schemaName: externalTableChannels.schemaName,
            })
            .from(externalTableChannels)
            .where(inArray(externalTableChannels.channelId, externalTableIds))
        ).map((row) => [row.channelId, row.schemaName]),
      )
    : new Map<string, string>();

  return all.filter((c) => {
    if (isDataChannel(c.type)) {
      const rdb = rdbs.get(channelRdbId(c));
      if (!rdb) return false;
      if (rdb.kind === "postgres" && rdb.includedSchemas) {
        if (c.type === "schema" && !rdb.includedSchemas.includes(c.name))
          return false;
        if (c.type === "table") {
          const schema = externalTableSchemas.get(c.id);
          if (!schema || !rdb.includedSchemas.includes(schema)) return false;
        }
      }
      return true;
    }
    return (
      (!c.projectId || projects.has(c.projectId)) &&
      (!direct(c) || mine.has(c.id))
    );
  });
}
export type InboxFilter = {
  excludePrivateThreads?: boolean;
  excludeRunEvents?: boolean;
};

/** A display filter in addition to visiblePost. It never grants read access. */
export function sharedBranch(
  excludePrivateThreads?: boolean,
  isPrivate: SQLWrapper = threads.isPrivate,
  path: SQLWrapper = threads.path,
) {
  if (!excludePrivateThreads) return;
  return sql`(not ${isPrivate} and not exists (
    select 1 from ${threads} hidden where hidden.id = any(${path}) and hidden.is_private
  ))`;
}

export async function scope(ctx: CommandContext, filter?: InboxFilter) {
  return and(
    inArray(
      threads.channelId,
      (await accessibleChannels(ctx)).map((c) => c.id),
    ),
    visiblePost(ctx.actor.memberId),
    sharedBranch(filter?.excludePrivateThreads),
    isNull(threads.deletedAt),
  );
}
