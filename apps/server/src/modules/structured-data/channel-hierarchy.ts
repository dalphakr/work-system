import { createHash, randomUUID } from "node:crypto";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import { channels } from "@work-system/db/schema/conversations";
import { externalRdbs } from "@work-system/db/schema/external-rdb";
import {
  externalTableChannels,
  tableChannels,
} from "@work-system/db/schema/table-comments";
import {
  type DataChannelAddress,
  dataChannelIdPrefixes,
  type TableChannelAddress,
} from "@work-system/protocol/data-channels";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { channelRdbId } from "./data-channel-access.ts";

export function hasTable(a: DataChannelAddress): a is TableChannelAddress {
  return a.schema !== undefined && a.table !== undefined;
}

export type StoredTableMapping = {
  channelId: string;
  workspaceId: string;
  rdbId: string;
  schemaName: string;
  tableName: string;
  lastKnownOid: number | null;
  isBuiltin: boolean;
};

export async function storedTableChannelMapping(
  ctx: CommandContext,
  id: string,
): Promise<StoredTableMapping | undefined> {
  const [builtin] = await ctx.db
    .select()
    .from(tableChannels)
    .where(
      and(
        eq(tableChannels.channelId, id),
        eq(tableChannels.workspaceId, ctx.actor.workspaceId),
      ),
    );
  if (builtin)
    return {
      ...builtin,
      rdbId: builtin.workspaceId,
      isBuiltin: true,
    };
  const [external] = await ctx.db
    .select()
    .from(externalTableChannels)
    .where(
      and(
        eq(externalTableChannels.channelId, id),
        eq(externalTableChannels.workspaceId, ctx.actor.workspaceId),
      ),
    );
  if (external)
    return {
      ...external,
      isBuiltin: false,
    };
  return undefined;
}

export async function storedTableChannelAddress(
  ctx: CommandContext,
  id: string,
): Promise<TableChannelAddress | undefined> {
  const row = await storedTableChannelMapping(ctx, id);
  return (
    row && {
      rdb: row.rdbId,
      schema: row.schemaName,
      table: row.tableName,
    }
  );
}

export function dataChannelId(a: DataChannelAddress) {
  if (a.metric_view !== undefined)
    return (
      dataChannelIdPrefixes.metric_view +
      createHash("sha256")
        .update(JSON.stringify([a.rdb, a.metric_view]))
        .digest("hex")
    );
  if (a.schema === undefined) return dataChannelIdPrefixes.rdb + a.rdb;
  const parts =
    a.table === undefined ? [a.rdb, a.schema] : [a.rdb, a.schema, a.table];
  return (
    (a.table === undefined
      ? dataChannelIdPrefixes.schema
      : dataChannelIdPrefixes.table) +
    createHash("sha256").update(JSON.stringify(parts)).digest("hex")
  );
}

// DC-05: a schema channel is addressed by its name, which follows a rename
// made in Work System. A new channel takes the name-derived ID unless a moved
// channel still holds it.
export async function schemaChannelId(
  ctx: CommandContext,
  rdb: string,
  schema: string,
) {
  const [stored] = await ctx.db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        sql`coalesce(${channels.rdbId}, ${channels.workspaceId}::uuid) = ${rdb}::uuid`,
        eq(channels.type, "schema"),
        eq(channels.name, schema),
      ),
    )
    .limit(1);
  if (stored) return { id: stored.id, stored: true };
  const derived = dataChannelId({ rdb, schema });
  const [inUse] = await ctx.db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.id, derived));
  return {
    id: inUse ? dataChannelIdPrefixes.schema + randomUUID() : derived,
    stored: false,
  };
}

