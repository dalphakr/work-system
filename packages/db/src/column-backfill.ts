import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import type postgres from "postgres";
import {
  advanceOriginalIdentity,
  OriginalInsertError,
} from "./apply-original-inserts.ts";
import type { Transaction } from "./index.ts";
import {
  missingTracking,
  original,
  RowTrackingMissing,
} from "./original-row-edits.ts";
import type { OriginalWriteScope } from "./original-writer.ts";
import {
  columnsFor,
  type Column as PreviewColumn,
  quote,
  relation,
} from "./row-preview.ts";
import { SqlPolicyError } from "./sql-policy.ts";
import {
  type createTableApplier,
  defaultExpression,
  type NewTable,
} from "./table-create-preview.ts";

type Target = { schema: string; table: string };
type ColumnDef = NewTable["definition"]["columns"][number];

const unkeyableTypes = new Set(["timestamptz", "interval", "json", "jsonb"]);

export type BackfillKeyColumn = { name: string; type: string };
export type BackfillCell = { type: string; text: string | null };
export type BackfillRowKey = {
  kind: "primary" | "unique";
  columns: BackfillKeyColumn[];
  oldValues: BackfillCell[];
};
export type ColumnBackfillRow = {
  originalRowId?: string;
  insertChangeId?: string;
  rowKey: BackfillRowKey;
  value: { type: string; text: string };
};
export type ColumnBackfill = {
  keyColumnNumbers?: number[];
  rows: ColumnBackfillRow[];
};
export type BackfillLiveRow = {
  originalRowId?: string;
  insertChangeId?: string;
  rowKey: BackfillRowKey;
};
export type VerifiedBackfillConstraint = {
  oid: string;
  kind: "primary" | "unique";
  nullsEqual: boolean;
  columns: { name: string; number: number; type: string; sqlType: string }[];
};
export type VerifiedWitnessEntry = {
  constraintOid: string;
  keyJson: string;
};
export type VerifiedWitnessMap = Map<string, VerifiedWitnessEntry>;
export type VerifiedColumnBackfill = {
  backfill: ColumnBackfill;
  constraint: VerifiedBackfillConstraint | null;
};
export type BranchRowState = {
  originalRowId?: string;
  insertChangeId?: string;
  deleted: boolean;
  originalKey?: BackfillRowKey | null;
  key: BackfillRowKey | null;
};

export class BackfillRowLimitError extends Error {
  constructor() {
    super("Data changes are limited to 10,000 rows per branch.");
  }
}

export class LegacyBackfillMissingError extends SqlPolicyError {
  constructor() {
    super(
      "This column addition was recorded without confirmed row values. Record it again to preview or apply it.",
    );
  }
}

function conflict(): never {
  throw new OriginalInsertError("conflict");
}

function selectCanonicalKey(
  meta: Awaited<ReturnType<typeof columnsFor>>,
  required: boolean,
): VerifiedBackfillConstraint | null {
  const colMap = new Map(meta.columns.map((c) => [c.name, c]));
  const hasPrimary = meta.keys.some((k) => k.primary);
  for (const key of meta.keys) {
    if (hasPrimary && !key.primary) continue;
    const cols: {
      name: string;
      number: number;
      type: string;
      sqlType: string;
    }[] = [];
    let usable = true;
    for (const [i, name] of key.columns.entries()) {
      const col = colMap.get(name);
      const number = key.columnNumbers[i];
      if (!col || number === undefined || unkeyableTypes.has(col.type)) {
        usable = false;
        break;
      }
      cols.push({
        name: col.name,
        number,
        type: col.type,
        sqlType: col.sqlType,
      });
    }
    if (usable && cols.length)
      return {
        oid: key.oid,
        kind: key.primary ? "primary" : "unique",
        nullsEqual: key.nullsEqual,
        columns: cols,
      };
  }
  if (required)
    throw new SqlPolicyError(
      "This table needs a primary key or unique constraint to assign generated column values to existing rows.",
    );
  return null;
}

