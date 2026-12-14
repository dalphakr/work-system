import { isDeepStrictEqual } from "node:util";
import type { Transaction } from "@work-system/db";
import { tableChannels } from "@work-system/db/schema/table-comments";
import type { RowAnchor } from "@work-system/protocol/data-channels";
import { dataChange } from "@work-system/protocol/data-pulls";
import { recordedColumnAdd } from "@work-system/protocol/table-column-add";
import {
  recordedColumnAlteration,
  recordedColumnTypeChange,
} from "@work-system/protocol/table-column-alter";
import {
  appliedColumnNarrow,
  recordedColumnDrop,
  recordedColumnNarrow,
  recordedColumnRestore,
  recordedNarrowRestore,
} from "@work-system/protocol/table-column-drop";
import {
  recordedTableDrop,
  recordedTableRestore,
} from "@work-system/protocol/table-drop";
import { parsedRename } from "@work-system/protocol/table-rename";
import { and, eq, sql } from "drizzle-orm";

export type PrimaryKeyColumn = {
  num: number;
  name: string;
  type: string;
};

export type PkRenameEpoch = {
  columns: RowAnchor["columns"];
  /** Inclusive UTC microsecond timestamp of the rename that retired `columns`. */
  upperBound: string;
  /** Inclusive UTC microsecond timestamp of any earlier PK-invalidating barrier. */
  lowerBound: string | null;
};

/** UTC microsecond format matching PostgreSQL `timestamptz` lexicographical order. */
export const UTC_MICROSECOND_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';

export async function primaryKeyColumnsByOid(
  db: Transaction,
  oid: number,
): Promise<PrimaryKeyColumn[]> {
  const [row] = await db.execute<{ columns: PrimaryKeyColumn[] }>(sql`
    select coalesce((
      select jsonb_agg(jsonb_build_object(
        'num', a.attnum::int,
        'name', a.attname::text,
        'type', t.typname::text
      ) order by u.pos)
      from pg_catalog.pg_constraint k
      join pg_catalog.pg_index i on i.indexrelid = k.conindid
      cross join lateral unnest(i.indkey) with ordinality u(num, pos)
      join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = u.num
      join pg_catalog.pg_type t on t.oid = a.atttypid
      where k.conrelid = ${oid}::oid
        and k.contype = 'p'
        and k.convalidated
        and coalesce((to_jsonb(k)->>'conenforced')::boolean, true)
        and i.indisprimary
        and i.indisvalid
        and i.indisready
        and i.indislive
        and u.pos <= i.indnkeyatts
    ), '[]'::jsonb) as columns`);
  return row?.columns ?? [];
}

/**
 * Migrate stored row comment anchors in the same transaction as an applied PK
 * column rename (08 DC-08). Only anchors matching the exact pre-rename PK
 * column list and types are updated; stale anchors from prior PK compositions
 * or types stay untouched so they remain `Row deleted`.
 */
export async function renamePrimaryKeyRowAnchors(
  db: Transaction,
  workspaceId: string,
  rename: {
    schema: string;
    table: string;
    relationOid: number;
    columnNumber: number;
    oldName: string;
    newName: string;
  },
) {
  const pk = await primaryKeyColumnsByOid(db, rename.relationOid);
  const renamed = pk.find((column) => column.num === rename.columnNumber);
  if (!renamed || renamed.name !== rename.newName) return;

  const newColumns: RowAnchor["columns"] = pk.map(({ name, type }) => ({
    name,
    type,
  }));
  const oldColumns: RowAnchor["columns"] = pk.map(({ num, name, type }) => ({
    name: num === rename.columnNumber ? rename.oldName : name,
    type,
  }));

  const [atAddress] = await db
    .select()
    .from(tableChannels)
    .where(
      and(
        eq(tableChannels.workspaceId, workspaceId),
        eq(tableChannels.schemaName, rename.schema),
        eq(tableChannels.tableName, rename.table),
      ),
    );
  let channelId: string | undefined;
  if (atAddress) {
    if (
      atAddress.lastKnownOid === rename.relationOid ||
      atAddress.lastKnownOid === null
    ) {
      channelId = atAddress.channelId;
    } else {
      const [stillAlive] = await db.execute<{ exists: boolean }>(
        sql`select exists(select 1 from pg_catalog.pg_class where oid = ${atAddress.lastKnownOid}::oid) as exists`,
      );
      if (!stillAlive?.exists) channelId = atAddress.channelId;
    }
  } else {
    // A table rename earlier in the same batch has not been reconciled into
    // `table_channels` yet; follow the relation OID when the destination is free.
    const [byOid] = await db
      .select()
      .from(tableChannels)
      .where(
        and(
          eq(tableChannels.workspaceId, workspaceId),
          eq(tableChannels.lastKnownOid, rename.relationOid),
        ),
      );
    if (byOid) channelId = byOid.channelId;
  }
  if (!channelId) return;

  await db.execute(sql`
    update work_system_internal.table_row_anchors a
    set anchor = jsonb_set(a.anchor, '{columns}', ${JSON.stringify(newColumns)}::jsonb, false)
    from work_system_internal.threads t
    where t.id = a.thread_id
      and t.channel_id = ${channelId}
      and a.anchor->'columns' = ${JSON.stringify(oldColumns)}::jsonb`);
}

