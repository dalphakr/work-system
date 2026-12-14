import { createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { narrowingType } from "@work-system/protocol/table-column-drop";
import type postgres from "postgres";
import { snapshotLiveBackfillWitnesses } from "./column-backfill.ts";
import type { Transaction } from "./index.ts";
import { OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
  withOriginalWriter,
} from "./original-writer.ts";
import { readSignals } from "./read-signal.ts";
import { preserveRenameOrDropWitnesses } from "./rename-drop-witnesses.ts";
import {
  columnsFor,
  quote,
  relation,
  UnsupportedRowPreview,
} from "./row-preview.ts";
import {
  createRunCursor,
  currentVersionSql,
  expandVersionRuns,
  pushVersionRun,
  type RowVersionsBaseline,
  readTableFilenode,
  scanVersionRuns,
  type VersionRun,
  versionSql,
} from "./row-versions.ts";
import { SqlPolicyError } from "./sql-policy.ts";
import { type Baselines, inspectTarget } from "./table-column-add.ts";
import { readColumn } from "./table-column-alter.ts";
import { snapshot } from "./table-comment.ts";
import { defaultExpression } from "./table-create-preview.ts";

export { expandVersionRuns, narrowingType, versionSql };

type Target = { schema: string; table: string };
type Binding = { relationOid: number; definitionHash: string };
type Key = { name: string; type: string };
type Column = {
  name: string;
  number: number;
  type: string;
  nullable: boolean;
  defaultValue: string | null;
  description: string | null;
};
export type NarrowColumn = Omit<Column, "number"> & {
  number: number | null;
};
type Row = {
  schemaName: string;
  tableName: string;
  primaryKey: Record<string, unknown> | null;
  values: Record<string, unknown>;
};
type Retained =
  | { kind: "rows"; rows: Row[] }
  | { kind: "not_kept"; rowCount: number };
export type ApprovedDrop = {
  before: Binding & {
    column: Column;
    keys: Key[];
    dataHash: string;
    versions: string[];
  };
  after: Binding & { column: null };
  keptValues: Retained;
};
export type ApprovedNarrow = {
  before: Binding & {
    column: NarrowColumn;
    keys: Key[];
    dataHash: string;
    versions: string[];
  };
  after: Binding & { column: NarrowColumn };
  keptValues: Retained;
};
export type AppliedNarrow = Omit<ApprovedNarrow, "after"> & {
  after: Binding & { column: Column; appliedVersions: string[] };
};
type Reversible = ApprovedDrop | AppliedNarrow;
export type ApprovedRestore = {
  before: Binding & {
    column: null | Column;
    historyId: string;
    changeId: string;
    skipped: number[];
  };
  after: Binding & { column: Column };
};
const conflict = () => new OriginalInsertError("conflict");
const unsupported = () =>
  new SqlPolicyError(
    "The column and its row keys must support value retention.",
  );

// Keep the key names and types in constraint order. Only native comparison and
// output functions may run in the source scan or the restoring writer.
async function keysFor(c: postgres.ISql, oid: number) {
  const keys = await c<
    Key[]
  >`select a.attname::text as name,format_type(a.atttypid,a.atttypmod) as type
    from pg_constraint k cross join lateral unnest(k.conkey) with ordinality p(num,ord)
    join pg_attribute a on a.attrelid=k.conrelid and a.attnum=p.num
    where k.conrelid=${oid}::oid and k.contype='p' order by p.ord`;
  if (
    !keys.length ||
    keys.some(
      (k) =>
        !/^(smallint|integer|bigint|text|uuid|character varying(?:\([0-9]+\))?)$/.test(
          k.type,
        ),
    )
  )
    throw unsupported();
  return Array.from(keys, (k) => ({ name: k.name, type: k.type }));
}
function keyExpr(keys: Key[]) {
  return (
    "json_build_array(" +
    keys.map((k) => quote(k.name) + "::text").join(",") +
    ")"
  );
}
export function defaultSql(col: { defaultValue: string | null }) {
  if (col.defaultValue === null) return "";
  const raw = col.defaultValue.replace(
    /::(?:text|character varying|smallint|integer|bigint)$/u,
    "",
  );
  return defaultExpression(raw);
}
// Close the named portal before a later DDL statement in this transaction.
export async function* scan<T extends Record<string, unknown>>(
  c: postgres.ISql,
  statement: string,
) {
  const signal = readSignals.get(c);
  await c
    .unsafe("declare ws_retained_rows no scroll cursor for " + statement)
    .signal(signal);
  try {
    for (;;) {
      const page = await c
        .unsafe<T[]>("fetch forward 256 from ws_retained_rows")
        .signal(signal);
      yield page;
      if (page.length < 256) break;
    }
  } finally {
    await c.unsafe("close ws_retained_rows");
  }
}
async function checkRestoreSurface(
  c: postgres.ISql,
  t: Target,
  oid: number,
  retainedIndexes = false,
) {
  const meta = await columnsFor(
    c,
    t,
    String(oid),
    false,
    false,
    true,
    retainedIndexes,
  );
  if (
    !meta.tracker &&
    (
      await c`select 1 from pg_trigger where tgrelid=${oid}::oid and not tgisinternal limit 1`
    ).length
  )
    throw unsupported();
}
export type ObserveColumnDropOptions = {
  physicalName?: string;
  displayTableName?: string;
  allowRetainedIndexes?: boolean;
  renamedColumns?: ReadonlyMap<string, string>;
  droppedIndexOids?: readonly number[];
  projectedColumn?: {
    type: string;
    nullable: boolean;
    defaultValue: string | null;
  };
  versionOverrides?: ReadonlyMap<string, string>;
  projectedDescription?: string | null;
  valueCastType?: string;
  addedColumn?: {
    column: NarrowColumn;
    constantValue: string | null;
  };
  rowVersions?: RowVersionsBaseline;
  captureVersionRuns?: { runs: VersionRun[]; rowCount: number };
  recordedSchema?: string;
};
type ObservedDropResult = ApprovedDrop & { structureReadAt: string };
type ObservedAddedDropResult = Omit<ApprovedDrop, "before"> & {
  before: Omit<ApprovedDrop["before"], "column"> & { column: NarrowColumn };
  structureReadAt: string;
};
export function observeColumnDrop(
  conn: postgres.ISql,
  t: Target,
  name: string,
  budget: number,
  options: ObserveColumnDropOptions & {
    addedColumn: NonNullable<ObserveColumnDropOptions["addedColumn"]>;
  },
): Promise<ObservedAddedDropResult>;
export function observeColumnDrop(
  conn: postgres.ISql,
  t: Target,
  name: string,
  budget: number,
  options?: Omit<ObserveColumnDropOptions, "addedColumn">,
): Promise<ObservedDropResult>;
export async function observeColumnDrop(
  conn: postgres.ISql,
  t: Target,
  name: string,
  budget: number,
  options?: ObserveColumnDropOptions,
): Promise<ObservedDropResult | ObservedAddedDropResult> {
  const physical = options?.physicalName ?? name;
  const meta = await inspectTarget(conn, t);
  let definition: NarrowColumn;
  if (options?.addedColumn) {
    await checkRestoreSurface(
      conn,
      t,
      meta.relationOid,
      options?.allowRetainedIndexes,
    );
    definition = { ...options.addedColumn.column, name };
  } else {
    const { column, identity, primary, independent } = await readColumn(
      conn,
      meta.relationOid,
      physical,
      true,
      options?.droppedIndexOids,
      { allowRetainedIndexes: options?.allowRetainedIndexes },
    );
    if (identity || primary || !independent) throw unsupported();
    await checkRestoreSurface(
      conn,
      t,
      meta.relationOid,
      options?.allowRetainedIndexes,
    );
    const [props] = await conn<
      { description: string | null }[]
    >`select col_description(${meta.relationOid}::oid,${column.number}) as description`;
    if (!props) throw conflict();
    definition = {
      ...column,
      ...options?.projectedColumn,
      name,
      description:
        options?.projectedDescription !== undefined
          ? options.projectedDescription
          : props.description,
    };
  }
  const rawKeys = await keysFor(conn, meta.relationOid);
  const rowVersions = options?.rowVersions;
  if (rowVersions) {
    const liveFilenode = await readTableFilenode(conn, meta.relationOid);
    if (
      liveFilenode !== rowVersions.filenode ||
      !equal(rawKeys, rowVersions.keys)
    )
      throw conflict();
  }
  const keys = rawKeys.map((k) => ({
    ...k,
    name: options?.renamedColumns?.get(k.name) ?? k.name,
  }));
  defaultSql(definition);
  const digest = createHash("sha256"),
    versions: string[] = [],
    rows: Row[] = [];
  let count = 0;
  const source = relation(t);
  const overrides = options?.versionOverrides;
  const selectTid = overrides?.size ? ",ctid::text as tid" : "";
  const verExpr = rowVersions ? currentVersionSql : versionSql;
  const originalCursor = rowVersions
    ? createRunCursor(rowVersions.original)
    : undefined;
  const currentCursor = rowVersions
    ? createRunCursor(rowVersions.current)
    : undefined;
  let valueSelect = `${quote(physical)}::text as v`;
  if (options?.addedColumn) {
    valueSelect = "null::text as v";
  } else if (options?.valueCastType) {
    if (!/^character varying\([1-9][0-9]{0,7}\)$/u.test(options.valueCastType))
      throw conflict();
    valueSelect = `(${quote(physical)}::${options.valueCastType})::text as v`;
  }
  for await (const page of scan<{
    k: string[];
    v: string | null;
    x: string | null;
    tid?: string;
  }>(
    conn,
    `select ${keyExpr(rawKeys)} as k,${valueSelect},${verExpr} as x${selectTid} from only ${source} order by ${rawKeys.map((k) => quote(k.name)).join(",")}`,
  )) {
    for (const row of page) {
      const { k, x, tid } = row;
      const v = options?.addedColumn
        ? options.addedColumn.constantValue
        : row.v;
      let logicalX: string;
      if (originalCursor && currentCursor) {
        const expectedCurrent = currentCursor.next();
        const originalVersion = originalCursor.next();
        if (!x || x !== expectedCurrent || !originalVersion) throw conflict();
        logicalX = originalVersion;
      } else {
        const version =
          (tid !== undefined ? overrides?.get(tid) : undefined) ?? x;
        if (!version) throw unsupported();
        logicalX = version;
        if (options?.captureVersionRuns) {
          pushVersionRun(options.captureVersionRuns.runs, logicalX);
          options.captureVersionRuns.rowCount++;
        }
      }
      digest.update(JSON.stringify([k, v, logicalX]) + "\n");
      count++;
      if (count <= budget) {
        rows.push({
          schemaName: options?.recordedSchema ?? t.schema,
          tableName: options?.displayTableName ?? t.table,
          primaryKey: Object.fromEntries(
            keys.map((key, i) => [key.name, k[i]]),
          ),
          values: { [name]: v },
        });
        versions.push(logicalX);
      } else if (count === budget + 1) {
        rows.length = 0;
        versions.length = 0;
      }
    }
  }
  if (
    rowVersions &&
    (!originalCursor?.done() ||
      !currentCursor?.done() ||
      count !== rowVersions.rowCount)
  )
    throw conflict();
  const binding = {
    relationOid: meta.relationOid,
    definitionHash: meta.definitionHash,
  };
  const keptValues: Retained =
    count > budget
      ? { kind: "not_kept", rowCount: count }
      : { kind: "rows", rows };
  return {
    structureReadAt: meta.at,
    before: {
      ...binding,
      column: definition,
      keys,
      dataHash: digest.digest("hex"),
      versions,
    },
    after: { ...binding, column: null },
    keptValues,
  };
}
export async function writeRetained<T>(
  tx: Transaction,
  scope: OriginalWriteScope,
  oids: number[],
  write: (conn: postgres.ISql) => Promise<T>,
) {
  try {
    return await withOriginalWriter(tx, scope, oids, write);
  } catch (e) {
    if (e instanceof SqlPolicyError || e instanceof UnsupportedRowPreview)
      throw conflict();
    if (e instanceof Error && "code" in e && typeof e.code === "string") {
      if (e.code === "55P03") throw new OrdinaryDdlGuardError("busy");
      if (/^(22|23|42|2B)/.test(e.code)) throw conflict();
    }
    throw e;
  }
}
export async function exclusive(c: postgres.ISql, t: Target) {
  const [gate] = await c`select pg_try_advisory_xact_lock(128006,12) as ok`;
  if (!gate?.ok) throw new OrdinaryDdlGuardError("busy");
  await c.unsafe(
    `lock table only ${relation(t)} in access exclusive mode nowait`,
  );
  await c`set local standard_conforming_strings=on`;
}
export async function applyColumnDrop(
  tx: Transaction,
  scope: OriginalWriteScope,
  t: Target,
  approved: ApprovedDrop,
  budget: number,
  witnessIds: readonly string[] = [],
  baselines?: Baselines,
  laterBackfillWitnessIds: readonly string[] = [],
  displayTableName?: string,
) {
  await writeRetained(tx, scope, [approved.before.relationOid], async (c) => {
    await exclusive(c, t);
    const liveSnap = await snapshot(c, t);
    if (!liveSnap || liveSnap.state.relationOid !== approved.before.relationOid)
      throw conflict();
    const previous = baselines?.get(liveSnap.state.relationOid);
    const baseline =
      previous?.current === liveSnap.state.definitionHash
        ? previous
        : undefined;
    const current = await observeColumnDrop(
      c,
      t,
      approved.before.column.name,
      budget,
      {
        ...(displayTableName && { displayTableName }),
        ...(baseline?.rowVersions && { rowVersions: baseline.rowVersions }),
        ...(baseline?.backfillVersions?.size && {
          versionOverrides: baseline.backfillVersions,
        }),
      },
    );
    const hash = baseline?.approved ?? current.before.definitionHash;
    if (
      (baseline?.added &&
        [...baseline.added.values()].includes(current.before.column.number)) ||
      baseline?.backfillKeyNumbers?.has(current.before.column.number)
    )
      throw conflict();
    const expectedBefore = {
      ...current.before,
      definitionHash: hash,
      ...(baseline?.defaults?.has(current.before.column.number) && {
        column: {
          ...current.before.column,
          defaultValue:
            baseline.defaults.get(current.before.column.number) ?? null,
        },
      }),
    };
    const expectedAfter = { ...current.after, definitionHash: hash };
    if (
      !equal(expectedBefore, approved.before) ||
      !equal(current.keptValues, approved.keptValues) ||
      !equal(expectedAfter, approved.after)
    )
      throw conflict();
    const unverifiedBackfill = laterBackfillWitnessIds.filter(
      (id) => !baseline?.verifiedWitnesses?.has(id),
    );
    const preserveIds = [...new Set([...witnessIds, ...unverifiedBackfill])];
    const restore = preserveIds.length
      ? await preserveRenameOrDropWitnesses(
          c,
          scope,
          t,
          t,
          approved.before.relationOid,
          preserveIds,
        )
      : undefined;
    await c.unsafe(
      `alter table only ${relation(t)} drop column ${quote(current.before.column.name)} restrict`,
    );
    await restore?.();
    if (baselines) {
      const next = await snapshot(c, t);
      if (!next) throw conflict();
      const defaults = baseline?.defaults
        ? new Map(baseline.defaults)
        : undefined;
      defaults?.delete(current.before.column.number);
      baselines.set(current.before.relationOid, {
        approved: hash,
        current: next.state.definitionHash,
        exact: false,
        ...(baseline?.currentTable && {
          currentTable: baseline.currentTable,
        }),
        ...(baseline?.previousTables && {
          previousTables: new Set(baseline.previousTables),
        }),
        tableRenameCompatible: true,
        ...(defaults && { defaults }),
        ...(baseline?.added && { added: new Map(baseline.added) }),
        ...(baseline?.createdIndexes && {
          createdIndexes: new Map(baseline.createdIndexes),
        }),
        ...(baseline?.rebuiltIndexes && {
          rebuiltIndexes: new Map(baseline.rebuiltIndexes),
        }),
        ...(baseline?.verifiedWitnesses && {
          verifiedWitnesses: new Map(baseline.verifiedWitnesses),
        }),
        ...(baseline?.backfillVersions && {
          backfillVersions: new Map(baseline.backfillVersions),
        }),
        ...(baseline?.backfillKeyNumbers && {
          backfillKeyNumbers: new Set(baseline.backfillKeyNumbers),
        }),
        ...(baseline?.rowVersions && { rowVersions: baseline.rowVersions }),
      });
    }
  });
}
export function narrowColumn(
  observed: ObservedDropResult | ObservedAddedDropResult,
  requested: string,
): ApprovedNarrow & { structureReadAt: string } {
  const old = observed.before.column;
  const type = narrowingType(old.type, requested);
  if (!type) throw unsupported();
  return {
    ...observed,
    after: {
      ...observed.after,
      column: { ...old, type },
    },
  };
}
export async function applyOriginalNarrow(
  tx: Transaction,
  scope: OriginalWriteScope,
  t: Target,
  approved: ApprovedNarrow,
  budget: number,
  baselines?: Baselines,
  preserveVersions = false,
  laterBackfillWitnessIds: readonly string[] = [],
  displayTableName?: string,
) {
  return writeRetained(tx, scope, [approved.before.relationOid], async (c) => {
    await exclusive(c, t);
    const liveSnap = await snapshot(c, t);
    if (!liveSnap || liveSnap.state.relationOid !== approved.before.relationOid)
      throw conflict();
    const previous = baselines?.get(liveSnap.state.relationOid);
    const baseline =
      previous?.current === liveSnap.state.definitionHash
        ? previous
        : undefined;
    const hash = baseline?.approved ?? liveSnap.state.definitionHash;
    const captured =
      baselines && !baseline?.rowVersions
        ? { runs: [] as VersionRun[], rowCount: 0 }
        : undefined;
    const observed = await observeColumnDrop(
      c,
      t,
      approved.before.column.name,
      budget,
      {
        allowRetainedIndexes: true,
        ...(displayTableName && { displayTableName }),
        ...(baseline?.rowVersions && { rowVersions: baseline.rowVersions }),
        ...(baseline?.backfillVersions?.size && {
          versionOverrides: baseline.backfillVersions,
        }),
        ...(captured && { captureVersionRuns: captured }),
      },
    );
    const physicalNumber = observed.before.column.number;
    const addedNumber = baseline?.added?.get(approved.before.column.name);
    if (approved.before.column.number === null) {
      if (addedNumber === undefined || physicalNumber !== addedNumber)
        throw conflict();
    } else if (addedNumber !== undefined) {
      throw conflict();
    }
    const expectedColumn: NarrowColumn = {
      ...observed.before.column,
      number: approved.before.column.number === null ? null : physicalNumber,
      ...(baseline?.defaults?.has(physicalNumber) && {
        defaultValue: baseline.defaults.get(physicalNumber) ?? null,
      }),
    };
    const checked = narrowColumn(
      {
        ...observed,
        before: {
          ...observed.before,
          definitionHash: hash,
          column: expectedColumn,
        },
        after: { ...observed.after, definitionHash: hash },
      },
      approved.after.column.type,
    );
    if (
      !equal(checked.before, approved.before) ||
      !equal(checked.after, approved.after) ||
      !equal(observed.keptValues, approved.keptValues)
    )
      throw conflict();
    let verifiedWitnesses = baseline?.verifiedWitnesses;
    if (laterBackfillWitnessIds.length) {
      verifiedWitnesses = await snapshotLiveBackfillWitnesses(
        c,
        scope,
        t,
        approved.before.relationOid,
        laterBackfillWitnessIds,
        verifiedWitnesses,
      );
    }
    const beforeIndexes = baselines
      ? await c<{ name: string; oid: number }[]>`
          select idx.relname::text as name, idx.oid::bigint::float8 as oid
          from pg_index i join pg_class idx on idx.oid=i.indexrelid
          where i.indrelid=${approved.before.relationOid}::oid`
      : [];
    const col = checked.after.column,
      ident = quote(col.name);
    await c.unsafe(
      `alter table only ${relation(t)} alter column ${ident} type ${col.type} using ${ident}::${col.type}`,
    );
    // A heap rewrite assigns new row versions. Only the original writer can
    // observe these before releasing the table lock and committing History.
    const appliedVersions: string[] = [];
    let postRewriteRuns: VersionRun[] | undefined;
    if (approved.keptValues.kind === "rows") {
      const runs: VersionRun[] = [];
      for await (const page of scan<{ stamp: string | null }>(
        c,
        `select ${currentVersionSql} as stamp from only ${relation(t)} order by ${checked.before.keys.map((k) => quote(k.name)).join(",")}`,
      )) {
        for (const row of page) {
          if (!row.stamp) throw conflict();
          appliedVersions.push(row.stamp);
          pushVersionRun(runs, row.stamp);
        }
      }
      if (appliedVersions.length !== approved.keptValues.rows.length)
        throw conflict();
      postRewriteRuns = runs;
    } else if (preserveVersions && baselines) {
      const scanned = await scanVersionRuns(
        c,
        t,
        checked.before.keys,
        "current",
      );
      postRewriteRuns = scanned.runs;
    }
    const actual = await readColumn(
      c,
      approved.before.relationOid,
      col.name,
      true,
      [],
      { allowRetainedIndexes: true },
    );
    if (baselines) {
      const next = await snapshot(c, t);
      if (!next) throw conflict();
      const afterIndexes = await c<{ name: string; oid: number }[]>`
        select idx.relname::text as name, idx.oid::bigint::float8 as oid
        from pg_index i join pg_class idx on idx.oid=i.indexrelid
        where i.indrelid=${approved.before.relationOid}::oid`;
      const beforeByName = new Map(beforeIndexes.map((i) => [i.name, i.oid]));
      const createdIndexes = baseline?.createdIndexes
        ? new Map(baseline.createdIndexes)
        : undefined;
      const rebuiltIndexes = baseline?.rebuiltIndexes
        ? new Map(baseline.rebuiltIndexes)
        : new Map<number, number>();
      for (const idx of afterIndexes) {
        if (createdIndexes?.has(idx.name)) {
          createdIndexes.set(idx.name, idx.oid);
          continue;
        }
        const prevOid = beforeByName.get(idx.name);
        if (prevOid !== undefined && prevOid !== idx.oid) {
          const origOid = rebuiltIndexes.get(prevOid) ?? prevOid;
          rebuiltIndexes.delete(prevOid);
          rebuiltIndexes.set(idx.oid, origOid);
        }
      }
      const defaults = new Map(baseline?.defaults);
      defaults.set(physicalNumber, approved.after.column.defaultValue);
      const originalRuns = baseline?.rowVersions?.original ?? captured?.runs;
      const rowCount =
        baseline?.rowVersions?.rowCount ??
        captured?.rowCount ??
        appliedVersions.length;
      const filenodeAfter = postRewriteRuns
        ? await readTableFilenode(c, approved.before.relationOid)
        : undefined;
      baselines.set(approved.before.relationOid, {
        approved: hash,
        current: next.state.definitionHash,
        exact: false,
        ...(baseline?.currentTable && {
          currentTable: baseline.currentTable,
        }),
        ...(baseline?.previousTables && {
          previousTables: new Set(baseline.previousTables),
        }),
        tableRenameCompatible: true,
        defaults,
        ...(baseline?.added && { added: new Map(baseline.added) }),
        ...(createdIndexes && { createdIndexes }),
        ...(rebuiltIndexes.size && { rebuiltIndexes }),
        ...(verifiedWitnesses && {
          verifiedWitnesses: new Map(verifiedWitnesses),
        }),
        ...(baseline?.backfillKeyNumbers && {
          backfillKeyNumbers: new Set(baseline.backfillKeyNumbers),
        }),
        ...(postRewriteRuns &&
          originalRuns &&
          filenodeAfter && {
            rowVersions: {
              keys: checked.before.keys,
              original: originalRuns,
              current: postRewriteRuns,
              rowCount,
              filenode: filenodeAfter,
            },
          }),
      });
    }
    return {
      ...checked.after,
      column: { ...actual.column, description: col.description },
      appliedVersions,
    };
  });
}
export async function observeColumnRestore(
  c: postgres.ISql,
  t: Target,
  drop: Reversible,
  historyId: string,
  changeId: string,
) {
  const meta = await inspectTarget(c, t);
  const { column, keys } = drop.before;
  const after = drop.after;
  const versions =
    "appliedVersions" in after ? after.appliedVersions : drop.before.versions;
  if (
    drop.keptValues.kind !== "rows" ||
    meta.relationOid !== drop.before.relationOid ||
    (!after.column && meta.names.has(column.name)) ||
    !equal(keys, await keysFor(c, meta.relationOid))
  )
    throw conflict();
  await checkRestoreSurface(c, t, meta.relationOid, !!after.column);
  if (after.column) {
    const current = await readColumn(
      c,
      meta.relationOid,
      column.name,
      true,
      [],
      {
        allowRetainedIndexes: true,
      },
    );
    const [props] = await c<
      { description: string | null }[]
    >`select col_description(${meta.relationOid}::oid,${after.column.number}) as description`;
    if (
      !current.independent ||
      !props ||
      !equal(
        { ...current.column, description: props.description },
        after.column,
      )
    )
      throw conflict();
  }
  const rows = drop.keptValues.rows;
  const expected = new Map(
    rows.map((r, i) => [
      JSON.stringify(keys.map((k) => r.primaryKey?.[k.name])),
      { version: versions[i], index: i },
    ]),
  );
  const matched = new Set<number>();
  let count = 0;
  for await (const page of scan<{ k: string[]; x: string | null }>(
    c,
    `select ${keyExpr(keys)} as k,${versionSql} as x from only ${relation(t)}`,
  )) {
    for (const row of page) {
      const key = JSON.stringify(row.k);
      count++;
      const entry = expected.get(key);
      if (entry && entry.version === row.x) matched.add(entry.index);
    }
  }
  const skipped = rows.flatMap((_, i) => (matched.has(i) ? [] : [i]));
  if (
    !after.column &&
    !column.nullable &&
    column.defaultValue === null &&
    count > matched.size
  )
    throw conflict();
  const binding = {
    relationOid: meta.relationOid,
    definitionHash: meta.definitionHash,
  };
  const restoredColumn: Column | undefined = after.column
    ? { ...after.column, type: column.type }
    : column.number !== null
      ? { ...column, number: column.number }
      : undefined;
  if (!restoredColumn) throw conflict();
  return {
    before: { ...binding, column: after.column, historyId, changeId, skipped },
    after: { ...binding, column: restoredColumn },
    structureReadAt: meta.at,
  } satisfies ApprovedRestore & { structureReadAt: string };
}
export async function applyColumnRestore(
  tx: Transaction,
  scope: OriginalWriteScope,
  t: Target,
  approved: ApprovedRestore,
  drop: Reversible,
) {
  await writeRetained(tx, scope, [approved.before.relationOid], async (c) => {
    await exclusive(c, t);
    const current = await observeColumnRestore(
      c,
      t,
      drop,
      approved.before.historyId,
      approved.before.changeId,
    );
    if (
      !equal(current.before, approved.before) ||
      !equal(current.after, approved.after) ||
      drop.keptValues.kind !== "rows"
    )
      throw conflict();
    // Types and defaults originate in the applied History, checked against
    // the limited column compiler when the drop was applied.
    const col = current.after.column,
      identifier = quote(col.name),
      table = relation(t);
    if (
      !/^(?:integer|smallint|bigint|text|character varying(?:\([0-9]+\))?)$/.test(
        col.type,
      )
    )
      throw conflict();
    if (current.before.column) {
      await c.unsafe(
        `alter table only ${table} alter column ${identifier} type ${col.type}`,
      );
    } else
      await c.unsafe(
        `alter table only ${table} add column ${identifier} ${col.type}${col.defaultValue === null ? "" : " default " + defaultSql(col)}`,
      );
    const skipped = new Set(current.before.skipped);
    const rows = drop.keptValues.rows
      .filter((_, i) => !skipped.has(i))
      .map((r) => ({
        ...r.primaryKey,
        ...r.values,
      }));
    const match = drop.before.keys
      .map((k) => `dst.${quote(k.name)}=src.${quote(k.name)}`)
      .join(" and ");
    const updated = await c.unsafe(
      `update only ${table} dst set ${identifier}=src.${identifier} from json_populate_recordset(null::${table},$1::json) src where ${match}`,
      [JSON.stringify(rows)],
    );
    if (updated.count !== rows.length) throw conflict();
    if (current.before.column) return;
    if (!col.nullable)
      await c.unsafe(
        `alter table only ${table} alter column ${identifier} set not null`,
      );
    if (col.description !== null) {
      const [quoted] = await c<
        { literal: string }[]
      >`select quote_literal(${col.description}::text) as literal`;
      if (!quoted) throw conflict();
      await c.unsafe(
        `comment on column ${table}.${identifier} is ${quoted.literal}`,
      );
    }
  });
}
