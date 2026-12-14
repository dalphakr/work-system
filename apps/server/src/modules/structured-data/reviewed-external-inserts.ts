import { isDeepStrictEqual } from "node:util";
import type { ExternalSession } from "@work-system/db/external-rdb";
import { quote } from "@work-system/db/row-preview";
import type { dataChange } from "@work-system/protocol/data-pulls";
import type { RowChange } from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-key";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import {
  withApprovedExternalInserts,
  withExternalSchemaRead,
} from "./external-rdb.ts";
import {
  type ExternalTable,
  externalCast,
  inspectExternalTable,
} from "./external-table-replay.ts";

type Insert = Extract<RowChange, { op: "insert" }>;
type Update = Extract<RowChange, { op: "update" }>;
type Delete = Extract<RowChange, { op: "delete" }>;
type StructureChange = Extract<z.infer<typeof dataChange>, { op: "structure" }>;
const proof = z.strictObject({
  memberId: z.string(),
  revision: z.string(),
  database: z.string(),
  server: z.string(),
  xid: z.string().regex(/^\d+$/),
  tids: z.array(z.string()),
});
const unconfirmed = () =>
  new CommandError(
    "not_mergeable",
    "The external commit could not be verified.",
    409,
  );
const conflict = () =>
  new CommandError("not_mergeable", "Conflicts with original data", 409);
const cellsOf = (value: unknown) => z.record(z.string(), sqlCell).parse(value);
const sameCell = (
  a: { type: string; text: string | null } | undefined,
  b: { type: string; text: string | null } | undefined,
) => Boolean(a && b && a.type === b.type && a.text === b.text);
async function sourceIdentity({ tx }: ExternalSession) {
  const [db] = await tx<
    { database: string; boot: string; canInspect: boolean }[]
  >`select oid::text as database,
 concat(inet_server_addr(),'/',inet_server_port(),'/',extract(epoch from pg_postmaster_start_time())::text) boot,
 has_function_privilege('pg_catalog.pg_control_system()','EXECUTE') as "canInspect" from pg_database where datname=current_database()`;
  if (!db) throw unconfirmed();
  const cluster = db.canInspect
    ? (await tx`select system_identifier::text id from pg_control_system()`)[0]
        ?.id
    : undefined;
  return {
    database: db.database,
    server: cluster ? "cluster/" + cluster : "boot/" + db.boot,
  };
}

// The approved row must name every column of the current definition with its
// type, and its key must be a primary or unique key of the table.
export function checkedExternalInsertCells(c: Insert, table: ExternalTable) {
  const cells = cellsOf(c.after);
  const key = c.rowKey;
  const definition =
    key &&
    table.keys.find(
      (k) =>
        k.primary === (key.kind === "primary") &&
        isDeepStrictEqual(
          k.columns,
          key.columns.map((col) => col.name),
        ),
    );
  const primary = table.keys.find((k) => k.primary);
  if (
    !key ||
    !definition ||
    Number(table.oid) !== c.relationOid ||
    c.createdTable ||
    key.columns.some(
      (col, i) =>
        cells[col.name]?.type !== col.type ||
        !isDeepStrictEqual(cells[col.name], key.newValues[i]) ||
        (!definition.nullsEqual && cells[col.name]?.text == null),
    ) ||
    (c.primaryKey &&
      !isDeepStrictEqual(
        c.primaryKey,
        Object.fromEntries((primary?.columns ?? []).map((n) => [n, cells[n]])),
      )) ||
    Object.keys(cells).length !== table.columns.length ||
    !table.columns.every(
      (col) =>
        Object.hasOwn(cells, col.name) && cells[col.name]?.type === col.type,
    )
  )
    throw conflict();
  return { cells, key: key.columns };
}

