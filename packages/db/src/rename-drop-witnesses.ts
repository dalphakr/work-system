import type postgres from "postgres";
import {
  OriginalInsertError,
  type OriginalWriteScope,
} from "./original-writer.ts";
import { columnsFor } from "./row-preview.ts";

type Target = { schema: string; table: string };

type WitnessRow = {
  id: string;
  workspace_id: string;
  relation_oid: string | number;
  constraint_oid: string | number;
  watch_oid: string | number;
  truncate_oid: string | number;
  fence_version: string;
  current_key: Record<string, unknown>;
  nulls_equal: boolean;
  deleted: boolean;
};

type KeyDef = Awaited<ReturnType<typeof columnsFor>>["keys"][number];

function renameKeyObject(
  key: Record<string, unknown>,
  renamed: { from: string; to: string } | undefined,
): Record<string, unknown> {
  if (!renamed || !Object.hasOwn(key, renamed.from)) return key;
  const entries = Object.entries(key).map(([name, value]) => [
    name === renamed.from ? renamed.to : name,
    value,
  ]);
  return Object.fromEntries(entries);
}

function expectedKeysAfter(
  keys: readonly KeyDef[],
  renamed: { from: string; to: string } | undefined,
) {
  return keys.map((k) => ({
    oid: k.oid,
    primary: k.primary,
    nullsEqual: k.nullsEqual,
    columns: renamed
      ? k.columns.map((c) => (c === renamed.from ? renamed.to : c))
      : k.columns,
  }));
}

async function tupleStamps(
  conn: postgres.ISql,
  target: Target,
  oid: number,
  meta: Awaited<ReturnType<typeof columnsFor>>,
  liveWitnesses: readonly WitnessRow[],
) {
  if (!liveWitnesses.length) return "[]";
  const body = JSON.stringify(liveWitnesses);
  const parts: string[] = [];
  let matched = 0;
  for (const key of meta.keys) {
    let predicate = conn`true`;
    for (const name of key.columns) {
      const column = meta.columns.find((c) => c.name === name);
      if (!column) throw new OriginalInsertError("conflict");
      const comparison = key.nullsEqual ? conn`is not distinct from` : conn`=`;
      predicate = conn`${predicate} and r.${conn(name)} ${comparison} (w.current_key->>${name}::text)::pg_catalog.${conn(column.type)}`;
    }
    const [part] = await conn<{ stamps: string; n: number }[]>`
      select coalesce(jsonb_agg(jsonb_build_array(w.id,r.ctid::text,r.xmin::text,pg_relation_filenode(${oid}::oid)) order by w.id),'[]')::text as stamps, count(*)::int as n
      from jsonb_to_recordset(${body}::jsonb) w(id uuid,constraint_oid bigint,current_key jsonb)
      join only ${conn(target.schema)}.${conn(target.table)} r on ${predicate}
      where w.constraint_oid=${key.oid}::oid`;
    if (!part) throw new OriginalInsertError("conflict");
    matched += part.n;
    parts.push(part.stamps);
  }
  if (matched !== liveWitnesses.length)
    throw new OriginalInsertError("conflict");
  return JSON.stringify(parts);
}

/**
 * ALTER TABLE (table rename, column rename, column drop) fires the global
 * `ws_original_row_ddl` trigger, invalidating every witness on `oid`.
 * Under an ACCESS EXCLUSIVE lock on `beforeTarget`, snapshot the exact live
 * tuple stamps `(id, ctid, xmin, filenode)` plus any already-deleted witness
 * records, and after DDL verify that the same physical table, key constraints,
 * and tuple stamps are untouched before restoring those witnesses (with
 * `current_key` column names updated if a key column was renamed).
 *
 * A row deleted and re-inserted with the same key already has `deleted=true`
 * in `original_row_witness`, so preserving `deleted=true` ensures subsequent
 * `applyOriginalRowEdit` still rejects it as a conflict rather than accepting
 * the replacement row.
 */
export async function preserveRenameOrDropWitnesses(
  conn: postgres.ISql,
  scope: OriginalWriteScope,
  beforeTarget: Target,
  afterTarget: Target,
  oid: number,
  ids: readonly string[],
  renamedColumn?: { from: string; to: string },
) {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return async () => {};
  const meta = await columnsFor(conn, beforeTarget, undefined, false, true);
  const tracker = meta.tracker;
  if (!tracker || Number(meta.oid) !== oid)
    throw new OriginalInsertError("conflict");
  await conn`reset role`;
  const [stored] = await conn<{ body: string | null; n: number }[]>`
    select json_agg(w)::text as body, count(*)::int as n
    from work_system_internal.original_row_witness w
    where w.workspace_id=${scope.workspaceId}::uuid
      and w.relation_oid=${oid}
      and w.id in ${conn(wanted)}
      and w.watch_oid=${tracker.watch}
      and w.truncate_oid=${tracker.truncate}
      and w.fence_version=${tracker.fence}`;
  await conn`set local role ws_sql_writer`;
  if (!stored?.body || stored.n !== wanted.length)
    throw new OriginalInsertError("conflict");
  const rows = JSON.parse(stored.body) as WitnessRow[];
  const liveBefore = rows.filter((r) => !r.deleted);
  const beforeStamps = await tupleStamps(
    conn,
    beforeTarget,
    oid,
    meta,
    liveBefore,
  );
  const expectedKeys = expectedKeysAfter(meta.keys, renamedColumn);
  const transformed: WitnessRow[] = rows.map((row) => ({
    ...row,
    current_key: renameKeyObject(row.current_key, renamedColumn),
  }));
  const liveAfter = transformed.filter((r) => !r.deleted);
  return async () => {
    const next = await columnsFor(conn, afterTarget, undefined, false, true);
    if (
      next.oid !== meta.oid ||
      next.tracker?.fence !== tracker.fence ||
      next.tracker?.watch !== tracker.watch ||
      next.tracker?.truncate !== tracker.truncate ||
      JSON.stringify(expectedKeysAfter(next.keys, undefined)) !==
        JSON.stringify(expectedKeys)
    )
      throw new OriginalInsertError("conflict");
    const afterStamps = await tupleStamps(
      conn,
      afterTarget,
      oid,
      next,
      liveAfter,
    );
    if (beforeStamps !== afterStamps) throw new OriginalInsertError("conflict");
    await conn`reset role`;
    await conn`insert into work_system_internal.original_row_witness
      select * from jsonb_populate_recordset(null::work_system_internal.original_row_witness,${JSON.stringify(transformed)}::jsonb)`;
    await conn`set local role ws_sql_writer`;
  };
}
