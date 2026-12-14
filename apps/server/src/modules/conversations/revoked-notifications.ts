import { members } from "@work-system/db/schema/account";
import { builtinRdbMembers } from "@work-system/db/schema/builtin-rdb";
import {
  channels,
  notifications,
  threads,
} from "@work-system/db/schema/conversations";
import { projectMembers } from "@work-system/db/schema/projects";
import { externalTableChannels } from "@work-system/db/schema/table-comments";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";

export type RdbRevocationScope =
  | { kind: "member"; userId: string }
  | { kind: "members"; userIds: string[] }
  | { kind: "non_builtin_participants" }
  | { kind: "all_members" };

/**
 * Deletes notifications for threads in a project that a member (or all
 * non-members when a project turns private) can no longer view (05 NT-08).
 * Thread follows are preserved per 05 FW-07.
 */
export async function deleteRevokedProjectNotifications(
  ctx: CommandContext,
  projectId: string,
  userId?: string,
) {
  const projectThreads = ctx.db
    .select({ id: threads.id })
    .from(threads)
    .innerJoin(channels, eq(channels.id, threads.channelId))
    .where(
      and(
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.projectId, projectId),
      ),
    );
  const recipientFilter = userId
    ? eq(notifications.userId, userId)
    : sql`not exists (
        select 1
        from ${projectMembers} pm
        where pm.project_id = ${projectId}
          and pm.user_id = ${notifications.userId}
      )`;
  await ctx.db
    .delete(notifications)
    .where(
      and(recipientFilter, inArray(notifications.threadId, projectThreads)),
    );
}

function rdbScopeCondition(
  workspaceId: string,
  scope: RdbRevocationScope,
): SQL {
  if (scope.kind === "member") return eq(notifications.userId, scope.userId);
  if (scope.kind === "members")
    return inArray(notifications.userId, scope.userIds);
  if (scope.kind === "all_members") return sql`true`;
  return sql`not exists (
    select 1
    from ${members} m
    left join ${builtinRdbMembers} rm on rm.member_id = m.id
    where m.workspace_id = ${workspaceId}::uuid
      and m.id = ${notifications.userId}
      and (m.role = 'owner' or rm.member_id is not null)
  )`;
}

function workspaceThreadPredicate(workspaceId: string): SQL {
  return sql`exists (
    select 1
    from ${threads} t
    join ${channels} c on c.id = t.channel_id
    where t.id = ${notifications.threadId}
      and c.workspace_id = ${workspaceId}
  )`;
}

function directRdbThreadPredicate(
  workspaceId: string,
  rdbId: string,
  schemas?: readonly string[],
): SQL | null {
  if (schemas?.length) {
    if (rdbId === workspaceId) return null;
    const names = sql.join(
      schemas.map((s) => sql`${s}`),
      sql`, `,
    );
    return sql`exists (
      select 1
      from ${threads} t
      join ${channels} c on c.id = t.channel_id
      where t.id = ${notifications.threadId}
        and c.workspace_id = ${workspaceId}
        and c.rdb_id = ${rdbId}::uuid
        and (
          (c.type = 'schema' and c.name in (${names}))
          or (
            c.type = 'table'
            and exists (
              select 1
              from ${externalTableChannels} etc
              where etc.channel_id = c.id
                and etc.rdb_id = ${rdbId}::uuid
                and etc.schema_name in (${names})
            )
          )
        )
    )`;
  }
  return sql`exists (
    select 1
    from ${threads} t
    join ${channels} c on c.id = t.channel_id
    where t.id = ${notifications.threadId}
      and c.workspace_id = ${workspaceId}
      and (
        t.data_review_rdb_id = ${rdbId}::uuid
        or (
          c.type in ('rdb', 'schema', 'table', 'metric_view')
          and coalesce(c.rdb_id, c.workspace_id::uuid) = ${rdbId}::uuid
        )
      )
  )`;
}