function matchConstraint(
  meta: Awaited<ReturnType<typeof columnsFor>>,
  rowKey: BackfillRowKey,
  keyColumnNumbers?: readonly number[],
  matchByNumber = false,
): VerifiedBackfillConstraint {
  const colMap = new Map(meta.columns.map((c) => [c.name, c]));
  const hasPrimary = meta.keys.some((k) => k.primary);
  const byNumber =
    matchByNumber &&
    keyColumnNumbers !== undefined &&
    keyColumnNumbers.length === rowKey.columns.length;
  const found = meta.keys.find(
    (k) =>
      k.primary === (rowKey.kind === "primary") &&
      (!hasPrimary || k.primary) &&
      (byNumber
        ? k.columnNumbers.length === keyColumnNumbers.length &&
          k.columnNumbers.every((num, i) => num === keyColumnNumbers[i])
        : k.columns.length === rowKey.columns.length &&
          k.columns.every((name, i) => name === rowKey.columns[i]?.name) &&
          (!keyColumnNumbers ||
            (k.columnNumbers.length === keyColumnNumbers.length &&
              k.columnNumbers.every((num, i) => num === keyColumnNumbers[i])))),
  );
  if (!found) conflict();
  const cols: {
    name: string;
    number: number;
    type: string;
    sqlType: string;
  }[] = [];
  for (const [i, name] of found.columns.entries()) {
    const col = colMap.get(name);
    const number = found.columnNumbers[i];
    if (
      !col ||
      number === undefined ||
      unkeyableTypes.has(col.type) ||
      rowKey.columns[i]?.type !== col.type
    )
      conflict();
    cols.push({
      name: col.name,
      number,
      type: col.type,
      sqlType: col.sqlType,
    });
  }
  return {
    oid: found.oid,
    kind: found.primary ? "primary" : "unique",
    nullsEqual: found.nullsEqual,
    columns: cols,
  };
}

function validateRowKeyAgainstConstraint(
  rowKey: BackfillRowKey,
  constraint: VerifiedBackfillConstraint,
  allowRenamedNames = false,
  expectedColumnNames?: readonly string[],
) {
  if (
    rowKey.kind !== constraint.kind ||
    rowKey.columns.length !== constraint.columns.length ||
    rowKey.oldValues.length !== constraint.columns.length
  )
    conflict();
  for (const [i, col] of constraint.columns.entries()) {
    const kCol = rowKey.columns[i];
    const val = rowKey.oldValues[i];
    const nameMatches = allowRenamedNames
      ? expectedColumnNames === undefined ||
        kCol?.name === expectedColumnNames[i]
      : kCol?.name === col.name;
    if (
      !kCol ||
      !nameMatches ||
      kCol.type !== col.type ||
      !val ||
      val.type !== col.type ||
      (!constraint.nullsEqual && val.text === null)
    )
      conflict();
  }
}

export function sameBackfillKey(a: BackfillRowKey, b: BackfillRowKey) {
  return (
    a.kind === b.kind &&
    a.columns.length === b.columns.length &&
    a.oldValues.length === b.oldValues.length &&
    a.columns.every(
      (col, i) =>
        col.name === b.columns[i]?.name &&
        col.type === b.columns[i]?.type &&
        a.oldValues[i]?.type === b.oldValues[i]?.type &&
        a.oldValues[i]?.text === b.oldValues[i]?.text,
    )
  );
}

/** Deterministic canonical ordering for live rows when assigning generated
 * identity or UUID values at record time (P-285). */
export function sortBackfillLiveRows(rows: readonly BackfillLiveRow[]) {
  return [...rows].sort((a, b) => {
    const len = Math.min(a.rowKey.oldValues.length, b.rowKey.oldValues.length);
    for (let i = 0; i < len; i++) {
      const av = a.rowKey.oldValues[i]?.text ?? null;
      const bv = b.rowKey.oldValues[i]?.text ?? null;
      if (av === bv) continue;
      if (av === null) return -1;
      if (bv === null) return 1;
      const type = a.rowKey.columns[i]?.type;
      if (type === "int2" || type === "int4" || type === "int8") {
        const diff = BigInt(av) - BigInt(bv);
        if (diff !== 0n) return diff < 0n ? -1 : 1;
      }
      if (av < bv) return -1;
      if (av > bv) return 1;
    }
    const al = a.originalRowId ?? a.insertChangeId ?? "";
    const bl = b.originalRowId ?? b.insertChangeId ?? "";
    return al < bl ? -1 : al > bl ? 1 : 0;
  });
}

async function resolveRelationOid(tx: Transaction, target: Target) {
  const [row] = await tx.execute<{ oid: number }>(
    sql`select c.oid::int8::float8 as oid from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname::text=${target.schema} and c.relname::text=${target.table} and c.relkind='r'`,
  );
  if (!row) throw new SqlPolicyError("Choose an editable table.");
  return row.oid;
}

/** Lock the original table in EXCLUSIVE mode and capture/create DV-21 row
 * witnesses for every existing row so a generated-default column addition can
 * confirm deterministic per-row values at record time (P-285, Q-70). */
