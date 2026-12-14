import type { BuiltinSchemaSnapshot } from "@work-system/db/schema/builtin-rdb";
import { channels } from "@work-system/db/schema/conversations";
import {
  externalTableChannels,
  tableChannels,
} from "@work-system/db/schema/table-comments";
import type { TableChannelAddress } from "@work-system/protocol/data-channels";
import { and, eq } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { reconcileChannelRowAnchors } from "./row-anchor-renames.ts";

export type TableMappingRow = {
  channelId: string;
  workspaceId: string;
  rdbId: string;
  schemaName: string;
  tableName: string;
  lastKnownOid: number | null;
};

export async function mappingAt(
  ctx: CommandContext,
  a: TableChannelAddress,
): Promise<TableMappingRow[]> {
  if (a.rdb === ctx.actor.workspaceId) {
    const rows = await ctx.db
      .select()
      .from(tableChannels)
      .where(
        and(
          eq(tableChannels.workspaceId, a.rdb),
          eq(tableChannels.schemaName, a.schema),
          eq(tableChannels.tableName, a.table),
        ),
      );
    return rows.map((row) => ({ ...row, rdbId: row.workspaceId }));
  }
  return ctx.db
    .select()
    .from(externalTableChannels)
    .where(
      and(
        eq(externalTableChannels.workspaceId, ctx.actor.workspaceId),
        eq(externalTableChannels.rdbId, a.rdb),
        eq(externalTableChannels.schemaName, a.schema),
        eq(externalTableChannels.tableName, a.table),
      ),
    );
}

// DB-09 owns the workspace lock and passes the same visible catalog snapshot
// that will be committed to the cache. Resolve movable chains before applying
// the name-based fallback to the remaining discussions.
export async function reconcileTableChannels(
  ctx: CommandContext,
  rdb: string,
  schemas: BuiltinSchemaSnapshot[],
) {
  const isBuiltin = rdb === ctx.actor.workspaceId;
  const stored: TableMappingRow[] = isBuiltin
    ? (
        await ctx.db
          .select()
          .from(tableChannels)
          .where(eq(tableChannels.workspaceId, rdb))
      ).map((row) => ({ ...row, rdbId: row.workspaceId }))
    : await ctx.db
        .select()
        .from(externalTableChannels)
        .where(
          and(
            eq(externalTableChannels.workspaceId, ctx.actor.workspaceId),
            eq(externalTableChannels.rdbId, rdb),
          ),
        );
  if (!stored.length) return false;
  const addressKey = (schema: string, table: string) =>
    JSON.stringify([schema, table]);
  const occupied = new Set(
    stored.map((r) => addressKey(r.schemaName, r.tableName)),
  );
  const byOid = new Map<number, { schema: string; table: string }>();
  const byName = new Map<string, number>();
  for (const schema of schemas)
    for (const table of schema.tables) {
      byOid.set(table.oid, { schema: schema.name, table: table.name });
      byName.set(addressKey(schema.name, table.name), table.oid);
    }
  type Move = {
    row: TableMappingRow;
    target: { schema: string; table: string };
  };
  const waiting = new Map<string, Move>();
  const ready: Move[] = [];
  for (const row of stored) {
    if (row.lastKnownOid === null) continue;
    const target = byOid.get(row.lastKnownOid);
    if (
      !target ||
      (target.schema === row.schemaName && target.table === row.tableName)
    )
      continue;
    const key = addressKey(target.schema, target.table);
    const move = { row, target };
    waiting.set(key, move);
    if (!occupied.has(key)) ready.push(move);
  }

  // Each OID has one current address. Moving into a vacancy opens exactly
  // one more source address for the next channel in the chain.
  const changed = new Set<string>();
  const finalOid = new Map<string, number | null>(
    stored.map((row) => [row.channelId, row.lastKnownOid]),
  );
  for (const { row, target } of ready) {
    if (isBuiltin) {
      await ctx.db
        .update(tableChannels)
        .set({ schemaName: target.schema, tableName: target.table })
        .where(eq(tableChannels.channelId, row.channelId));
    } else {
      await ctx.db
        .update(externalTableChannels)
        .set({ schemaName: target.schema, tableName: target.table })
        .where(eq(externalTableChannels.channelId, row.channelId));
    }
    await ctx.db
      .update(channels)
      .set({ name: `${target.schema}.${target.table}` })
      .where(eq(channels.id, row.channelId));
    changed.add(row.channelId);
    const predecessor = waiting.get(addressKey(row.schemaName, row.tableName));
    if (predecessor) ready.push(predecessor);
  }

  // A stationary destination or cycle never had a vacancy. Rebind those
  // discussions by name only after resolving every movable chain.
  for (const row of stored) {
    if (changed.has(row.channelId)) continue;
    const oid = byName.get(addressKey(row.schemaName, row.tableName)) ?? null;
    finalOid.set(row.channelId, oid);
    if (oid === row.lastKnownOid) continue;
    if (isBuiltin) {
      await ctx.db
        .update(tableChannels)
        .set({ lastKnownOid: oid })
        .where(eq(tableChannels.channelId, row.channelId));
    } else {
      await ctx.db
        .update(externalTableChannels)
        .set({ lastKnownOid: oid })
        .where(eq(externalTableChannels.channelId, row.channelId));
    }
    changed.add(row.channelId);
  }
  // Repair any pre-upgrade row anchors whose PK columns were renamed in
  // recorded Work System history for the same live relation OID.
  if (isBuiltin) {
    for (const row of stored) {
      const liveOid = finalOid.get(row.channelId) ?? null;
      if (liveOid !== null && byOid.has(liveOid))
        await reconcileChannelRowAnchors(ctx.db, rdb, row.channelId, liveOid);
    }
  }
  for (const channelId of changed) {
    await ctx.emit(
      "channel.updated",
      { channelId },
      { type: "channel", id: channelId },
    );
  }
  return changed.size > 0;
}
