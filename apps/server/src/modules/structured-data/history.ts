import { user } from "@work-system/db/schema/account";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullHistory as history,
} from "@work-system/db/schema/data-pulls";
import {
  projectIssues,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import { dataChange } from "@work-system/protocol/data-pulls";
import { schemaAtRenameEnd } from "@work-system/protocol/schema-edit";
import { externalTableRevertBlock } from "@work-system/protocol/table-drop";
import { and, desc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { visiblePost } from "../conversations/access.ts";
import { projectVisibility } from "../projects/access.ts";
import { builtinReader } from "./builtin-access.ts";
import { externalHistoryReader } from "./external-rdb.ts";
import { recordedAgentNames } from "./recording-agents.ts";

const pageSize = 100;

function readablePullLinks(ctx: CommandContext) {
  const pull = dataOnlyPulls;
  const member = ctx.actor.memberId;
  const liveIssue = ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.id, pull.issueId),
        eq(threads.channelId, channels.id),
        isNull(threads.deletedAt),
        visiblePost(member),
      ),
    );
  return ctx.db
    .select({ id: pull.threadId, title: pull.title })
    .from(pull)
    .innerJoin(
      threads,
      and(
        eq(threads.id, pull.threadId),
        eq(threads.type, "pr"),
        eq(threads.parentThreadId, pull.issueId),
      ),
    )
    .innerJoin(channels, eq(channels.id, threads.channelId))
    .innerJoin(projectIssues, eq(projectIssues.threadId, pull.issueId))
    .innerJoin(
      projects,
      and(
        eq(projects.id, channels.projectId),
        eq(projects.id, projectIssues.projectId),
      ),
    )
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, member),
      ),
    )
    .where(
      and(
        projectVisibility(ctx.actor),
        eq(channels.workspaceId, ctx.actor.workspaceId),
        isNull(threads.deletedAt),
        visiblePost(member),
        exists(liveIssue),
        sql`(${channels.type} not in ('dm','self','group_dm') or exists(select 1 from ${channelMembers}
        where ${channelMembers.channelId}=${channels.id} and ${channelMembers.userId}=${member}))`,
      ),
    )
    .as("history_visible_pr");
}

