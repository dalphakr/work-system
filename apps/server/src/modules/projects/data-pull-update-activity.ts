import { dataPullUploads } from "@work-system/db/schema/data-pulls";
import type { dataPullCommands } from "@work-system/protocol/data-pulls";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { entitySchema } from "../structured-data/entities.ts";
import type { PullChange } from "./data-pull-table-create.ts";

const tableTarget = z.object({
  rdbId: z.string(),
  schemaName: z.string().optional(),
  metricView: z.string().optional(),
  tableName: z.string().optional(),
  entityName: z.string().optional(),
});

export function uploadTargets(changes: PullChange[]) {
  const targets = new Map<string, z.infer<typeof tableTarget>>();
  for (const change of changes) {
    if (change.op === "metric_view") {
      const target = { rdbId: change.rdbId, metricView: change.name };
      targets.set(JSON.stringify(target), target);
      continue;
    }
    if (change.op === "entity") {
      const target = {
        rdbId: change.rdbId,
        schemaName: entitySchema(change),
        entityName: change.name,
      };
      targets.set(JSON.stringify(target), target);
      continue;
    }
    const { rdbId, schemaName, tableName } = change;
    const target = { rdbId, schemaName, tableName };
    targets.set(JSON.stringify(target), target);
  }
  return [...targets.values()];
}

type PageInput = NonNullable<
  z.infer<typeof dataPullCommands.get.input>["updateActivity"]
>;

type UploadActivity = {
  dataVersion: number;
  targetIndex: number;
  actorId: string;
  createdAt: string;
  target: unknown;
};

export async function readUpdateActivity(
  ctx: CommandContext,
  pullId: string,
  { cursor, limit = 50, focus }: PageInput,
) {
  const rows = await ctx.db.execute<UploadActivity>(sql`
    with receipts as (
      select version, member_id, created_at, targets,
             ${cursor ? sql`case when version = ${cursor.dataVersion} then ${cursor.targetIndex + 1}::bigint else 0 end` : sql`0`} as start_index
      from ${dataPullUploads}
      where pull_id = ${pullId} and version > 1 and jsonb_array_length(targets) > 0
      ${cursor ? sql`and version <= ${cursor.dataVersion}` : sql``}
      order by version desc
      -- Only the cursor's receipt can have no remaining targets.
      limit ${limit + 2}
    )
    select r.version as "dataVersion", i::int as "targetIndex",
           r.member_id as "actorId", r.created_at::text as "createdAt", r.targets -> i::int as target
    from receipts r cross join lateral generate_series(
      r.start_index, least(jsonb_array_length(r.targets) - 1, r.start_index + ${limit})
    ) i
    order by r.version desc, i
    limit ${limit + 1}
  `);
  const focusedRows = focus
    ? await ctx.db.execute<UploadActivity>(sql`
        select u.version as "dataVersion", (ordinality - 1)::int as "targetIndex",
               u.member_id as "actorId", u.created_at::text as "createdAt", target
        from ${dataPullUploads} u
        cross join lateral jsonb_array_elements(u.targets) with ordinality as t(target, ordinality)
        where u.pull_id = ${pullId} and u.request_id = ${focus} and u.version > 1
        order by ordinality
      `)
    : [];
  return (canRead: (id: string, schema?: string) => boolean) => {
    function format({ target, ...entry }: UploadActivity) {
      // Legacy receipts only accepted changes in this workspace's built-in RDB.
      if (typeof target === "string")
        return {
          entry,
          name: canRead(ctx.actor.workspaceId) ? target : undefined,
        };
      const saved = tableTarget.safeParse(target);
      if (!saved.success || !canRead(saved.data.rdbId, saved.data.schemaName))
        return { entry, name: undefined };
      const { metricView, entityName, tableName, schemaName } = saved.data;
      return {
        entry,
        name:
          metricView ??
          entityName ??
          (tableName ? `${schemaName}.${tableName}` : schemaName),
      };
    }
    const entries = rows.slice(0, limit).map((row) => {
      const { entry, name } = format(row);
      return {
        ...entry,
        message: `Updated data in ${name ?? "a database you can't access"}`,
      };
    });
    const focused = focusedRows
      .map(format)
      .find(({ name }) => name !== undefined);
    const last = entries.at(-1);
    return {
      entries,
      ...(focused && {
        focusedEntry: {
          ...focused.entry,
          message: `Updated data in ${focused.name}`,
        },
      }),
      nextCursor:
        rows.length > limit && last
          ? { dataVersion: last.dataVersion, targetIndex: last.targetIndex }
          : null,
    };
  };
}