// An approved update or deletion names the whole row it saw, a primary or
// unique key of the current definition, and the key values before and after.
// Updates assign existing columns that the database doesn't generate.
export function checkedExternalRowEdit(
  c: Update | Delete,
  table: ExternalTable,
) {
  const before = cellsOf(c.before);
  const after = c.op === "update" ? cellsOf(c.after) : {};
  const key = c.rowKey;
  const definition =
    key &&
    table.keys.find(
      (k) =>
        k.primary === (key.kind === "primary") &&
        isDeepStrictEqual(
          k.columns,
          key.columns.map((col) => col.name),
        ),
    );
  const column = (name: string) =>
    table.columns.find((col) => col.name === name);
  if (
    !key ||
    !definition ||
    Number(table.oid) !== c.relationOid ||
    c.createdTable ||
    Object.keys(before).length !== table.columns.length ||
    !table.columns.every((col) => before[col.name]?.type === col.type) ||
    key.columns.some(
      (col, i) =>
        column(col.name)?.type !== col.type ||
        !sameCell(before[col.name], key.oldValues[i]),
    ) ||
    (c.op === "update" &&
      (!Object.keys(after).length ||
        Object.entries(after).some(
          ([name, cell]) =>
            column(name)?.type !== cell.type || column(name)?.identity === "a",
        ) ||
        key.columns.some(
          (col, i) =>
            !sameCell(
              after[col.name] ?? before[col.name],
              c.rowKey?.newValues[i],
            ),
        )))
  )
    throw conflict();
  return { before, after, key: key.columns };
}

// A row inserted with explicit identity values leaves the original sequence
// behind. Move it past them when the connection may, as the built-in writer
// does (advanceOriginalIdentity).
async function advanceExternalIdentities(
  { tx }: ExternalSession,
  table: ExternalTable,
  cells: Record<string, { text: string | null }>,
  signal: AbortSignal,
) {
  for (const s of table.identities) {
    const value = cells[s.column]?.text;
    if (value == null || !s.readable || !s.writable) continue;
    const ascending = BigInt(s.increment) > 0n;
    const behind = ascending ? "<" : ">";
    await tx
      .unsafe(
        `select pg_catalog.setval($1::pg_catalog.regclass,$2::pg_catalog.int8,true) from ${s.sequence}
          where (is_called and last_value ${behind} $2::pg_catalog.int8)
            or (not is_called and last_value ${behind}= $2::pg_catalog.int8)`,
        [s.sequence, value],
      )
      .signal(signal);
  }
}
export async function validateExternalProposals(
  ctx: CommandContext,
  changes: readonly z.output<typeof dataChange>[],
) {
  const tables = new Map<string, RowChange[]>();
  for (const change of changes) {
    if (
      change.rdbId === ctx.actor.workspaceId ||
      (change.op !== "insert" &&
        change.op !== "update" &&
        change.op !== "delete")
    )
      continue;
    const c = change;
    // A structure change recorded earlier may rename the table or its
    // columns. The merge checks such a row change in the recorded order,
    // in the same transaction as that structure change (08 DV-20, DR-15).
    if (
      changes.some(
        (s) =>
          s.op === "structure" &&
          s.rdbId === c.rdbId &&
          s.seq < c.seq &&
          s.before?.relationOid === c.relationOid,
      )
    )
      continue;
    const key = JSON.stringify([c.rdbId, c.schemaName, c.tableName]);
    const group = tables.get(key) ?? [];
    group.push(c);
    tables.set(key, group);
  }
  const signal = AbortSignal.timeout(30000);
  for (const group of tables.values()) {
    const c = group[0];
    if (!c) continue;
    const table = { schema: c.schemaName, table: c.tableName };
    await withExternalSchemaRead(
      ctx,
      { rdb: c.rdbId, schema: table.schema },
      async (session) => {
        const target = await inspectExternalTable(session, table, signal);
        for (const change of group) {
          if (!session.writable || !target.privileges[change.op])
            throw new CommandError(
              "read_only",
              "This database connection is read-only.",
              403,
            );
          if (change.op === "insert")
            checkedExternalInsertCells(change, target);
          else checkedExternalRowEdit(change, target);
        }
      },
    );
  }
}

/**
 * Writes one approved row change in an external transaction and returns the
 * written row's tid ("" for a deletion). Each statement must touch exactly the
 * row the change saw. With recorded, it verifies the row that a committed
 * earlier transaction xid wrote instead.
 */
