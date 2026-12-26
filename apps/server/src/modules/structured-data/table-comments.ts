import { isDeepStrictEqual } from "node:util";
import {
  bindFixedRowViewer,
  fixedQuery,
  fixedRowSource,
  UnprovedRead,
} from "@work-system/db/fixed-row-source";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import { quote } from "@work-system/db/row-preview";
import { workspaces } from "@work-system/db/schema/account";
import { channelDirectory } from "@work-system/db/schema/channel-directory";
import { channels, threads } from "@work-system/db/schema/conversations";
import { metricViews } from "@work-system/db/schema/metrics";
import { allowedPluginPosts } from "@work-system/db/schema/plugin-sql-directory";
import {
  externalTableChannels,
  tableChannels,
  tableRowAnchors,
} from "@work-system/db/schema/table-comments";
import { readableThreads } from "@work-system/db/schema/thread-directory";
import { firstLine } from "@work-system/markdown/first-line";
import {
  type DataChannelAddress,
  dataChannelCommands,
  type RowAnchor,
  type TableChannelAddress,
} from "@work-system/protocol/data-channels";
import type { OriginalRowsPage } from "@work-system/protocol/rdb-structure";
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import { rewriteConversationLinksForPreview } from "../../agent-private-links.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { visiblePost } from "../conversations/access.ts";
import { type PostInput, postThread } from "../conversations/threads.ts";
import { catalog, listedRelation, listedSchema } from "./catalog-cache.ts";
import {
  dataChannelId as channelId,
  ensureDataParent,
  hasTable,
  parentViews,
  schemaChannelId,
  storedTableChannelAddress,
  storedTableChannelMapping,
} from "./channel-hierarchy.ts";
import {
  channelRdbId,
  readableChannelRdb,
  readableDataRdb,
} from "./data-channel-access.ts";
import { externalCatalog, withExternalSchemaRead } from "./external-rdb.ts";
import {
  historicalPkRenameEpochs,
  matchesPkRenameEpoch,
  type PkRenameEpoch,
  primaryKeyColumnsByOid,
  UTC_MICROSECOND_FORMAT,
} from "./row-anchor-renames.ts";
import { mappingAt, reconcileTableChannels } from "./table-channel-identity.ts";
import { type OriginalTableKey, originalTableKeys } from "./table-keys.ts";

const missing = () => new CommandError("not_found", "Table not found.", 404);
const invalid = (message: string) => new CommandError("invalid_input", message);
type Address = TableChannelAddress;

const externalRelationPredicate = sql`c.relkind in ('r','p','v','m') and pg_catalog.has_table_privilege(c.oid,'SELECT')`;