export async function captureOriginalBackfillRows(
  tx: Transaction,
  scope: OriginalWriteScope,
  target: Target,
): Promise<{
  relationOid: number;
  constraint: VerifiedBackfillConstraint | null;
  rows: BackfillLiveRow[];
}> {
  const relationOid = await resolveRelationOid(tx, target);
  return original(
    tx,
    scope,
    { ...target, relationOid },
    async (c) => {
      await c`set local role ws_sql_writer`;
      const meta = await columnsFor(c, target, undefined, false, true);
      if (Number(meta.oid) !== relationOid) conflict();
      await c.unsafe(
        `lock table only ${relation(target)} in exclusive mode nowait`,
      );
      const [nonEmpty] = await c.unsafe(
        `select 1 from only ${relation(target)} limit 1`,
      );
      if (!nonEmpty) {
        return {
          relationOid,
          constraint: selectCanonicalKey(meta, false),
          rows: [],
        };
      }
      const constraint = selectCanonicalKey(meta, true);
      if (!constraint)
        throw new SqlPolicyError(
          "This table needs a primary key or unique constraint to assign generated column values to existing rows.",
        );
      if (!meta.tracker)
        throw new RowTrackingMissing(await missingTracking(c, meta.oid));
      const keyCols = constraint.columns;
      const valsExpr = keyCols
        .map((col) => `r.${quote(col.name)}::pg_catalog.text`)
        .join(",");
      const lateralCols = keyCols
        .map((col) => `r.${quote(col.name)}`)
        .join(",");
      const orderExpr = keyCols
        .map((col) => `r.${quote(col.name)} asc nulls first`)
        .join(",");
      const scanned = await c.unsafe<
        { vals: (string | null)[]; key_json: string }[]
      >(
        `select array[${valsExpr}]::pg_catalog.text[] as vals,
          pg_catalog.row_to_json(k.*)::pg_catalog.text as key_json
        from only ${relation(target)} r
        cross join lateral (select ${lateralCols}) k
        order by ${orderExpr}
        limit 10001`,
      );
      if (scanned.length > 10000) throw new BackfillRowLimitError();
      if (
        !constraint.nullsEqual &&
        scanned.some((row) => row.vals.some((v) => v === null))
      )
        throw new SqlPolicyError(
          "Every existing row must have a non-null key to assign generated column values.",
        );
      const keyJsons = scanned.map((row) => row.key_json);
      const tracker = meta.tracker;
      await c`reset role`;
      const existing = await c<{ ord: number; id: string | null }[]>`
        with wanted as (
          select ord::int as ord, val::pg_catalog.jsonb as key_json
          from pg_catalog.jsonb_array_elements_text(${JSON.stringify(keyJsons)}::pg_catalog.text::pg_catalog.jsonb)
            with ordinality as u(val, ord)
        )
        select wanted.ord, w.id::pg_catalog.text as id
        from wanted
        left join work_system_internal.original_row_witness w
          on w.workspace_id=${scope.workspaceId}::uuid
          and w.relation_oid=${relationOid}
          and w.constraint_oid=${constraint.oid}
          and not w.deleted
          and w.watch_oid=${tracker.watch}
          and w.truncate_oid=${tracker.truncate}
          and w.fence_version=${tracker.fence}
          and w.current_key=wanted.key_json
        order by wanted.ord`;
      if (existing.length !== scanned.length) conflict();
      const ids: string[] = [];
      const toInsert: { id: string; keyJson: string }[] = [];
      for (let i = 0; i < scanned.length; i++) {
        const found = existing[i]?.id;
        if (found) ids.push(found);
        else {
          const id = randomUUID();
          ids.push(id);
          const kj = keyJsons[i];
          if (!kj) conflict();
          toInsert.push({ id, keyJson: kj });
        }
      }
      if (toInsert.length) {
        await c`
          insert into work_system_internal.original_row_witness
            (id,workspace_id,relation_oid,constraint_oid,watch_oid,truncate_oid,fence_version,current_key,nulls_equal)
          select
            (item->>'id')::uuid,
            ${scope.workspaceId}::uuid,
            ${relationOid},
            ${constraint.oid}::bigint,
            ${tracker.watch}::bigint,
            ${tracker.truncate}::bigint,
            ${tracker.fence},
            (item->>'keyJson')::pg_catalog.jsonb,
            ${constraint.nullsEqual}
          from pg_catalog.jsonb_array_elements(${JSON.stringify(toInsert)}::pg_catalog.text::pg_catalog.jsonb) item`;
      }
      await c`set local role ws_sql_writer`;
      const keyColumns = keyCols.map(({ name, type }) => ({ name, type }));
      return {
        relationOid,
        constraint,
        rows: scanned.map((row, i) => ({
          originalRowId: ids[i],
          rowKey: {
            kind: constraint.kind,
            columns: keyColumns,
            oldValues: keyCols.map((col, j) => ({
              type: col.type,
              text: row.vals[j] ?? null,
            })),
          },
        })),
      };
    },
    false,
  );
}