export async function writeExternalRowChange(
  session: ExternalSession,
  c: RowChange,
  xid: string,
  signal: AbortSignal,
  recorded?: { tid: string | undefined },
): Promise<string> {
  const { tx } = session;
  const verifying = recorded !== undefined;
  const t = { schema: c.schemaName, table: c.tableName };
  const table = await inspectExternalTable(session, t, signal, c.op);
  const cols = table.columns;
  const relation = quote(t.schema) + "." + quote(t.table);
  const fields = cols.map((col) => quote(col.name));
  const projection =
    fields.map((n) => n + "::pg_catalog.text").join(",") +
    ",xmin::pg_catalog.text,ctid::pg_catalog.text";
  const column = (name: string) => {
    const col = cols.find((col) => col.name === name);
    if (!col) throw conflict();
    return col;
  };
  // Values are bound as text and cast by the column's own type, so the
  // driver never reinterprets json or enum cells.
  const params: (string | null)[] = [];
  const bind = (text: string | null, col?: (typeof cols)[number]) => {
    params.push(text);
    const value = `$${params.length}::pg_catalog.text`;
    return col ? `${value}::${externalCast(col)}` : value;
  };
  const keyMatch = (
    key: readonly { name: string }[],
    values: readonly ({ text: string | null } | undefined)[],
  ) =>
    key.map(
      (k, i) =>
        `${quote(k.name)} is not distinct from ${bind(values[i]?.text ?? null, column(k.name))}`,
    );
  // Text comparison also covers json, which has no equality operator.
  type Texts = Record<string, { text: string | null } | undefined>;
  const valueMatch = (names: string[], cells: Texts) =>
    names.map(
      (n) =>
        `${quote(n)}::pg_catalog.text is not distinct from ${bind(cells[n]?.text ?? null)}`,
    );
  const lookup = (where: string[]) =>
    tx
      .unsafe(
        `select ${projection} from only ${relation} where ${where.join(" and ")}`,
        params,
      )
      .values()
      .signal(signal);
  let expected: Record<string, { text: string | null }>;
  let statement: string;
  // The key that finds the written row when verifying a retried commit.
  let written: {
    key: readonly { name: string }[];
    values: readonly ({ text: string | null } | undefined)[];
  };
  if (c.op === "insert") {
    const { cells, key } = checkedExternalInsertCells(c, table);
    expected = cells;
    written = { key, values: key.map((k) => cells[k.name]) };
    statement = `insert into ${relation} (${fields.join(",")}) overriding system value values (${cols.map((col) => bind(cells[col.name]?.text ?? null, col)).join(",")}) returning ${projection}`;
  } else if (c.op === "update") {
    const { before, after, key } = checkedExternalRowEdit(c, table);
    expected = after;
    written = {
      key,
      values: key.map((k) => after[k.name] ?? before[k.name]),
    };
    const sets = Object.keys(after).map(
      (n) => `${quote(n)}=${bind(after[n]?.text ?? null, column(n))}`,
    );
    // Only the key and the assigned columns must still hold what the
    // change saw (DV-04). Other columns may change independently.
    const checked = [
      ...new Set([...key.map((k) => k.name), ...Object.keys(after)]),
    ];
    statement = `update only ${relation} set ${sets.join(",")} where ${[
      ...keyMatch(key, c.rowKey?.oldValues ?? []),
      ...valueMatch(checked, before),
    ].join(" and ")} returning ${projection}`;
  } else {
    const { before, key } = checkedExternalRowEdit(c, table);
    if (verifying) {
      // A deleted row leaves nothing to compare after the commit.
      if (recorded.tid !== "") throw unconfirmed();
      return "";
    }
    const [removed, ...more] = await tx
      .unsafe(
        `delete from only ${relation} where ${[
          ...keyMatch(key, c.rowKey?.oldValues ?? []),
          ...valueMatch(
            cols.map((col) => col.name),
            before,
          ),
        ].join(" and ")} returning ctid::pg_catalog.text`,
        params,
      )
      .values()
      .signal(signal);
    if (!removed || more.length) throw conflict();
    return "";
  }
  let rows: unknown[][];
  if (verifying) {
    params.length = 0;
    rows = await lookup(keyMatch(written.key, written.values));
  } else {
    try {
      rows = await tx.unsafe(statement, params).values().signal(signal);
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        /^(22|23)/.test(String(error.code))
      )
        throw conflict();
      throw error;
    }
    await advanceExternalIdentities(session, table, expected, signal);
  }
  const row = rows[0];
  if (
    rows.length !== 1 ||
    !row ||
    Object.entries(expected).some(
      ([n, cell]) => row[cols.indexOf(column(n))] !== cell.text,
    )
  )
    throw verifying ? unconfirmed() : conflict();
  if (row[cols.length] !== String(BigInt(xid) % 4294967296n))
    throw unconfirmed();
  const tid = row[cols.length + 1];
  if (typeof tid !== "string" || (verifying && tid !== recorded.tid))
    throw unconfirmed();
  return tid;
}

