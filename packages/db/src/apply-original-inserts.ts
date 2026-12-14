// DR-23 / DE-14. Callers serialize an approved PR version or an authenticated
// original-branch request with the database membership and review policy.
import type postgres from "postgres";
import type { Transaction } from "./index.ts";
import { OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";
import { OriginalInsertError, withOriginalWriter } from "./original-writer.ts";

export { OriginalInsertError } from "./original-writer.ts";

import { storeRowWitness } from "./original-row-tracker.ts";
import {
  columnsFor,
  identityFor,
  quote,
  relation,
  UnsupportedRowPreview,
} from "./row-preview.ts";

type Insert = {
  id: string;
  op: "insert";
  rdbId: string;
  targetId: string;
  targetKind: "table";
  schemaName: string;
  tableName: string;
  relationOid?: number;
  after: Record<string, unknown>;
  primaryKey?: Record<string, unknown>;
  rowKey?: {
    kind: "primary" | "unique";
    columns: { name: string; type: string }[];
    newValues: { type: string; text: string | null }[];
  };
};
type Scope = {
  workspaceId: string;
  memberId: string;
  rdbId: string;
  changes: readonly Insert[];
};
function conflict(): never {
  throw new OriginalInsertError("conflict");
}
function cell(value: unknown, type: string): string | null {
  if (
    typeof value !== "object" ||
    value === null ||
    !("type" in value) ||
    value.type !== type ||
    !("text" in value) ||
    (value.text !== null && typeof value.text !== "string")
  )
    return conflict();
  return value.text;
}

async function applyOne(
  conn: postgres.ISql,
  change: Insert,
  witnessWorkspaceId?: string,
  createdOid?: number,
) {
  const target = { schema: change.schemaName, table: change.tableName };
  if (
    change.targetKind !== "table" ||
    change.op !== "insert" ||
    !change.relationOid ||
    /^(pg_|work_system_)/.test(target.schema) ||
    ["work_system", "information_schema"].includes(target.schema) ||
    [target.schema, target.table].some(
      (v) => !v || v.includes("\0") || Buffer.byteLength(v) > 63,
    )
  )
    conflict();
  const { oid, columns, keys, tracker } = await columnsFor(
    conn,
    target,
    createdOid === undefined ? undefined : String(createdOid),
    false,
    // The original enforces product references itself when the row is written.
    true,
  );
  if (
    Number(oid) !== change.relationOid ||
    !columns.length ||
    Object.keys(change.after).length !== columns.length
  )
    conflict();
  const values = columns.map((c) =>
    Object.hasOwn(change.after, c.name)
      ? cell(change.after[c.name], c.type)
      : conflict(),
  );
  const primary = keys.find((k) => k.primary);
  const p = change.primaryKey;
  if (
    primary
      ? !p || Object.keys(p).length !== primary.columns.length
      : p !== undefined
  )
    conflict();
  if (primary && p)
    for (const n of primary.columns) {
      const i = columns.findIndex((c) => c.name === n);
      if (
        !Object.hasOwn(p, n) ||
        cell(p[n], (columns[i] ?? conflict()).type) !== values[i]
      )
        conflict();
    }
  const selected = change.rowKey;
  const expected = keys.find((k) =>
    k.columns.every(
      (n) =>
        k.nullsEqual || values[columns.findIndex((c) => c.name === n)] !== null,
    ),
  );
  if (selected) {
    if (
      !expected ||
      expected.primary !== (selected.kind === "primary") ||
      expected.columns.length !== selected.columns.length ||
      selected.columns.length !== selected.newValues.length
    )
      conflict();
    for (const [i, n] of expected.columns.entries()) {
      const ci = columns.findIndex((c) => c.name === n);
      if (
        selected.columns[i]?.name !== n ||
        selected.columns[i]?.type !== (columns[ci] ?? conflict()).type ||
        cell(selected.newValues[i], (columns[ci] ?? conflict()).type) !==
          values[ci]
      )
        conflict();
    }
  } else if (expected && !primary) conflict();

  const name = relation(target);
  // Take the data lock before observing the next identity value. Never execute
  // a client expression or an unreviewed default, even for a missing column.
  for (const [i, col] of columns.entries()) {
    if (!col.identity) continue;
    await advanceOriginalIdentity(conn, target, oid, col, values[i]);
  }
  const projection = columns.map((c) => quote(c.name) + "::pg_catalog.text");
  // Return the selected key from the actual new tuple while still acting as
  // ws_sql_writer. Keep its typed values in PG until encoded as JSON text.
  if (witnessWorkspaceId && tracker && expected) {
    const keyColumns = expected.columns
      .map((n) => `ws_inserted.${quote(n)}`)
      .join(",");
    projection.push(
      `(select row_to_json(k.*)::text from (select ${keyColumns}) k)`,
    );
  }
  const [stored] = await conn
    .unsafe(
      `insert into ${name} as ws_inserted (${columns.map((c) => quote(c.name)).join(",")}) overriding system value values (${columns.map((_, i) => "$" + (i + 1)).join(",")}) returning ${projection.join(",")}`,
      values,
    )
    .values();
  if (!stored || values.some((v, i) => stored[i] !== v)) conflict();
  if (witnessWorkspaceId && tracker && expected) {
    const keyJson = stored[columns.length];
    if (typeof keyJson !== "string") conflict();
    await conn`reset role`;
    const witness = await storeRowWitness(
      conn,
      witnessWorkspaceId,
      Number(oid),
      expected,
      tracker,
      keyJson,
    );
    await conn`set local role ws_sql_writer`;
    return witness;
  }
}

// A review refresh on another connection can still hold the shared DDL
// fence. Only retry the lock, before touching the sequence or writing the row.
// Two writers may both hold shared locks, so never block on an upgrade.
async function lockIdentitySequence(conn: postgres.ISql, nowait: boolean) {
  for (const delay of [0, 10, 25, 50, 100, 150]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const [gate] =
      await conn`select pg_try_advisory_xact_lock(128006,12) as held`;
    if (gate?.held) return;
    if (nowait) break;
  }
  throw new OrdinaryDdlGuardError("busy");
}

// Reserve the following DEFAULT in the same transaction as an explicit
// identity write. Updates call this after the old value has been vacated.
export async function advanceOriginalIdentity(
  conn: postgres.ISql,
  target: { schema: string; table: string },
  oid: string,
  col: { name: string; type: string },
  text: string | null | undefined,
  nowait = false,
) {
  const name = relation(target);
  const seq = await identityFor(conn, oid, col.name);
  if (!seq.writerOwns || seq.cycle)
    throw new OriginalInsertError(
      "conflict",
      "The identity sequence must be owned by the row writer and use CACHE 1 without cycling.",
    );
  if (typeof text !== "string" || !/^-?(0|[1-9][0-9]*)$/.test(text)) conflict();
  await lockIdentitySequence(conn, nowait);
  await conn.unsafe(
    `lock table only ${name} in access exclusive mode${nowait ? " nowait" : ""}`,
  );
  const sequence = relation({ schema: seq.schema, table: seq.name });
  // ALTER SEQUENCE serializes nextval too. CACHE 1 was verified above;
  // its value and the later RESTART roll back with this transaction.
  await conn.unsafe(`alter sequence ${sequence} cache 1`);
  const [state] = await conn.unsafe<{ v: string; called: boolean }[]>(
    `select last_value::text as v,is_called as called from ${sequence}`,
  );
  if (!state) conflict();
  const step = BigInt(seq.increment);
  const next = BigInt(state.v) + (state.called ? step : 0n);
  const v = BigInt(text);
  const ahead = (step > 0n ? v >= next : v <= next) && (v - next) % step === 0n;
  const start = ahead ? v + step : next;
  if (start < BigInt(seq.min) || start > BigInt(seq.max)) conflict();
  // Number the distinct occupied offsets from start. The first mismatch
  // is the first hole; if there is none, the next offset is the row count.
  // The range uses the column's own type. Arithmetic uses numeric so a
  // candidate outside int8 is rejected without overflowing the SQL query.
  const column = quote(col.name);
  const ascending = step > 0n;
  const [free] = await conn.unsafe<{ value: string }[]>(
    `
    select ($1::numeric + $2::numeric * coalesce(min(ord) filter (where pos <> ord),count(*)))::text as value
    from (select (v::numeric - $1::numeric) / $2::numeric as pos,
      row_number() over(order by v ${ascending ? "asc" : "desc"}) - 1 as ord
      from (select distinct ${column} as v from ${name}
        where ${column} ${ascending ? ">=" : "<="} $3::pg_catalog.${quote(col.type)}
          and mod(${column}::numeric - $1::numeric,$2::numeric)=0) occupied) numbered`,
    [String(start), String(step), String(start)],
  );
  if (!free) conflict();
  const following = BigInt(free.value);
  if (following < BigInt(seq.min) || following > BigInt(seq.max)) conflict();
  if (following !== next)
    await conn.unsafe(`alter sequence ${sequence} restart with ${following}`);
}

export function applyOriginalInserts(
  tx: Transaction,
  input: Scope,
): Promise<void> {
  return withInsertWriter(tx, input, async (conn) => {
    for (const change of input.changes) await applyOne(conn, change);
  });
}

export function applyAndIdentifyOriginalInserts(
  tx: Transaction,
  input: Omit<Scope, "changes"> & {
    changes: readonly (Insert & { version: number })[];
    createdOids?: ReadonlySet<number>;
  },
) {
  return withInsertWriter(tx, input, async (conn) => {
    const witnesses: { id: string; version: number; originalRowId: string }[] =
      [];
    for (const change of input.changes) {
      const fresh =
        change.relationOid !== undefined &&
        input.createdOids?.has(change.relationOid)
          ? change.relationOid
          : undefined;
      const originalRowId = await applyOne(
        conn,
        change,
        input.workspaceId,
        fresh,
      );
      if (originalRowId)
        witnesses.push({
          id: change.id,
          version: change.version,
          originalRowId,
        });
    }
    return witnesses;
  });
}

export function applyAndIdentifyOriginalInsert(
  tx: Transaction,
  scope: Omit<Scope, "changes">,
  change: Insert,
) {
  return withInsertWriter(tx, { ...scope, changes: [change] }, (conn) =>
    applyOne(conn, change, scope.workspaceId),
  );
}

async function withInsertWriter<T>(
  tx: Transaction,
  input: Scope,
  write: (conn: postgres.ISql) => Promise<T>,
): Promise<T> {
  if (
    input.rdbId !== input.workspaceId ||
    input.changes.some((c) => c.rdbId !== input.rdbId)
  )
    throw new OriginalInsertError("forbidden");
  if (
    !input.changes.length ||
    new Set(input.changes.map((c) => c.id)).size !== input.changes.length
  )
    conflict();
  const targets = new Map<string, string>();
  for (const change of input.changes) {
    const identity = JSON.stringify([
      change.schemaName,
      change.tableName,
      change.relationOid,
    ]);
    if (
      targets.has(change.targetId) &&
      targets.get(change.targetId) !== identity
    )
      conflict();
    targets.set(change.targetId, identity);
  }
  try {
    return await withOriginalWriter(
      tx,
      input,
      input.changes.map((c) => c.relationOid),
      write,
    );
  } catch (error) {
    if (error instanceof UnsupportedRowPreview)
      throw new OriginalInsertError(
        "conflict",
        "The current table, privileges, or identity definition cannot be verified.",
      );
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      /^(23|22)/.test(error.code)
    )
      conflict();
    throw error;
  }
}
