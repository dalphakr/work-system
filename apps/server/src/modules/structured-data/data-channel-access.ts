import { members } from "@work-system/db/schema/account";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import {
  externalRdbs as connections,
  externalRdbMembers as participants,
} from "@work-system/db/schema/external-rdb";
import { externalTableChannels } from "@work-system/db/schema/table-comments";
import type { RdbSummary } from "@work-system/protocol/rdb";
import { and, asc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { readableBuiltin } from "./builtin-access.ts";

type Reader = Pick<CommandContext, "db" | "actor"> &
  Partial<Pick<CommandContext, "pluginSqlView">>;

export type DataRdbAccess = {
  kind: "builtin" | "postgres";
  summary: RdbSummary;
  includedSchemas: string[] | null;
};

export function channelRdbId(channel: {
  workspaceId: string;
  rdbId?: string | null;
}) {
  return channel.rdbId ?? channel.workspaceId;
}

function externalScope(ctx: Reader) {
  return and(
    eq(connections.workspaceId, ctx.actor.workspaceId),
    isNull(connections.archivedAt),
    or(
      eq(connections.private, false),
      eq(connections.ownerId, ctx.actor.memberId),
      inArray(
        connections.id,
        ctx.db
          .select({ id: participants.rdbId })
          .from(participants)
          .where(eq(participants.memberId, ctx.actor.memberId)),
      ),
    ),
  );
}

function toExternalSummary(
  ctx: Reader,
  row: typeof connections.$inferSelect,
  admin: boolean | null,
): RdbSummary {
  const role: RdbSummary["my_role"] =
    row.ownerId === ctx.actor.memberId
      ? "owner"
      : admin === null
        ? null
        : admin
          ? "admin"
          : "member";
  return {
    id: row.id,
    name: row.name,
    display_name: row.displayName,
    kind: "postgres",
    visibility: row.private ? "private" : "public",
    status: row.archivedAt
      ? "archived"
      : row.unavailable
        ? "unavailable"
        : "available",
    can_write: row.canWrite,
    require_review: row.requireReview,
    my_role: role,
  };
}

export async function readableDataRdb(
  ctx: Reader,
  key: string,
): Promise<DataRdbAccess | null> {
  if (key === "workspace" || key === ctx.actor.workspaceId) {
    const builtin = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
    if (!builtin) return null;
    return {
      kind: "builtin",
      summary: builtin.summary,
      includedSchemas: null,
    };
  }
  if (ctx.pluginSqlView) return null;
  const [row] = await ctx.db
    .select({
      rdb: connections,
      admin: participants.admin,
    })
    .from(connections)
    .innerJoin(
      members,
      and(
        eq(members.workspaceId, connections.workspaceId),
        eq(members.id, ctx.actor.memberId),
        eq(members.active, true),
      ),
    )
    .leftJoin(
      participants,
      and(
        eq(participants.rdbId, connections.id),
        eq(participants.memberId, members.id),
      ),
    )
    .where(
      and(
        externalScope(ctx),
        or(eq(connections.name, key), sql`${connections.id}::text = ${key}`),
      ),
    );
  if (!row) return null;
  return {
    kind: "postgres",
    summary: toExternalSummary(ctx, row.rdb, row.admin),
    includedSchemas: row.rdb.includedSchemas,
  };
}

export async function readableChannelRdb(
  ctx: Reader,
  channel: {
    id: string;
    workspaceId: string;
    rdbId?: string | null;
    type: string;
    name: string;
  },
): Promise<DataRdbAccess | null> {
  const rdb = await readableDataRdb(ctx, channelRdbId(channel));
  if (!rdb) return null;
  if (rdb.kind === "postgres" && rdb.includedSchemas) {
    if (
      channel.type === "schema" &&
      !rdb.includedSchemas.includes(channel.name)
    )
      return null;
    if (channel.type === "table") {
      const [mapping] = await ctx.db
        .select({ schemaName: externalTableChannels.schemaName })
        .from(externalTableChannels)
        .where(
          and(
            eq(externalTableChannels.channelId, channel.id),
            eq(externalTableChannels.rdbId, rdb.summary.id),
          ),
        );
      if (!mapping || !rdb.includedSchemas.includes(mapping.schemaName))
        return null;
    }
  }
  return rdb;
}

export async function readableDataRdbs(
  ctx: Reader,
): Promise<Map<string, DataRdbAccess>> {
  const result = new Map<string, DataRdbAccess>();
  const builtin = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
  if (builtin)
    result.set(builtin.summary.id, {
      kind: "builtin",
      summary: builtin.summary,
      includedSchemas: null,
    });
  if (ctx.pluginSqlView) return result;
  const rows = await ctx.db
    .select({
      rdb: connections,
      admin: participants.admin,
    })
    .from(connections)
    .innerJoin(
      members,
      and(
        eq(members.workspaceId, connections.workspaceId),
        eq(members.id, ctx.actor.memberId),
        eq(members.active, true),
      ),
    )
    .leftJoin(
      participants,
      and(
        eq(participants.rdbId, connections.id),
        eq(participants.memberId, members.id),
      ),
    )
    .where(externalScope(ctx))
    .orderBy(asc(connections.name));
  for (const row of rows)
    result.set(row.rdb.id, {
      kind: "postgres",
      summary: toExternalSummary(ctx, row.rdb, row.admin),
      includedSchemas: row.rdb.includedSchemas,
    });
  return result;
}

/**
 * Matches active `members` rows that participate in an external RDB
 * (owner or listed in `external_rdb_member`).
 */
export function externalRdbParticipant(
  rdbId: string,
  memberIdExpr: SQL = sql`${members.id}`,
) {
  return sql`exists (
    select 1
    from ${connections} er
    where er.id = ${rdbId}::uuid
      and er.archived_at is null
      and (
        er.owner_id = ${memberIdExpr}
        or exists (
          select 1
          from ${participants} em
          where em.rdb_id = er.id
            and em.member_id = ${memberIdExpr}
        )
      )
  )`;
}

/**
 * Matches active `members` rows in `workspaceId` that can currently read `rdbId`
 * (and optional external `schemaName` when set).
 */
export function memberCanReadDataRdb(
  workspaceId: string,
  rdbId: string,
  memberIdExpr: SQL = sql`${members.id}`,
  memberRoleExpr: SQL = sql`${members.role}`,
  schemaName?: string,
) {
  if (rdbId === workspaceId) {
    return sql`(
      not exists (
        select 1
        from ${builtinRdbSettings} s
        where s.workspace_id = ${workspaceId}::uuid
          and s.private = true
      )
      or ${memberRoleExpr} = 'owner'
      or exists (
        select 1
        from ${builtinRdbMembers} bm
        where bm.member_id = ${memberIdExpr}
      )
    )`;
  }
  return sql`exists (
    select 1
    from ${connections} er
    where er.id = ${rdbId}::uuid
      and er.workspace_id = ${workspaceId}::uuid
      and er.archived_at is null
      and (
        not er.private
        or er.owner_id = ${memberIdExpr}
        or exists (
          select 1
          from ${participants} em
          where em.rdb_id = er.id
            and em.member_id = ${memberIdExpr}
        )
      )
      ${schemaName !== undefined ? sql`and er.included_schemas @> jsonb_build_array(${schemaName}::text)` : sql.empty()}
  )`;
}