/**
 * Writes approved row and table structure changes to an external database in
 * their recorded order, in one transaction (08 DV-20, DR-15). Each row
 * statement must touch exactly the row the change saw. A retry after an
 * unconfirmed COMMIT verifies the rows instead.
 */
export async function applyReviewedExternalRows(
  ctx: CommandContext,
  id: string,
  changes: (RowChange | StructureChange)[],
  saved: unknown,
  beforeCommit: (w: z.output<typeof proof> | null) => Promise<void>,
  clearUncommitted: () => Promise<void>,
  signal: AbortSignal,
  // Runs each structure change at its place in the order, then checks the
  // other approved changes in the same transaction before its first commit.
  prepare: (
    session: ExternalSession,
    includedSchemas: string[],
  ) => Promise<{
    structure: (change: StructureChange) => Promise<void>;
    check: () => Promise<void>;
  }>,
) {
  const rowSchemas = changes
    .filter((c) => c.op !== "structure")
    .map((c) => c.schemaName);
  return withApprovedExternalInserts(
    ctx,
    id,
    rowSchemas,
    async (session, revision, includedSchemas) => {
      const { tx } = session;
      const identity = await sourceIdentity(session);
      const prior = saved == null ? null : proof.parse(saved);
      let verifying = false;
      if (prior) {
        if (
          prior.revision !== revision ||
          prior.database !== identity.database ||
          prior.server !== identity.server
        )
          throw unconfirmed();
        const [r] = await tx`select pg_xact_status(${prior.xid}::xid8) status`;
        if (r?.status === "committed") verifying = true;
        else if (r?.status !== "aborted") throw unconfirmed();
      }
      // A committed earlier attempt already ran the structure changes.
      const steps = verifying
        ? undefined
        : await prepare(session, includedSchemas);
      const tids: string[] = [];
      const [transaction] = await tx<
        { xid: string }[]
      >`select pg_current_xact_id()::text xid`;
      if (!transaction) throw unconfirmed();
      const xid = transaction.xid;
      for (const [index, c] of changes.entries()) {
        signal.throwIfAborted();
        if (c.op === "structure") {
          await steps?.structure(c);
          continue;
        }
        const recorded = prior?.tids[tids.length];
        // A later structure change may have renamed or dropped what this row
        // change names. The committed transaction ID confirms it then.
        if (
          verifying &&
          changes
            .slice(index + 1)
            .some(
              (later) =>
                later.op === "structure" &&
                later.before?.relationOid === c.relationOid,
            )
        ) {
          if (recorded === undefined) throw unconfirmed();
          tids.push(recorded);
          continue;
        }
        tids.push(
          await writeExternalRowChange(
            session,
            c,
            verifying && prior ? prior.xid : xid,
            signal,
            verifying ? { tid: recorded } : undefined,
          ),
        );
      }
      await steps?.check();
      await beforeCommit(
        verifying
          ? null
          : { memberId: ctx.actor.memberId, revision, ...identity, xid, tids },
      );
      if (!verifying) {
        try {
          // The driver sends COMMIT only after this callback returns.
          await tx`select 1`.signal(signal);
        } catch (error) {
          await clearUncommitted();
          throw error;
        }
      }
      return verifying && prior ? prior.memberId : ctx.actor.memberId;
    },
  );
}