async function tableAddress(ctx: CommandContext, id: string): Promise<Address> {
  const address = await storedTableChannelAddress(ctx, id);
  if (!address) throw missing();
  return address;
}
async function fromChannel(
  ctx: CommandContext,
  id: string,
): Promise<DataChannelAddress> {
  if (id.startsWith("dt-")) return tableAddress(ctx, id);
  const [row] = await ctx.db
    .select({
      type: channels.type,
      schema: channels.name,
      rdbId: channels.rdbId,
    })
    .from(channels)
    .where(
      and(eq(channels.id, id), eq(channels.workspaceId, ctx.actor.workspaceId)),
    );
  if (!row) throw missing();
  const rdb = channelRdbId({
    workspaceId: ctx.actor.workspaceId,
    rdbId: row.rdbId,
  });
  if (row.type === "rdb") return { rdb };
  if (row.type === "metric_view") return { rdb, metric_view: row.schema };
  if (row.type === "schema") return { rdb, schema: row.schema };
  throw missing();
}
async function access(
  ctx: CommandContext,
  a: DataChannelAddress,
  write: boolean,
) {
  const reader = await readableDataRdb(ctx, a.rdb);
  if (!reader) throw missing();
  if (
    reader.kind === "postgres" &&
    a.schema !== undefined &&
    !reader.includedSchemas?.includes(a.schema)
  )
    throw missing();
  if (write && !reader.summary.my_role)
    throw new CommandError("forbidden", "Join the database first.", 403);
  return reader.summary;
}
async function relation(ctx: CommandContext, a: Address) {
  if (a.rdb === ctx.actor.workspaceId) {
    const [row] = await ctx.db.execute<{
      oid: number;
      kind: string;
    }>(sql`select c.oid::bigint::float8 as oid,c.relkind as kind from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace where ${listedSchema} and ${listedRelation}
      and n.nspname::text=${a.schema} and c.relname::text=${a.table}`);
    return row;
  }
  return withExternalSchemaRead(
    ctx,
    { rdb: a.rdb, schema: a.schema },
    async ({ tx }) => {
      const query = fixedQuery(tx);
      const [row] = await query<{
        oid: number;
        kind: string;
      }>(sql`select c.oid::int8::float8 as oid, c.relkind as kind
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where ${externalRelationPredicate}
          and n.nspname::text = ${a.schema}
          and c.relname::text = ${a.table}
          and pg_catalog.has_schema_privilege(n.oid, 'USAGE')`);
      return row;
    },
  );
}
export async function tableChannelTarget(ctx: CommandContext, id: string) {
  const a = await tableAddress(ctx, id);
  const rdb = await access(ctx, a, false);
  let exists = true;
  try {
    exists = !!(await relation(ctx, a));
  } catch (error) {
    if (error instanceof CommandError && error.code === "rdb_unavailable") {
      // DX-06: keep existing channel readable without falsely flagging table deleted while unreachable.
      exists = true;
    } else {
      throw error;
    }
  }
  return {
    ...a,
    rdbDisplayName: rdb.display_name,
    exists,
  };
}
export async function dataChannelTarget(
  ctx: CommandContext,
  channel: typeof channels.$inferSelect,
) {
  const reader = await readableChannelRdb(ctx, channel);
  if (!reader) return undefined;
  return {
    rdb: reader.summary.id,
    rdbDisplayName: reader.summary.display_name,
  };
}
async function checkSchema(ctx: CommandContext, a: DataChannelAddress) {
  if (a.schema === undefined) return;
  if (a.rdb === ctx.actor.workspaceId) {
    const rows = await ctx.db.execute(
      sql`select 1 from pg_catalog.pg_namespace n where ${listedSchema} and n.nspname::text=${a.schema}`,
    );
    if (!rows.length) throw missing();
    return;
  }
  await withExternalSchemaRead(
    ctx,
    { rdb: a.rdb, schema: a.schema },
    async () => undefined,
  );
}