async function verifyWitnessEntries(
  c: postgres.ISql,
  scope: OriginalWriteScope,
  target: Target,
  relationOid: number,
  constraint: VerifiedBackfillConstraint,
  tracker: { watch: string; truncate: string; fence: string },
  entries: readonly { witnessId: string; rowKey: BackfillRowKey }[],
  roleAfter: "ws_sql_reader" | "ws_sql_writer",
  carryover?: VerifiedWitnessMap,
): Promise<VerifiedWitnessMap> {
  const verified: VerifiedWitnessMap = new Map(carryover);
  if (!entries.length) return verified;
  const keyCols = constraint.columns;
  const payload = entries.map((e) => ({
    id: e.witnessId,
    vals: e.rowKey.oldValues.map((v) => v.text),
  }));
  // Cast each key component with its catalog-verified type under the restricted
  // role and verify every referenced key exists on the live relation.
  const lateralSelect = keyCols
    .map(
      (col, i) => `(item->'vals'->>${i})::${col.sqlType} as ${quote(col.name)}`,
    )
    .join(",");
  const joinPred = keyCols
    .map(
      (col) =>
        `r.${quote(col.name)} ${constraint.nullsEqual ? "is not distinct from" : "="} k.${quote(col.name)}`,
    )
    .join(" and ");
  const encoded = await c.unsafe<{ id: string; key_json: string }[]>(
    `select item->>'id' as id, pg_catalog.row_to_json(k.*)::pg_catalog.jsonb::pg_catalog.text as key_json
     from pg_catalog.jsonb_array_elements($1::pg_catalog.text::pg_catalog.jsonb) item
     cross join lateral (select ${lateralSelect}) k
     join only ${relation(target)} r on ${joinPred}`,
    [JSON.stringify(payload)],
  );
  if (encoded.length !== entries.length) conflict();
  const unchecked: { id: string; key_json: string }[] = [];
  for (const row of encoded) {
    const prior = carryover?.get(row.id);
    if (prior) {
      if (
        prior.constraintOid !== constraint.oid ||
        !isDeepStrictEqual(JSON.parse(prior.keyJson), JSON.parse(row.key_json))
      )
        conflict();
    } else {
      unchecked.push(row);
    }
  }
  if (unchecked.length) {
    await c`reset role`;
    const [matched] = await c<{ n: number }[]>`
      with wanted as (
        select (item->>'id')::uuid as id, (item->>'key_json')::pg_catalog.jsonb as key_json
        from pg_catalog.jsonb_array_elements(${JSON.stringify(unchecked)}::pg_catalog.text::pg_catalog.jsonb) item
      )
      select count(*)::int as n
      from wanted
      join work_system_internal.original_row_witness w
        on w.id=wanted.id
        and w.workspace_id=${scope.workspaceId}::uuid
        and w.relation_oid=${relationOid}
        and w.constraint_oid=${constraint.oid}
        and not w.deleted
        and w.watch_oid=${tracker.watch}
        and w.truncate_oid=${tracker.truncate}
        and w.fence_version=${tracker.fence}
        and w.current_key=wanted.key_json`;
    await c.unsafe(`set local role ${roleAfter}`);
    if (!matched || matched.n !== unchecked.length) conflict();
  }
  for (const row of encoded) {
    verified.set(row.id, {
      constraintOid: constraint.oid,
      keyJson: row.key_json,
    });
  }
  return verified;
}

/** Read-only verification of a recorded generated-column backfill against the
 * live original table and DV-21 row witnesses (used by previews and PR checks).
 * Never creates new witnesses. */