/**
 * Trace recorded Work System PK column renames backwards from the live primary
 * key of `liveOid` using `data_pull_history`. Each returned epoch proves that
 * an anchor written with `columns` within `[lowerBound, upperBound]` referred
 * to the exact same relation OID and PK `attnum`s with unchanged column types.
 */
export async function historicalPkRenameEpochs(
  db: Transaction,
  workspaceId: string,
  liveOid: number,
  livePk: readonly PrimaryKeyColumn[],
): Promise<PkRenameEpoch[]> {
  if (!livePk.length) return [];
  const historyRows = await db.execute<{
    id: string;
    createdAt: string;
    changes: unknown;
  }>(sql`
    select id,
      to_char(created_at at time zone 'UTC', ${UTC_MICROSECOND_FORMAT}) as "createdAt",
      changes
    from work_system_internal.data_pull_history
    where rdb_id = ${workspaceId}::uuid
      and exists (
        select 1
        from pg_catalog.jsonb_array_elements(changes) as c
        where c->>'op' = 'structure'
          and (c->'before'->>'relationOid')::bigint = ${liveOid}::bigint
      )
    order by created_at desc, id desc`);
  if (!historyRows.length) return [];

  const liveColumns: RowAnchor["columns"] = livePk.map(({ name, type }) => ({
    name,
    type,
  }));
  const current = livePk.map((column) => ({ ...column }));
  const epochs: PkRenameEpoch[] = [];
  let stopped = false;

  const stopAt = (barrierAt: string) => {
    for (const epoch of epochs) {
      if (epoch.lowerBound === null) epoch.lowerBound = barrierAt;
    }
    stopped = true;
  };

  for (const entry of historyRows) {
    if (stopped) break;
    const rawChanges = Array.isArray(entry.changes) ? entry.changes : [];
    let renamedPkInEntry = false;
    for (const raw of [...rawChanges].reverse()) {
      const parsed = dataChange.safeParse(raw);
      if (!parsed.success) continue;
      const change = parsed.data;
      if (change.op !== "structure") continue;
      const oid =
        change.before &&
        typeof change.before === "object" &&
        "relationOid" in change.before
          ? change.before.relationOid
          : undefined;
      if (oid !== liveOid) continue;

      const rename = parsedRename(change);
      if (rename) {
        if (rename.before.columnNumber === undefined) continue;
        const pkCol = current.find(
          (column) => column.num === rename.before.columnNumber,
        );
        if (!pkCol) continue;
        if (pkCol.name !== rename.after.name) {
          stopAt(entry.createdAt);
          break;
        }
        pkCol.name = rename.before.name;
        renamedPkInEntry = true;
        continue;
      }

      const columnAdd = recordedColumnAdd.safeParse(change);
      if (columnAdd.success) {
        if (
          current.some(
            (column) => column.name === columnAdd.data.after.column.name,
          )
        ) {
          stopAt(entry.createdAt);
          break;
        }
        continue;
      }
      const columnDrop = recordedColumnDrop.safeParse(change);
      if (columnDrop.success) {
        if (
          current.some(
            (column) => column.name === columnDrop.data.before.column.name,
          )
        ) {
          stopAt(entry.createdAt);
          break;
        }
        continue;
      }
      const alteration =
        recordedColumnAlteration.safeParse(change).data ??
        recordedColumnTypeChange.safeParse(change).data ??
        recordedColumnNarrow.safeParse(change).data ??
        appliedColumnNarrow.safeParse(change).data;
      if (alteration) {
        if (
          alteration.before.column.type !== alteration.after.column.type &&
          current.some((column) => column.name === alteration.after.column.name)
        ) {
          stopAt(entry.createdAt);
          break;
        }
        continue;
      }
      if (
        recordedColumnRestore.safeParse(change).success ||
        recordedNarrowRestore.safeParse(change).success ||
        recordedTableDrop.safeParse(change).success ||
        recordedTableRestore.safeParse(change).success
      ) {
        stopAt(entry.createdAt);
        break;
      }
    }

    if (!stopped && renamedPkInEntry) {
      const columns: RowAnchor["columns"] = current.map(({ name, type }) => ({
        name,
        type,
      }));
      if (!isDeepStrictEqual(columns, liveColumns)) {
        epochs.push({
          columns,
          upperBound: entry.createdAt,
          lowerBound: null,
        });
      }
    }
  }

  return epochs;
}