async function liveMetricViewId(
  ctx: CommandContext,
  rdb: string,
  name: string,
) {
  const [view] = await ctx.db
    .select({ id: metricViews.id })
    .from(metricViews)
    .where(
      and(
        eq(metricViews.workspaceId, ctx.actor.workspaceId),
        eq(metricViews.rdbId, rdb),
        eq(metricViews.name, name),
      ),
    );
  return view?.id;
}
async function storedId(ctx: CommandContext, a: DataChannelAddress) {
  if (hasTable(a)) return (await mappingAt(ctx, a))[0]?.channelId;
  if (a.schema !== undefined) {
    const schema = await schemaChannelId(ctx, a.rdb, a.schema);
    return schema.stored ? schema.id : undefined;
  }
  const [row] = await ctx.db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.id, channelId(a)),
        eq(channels.workspaceId, ctx.actor.workspaceId),
      ),
    );
  return row?.id;
}
async function visibleRoots(
  ctx: CommandContext,
  excludePrivateThreads = false,
) {
  if (ctx.pluginSqlView)
    await bindFixedRowViewer(
      { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
      ctx.pluginSqlView,
    );
  return and(
    isNull(threads.parentThreadId),
    isNull(threads.deletedAt),
    visiblePost(ctx.actor.memberId),
    excludePrivateThreads ? eq(threads.isPrivate, false) : undefined,
    ctx.pluginSqlView &&
      inArray(
        threads.id,
        ctx.db.select({ id: allowedPluginPosts.id }).from(allowedPluginPosts),
      ),
  );
}

export async function tableCommentCounts(
  ctx: CommandContext,
  schema: string,
  rdbId = ctx.actor.workspaceId,
  excludePrivateThreads = false,
) {
  if (rdbId === ctx.actor.workspaceId) {
    const counts = await ctx.db
      .select({ name: tableChannels.tableName, n: count() })
      .from(tableChannels)
      .innerJoin(threads, eq(threads.channelId, tableChannels.channelId))
      .where(
        and(
          eq(tableChannels.workspaceId, ctx.actor.workspaceId),
          eq(tableChannels.schemaName, schema),
          await visibleRoots(ctx, excludePrivateThreads),
        ),
      )
      .groupBy(tableChannels.tableName);
    return new Map(counts.map((row) => [row.name, row.n]));
  }
  const counts = await ctx.db
    .select({ name: externalTableChannels.tableName, n: count() })
    .from(externalTableChannels)
    .innerJoin(threads, eq(threads.channelId, externalTableChannels.channelId))
    .where(
      and(
        eq(externalTableChannels.workspaceId, ctx.actor.workspaceId),
        eq(externalTableChannels.rdbId, rdbId),
        eq(externalTableChannels.schemaName, schema),
        await visibleRoots(ctx, excludePrivateThreads),
      ),
    )
    .groupBy(externalTableChannels.tableName);
  return new Map(counts.map((row) => [row.name, row.n]));
}
export function registerTableComments(registry: Registry) {
  registry.register(dataChannelCommands.get, async (request, ctx) => {
    const { excludePrivateThreads, ...input } = request;
    const rdb = await access(ctx, input, false);
    const a = { ...input, rdb: rdb.id };
    const id = await storedId(ctx, a);
    if (!id) {
      if (hasTable(a)) {
        if (!(await relation(ctx, a))) throw missing();
      } else if (a.metric_view !== undefined) {
        if (!(await liveMetricViewId(ctx, a.rdb, a.metric_view)))
          throw missing();
      } else await checkSchema(ctx, a);
    }
    const [row] = id
      ? await ctx.db
          .select({ n: count() })
          .from(threads)
          .where(
            and(
              eq(threads.channelId, id),
              await visibleRoots(ctx, excludePrivateThreads),
            ),
          )
      : [];
    return {
      channelId: id ?? null,
      threadCount: row?.n ?? 0,
      canPost: !!rdb.my_role,
      parents: await parentViews(ctx, a, rdb.display_name),
    };
  });
  registry.register(dataChannelCommands.ensure, async (input, ctx) => {
    return { channelId: await ensureDataChannel(ctx, input) };
  });
}
const anchorKey = (a: RowAnchor) =>
  JSON.stringify([a.columns.map((c) => [c.name, c.type]), a.values]);

// Pair each saved anchor only with today's primary key, in catalog order.
// Compare the same text representation returned by table.rows.
async function presentAnchors(
  ctx: CommandContext,
  a: Address,
  anchors: RowAnchor[],
  posting = false,
) {
  const present = new Set<string>();
  if (!anchors.length) return present;
  if (a.rdb !== ctx.actor.workspaceId) {
    try {
      return await withExternalSchemaRead(
        ctx,
        { rdb: a.rdb, schema: a.schema },
        async ({ tx }) => {
          const query = fixedQuery(tx);
          const [target] = await query<{ oid: number; kind: string }>(sql`
            select c.oid::int8::float8 as oid, c.relkind as kind
            from pg_catalog.pg_class c
            join pg_catalog.pg_namespace n on n.oid = c.relnamespace
            where ${externalRelationPredicate}
              and n.nspname::text = ${a.schema}
              and c.relname::text = ${a.table}
              and pg_catalog.has_schema_privilege(n.oid, 'USAGE')`);
          if (target?.kind !== "r" && target?.kind !== "p") return present;
          const [metadata] = await query<{ keys: OriginalTableKey[] }>(
            sql`select ${originalTableKeys(target.oid)} as keys`,
          );
          const columns = metadata?.keys.find((key) => key.primary)?.columns;
          if (!columns?.length) return present;
          const matched = anchors.filter((x) =>
            isDeepStrictEqual(x.columns, columns),
          );
          if (!matched.length) return present;
          const values = columns.map(
            (c) => sql`r.${sql.raw(quote(c.name))}::pg_catalog.text`,
          );
          const keys = sql`pg_catalog.to_jsonb(array[${sql.join(values, sql`,`)}])`;
          const matches = matched.map(
            (anchor) =>
              sql`(${sql.join(
                columns.map(
                  (column, index) =>
                    sql`r.${sql.raw(quote(column.name))} = ${anchor.values[index]}`,
                ),
                sql` and `,
              )})`,
          );
          let rows: { key: string[] }[];
          try {
            rows = await query<{ key: string[] }>(sql`select ${keys} as key
              from ${sql.raw(`${quote(a.schema)}.${quote(a.table)}`)} r
              where ${sql.join(matches, sql` or `)}`);
          } catch (error) {
            if (
              posting &&
              error instanceof Error &&
              "code" in error &&
              typeof error.code === "string" &&
              error.code.startsWith("22")
            )
              throw invalid("Invalid primary key value.");
            throw error;
          }
          for (const row of rows)
            present.add(anchorKey({ columns, values: row.key }));
          return present;
        },
      );
    } catch (error) {
      if (error instanceof CommandError && error.code === "rdb_unavailable") {
        if (posting)
          throw new CommandError(
            "rdb_unavailable",
            "The original row cannot currently be verified.",
            503,
          );
        return null;
      }
      throw error;
    }
  }
  const target = await relation(ctx, a);
  if (target?.kind !== "r") return present;
  // Match table.rows' single-workspace boundary for physical data.
  if (
    (
      await ctx.db.execute(
        sql`select 1 from ${workspaces} where id<>${a.rdb}::uuid limit 1`,
      )
    ).length
  )
    return null;
  let source: Awaited<ReturnType<typeof fixedRowSource>>;
  try {
    source = await fixedRowSource(
      ctx.db,
      ctx.actor,
      currentRequest().sessionId,
      a,
    );
  } catch (error) {
    if (
      !(error instanceof UnprovedRead || error instanceof OrdinaryDdlGuardError)
    )
      throw error;
    if (posting)
      throw new CommandError(
        "rdb_unavailable",
        "The original row cannot currently be verified.",
        503,
      );
    return null;
  }
  if (source.oid !== target.oid)
    throw new CommandError(
      "conflict",
      "Table changed. Refresh and retry.",
      409,
    );
  const [metadata] = await source.query<{ keys: OriginalTableKey[] }>(
    sql`select ${originalTableKeys(target.oid)} as keys`,
  );
  const columns = metadata?.keys.find((key) => key.primary)?.columns;
  if (!columns?.length) return present;
  const matched = anchors.filter((x) => isDeepStrictEqual(x.columns, columns));
  if (!matched.length) return present;
  if (posting) {
    const [lock] = await ctx.db.execute<{ ok: boolean }>(
      sql`select pg_try_advisory_xact_lock_shared(128007,${target.oid}::oid::int) as ok`,
    );
    if (!lock?.ok)
      throw new CommandError(
        "conflict",
        "The original row is being edited.",
        409,
      );
  }
  const values = columns.map(
    (c) => sql`r.${sql.identifier(c.name)}::pg_catalog.text`,
  );
  const keys = sql`pg_catalog.to_jsonb(array[${sql.join(values, sql`,`)}])`;
  const matches = matched.map(
    (anchor) =>
      sql`(${sql.join(
        columns.map(
          (column, index) =>
            sql`r.${sql.identifier(column.name)} = ${anchor.values[index]}`,
        ),
        sql` and `,
      )})`,
  );
  let rows: { key: string[] }[];
  try {
    rows = await source.query<{ key: string[] }>(sql`select ${keys} as key
    from ${sql.identifier(a.schema)}.${sql.identifier(a.table)} r
    where ${sql.join(matches, sql` or `)}`);
  } catch (error) {
    if (
      posting &&
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      error.code.startsWith("22")
    )
      throw invalid("Invalid primary key value.");
    throw error;
  }
  for (const row of rows)
    present.add(anchorKey({ columns: columns, values: row.key }));
  return present;
}

function lockDataChannels(ctx: CommandContext) {
  return ctx.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.actor.workspaceId))
    .for("no key update");
}
async function ensureDataChannel(
  ctx: CommandContext,
  input: DataChannelAddress,
) {
  const pre = await access(ctx, input, true);
  const a: DataChannelAddress = { ...input, rdb: pre.id };
  const isBuiltin = a.rdb === ctx.actor.workspaceId;

  // Never hold a product DB row lock while waiting on an external PostgreSQL network call.
  let externalLive: { oid: number; kind: string } | undefined;
  let externalSchemas: Awaited<ReturnType<typeof externalCatalog>> | undefined;
  if (!isBuiltin) {
    if (hasTable(a)) {
      const [existing] = await mappingAt(ctx, a);
      try {
        externalLive = await relation(ctx, a);
      } catch (error) {
        if (
          existing &&
          error instanceof CommandError &&
          error.code === "rdb_unavailable"
        ) {
          // DX-06: an already materialized external table channel stays writable for plain comments.
          return existing.channelId;
        }
        throw error;
      }
      if (externalLive && existing?.lastKnownOid !== externalLive.oid) {
        const [tracked] = await ctx.db
          .select({ id: externalTableChannels.channelId })
          .from(externalTableChannels)
          .where(
            and(
              eq(externalTableChannels.workspaceId, ctx.actor.workspaceId),
              eq(externalTableChannels.rdbId, a.rdb),
              eq(externalTableChannels.lastKnownOid, externalLive.oid),
            ),
          )
          .limit(1);
        if (tracked || existing)
          externalSchemas = await externalCatalog(ctx, a.rdb);
      }
    } else if (a.schema !== undefined) {
      const existing = await storedId(ctx, a);
      if (!existing) await checkSchema(ctx, a);
    }
  }

  await lockDataChannels(ctx);
  const rdb = await access(ctx, a, true);
  if (input.metric_view !== undefined) {
    const id = channelId(a);
    const known = await storedId(ctx, a);
    const viewId = await liveMetricViewId(ctx, a.rdb, input.metric_view);
    if (!known) {
      if (!viewId) throw missing();
      await ensureDataParent(
        ctx,
        a.rdb,
        id,
        "metric_view",
        input.metric_view,
        viewId,
      );
    } else if (viewId) {
      // DC-05 retains past discussion at the same address after recreation.
      await ctx.db
        .update(channels)
        .set({ metricViewId: viewId })
        .where(
          and(
            eq(channels.id, id),
            sql`${channels.metricViewId} is distinct from ${viewId}::uuid`,
          ),
        );
    }
    return id;
  }
  if (!hasTable(a)) {
    const schema =
      a.schema === undefined
        ? undefined
        : await schemaChannelId(ctx, a.rdb, a.schema);
    const id = schema?.id ?? channelId(a);
    if (!(schema?.stored ?? (await storedId(ctx, a)))) {
      if (isBuiltin) await checkSchema(ctx, a);
      await ensureDataParent(
        ctx,
        a.rdb,
        id,
        a.schema === undefined ? "rdb" : "schema",
        a.schema ?? rdb.display_name,
      );
    }
    return id;
  }
  let [known] = await mappingAt(ctx, a);
  const live = isBuiltin ? await relation(ctx, a) : externalLive;
  if (isBuiltin) {
    if (live && known?.lastKnownOid !== live.oid) {
      // A first post can precede the next scheduled refresh. Resolve a tracked
      // OID at its new name before allocating a competing channel there.
      const [tracked] = await ctx.db
        .select({ id: tableChannels.channelId })
        .from(tableChannels)
        .where(
          and(
            eq(tableChannels.workspaceId, a.rdb),
            eq(tableChannels.lastKnownOid, live.oid),
          ),
        )
        .limit(1);
      if (tracked || known) {
        await reconcileTableChannels(ctx, a.rdb, (await catalog(ctx)).schemas);
        [known] = await mappingAt(ctx, a);
      }
    }
  } else if (externalSchemas) {
    await reconcileTableChannels(ctx, a.rdb, externalSchemas);
    [known] = await mappingAt(ctx, a);
  }
  if (known) return known.channelId;
  if (!live) throw missing();
  const originalId = channelId(a);
  const [inUse] = await ctx.db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.id, originalId));
  const id = inUse ? `dt-${crypto.randomUUID()}` : originalId;
  await ctx.db.insert(channels).values({
    id,
    workspaceId: ctx.actor.workspaceId,
    rdbId: a.rdb,
    creatorId: ctx.actor.memberId,
    name: `${a.schema}.${a.table}`,
    type: "table",
  });
  if (isBuiltin) {
    await ctx.db.insert(tableChannels).values({
      channelId: id,
      workspaceId: a.rdb,
      schemaName: a.schema,
      tableName: a.table,
      lastKnownOid: live.oid,
    });
  } else {
    await ctx.db.insert(externalTableChannels).values({
      channelId: id,
      workspaceId: ctx.actor.workspaceId,
      rdbId: a.rdb,
      schemaName: a.schema,
      tableName: a.table,
      lastKnownOid: live.oid,
    });
  }
  await ctx.emit(
    "dataChannel.created",
    { rdbId: a.rdb, channelId: id },
    { type: "rdb", id: a.rdb },
  );
  return id;
}
export async function postTableComment(
  ctx: CommandContext,
  input: PostInput & {
    data_channel?: DataChannelAddress;
    row_anchor?: RowAnchor;
  },
) {
  const rawAddress = input.data_channel
    ? input.data_channel
    : await fromChannel(ctx, input.channelId ?? "");
  const rdb = await access(ctx, rawAddress, true);
  const a: DataChannelAddress = { ...rawAddress, rdb: rdb.id };
  const isBuiltin = a.rdb === ctx.actor.workspaceId;

  if ((input.parentThreadId || !hasTable(a)) && input.row_anchor)
    throw invalid("Only a top-level table comment can have a row anchor.");

  // For external RDB row comments, verify the original row before acquiring any
  // product workspace lock (skip verification if this message ID was already saved).
  let externalAnchorVerified = false;
  if (!isBuiltin && !input.parentThreadId && input.row_anchor && hasTable(a)) {
    const existingId = input.data_channel
      ? await storedId(ctx, a)
      : input.channelId;
    const [existingPost] =
      input.id && existingId
        ? await ctx.db
            .select({ id: threads.id })
            .from(threads)
            .where(
              and(eq(threads.channelId, existingId), eq(threads.id, input.id)),
            )
        : [];
    if (!existingPost) {
      if (
        !(await presentAnchors(ctx, a, [input.row_anchor], true))?.has(
          anchorKey(input.row_anchor),
        )
      )
        throw invalid(
          "Choose an existing original row with its complete primary key.",
        );
      externalAnchorVerified = true;
    }
  }

  if (!input.parentThreadId && !input.data_channel) await lockDataChannels(ctx);
  if (input.parentThreadId || !input.data_channel) await access(ctx, a, true);
  const id = input.data_channel
    ? input.parentThreadId
      ? await storedId(ctx, a)
      : await ensureDataChannel(ctx, a)
    : input.channelId;
  if (!id) throw missing();
  if (input.channelId && id !== input.channelId)
    throw invalid("Data target and channel do not match.");
  if (input.parentThreadId) return postThread(ctx, { ...input, channelId: id });
  const [previous] = input.id
    ? await ctx.db
        .select({ id: threads.id, anchor: tableRowAnchors.anchor })
        .from(threads)
        .leftJoin(tableRowAnchors, eq(tableRowAnchors.threadId, threads.id))
        .where(and(eq(threads.channelId, id), eq(threads.id, input.id)))
    : [];
  if (previous && !isDeepStrictEqual(previous.anchor, input.row_anchor ?? null))
    throw new CommandError("conflict", "Message ID is unavailable.", 409);
  if (
    input.row_anchor &&
    !previous &&
    !externalAnchorVerified &&
    hasTable(a) &&
    !(await presentAnchors(ctx, a, [input.row_anchor], true))?.has(
      anchorKey(input.row_anchor),
    )
  )
    throw invalid(
      "Choose an existing original row with its complete primary key.",
    );
  const thread = await postThread(ctx, { ...input, channelId: id });
  if (!previous && input.row_anchor)
    await ctx.db
      .insert(tableRowAnchors)
      .values({ threadId: thread.id, anchor: input.row_anchor });
  return thread;
}
export function anchorFilter(anchor: RowAnchor) {
  return inArray(
    threads.id,
    sql`(select thread_id from ${tableRowAnchors} where anchor=${JSON.stringify(anchor)}::jsonb)`,
  );
}
async function liveRenameEpochsForChannel(
  ctx: CommandContext,
  mapping: typeof tableChannels.$inferSelect,
): Promise<{
  liveColumns: RowAnchor["columns"];
  epochs: PkRenameEpoch[];
} | null> {
  if (mapping.lastKnownOid === null) return null;
  const target = await relation(ctx, {
    rdb: mapping.workspaceId,
    schema: mapping.schemaName,
    table: mapping.tableName,
  });
  if (target?.kind !== "r" || target.oid !== mapping.lastKnownOid) return null;
  const livePk = await primaryKeyColumnsByOid(ctx.db, target.oid);
  if (!livePk.length) return null;
  const epochs = await historicalPkRenameEpochs(
    ctx.db,
    mapping.workspaceId,
    target.oid,
    livePk,
  );
  if (!epochs.length) return null;
  return {
    liveColumns: livePk.map(({ name, type }) => ({ name, type })),
    epochs,
  };
}
export async function resolveAnchorFilter(
  ctx: CommandContext,
  channelId: string,
  anchor: RowAnchor,
): Promise<SQL> {
  const mapping = await storedTableChannelMapping(ctx, channelId);
  const history =
    mapping?.isBuiltin &&
    (await liveRenameEpochsForChannel(ctx, {
      channelId: mapping.channelId,
      workspaceId: mapping.workspaceId,
      schemaName: mapping.schemaName,
      tableName: mapping.tableName,
      lastKnownOid: mapping.lastKnownOid,
    }));
  if (!history || !isDeepStrictEqual(anchor.columns, history.liveColumns))
    return anchorFilter(anchor);
  const clauses: SQL[] = [
    sql`a.anchor = ${JSON.stringify(anchor)}::jsonb`,
    ...history.epochs.map((epoch) => {
      const legacy: RowAnchor = {
        columns: epoch.columns,
        values: anchor.values,
      };
      const lower = epoch.lowerBound
        ? sql`and to_char(t.created_at at time zone 'UTC', ${UTC_MICROSECOND_FORMAT}) >= ${epoch.lowerBound}`
        : sql.empty();
      return sql`(a.anchor = ${JSON.stringify(legacy)}::jsonb
        and to_char(t.created_at at time zone 'UTC', ${UTC_MICROSECOND_FORMAT}) <= ${epoch.upperBound}
        ${lower})`;
    }),
  ];
  return inArray(
    threads.id,
    sql`(select a.thread_id
      from ${tableRowAnchors} a
      join ${threads} t on t.id = a.thread_id
      where t.channel_id = ${channelId}
        and (${sql.join(clauses, sql` or `)}))`,
  );
}
export async function rowAnchorViews(
  ctx: CommandContext,
  rows: { id: string; channelId: string }[],
) {
  const ids = rows
    .filter((r) => r.channelId.startsWith("dt-"))
    .map((r) => r.id);
  const result = new Map<
    string,
    { row_anchor: RowAnchor; row_deleted?: boolean }
  >();
  if (!ids.length) return result;
  const saved = await ctx.db
    .select({
      id: threads.id,
      channel: threads.channelId,
      anchor: tableRowAnchors.anchor,
      createdAtUtc: sql<string>`to_char(${threads.createdAt} at time zone 'UTC', ${UTC_MICROSECOND_FORMAT})`,
    })
    .from(tableRowAnchors)
    .innerJoin(threads, eq(threads.id, tableRowAnchors.threadId))
    .where(inArray(threads.id, ids));
  for (const id of new Set(saved.map((r) => r.channel))) {
    const mapping = await storedTableChannelMapping(ctx, id);
    const a: Address = mapping
      ? {
          rdb: mapping.rdbId,
          schema: mapping.schemaName,
          table: mapping.tableName,
        }
      : await tableAddress(ctx, id);
    const group = saved.filter((r) => r.channel === id);
    const history =
      mapping?.isBuiltin &&
      (await liveRenameEpochsForChannel(ctx, {
        channelId: mapping.channelId,
        workspaceId: mapping.workspaceId,
        schemaName: mapping.schemaName,
        tableName: mapping.tableName,
        lastKnownOid: mapping.lastKnownOid,
      }));
    const resolved = group.map((r) => {
      if (
        history &&
        !isDeepStrictEqual(r.anchor.columns, history.liveColumns) &&
        matchesPkRenameEpoch(r.anchor.columns, r.createdAtUtc, history.epochs)
      ) {
        return {
          ...r,
          effective: {
            columns: history.liveColumns,
            values: r.anchor.values,
          },
        };
      }
      return { ...r, effective: r.anchor };
    });
    const present = await presentAnchors(
      ctx,
      a,
      resolved.map((r) => r.effective),
    );
    for (const r of resolved)
      result.set(r.id, {
        row_anchor: r.effective,
        ...(present && { row_deleted: !present.has(anchorKey(r.effective)) }),
      });
  }
  return result;
}
export async function entityRowThreads(
  ctx: CommandContext,
  a: Address,
  anchor: RowAnchor,
  excludePrivateThreads = false,
) {
  const [mapping] = await mappingAt(ctx, a);
  if (!mapping) return [];
  const posts = await ctx.db
    .select({ id: threads.id, body: threads.body })
    .from(threads)
    .where(
      and(
        eq(threads.channelId, mapping.channelId),
        await visibleRoots(ctx, excludePrivateThreads),
        await resolveAnchorFilter(ctx, mapping.channelId, anchor),
      ),
    )
    .orderBy(desc(threads.createdAt), desc(threads.id));
  const shown = await rewriteConversationLinksForPreview(
    ctx,
    posts.map((p) => p.body),
    ctx.pluginSqlView
      ? async ({ kind, id }) => {
          const view = kind === "thread" ? readableThreads : channelDirectory;
          return (await ctx.db.$count(view, eq(view.id, id))) > 0;
        }
      : undefined,
  );
  return posts.map(({ id, body }) => ({
    id,
    firstLine: firstLine(shown.get(body) ?? body),
  }));
}