// The caller holds the workspace/event lock. An occupied destination keeps
// its own discussion, like a table rename into a retained name.
export async function followSchemaChannel(
  ctx: CommandContext,
  from: string,
  to: string,
) {
  const rdb = ctx.actor.workspaceId;
  if ((await schemaChannelId(ctx, rdb, to)).stored) return;
  const moved = await ctx.db
    .update(channels)
    .set({ name: to })
    .where(
      and(
        eq(channels.workspaceId, rdb),
        sql`coalesce(${channels.rdbId}, ${channels.workspaceId}::uuid) = ${rdb}::uuid`,
        eq(channels.type, "schema"),
        eq(channels.name, from),
      ),
    )
    .returning({ id: channels.id });
  for (const { id } of moved)
    await ctx.emit(
      "channel.updated",
      { channelId: id },
      { type: "channel", id },
    );
}

async function parents(
  ctx: CommandContext,
  a: DataChannelAddress,
  rdbName: string,
) {
  const ancestors: {
    kind: "schema" | "rdb";
    name: string;
    id: string;
    stored?: boolean;
  }[] = [];
  if (hasTable(a))
    ancestors.push({
      kind: "schema",
      name: a.schema,
      ...(await schemaChannelId(ctx, a.rdb, a.schema)),
    });
  if (a.schema !== undefined || a.metric_view !== undefined)
    ancestors.push({
      kind: "rdb",
      name: rdbName,
      id: dataChannelId({ rdb: a.rdb }),
    });
  return ancestors;
}

export async function parentViews(
  ctx: CommandContext,
  a: DataChannelAddress,
  rdbName: string,
) {
  const ancestors = await parents(ctx, a, rdbName);
  if (!ancestors.length) return [];
  const stored = await ctx.db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        inArray(
          channels.id,
          ancestors.map((p) => p.id),
        ),
      ),
    );
  const ids = new Set(stored.map((p) => p.id));
  return ancestors.map(({ kind, name, id }) => ({
    kind,
    name,
    channelId: ids.has(id) ? id : null,
  }));
}

// The caller holds the workspace/event lock. A child event is the first
// content of a previously empty parent, so allocate its destination here.
export async function ensureDataParent(
  ctx: CommandContext,
  rdbId: string,
  id: string,
  type: "schema" | "rdb" | "metric_view",
  name: string,
  metricViewId?: string,
) {
  const workspaceId = ctx.actor.workspaceId;
  const added = await ctx.db
    .insert(channels)
    .values({
      id,
      type,
      name,
      workspaceId,
      rdbId,
      creatorId: ctx.actor.memberId,
      metricViewId,
    })
    .onConflictDoNothing()
    .returning({ id: channels.id });
  if (added.length)
    await ctx.emit(
      "dataChannel.created",
      { rdbId, channelId: id },
      { type: "rdb", id: rdbId },
    );
}

export async function dataEventParents(
  ctx: CommandContext,
  channel: typeof channels.$inferSelect,
) {
  const rdb = channelRdbId(channel);
  let a: DataChannelAddress = { rdb, schema: channel.name };
  if (channel.type === "metric_view") {
    a = { rdb, metric_view: channel.name };
  } else if (channel.type === "table") {
    const address = await storedTableChannelAddress(ctx, channel.id);
    if (!address) return [];
    a = address;
  }
  let rdbName = "Workspace";
  if (rdb === channel.workspaceId) {
    const [settings] = await ctx.db
      .select({ name: builtinRdbSettings.displayName })
      .from(builtinRdbSettings)
      .where(eq(builtinRdbSettings.workspaceId, rdb));
    rdbName = settings?.name ?? "Workspace";
  } else {
    const [ext] = await ctx.db
      .select({ name: externalRdbs.displayName })
      .from(externalRdbs)
      .where(
        and(
          eq(externalRdbs.id, rdb),
          eq(externalRdbs.workspaceId, channel.workspaceId),
        ),
      );
    if (!ext) return [];
    rdbName = ext.name;
  }
  const ancestors = await parents(ctx, a, rdbName);
  for (const parent of ancestors)
    await ensureDataParent(ctx, rdb, parent.id, parent.kind, parent.name);
  return ancestors;
}