export async function verifyOriginalBackfill(
  tx: Transaction,
  scope: OriginalWriteScope,
  target: Target,
  relationOid: number,
  backfill: ColumnBackfill | undefined,
  branchStates: readonly BranchRowState[] = [],
  legacyMode: "preview" | "check" = "preview",
): Promise<VerifiedColumnBackfill | null> {
  const deletedOriginals = new Set<string>();
  const movedOriginals = new Map<string, BackfillRowKey>();
  const liveInserts = new Map<string, BackfillRowKey>();
  for (const s of branchStates) {
    if (s.originalRowId) {
      if (s.deleted) deletedOriginals.add(s.originalRowId);
      else if (s.originalKey)
        movedOriginals.set(s.originalRowId, s.originalKey);
    } else if (s.insertChangeId && !s.deleted) {
      if (!s.key) conflict();
      liveInserts.set(s.insertChangeId, s.key);
    }
  }
  return original(
    tx,
    scope,
    { ...target, relationOid },
    async (c) => {
      await c`set local role ws_sql_writer`;
      const meta = await columnsFor(c, target, undefined, false, true);
      if (Number(meta.oid) !== relationOid) conflict();
      await c.unsafe(
        `lock table only ${relation(target)} in share mode nowait`,
      );
      await c`set local role ws_sql_reader`;
      const [counted] = await c.unsafe<{ n: string }[]>(
        `select count(*)::text as n from only ${relation(target)}`,
      );
      const actualOriginalCount = Number(counted?.n ?? -1);
      if (!backfill) {
        const liveCount =
          actualOriginalCount - deletedOriginals.size + liveInserts.size;
        if (liveCount === 0) return null;
        if (legacyMode === "check") conflict();
        throw new LegacyBackfillMissingError();
      }
      const originalEntries: {
        witnessId: string;
        rowKey: BackfillRowKey;
        branchKey: BackfillRowKey;
      }[] = [];
      const insertEntries: {
        insertChangeId: string;
        rowKey: BackfillRowKey;
      }[] = [];
      const seenWitnesses = new Set<string>();
      const seenInserts = new Set<string>();
      for (const row of backfill.rows) {
        if (row.originalRowId) {
          if (
            deletedOriginals.has(row.originalRowId) ||
            seenWitnesses.has(row.originalRowId)
          )
            conflict();
          seenWitnesses.add(row.originalRowId);
          originalEntries.push({
            witnessId: row.originalRowId,
            rowKey: movedOriginals.get(row.originalRowId) ?? row.rowKey,
            branchKey: row.rowKey,
          });
        } else if (row.insertChangeId) {
          const expectedKey = liveInserts.get(row.insertChangeId);
          if (
            !expectedKey ||
            seenInserts.has(row.insertChangeId) ||
            !sameBackfillKey(expectedKey, row.rowKey)
          )
            conflict();
          seenInserts.add(row.insertChangeId);
          insertEntries.push({
            insertChangeId: row.insertChangeId,
            rowKey: row.rowKey,
          });
        } else conflict();
      }
      if (seenInserts.size !== liveInserts.size) conflict();
      if (
        actualOriginalCount !==
        originalEntries.length + deletedOriginals.size
      )
        conflict();
      if (!backfill.rows.length) return { backfill, constraint: null };
      const firstRow = backfill.rows[0];
      if (!firstRow) conflict();
      const constraint = matchConstraint(
        meta,
        firstRow.rowKey,
        backfill.keyColumnNumbers,
      );
      for (const row of backfill.rows)
        validateRowKeyAgainstConstraint(row.rowKey, constraint);
      for (const entry of originalEntries)
        validateRowKeyAgainstConstraint(entry.rowKey, constraint);
      if (originalEntries.length) {
        if (!meta.tracker) conflict();
        await verifyWitnessEntries(
          c,
          scope,
          target,
          relationOid,
          constraint,
          meta.tracker,
          originalEntries,
          "ws_sql_reader",
        );
      }
      return { backfill, constraint };
    },
    true,
  );
}

/** Snapshot live witnesses under ACCESS EXCLUSIVE before an earlier DDL on the
 * same table fires ws_original_row_ddl, so a later generated-column backfill in
 * the same transaction can still verify the exact row lifetimes. */
export async function snapshotLiveBackfillWitnesses(
  conn: postgres.ISql,
  scope: OriginalWriteScope,
  target: Target,
  oid: number,
  witnessIds: readonly string[],
  carryover?: VerifiedWitnessMap,
): Promise<VerifiedWitnessMap> {
  const verified: VerifiedWitnessMap = new Map(carryover);
  const missing = [...new Set(witnessIds)].filter((id) => !verified.has(id));
  if (!missing.length) return verified;
  const meta = await columnsFor(conn, target, undefined, false, true);
  if (Number(meta.oid) !== oid || !meta.tracker) conflict();
  const tracker = meta.tracker;
  await conn`reset role`;
  const rows = await conn<
    { id: string; constraintOid: string; keyJson: string }[]
  >`select id::pg_catalog.text as id, constraint_oid::pg_catalog.text as "constraintOid", current_key::pg_catalog.text as "keyJson"
    from work_system_internal.original_row_witness
    where workspace_id=${scope.workspaceId}::uuid
      and relation_oid=${oid}
      and id in ${conn(missing)}
      and not deleted
      and watch_oid=${tracker.watch}
      and truncate_oid=${tracker.truncate}
      and fence_version=${tracker.fence}`;
  await conn`set local role ws_sql_writer`;
  if (rows.length !== missing.length) conflict();
  for (const row of rows) {
    verified.set(row.id, {
      constraintOid: row.constraintOid,
      keyJson: row.keyJson,
    });
  }
  return verified;
}