function dataTargetPredicate(
  workspaceId: string,
  rdbId: string,
  schemas?: readonly string[],
): SQL {
  const targetMatch = schemas?.length
    ? sql`target->>'rdbId' = ${rdbId} and target->>'schemaName' in (${sql.join(
        schemas.map((s) => sql`${s}`),
        sql`, `,
      )})`
    : sql`target->>'rdbId' = ${rdbId}`;
  return sql`(
    ${workspaceThreadPredicate(workspaceId)}
    and jsonb_typeof(${notifications.eventData}->'dataTargets') = 'array'
    and exists (
      select 1
      from jsonb_array_elements(${notifications.eventData}->'dataTargets') as target
      where ${targetMatch}
    )
  )`;
}

/**
 * Locks candidate RDB notification rows in primary-key order before taking the
 * workspace row lock in built-in RDB commands, matching the
 * `notifications -> workspaces` lock order of read/mark commands.
 */
export async function lockRdbNotifications(
  ctx: CommandContext,
  rdbId: string,
  scope: RdbRevocationScope,
  schemas?: readonly string[],
) {
  const workspaceId = ctx.actor.workspaceId;
  const direct = directRdbThreadPredicate(workspaceId, rdbId, schemas);
  const targets = dataTargetPredicate(workspaceId, rdbId, schemas);
  const match = direct ? or(direct, targets) : targets;
  await ctx.db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(rdbScopeCondition(workspaceId, scope), match))
    .orderBy(notifications.id)
    .for("update");
}

/**
 * Deletes notifications whose thread or entire data scope became unreadable on
 * RDB access revocation, and prunes revoked targets from multi-RDB
 * `data_updated` notifications so previously revoked scopes never return on
 * re-grant (05 NT-05, NT-08, UR-12, 08 DR-21). Follows are preserved (05 FW-07).
 * Returns the deduplicated list of affected recipient member IDs.
 */
export async function revokeRdbNotifications(
  ctx: CommandContext,
  rdbId: string,
  scope: RdbRevocationScope,
  schemas?: readonly string[],
): Promise<string[]> {
  const workspaceId = ctx.actor.workspaceId;
  const scopeFilter = rdbScopeCondition(workspaceId, scope);
  const affected = new Set<string>();

  const direct = directRdbThreadPredicate(workspaceId, rdbId, schemas);
  if (direct) {
    const deleted = await ctx.db
      .delete(notifications)
      .where(and(scopeFilter, direct))
      .returning({ userId: notifications.userId });
    for (const row of deleted) affected.add(row.userId);
  }

  const targetRows = await ctx.db
    .select({
      id: notifications.id,
      userId: notifications.userId,
      eventData: notifications.eventData,
    })
    .from(notifications)
    .where(and(scopeFilter, dataTargetPredicate(workspaceId, rdbId, schemas)))
    .orderBy(notifications.id)
    .for("update");

  const schemaSet = schemas?.length ? new Set(schemas) : null;
  const deleteIds: string[] = [];
  for (const row of targetRows) {
    const eventData = row.eventData;
    const rawTargets =
      eventData && Array.isArray(eventData.dataTargets)
        ? eventData.dataTargets
        : null;
    if (!rawTargets) continue;
    const remaining = rawTargets.filter((item) => {
      if (!item || typeof item !== "object") return false;
      if (!("rdbId" in item) || item.rdbId !== rdbId) return true;
      if (!schemaSet) return false;
      return (
        !("schemaName" in item) ||
        typeof item.schemaName !== "string" ||
        !schemaSet.has(item.schemaName)
      );
    });
    if (remaining.length === 0) {
      deleteIds.push(row.id);
      affected.add(row.userId);
    } else if (remaining.length < rawTargets.length) {
      await ctx.db
        .update(notifications)
        .set({ eventData: { ...eventData, dataTargets: remaining } })
        .where(eq(notifications.id, row.id));
      affected.add(row.userId);
    }
  }

  if (deleteIds.length) {
    await ctx.db
      .delete(notifications)
      .where(inArray(notifications.id, deleteIds));
  }

  return [...affected];
}