type ListInput = z.output<typeof dataHistoryCommands.list.input>;
async function readHistory(
  ctx: CommandContext,
  { rdb, schema, table, cursor, includeRevertStatus }: ListInput,
  entryId?: string,
) {
  const { workspaceId } = ctx.actor;
  const missing = () =>
    new CommandError("not_found", "Database not found.", 404);
  const id = rdb === "workspace" ? workspaceId : rdb;
  if (!z.uuid().safeParse(id).success) throw missing();
  const external =
    id === workspaceId
      ? null
      : externalHistoryReader(ctx, id).as("external_history_reader");
  const reader =
    external ?? builtinReader(ctx, workspaceId, false).as("history_reader");
  const links = readablePullLinks(ctx);
  // PostgreSQL stores microseconds; a JavaScript Date cursor could skip peers.
  const createdAt = sql<string>`to_char(${history.createdAt} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const pattern = {
    rdbId: id,
    schemaName: schema,
    tableName: table,
  };
  // A rename is part of both the recorded source and destination table history.
  const destination = {
    rdbId: id,
    schemaName: schema,
    op: "structure",
    targetKind: "table",
    after: { name: table },
  };
  const renamed = sql`change @> ${JSON.stringify(destination)}::jsonb and change->'before' ? 'definitionHash'
    and change->'before'->>'name'=change->>'tableName' and not (change->'before' ? 'columnNumber')`;
  // A schema rename (DE-07) also belongs to the destination schema's history.
  const schemaDestination = {
    rdbId: id,
    op: "structure",
    targetKind: "schema",
    after: { name: schema },
  };
  const tableAnySchema = { rdbId: id, tableName: table };
  const renamedAnySchema = {
    rdbId: id,
    op: "structure",
    targetKind: "table",
    after: { name: table },
  };
  const schemaRenamedInEntry = schema
    ? sql`${history.changes} @> ${JSON.stringify([schemaDestination])}::jsonb`
    : sql`false`;
  const matches = table
    ? sql`(change @> ${JSON.stringify(pattern)}::jsonb or (${renamed}) or (${schemaRenamedInEntry} and (change @> ${JSON.stringify(tableAnySchema)}::jsonb or (change @> ${JSON.stringify(renamedAnySchema)}::jsonb and change->'before' ? 'definitionHash' and change->'before'->>'name'=change->>'tableName' and not (change->'before' ? 'columnNumber')))))`
    : schema
      ? sql`(change @> ${JSON.stringify(pattern)}::jsonb or change @> ${JSON.stringify(schemaDestination)}::jsonb)`
      : sql`change @> ${JSON.stringify(pattern)}::jsonb`;
  // Keep the reader even on an empty page. A missing reader remains a 404.
  const rows = await ctx.db
    .select({
      id: history.id,
      directRequest: history.applyRequestId,
      actorId: history.memberId,
      actorName: user.name,
      avatar: user.image,
      cloudAgentId: history.cloudAgentId,
      agentAlias: history.agentAlias,
      createdAt: createdAt.as("history_time"),
      pullId: links.id,
      title: links.title,
      ...(includeRevertStatus && {
        blocked: sql<boolean>`${history.changes} @> '[{"keptValues":{"kind":"not_kept"}}]'::jsonb`,
      }),
      allChanges:
        table || (schema && external && includeRevertStatus)
          ? history.changes
          : sql<unknown>`null`,
      changes: sql<unknown>`(select coalesce(jsonb_agg(change), '[]'::jsonb)
            from jsonb_array_elements(${history.changes}) change
            where ${matches})`,
    })
    .from(reader)
    .leftJoin(
      history,
      and(
        eq(history.rdbId, id),
        // An external reader sees the shown schemas (DX-03) and the names
        // that a recorded schema rename or deletion retired from them.
        external
          ? sql`not exists(select from jsonb_array_elements(${history.changes}) change where (change->>'schemaName') is not null and not (${external.rdb.includedSchemas} ? (change->>'schemaName'))
              and not exists(select from ${history} retired cross join jsonb_array_elements(retired.changes) edit
                where retired.rdb_id=${id} and edit->>'targetKind'='schema' and jsonb_typeof(edit->'before')='object'
                  and edit->>'schemaName'=change->>'schemaName'))`
          : undefined,
        entryId ? eq(history.id, entryId) : undefined,
        table
          ? sql`(${history.changes} @> ${JSON.stringify([pattern])}::jsonb or
            (${history.changes} @> ${JSON.stringify([destination])}::jsonb and exists(select from jsonb_array_elements(${history.changes}) change where ${renamed})) or
            (${schemaRenamedInEntry} and (${history.changes} @> ${JSON.stringify([tableAnySchema])}::jsonb or ${history.changes} @> ${JSON.stringify([renamedAnySchema])}::jsonb)))`
          : schema
            ? sql`(${history.changes} @> ${JSON.stringify([pattern])}::jsonb or ${history.changes} @> ${JSON.stringify([schemaDestination])}::jsonb)`
            : undefined,
        cursor
          ? sql`(${history.createdAt},${history.id}) < (${cursor.createdAt}::timestamptz,${cursor.id}::uuid)`
          : undefined,
      ),
    )
    .leftJoin(user, eq(user.id, history.memberId))
    .leftJoin(links, eq(links.id, history.pullId))
    .orderBy(desc(history.createdAt), desc(history.id))
    .limit(entryId ? 1 : pageSize + 1);
  if (!rows.length) throw missing();
  const agentIds = [...new Set(rows.flatMap((row) => row.cloudAgentId ?? []))];
  const agents = new Map(
    (agentIds.length
      ? await ctx.db
          .select({
            id: cloudAgents.id,
            service: cloudAgents.service,
            status: cloudAgents.status,
            connectedBy: user.name,
          })
          .from(cloudAgents)
          .innerJoin(user, eq(user.id, cloudAgents.memberId))
          .where(inArray(cloudAgents.id, agentIds))
      : []
    ).map((agent) => [agent.id, agent]),
  );
  const entries = rows.slice(0, pageSize).flatMap((entry) => {
    if (!entry.id || !entry.actorId) return [];
    let changes = z
      .array(dataChange)
      .parse(entry.changes)
      .sort((a, b) => a.seq - b.seq);
    const full = entry.allChanges
      ? z
          .array(dataChange)
          .parse(entry.allChanges)
          .sort((a, b) => a.seq - b.seq)
      : changes;
    if (table && schema && entry.allChanges) {
      changes = changes.filter(
        (c) =>
          "schemaName" in c &&
          (c.schemaName === schema ||
            schemaAtRenameEnd(full, id, c.schemaName) === schema),
      );
      if (!changes.length) return [];
    }
    const revertBlockedReason =
      external && includeRevertStatus
        ? externalTableRevertBlock(full)
        : undefined;
    // The Agent that asked is the actor. The member who allowed it stays in
    // memberId (P-269).
    const agent = entry.cloudAgentId
      ? agents.get(entry.cloudAgentId)
      : undefined;
    return [
      {
        id: entry.id,
        rdbId: id,
        createdAt: entry.createdAt,
        actor: agent
          ? {
              id: agent.id,
              name: entry.agentAlias ?? "Agent",
              cloudAgent: {
                id: agent.id,
                service: agent.service,
                disconnected: agent.status === "disconnected",
                connectedBy: agent.connectedBy,
              },
              allowedBy: {
                id: entry.actorId,
                name: entry.actorName ?? entry.actorId,
              },
            }
          : {
              id: entry.actorId,
              name: entry.actorName ?? entry.actorId,
              ...(entry.avatar && { avatarSrc: entry.avatar }),
            },
        source: entry.directRequest
          ? ("apply" as const)
          : ("pull_request" as const),
        pullRequest:
          entry.pullId && entry.title !== null
            ? { id: entry.pullId, title: entry.title }
            : null,
        ...(revertBlockedReason && { revertBlockedReason }),
        ...(entry.blocked && { revertBlockedByUnkeptData: true as const }),
        changes,
      },
    ];
  });
  const { recordedAgentNames: names = {} } = await recordedAgentNames(
    ctx,
    entries.flatMap((entry) => entry.changes),
  );
  const items = entries.map((entry) => {
    const own = entry.changes.flatMap((change) => {
      const name = names[change.id];
      return name ? [[change.id, name] as const] : [];
    });
    return own.length
      ? { ...entry, recordedAgentNames: Object.fromEntries(own) }
      : entry;
  });
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > pageSize && last
        ? { createdAt: last.createdAt, id: last.id }
        : null,
  };
}

export function registerDataHistory(registry: Registry) {
  registry.register(dataHistoryCommands.list, (input, ctx) =>
    readHistory(ctx, input),
  );
  registry.register(dataHistoryCommands.get, async ({ rdb, id }, ctx) => {
    const { items } = await readHistory(
      ctx,
      { rdb, includeRevertStatus: true },
      id,
    );
    const entry = items[0];
    if (!entry) throw new CommandError("not_found", "Database not found.", 404);
    return entry;
  });
}