/** Verify a recorded generated-column backfill inside applyOriginalColumnAdd
 * while holding ACCESS EXCLUSIVE on the original table as ws_sql_writer. */
export async function verifyOriginalBackfillLocked(
  conn: postgres.ISql,
  scope: OriginalWriteScope,
  target: Target,
  oid: number,
  backfill: ColumnBackfill | undefined,
  insertedWitnesses?: ReadonlyMap<string, string>,
  carryover?: VerifiedWitnessMap,
): Promise<{
  constraint: VerifiedBackfillConstraint | null;
  verifiedWitnesses: VerifiedWitnessMap;
}> {
  const [counted] = await conn.unsafe<{ n: string }[]>(
    `select count(*)::text as n from only ${relation(target)}`,
  );
  const actualCount = Number(counted?.n ?? -1);
  if (!backfill) {
    if (actualCount === 0)
      return { constraint: null, verifiedWitnesses: new Map(carryover) };
    conflict();
  }
  if (actualCount !== backfill.rows.length) conflict();
  if (!backfill.rows.length)
    return { constraint: null, verifiedWitnesses: new Map(carryover) };
  const meta = await columnsFor(conn, target, undefined, false, true);
  if (Number(meta.oid) !== oid || !meta.tracker) conflict();
  const firstRow = backfill.rows[0];
  if (!firstRow) conflict();
  const matchByNumber = Boolean(backfill.keyColumnNumbers?.length);
  const constraint = matchConstraint(
    meta,
    firstRow.rowKey,
    backfill.keyColumnNumbers,
    matchByNumber,
  );
  const expectedNames = firstRow.rowKey.columns.map((c) => c.name);
  const seen = new Set<string>();
  const entries: { witnessId: string; rowKey: BackfillRowKey }[] = [];
  for (const row of backfill.rows) {
    validateRowKeyAgainstConstraint(
      row.rowKey,
      constraint,
      matchByNumber,
      expectedNames,
    );
    const witnessId =
      row.originalRowId ??
      (row.insertChangeId
        ? insertedWitnesses?.get(row.insertChangeId)
        : undefined);
    if (!witnessId || seen.has(witnessId)) conflict();
    seen.add(witnessId);
    entries.push({ witnessId, rowKey: row.rowKey });
  }
  const verifiedWitnesses = await verifyWitnessEntries(
    conn,
    scope,
    target,
    oid,
    constraint,
    meta.tracker,
    entries,
    "ws_sql_writer",
    carryover,
  );
  return { constraint, verifiedWitnesses };
}

/** Apply a generated-default column with its confirmed per-row backfill values
 * onto either the original table (in applyOriginalColumnAdd) or an isolated
 * scratch copy (in replayColumnAdds), preserving exact values, constraints,
 * and identity sequence positions. */