export function matchesPkRenameEpoch(
  columns: RowAnchor["columns"],
  createdAtUtc: string,
  epochs: readonly PkRenameEpoch[],
): boolean {
  return epochs.some(
    (epoch) =>
      createdAtUtc <= epoch.upperBound &&
      (epoch.lowerBound === null || createdAtUtc >= epoch.lowerBound) &&
      isDeepStrictEqual(epoch.columns, columns),
  );
}

/**
 * Persistently repair pre-upgrade row anchors whose PK columns were already
 * renamed in Work System history for the same live relation OID.
 */
export async function reconcileChannelRowAnchors(
  db: Transaction,
  workspaceId: string,
  channelId: string,
  liveOid: number,
): Promise<boolean> {
  const livePk = await primaryKeyColumnsByOid(db, liveOid);
  if (!livePk.length) return false;
  const liveColumns: RowAnchor["columns"] = livePk.map(({ name, type }) => ({
    name,
    type,
  }));
  const [mismatched] = await db.execute<{ exists: boolean }>(sql`
    select exists(
      select 1
      from work_system_internal.table_row_anchors a
      join work_system_internal.threads t on t.id = a.thread_id
      where t.channel_id = ${channelId}
        and a.anchor->'columns' <> ${JSON.stringify(liveColumns)}::jsonb
    ) as exists`);
  if (!mismatched?.exists) return false;

  const epochs = await historicalPkRenameEpochs(
    db,
    workspaceId,
    liveOid,
    livePk,
  );
  if (!epochs.length) return false;

  let updated = false;
  for (const epoch of epochs) {
    const bound = epoch.lowerBound
      ? sql`and to_char(t.created_at at time zone 'UTC', ${UTC_MICROSECOND_FORMAT}) >= ${epoch.lowerBound}`
      : sql.empty();
    const rows = await db.execute<{ thread_id: string }>(sql`
      update work_system_internal.table_row_anchors a
      set anchor = jsonb_set(a.anchor, '{columns}', ${JSON.stringify(liveColumns)}::jsonb, false)
      from work_system_internal.threads t
      where t.id = a.thread_id
        and t.channel_id = ${channelId}
        and a.anchor->'columns' = ${JSON.stringify(epoch.columns)}::jsonb
        and to_char(t.created_at at time zone 'UTC', ${UTC_MICROSECOND_FORMAT}) <= ${epoch.upperBound}
        ${bound}
      returning a.thread_id`);
    if (rows.length) updated = true;
  }
  return updated;
}

export async function reconcileTableRowAnchorsByOid(
  db: Transaction,
  workspaceId: string,
  liveOid: number,
  schema: string,
  table: string,
): Promise<boolean> {
  const [mapping] = await db
    .select()
    .from(tableChannels)
    .where(
      and(
        eq(tableChannels.workspaceId, workspaceId),
        eq(tableChannels.schemaName, schema),
        eq(tableChannels.tableName, table),
        eq(tableChannels.lastKnownOid, liveOid),
      ),
    );
  if (!mapping) return false;
  return reconcileChannelRowAnchors(
    db,
    workspaceId,
    mapping.channelId,
    liveOid,
  );
}