export async function attachCommentCounts(
  ctx: CommandContext,
  a: Address & { excludePrivateThreads?: boolean },
  page: OriginalRowsPage,
) {
  const wanted = page.rows.flatMap((row) =>
    row.row_anchor ? [row.row_anchor] : [],
  );
  if (!wanted.length) return page;
  const rdbAccess = await readableDataRdb(ctx, a.rdb);
  if (!rdbAccess) return page;
  const rdb = rdbAccess.summary.id;
  const [mapping] = await mappingAt(ctx, { ...a, rdb });
  if (!mapping) return page;
  const history =
    rdb === ctx.actor.workspaceId
      ? await liveRenameEpochsForChannel(ctx, {
          channelId: mapping.channelId,
          workspaceId: mapping.workspaceId,
          schemaName: mapping.schemaName,
          tableName: mapping.tableName,
          lastKnownOid: mapping.lastKnownOid,
        })
      : null;
  if (!history) {
    const counts = await ctx.db
      .select({ anchor: tableRowAnchors.anchor, n: count() })
      .from(threads)
      .innerJoin(tableRowAnchors, eq(tableRowAnchors.threadId, threads.id))
      .where(
        and(
          eq(threads.channelId, mapping.channelId),
          await visibleRoots(ctx, a.excludePrivateThreads),
          sql`${tableRowAnchors.anchor} in (select value from pg_catalog.jsonb_array_elements(${JSON.stringify(wanted)}::jsonb))`,
        ),
      )
      .groupBy(tableRowAnchors.anchor);
    const lookup = new Map(counts.map((c) => [anchorKey(c.anchor), c.n]));
    return {
      ...page,
      rows: page.rows.map((r) => ({
        ...r,
        thread_count: r.row_anchor
          ? (lookup.get(anchorKey(r.row_anchor)) ?? 0)
          : 0,
      })),
    };
  }
  const wantedKeys = new Set(wanted.map(anchorKey));
  const wantedLiveValues = new Set(
    wanted
      .filter((anchor) =>
        isDeepStrictEqual(anchor.columns, history.liveColumns),
      )
      .map((anchor) => JSON.stringify(anchor.values)),
  );
  const candidateAnchors = [
    ...wanted,
    ...history.epochs.flatMap((epoch) =>
      [...wantedLiveValues].map((values) => ({
        columns: epoch.columns,
        values: JSON.parse(values) as string[],
      })),
    ),
  ];
  const saved = await ctx.db
    .select({
      anchor: tableRowAnchors.anchor,
      createdAtUtc: sql<string>`to_char(${threads.createdAt} at time zone 'UTC', ${UTC_MICROSECOND_FORMAT})`,
    })
    .from(threads)
    .innerJoin(tableRowAnchors, eq(tableRowAnchors.threadId, threads.id))
    .where(
      and(
        eq(threads.channelId, mapping.channelId),
        await visibleRoots(ctx, a.excludePrivateThreads),
        sql`${tableRowAnchors.anchor} in (select value from pg_catalog.jsonb_array_elements(${JSON.stringify(candidateAnchors)}::jsonb))`,
      ),
    );
  const lookup = new Map<string, number>();
  for (const row of saved) {
    const exact = anchorKey(row.anchor);
    if (wantedKeys.has(exact)) {
      lookup.set(exact, (lookup.get(exact) ?? 0) + 1);
      continue;
    }
    if (
      matchesPkRenameEpoch(row.anchor.columns, row.createdAtUtc, history.epochs)
    ) {
      const canonical = anchorKey({
        columns: history.liveColumns,
        values: row.anchor.values,
      });
      if (wantedKeys.has(canonical))
        lookup.set(canonical, (lookup.get(canonical) ?? 0) + 1);
    }
  }
  return {
    ...page,
    rows: page.rows.map((r) => ({
      ...r,
      thread_count: r.row_anchor
        ? (lookup.get(anchorKey(r.row_anchor)) ?? 0)
        : 0,
    })),
  };
}