export async function applyBackfillColumn(
  conn: postgres.ISql,
  target: Target,
  col: ColumnDef,
  applier: Awaited<ReturnType<typeof createTableApplier>>,
  backfill: ColumnBackfill,
  constraint: VerifiedBackfillConstraint | null,
  options: {
    destination: "original" | "overlay";
    oid?: number;
    keyColumnNames?: ReadonlyMap<string, string>;
    onTupleMove?: (moves: ReadonlyMap<string, string>) => void;
    onOriginalTupleMove?: (
      moves: ReadonlyMap<string, { tid: string; xmin: string }>,
    ) => void;
    onOriginalRowVersions?: (
      rows: readonly {
        oldTid: string;
        newTid: string;
        oldVersion: string | null;
      }[],
    ) => void;
  },
): Promise<{
  column: ColumnDef;
  number: number;
  stored: PreviewColumn;
}> {
  const name = relation(target);
  const isIdentity = /^generated by default as identity$/i.test(
    col.defaultValue.trim(),
  );
  if (!backfill.rows.length) {
    const [nonEmpty] = await conn.unsafe(`select 1 from only ${name} limit 1`);
    if (nonEmpty) conflict();
    const defSql = await applier.columnSql(
      col,
      target.schema,
      options.destination === "overlay" ? name : "",
    );
    await conn.unsafe(
      `alter table only ${name} add column ${defSql}${col.primaryKey ? " primary key" : ""}`,
    );
    return readVerifiedAddedColumn(conn, target, col);
  }
  if (!constraint) conflict();
  if (isIdentity) {
    for (const r of backfill.rows)
      if (!/^-?(0|[1-9][0-9]*)$/.test(r.value.text)) conflict();
  }
  const colTypeSql = await applier.columnType(col.type, target.schema);
  await conn.unsafe(
    `alter table only ${name} add column ${quote(col.name)} ${colTypeSql}`,
  );
  const [addedMeta] = await conn<
    { type: string; sqlType: string }[]
  >`select t.typname as type, pg_catalog.format_type(a.atttypid,a.atttypmod) as "sqlType"
    from pg_catalog.pg_attribute a join pg_catalog.pg_type t on t.oid=a.atttypid
    where a.attrelid=pg_catalog.to_regclass(${name}) and a.attname::text=${col.name} and a.attnum>0 and not a.attisdropped`;
  if (!addedMeta) conflict();
  for (const r of backfill.rows) {
    if (r.value.type !== addedMeta.type) conflict();
  }
  const keyCols = constraint.columns;
  const recordCols = [
    ...keyCols.map((_, i) => `k${i} pg_catalog.text`),
    "val pg_catalog.text",
  ].join(",");
  const incomingSelect = [
    ...keyCols.map((c, i) => `k${i}::${c.sqlType} as k${i}`),
    `val::${addedMeta.sqlType} as val`,
  ].join(",");
  const physicalName = (name: string) =>
    options.destination === "overlay"
      ? (options.keyColumnNames?.get(name) ?? name)
      : name;
  const matchPred = (alias: string) =>
    keyCols
      .map(
        (c, i) =>
          `${alias}.${quote(physicalName(c.name))} ${constraint.nullsEqual ? "is not distinct from" : "="} incoming.k${i}`,
      )
      .join(" and ");
  const items = backfill.rows.map((r) => {
    const obj: Record<string, string | null> = { val: r.value.text };
    for (let i = 0; i < keyCols.length; i++)
      obj[`k${i}`] = r.rowKey.oldValues[i]?.text ?? null;
    return obj;
  });
  const payload = JSON.stringify(items);
  if (options.destination === "overlay") {
    const updated = await conn.unsafe<{ old_tid: string; new_tid: string }[]>(
      `with incoming as (
        select ${incomingSelect}
        from pg_catalog.jsonb_to_recordset($1::pg_catalog.text::pg_catalog.jsonb) as t(${recordCols})
      ), targets as (
        select r0.ctid as old_tid, incoming.val
        from only ${name} r0
        join incoming on ${matchPred("r0")}
      )
      update only ${name} r
      set ${quote(col.name)} = targets.val
      from targets
      where r.ctid = targets.old_tid
      returning targets.old_tid::pg_catalog.text as old_tid, r.ctid::pg_catalog.text as new_tid`,
      [payload],
    );
    if (updated.length !== backfill.rows.length) conflict();
    const [hasTupleVersions] = await conn<
      { ok: boolean }[]
    >`select pg_catalog.to_regclass('pg_temp.ws_edit_tuple_versions') is not null as ok`;
    if (hasTupleVersions?.ok) {
      await conn.unsafe(
        `with moves as (
          select old_tid, new_tid
          from pg_catalog.jsonb_to_recordset($1::pg_catalog.text::pg_catalog.jsonb) as m(old_tid text, new_tid text)
        ), moved as (
          delete from pg_temp.ws_edit_tuple_versions tv
          using moves m
          where tv.tid = m.old_tid
          returning m.new_tid as tid, tv.revision
        )
        insert into pg_temp.ws_edit_tuple_versions (tid, revision)
        select tid, revision from moved`,
        [JSON.stringify(updated)],
      );
    }
    if (options.onTupleMove)
      options.onTupleMove(new Map(updated.map((u) => [u.old_tid, u.new_tid])));
  } else {
    const oldVersionSql = `case when r0.xmin::pg_catalog.text::bigint>=3 and pg_catalog.age(r0.xmin)>=0 then
      (pg_catalog.pg_snapshot_xmax(pg_catalog.pg_current_snapshot())::pg_catalog.text::numeric -
      mod(pg_catalog.pg_snapshot_xmax(pg_catalog.pg_current_snapshot())::pg_catalog.text::numeric-r0.xmin::pg_catalog.text::numeric+4294967296,4294967296))::pg_catalog.text end`;
    const updated = await conn.unsafe<
      {
        old_tid: string;
        old_xmin: string;
        old_version: string | null;
        new_tid: string;
        new_xmin: string;
      }[]
    >(
      `with incoming as (
        select ${incomingSelect}
        from pg_catalog.jsonb_to_recordset($1::pg_catalog.text::pg_catalog.jsonb) as t(${recordCols})
      ), targets as (
        select r0.ctid as old_tid, r0.xmin::pg_catalog.text as old_xmin, ${oldVersionSql} as old_version, incoming.val
        from only ${name} r0
        join incoming on ${matchPred("r0")}
      )
      update only ${name} r
      set ${quote(col.name)} = targets.val
      from targets
      where r.ctid = targets.old_tid
      returning targets.old_tid::pg_catalog.text as old_tid, targets.old_xmin as old_xmin, targets.old_version as old_version, r.ctid::pg_catalog.text as new_tid, r.xmin::pg_catalog.text as new_xmin`,
      [payload],
    );
    if (updated.length !== backfill.rows.length) conflict();
    if (options.onOriginalTupleMove) {
      const moves = new Map<string, { tid: string; xmin: string }>();
      for (const u of updated) {
        const key = `${u.old_tid}:${u.old_xmin}`;
        if (moves.has(key)) conflict();
        moves.set(key, { tid: u.new_tid, xmin: u.new_xmin });
      }
      options.onOriginalTupleMove(moves);
    }
    if (options.onOriginalRowVersions) {
      options.onOriginalRowVersions(
        updated.map((u) => ({
          oldTid: u.old_tid,
          newTid: u.new_tid,
          oldVersion: u.old_version,
        })),
      );
    }
  }
  if (!col.nullable || col.primaryKey || isIdentity)
    await conn.unsafe(
      `alter table only ${name} alter column ${quote(col.name)} set not null`,
    );
  if (isIdentity) {
    await conn.unsafe(
      `alter table only ${name} alter column ${quote(col.name)} add generated by default as identity`,
    );
    let maxVal = BigInt(backfill.rows[0]?.value.text ?? "0");
    for (const r of backfill.rows) {
      const v = BigInt(r.value.text);
      if (v > maxVal) maxVal = v;
    }
    if (options.destination === "original") {
      if (options.oid === undefined) conflict();
      await advanceOriginalIdentity(
        conn,
        target,
        String(options.oid),
        { name: col.name, type: addedMeta.type },
        String(maxVal),
        true,
      );
    } else if (maxVal >= 1n) {
      await conn`select pg_catalog.setval(pg_catalog.pg_get_serial_sequence(${name},${col.name}),${String(maxVal)}::bigint,true)`;
    }
  } else {
    await conn.unsafe(
      `alter table only ${name} alter column ${quote(col.name)} set default ${defaultExpression(col.defaultValue.trim())}`,
    );
  }
  if (col.unique)
    await conn.unsafe(
      `alter table only ${name} add unique (${quote(col.name)})`,
    );
  if (col.primaryKey)
    await conn.unsafe(
      `alter table only ${name} add primary key (${quote(col.name)})`,
    );
  if (col.references) {
    const fk = await applier.reference(
      col.references,
      col,
      options.destination === "overlay" ? name : "",
    );
    await conn.unsafe(
      `alter table only ${name} add foreign key (${quote(col.name)}) ${fk}`,
    );
  }
  return readVerifiedAddedColumn(conn, target, col);
}

async function readVerifiedAddedColumn(
  conn: postgres.ISql,
  target: Target,
  col: ColumnDef,
) {
  const name = relation(target);
  const [stored] = await conn<
    (PreviewColumn & { number: number; nullable: boolean })[]
  >`select a.attnum::int as number, a.attname as name, t.typname as type, a.attnotnull as notnull,
      not a.attnotnull as nullable, a.attidentity as identity,
      pg_catalog.format_type(a.atttypid,a.atttypmod) as "sqlType",
      case when a.attidentity='' then pg_catalog.pg_get_expr(d.adbin,d.adrelid) end as "defaultExpression"
    from pg_catalog.pg_attribute a
    join pg_catalog.pg_type t on t.oid=a.atttypid
    left join pg_catalog.pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
    where a.attrelid=pg_catalog.to_regclass(${name}) and a.attname::text=${col.name} and a.attnum>0 and not a.attisdropped`;
  if (!stored) conflict();
  const { number, nullable, ...previewColumn } = stored;
  return {
    column: { ...col, type: stored.sqlType, nullable },
    number,
    stored: previewColumn,
  };
}
