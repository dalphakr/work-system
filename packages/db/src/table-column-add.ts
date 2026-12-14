import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type postgres from "postgres";
import {
  applyBackfillColumn,
  type BackfillLiveRow,
  type ColumnBackfill,
  LegacyBackfillMissingError,
  snapshotLiveBackfillWitnesses,
  type VerifiedColumnBackfill,
  type VerifiedWitnessMap,
  verifyOriginalBackfillLocked,
} from "./column-backfill.ts";
import { fixedRowSource, UnprovedRead } from "./fixed-row-source.ts";
import type { Transaction } from "./index.ts";
import {
  OrdinaryDdlGuardError,
  withCheckedOrdinaryDdlRead,
} from "./ordinary-ddl-read.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
  withOriginalWriter,
} from "./original-writer.ts";
import { ReadCatalog } from "./read-catalog.ts";
import { readSignals } from "./read-signal.ts";
import {
  type BranchTableRows,
  columnsFor,
  quote,
  type ReplayRow,
  relation,
  UnsupportedRowPreview,
  withRowReplay,
} from "./row-preview.ts";
import {
  type RowVersionsBaseline,
  readPrimaryKeys,
  readTableFilenode,
  scanVersionRuns,
} from "./row-versions.ts";
import { SqlPolicyError } from "./sql-policy.ts";
import { checkedReadStatements } from "./structured-read.ts";
import { snapshot } from "./table-comment.ts";
import {
  createTableApplier,
  defaultExpression,
  type NewTable,
} from "./table-create-preview.ts";
import type { openWriteOverlay } from "./write-overlay.ts";

type Target = { schema: string; table: string };
type Column = NewTable["definition"]["columns"][number];
type Binding = { relationOid: number; definitionHash: string };
export type ApprovedColumnAdd = {
  before: Binding & { column?: null };
  after: Binding & { column: Column; backfill?: ColumnBackfill };
};
export type { RowVersionsBaseline };
export type Baselines = Map<
  number,
  {
    approved: string;
    current: string;
    exact?: boolean;
    currentTable?: string;
    previousTables?: Set<string>;
    tableRenameCompatible?: boolean;
    defaults?: Map<number, string | null>;
    added?: Map<string, number>;
    createdIndexes?: Map<string, number>;
    rebuiltIndexes?: Map<number, number>;
    verifiedWitnesses?: VerifiedWitnessMap;
    backfillVersions?: Map<string, string>;
    backfillKeyNumbers?: Set<number>;
    rowVersions?: RowVersionsBaseline;
  }
>;
const invalid = (message: string) => new SqlPolicyError(message);

export async function inspectTarget(conn: postgres.ISql, target: Target) {
  const original = await snapshot(conn, {
    schema: target.schema,
    table: target.table,
  });
  if (!original) throw invalid("Choose an editable table.");
  const {
    state: { relationOid, definitionHash },
    at,
  } = original;
  const [meta] = await conn<
    { names: string[]; primary: boolean; ordinary: boolean }[]
  >`select
   array(select attname::text from pg_attribute where attrelid=c.oid and not attisdropped) as names,
   exists(select from pg_constraint where conrelid=c.oid and contype='p') as primary,
   c.relkind='r' and c.relam=(select oid from pg_am where amname='heap') and not c.relrowsecurity and not c.relforcerowsecurity and not exists(select from pg_inherits where inhparent=c.oid or inhrelid=c.oid) as ordinary
   from pg_class c where c.oid=${relationOid}::oid`.signal(
    readSignals.get(conn),
  );
  if (!meta?.ordinary)
    throw invalid("This table's column change cannot be verified.");
  return {
    relationOid,
    definitionHash,
    description: original.state.description,
    at,
    names: new Set(meta.names),
    primary: meta.primary,
  };
}
function validatePosition(
  meta: Awaited<ReturnType<typeof inspectTarget>>,
  col: Column,
) {
  if (meta.names.has(col.name))
    throw invalid("A column with this name already exists.");
  if (col.primaryKey && meta.primary)
    throw invalid("The table already has a primary key.");
}
async function runAdd(
  conn: postgres.ISql,
  target: Target,
  col: Column,
  definition: string,
) {
  const name = relation(target);
  await conn.unsafe(
    `alter table only ${name} add column ${definition}${col.primaryKey ? " primary key" : ""}`,
  );
  const [result] = await conn<
    { number: number; type: string; nullable: boolean }[]
  >`select attnum::int as number,format_type(atttypid,atttypmod) as type,not attnotnull as nullable from pg_attribute
  where attrelid=to_regclass(${name}) and attname::text=${col.name} and attnum>0 and not attisdropped`;
  if (!result) throw invalid("The new column could not be verified.");
  return {
    column: { ...col, type: result.type, nullable: result.nullable },
    number: result.number,
  };
}
function verifyBinding(
  meta: Binding,
  approved: ApprovedColumnAdd,
  hash = meta.definitionHash,
) {
  if (
    approved.before.relationOid !== meta.relationOid ||
    approved.before.definitionHash !== hash ||
    approved.after.relationOid !== meta.relationOid ||
    approved.after.definitionHash !== hash
  )
    throw new OriginalInsertError("conflict");
}
function verifyColumn(approved: Column, current: Column) {
  if (approved.type !== current.type || approved.nullable !== current.nullable)
    throw new OriginalInsertError("conflict");
}
// Identity and UUID defaults give every existing row a value of its own, so a
// private copy cannot reproduce the values the original will receive.
export function generatedDefault(column: Column) {
  return /^(?:generated by default as identity|(?:pg_catalog\.)?gen_random_uuid\(\))$/i.test(
    column.defaultValue.trim(),
  );
}
/** A recorded column that replayColumnAdds can materialize. Without
 * withDefaults only a nullable scalar column without a default qualifies.
 * withDefaults (row previews) also reproduces a constant default, NOT NULL,
 * UNIQUE, a primary key, and a generated default with confirmed backfill
 * values (P-285). A foreign key needs its own dependency snapshot. */
export function replayableColumn(
  change: { after: { column: Column; backfill?: ColumnBackfill } },
  withDefaults = false,
) {
  const column = change.after.column;
  if (column.references) return false;
  if (withDefaults)
    return !generatedDefault(column) || change.after.backfill !== undefined;
  return !(
    column.primaryKey ||
    column.unique ||
    column.defaultValue ||
    !column.nullable
  );
}
/** The recorded column without its foreign key, for previews that only
 * display values. The key is checked again when the PR is merged. */
export function withoutReference(change: ApprovedColumnAdd): ApprovedColumnAdd {
  const { references: _, ...column } = change.after.column;
  return { ...change, after: { ...change.after, column } };
}
/** Whether adding this column to `target` keeps existing row witnesses valid
 * across ALTER TABLE and can be reproduced deterministically for row edits.
 * Primary keys alter key identity, self-references are not supported in row
 * previews, and generated defaults (identity, gen_random_uuid()) preserve
 * witnesses via proved backfill tuple-move mapping when not a PK or FK. */
export function canPreserveColumnWitnesses(target: Target, column: Column) {
  if (column.primaryKey) return false;
  if (generatedDefault(column)) return !column.references;
  return !(
    column.references &&
    column.references.schema === target.schema &&
    column.references.table === target.table
  );
}
export type ReplayColumnOptions = {
  currentNames?: ReadonlySet<string>;
  keyColumnNames?: ReadonlyMap<string, string>;
  enforceReferences?: boolean;
  replay?: readonly ReplayRow[];
  values?: Readonly<Record<string, string | null>>;
  literals?: ReadonlyMap<string, ReadonlySet<string>>;
  backfills?: ReadonlyMap<ApprovedColumnAdd, VerifiedColumnBackfill | null>;
  onTupleMove?: (moves: ReadonlyMap<string, string>) => void;
  outgoingBranchRows?: readonly BranchTableRows[];
  skipTargets?: ReadonlySet<string>;
};
/** Materialize recorded columns on an existing private preview (see
 * replayableColumn). When `options.enforceReferences` is true, foreign keys on
 * added columns are mirrored and enforced with the same viewer visibility rules
 * as existing foreign keys in `withRowReplay`. */
export async function replayColumnAdds(
  source: postgres.ISql,
  scratch: postgres.ISql,
  target: Target,
  adds: readonly ApprovedColumnAdd[],
  withDefaults = false,
  options?: ReplayColumnOptions,
) {
  if (!adds.length) return [];
  const backfills = options?.backfills;
  const onTupleMove = options?.onTupleMove;
  const signal = readSignals.get(source);
  const added = [];
  const meta = await inspectTarget(source, target);
  if (options?.currentNames)
    meta.names = new Set([
      "ctid",
      "xmin",
      "xmax",
      "cmin",
      "cmax",
      "tableoid",
      ...options.currentNames,
    ]);
  const applier = await createTableApplier(
    source,
    scratch,
    "overlay",
    undefined,
    undefined,
    options?.outgoingBranchRows,
  );
  const sqlLiteral = (s: string) => `'${s.replaceAll("'", "''")}'`;
  let productCheckReady = false;
  for (const change of adds) {
    verifyBinding(meta, change);
    const column = change.after.column;
    if (generatedDefault(column)) {
      if (!withDefaults || column.references)
        throw invalid("Cannot replay this column definition in SQL yet.");
      validatePosition(meta, column);
      if (change.after.backfill === undefined) {
        const [nonEmpty] = await scratch.unsafe(
          `select 1 from only ${relation(target)} limit 1`,
        );
        if (nonEmpty) throw new LegacyBackfillMissingError();
        verifyColumn(
          column,
          (
            await runAdd(
              scratch,
              target,
              column,
              await applier.columnSql(column, target.schema, relation(target)),
            )
          ).column,
        );
      } else {
        const verified = backfills?.get(change) ?? null;
        if (change.after.backfill.rows.length > 0 && !verified)
          throw invalid("Cannot replay this column definition in SQL yet.");
        const applied = await applyBackfillColumn(
          scratch,
          target,
          column,
          applier,
          change.after.backfill,
          verified?.constraint ?? null,
          {
            destination: "overlay",
            keyColumnNames: options?.keyColumnNames,
            onTupleMove,
          },
        );
        verifyColumn(column, applied.column);
        added.push(applied.stored);
        meta.names.add(column.name);
        continue;
      }
    } else {
      const enforceRef = Boolean(
        options?.enforceReferences && column.references,
      );
      if (enforceRef) {
        if (!withDefaults || !canPreserveColumnWitnesses(target, column))
          throw invalid("Cannot replay this column definition in SQL yet.");
      } else if (!replayableColumn(change, withDefaults))
        throw invalid("Cannot replay this column definition in SQL yet.");
      validatePosition(meta, column);
      const { references: ref, ...base } = column;
      verifyColumn(
        column,
        (
          await runAdd(
            scratch,
            target,
            column,
            await applier.columnSql(
              enforceRef ? base : column,
              target.schema,
              relation(target),
            ),
          )
        ).column,
      );
      if (enforceRef && ref) {
        const parent = relation({ schema: ref.schema, table: ref.table });
        const skipUserParent =
          ref.schema !== "work_system" && options?.skipTargets?.has(parent);
        if (!skipUserParent) {
          const fk = await applier.reference(ref, column, relation(target));
          const colIdent = quote(column.name);
          const backfill = await scratch
            .unsafe<{ value: string }[]>(
              `select distinct ${colIdent}::pg_catalog.text as value from ${relation(target)} where ${colIdent} is not null`,
            )
            .signal(signal);
          const requested = new Set<string>(backfill.map((row) => row.value));
          for (const literal of options?.literals?.get(column.name) ?? [])
            requested.add(literal);
          for (const step of options?.replay ?? []) {
            const text = step.values[column.name]?.text;
            if (typeof text === "string") requested.add(text);
          }
          const submitted = options?.values?.[column.name];
          if (typeof submitted === "string") requested.add(submitted);
          if (ref.schema === "work_system") {
            if (!productCheckReady) {
              await scratch`create temp table if not exists ws_preview_visible(anchor text, id text, primary key(anchor,id)) on commit drop`.signal(
                signal,
              );
              await scratch`create or replace function pg_temp.check_preview_reference() returns trigger language plpgsql as $check$
              declare v text := to_jsonb(new)->>tg_argv[0];
              begin
                if v is not null and not exists(select from pg_temp.ws_preview_visible where anchor=tg_argv[1] and id=v) then
                  raise foreign_key_violation using message='The referenced row does not exist.', constraint=tg_name;
                end if;
                return new;
              end
            $check$`.signal(signal);
              productCheckReady = true;
            }
            const visibleIds = new Set<string>();
            if (requested.size) {
              const view = relation({
                schema: "work_system",
                table: ref.table,
              });
              await source`set local search_path=public, work_system`.signal(
                signal,
              );
              await checkedReadStatements(source, `select id from ${view}`);
              await source`set local search_path=pg_catalog,pg_temp`.signal(
                signal,
              );
              const visible = await source
                .unsafe<{ id: string }[]>(
                  `select id from ${view} where id in (select jsonb_array_elements_text($1::text::jsonb))`,
                  [JSON.stringify([...requested])],
                )
                .signal(signal);
              for (const row of visible) visibleIds.add(row.id);
              if (visible.length) {
                await scratch`insert into pg_temp.ws_preview_visible select ${ref.table},jsonb_array_elements_text(${JSON.stringify(visible.map((row) => row.id))}::text::jsonb) on conflict do nothing`.signal(
                  signal,
                );
                await scratch
                  .unsafe(
                    `insert into ${relation({ schema: "work_system_ref", table: ref.table })} (id) select id from pg_temp.ws_preview_visible where anchor=$1 on conflict do nothing`,
                    [ref.table],
                  )
                  .signal(signal);
              }
            }
            if (backfill.some((row) => !visibleIds.has(row.value)))
              throw invalid("The referenced row does not exist.");
            await scratch
              .unsafe(
                `alter table only ${relation(target)} add foreign key (${colIdent}) ${fk}`,
              )
              .signal(signal);
            const triggerName = `ws_ref_${randomUUID().replaceAll("-", "")}`;
            await scratch
              .unsafe(
                `create trigger ${quote(triggerName)} before insert or update of ${colIdent} on ${relation(target)} for each row execute function pg_temp.check_preview_reference(${sqlLiteral(column.name)},${sqlLiteral(ref.table)})`,
              )
              .signal(signal);
          } else {
            const key = quote(ref.column);
            // Branch-created parent keys have already been materialized by the compiler.
            if (
              requested.size &&
              !options?.outgoingBranchRows?.some(
                (p) =>
                  p.stagedKeyTypes &&
                  p.table === ref.table &&
                  p.schema === ref.schema,
              )
            ) {
              await source`set local search_path=public, work_system`.signal(
                signal,
              );
              await checkedReadStatements(
                source,
                `select ${key} from ${parent}`,
              );
              await source`set local search_path=pg_catalog,pg_temp`.signal(
                signal,
              );
              const visible = await source
                .unsafe<{ value: string }[]>(
                  `select ${key}::pg_catalog.text as value from ${parent} where ${key}::pg_catalog.text in (select pg_catalog.jsonb_array_elements_text($1::pg_catalog.text::pg_catalog.jsonb))`,
                  [JSON.stringify([...requested])],
                )
                .signal(signal);
              const allowed = new Set(visible.map((row) => row.value));
              const branchParent = options?.outgoingBranchRows?.find(
                (b) => b.schema === ref.schema && b.table === ref.table,
              );
              if (branchParent) {
                for (const branchRow of branchParent.rows) {
                  const val = branchRow.values[ref.column];
                  if (typeof val === "string") allowed.add(val);
                }
              }
              if (allowed.size) {
                const [parentCol] = await scratch<
                  { keyType: string }[]
                >`select pg_catalog.format_type(a.atttypid,a.atttypmod) as "keyType" from pg_catalog.pg_attribute a where a.attrelid=pg_catalog.to_regclass(${parent}) and a.attname=${ref.column} and not a.attisdropped`.signal(
                  signal,
                );
                if (!parentCol)
                  throw invalid("The referenced column could not be verified.");
                await scratch
                  .unsafe(
                    `insert into ${parent} (${key}) select v::${parentCol.keyType} from pg_catalog.jsonb_array_elements_text($1::pg_catalog.text::pg_catalog.jsonb) as keys(v) on conflict do nothing`,
                    [JSON.stringify([...allowed])],
                  )
                  .signal(signal);
              }
            }
            await scratch
              .unsafe(
                `alter table only ${relation(target)} add foreign key (${colIdent}) ${fk}`,
              )
              .signal(signal);
          }
        }
      }
    }
    const [stored] = await scratch<
      {
        name: string;
        type: string;
        notnull: boolean;
        identity: string;
        sqlType: string;
        defaultExpression: string | null;
      }[]
    >`select a.attname as name,t.typname as type,a.attnotnull as notnull,a.attidentity as identity,pg_catalog.format_type(a.atttypid,a.atttypmod) as "sqlType",case when a.attidentity='' then pg_catalog.pg_get_expr(d.adbin,d.adrelid) end as "defaultExpression" from pg_catalog.pg_attribute a join pg_catalog.pg_type t on t.oid=a.atttypid left join pg_catalog.pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where a.attrelid=pg_catalog.to_regclass(${relation(target)}) and a.attname=${column.name} and not a.attisdropped`;
    if (!stored) throw invalid("The staged column could not be verified.");
    added.push(stored);
    meta.names.add(column.name);
  }
  return added;
}
/** Shared scratch-table runner for sequential column-add preview steps. */
export function createColumnAddSession(
  source: postgres.ISql,
  scratch: postgres.ISql,
  sourceRows: postgres.ISql,
  target: Target,
  meta: Awaited<ReturnType<typeof inspectTarget>>,
  applier: Awaited<ReturnType<typeof createTableApplier>>,
  perRow: boolean,
  backfillRows?: readonly BackfillLiveRow[],
  backfillKeyColumnNumbers?: readonly number[],
  resolveRefSchema?: (schema: string) => string,
  branchParents?: readonly BranchTableRows[],
) {
  let probe: Target | undefined;
  let probeSize = 0;
  const idxCol = `_ws_backfill_idx_${randomUUID().slice(0, 8)}`;
  async function ensureProbe() {
    if (probe) return probe;
    const [sample] = await sourceRows
      .unsafe<{ size: string }[]>(
        `select count(*)::text as size from (select 1 from only ${relation(target)} ${perRow ? "" : "limit 2"}) existing`,
      )
      .signal(readSignals.get(source));
    if (!sample) throw invalid("The existing rows could not be checked.");
    const count = Number(sample.size);
    if (backfillRows !== undefined && count !== backfillRows.length)
      throw new OriginalInsertError("conflict");
    const next = {
      schema: "public",
      table: `ws_column_${randomUUID().replaceAll("-", "")}`,
    };
    if (perRow) {
      await scratch.unsafe(
        `create table ${relation(next)} (${quote(idxCol)} integer not null unique)`,
      );
      if (count > 0)
        await scratch.unsafe(
          `insert into ${relation(next)} (${quote(idxCol)}) select g from pg_catalog.generate_series(1::int, $1::int) g`,
          [count],
        );
    } else {
      await scratch.unsafe(`create table ${relation(next)} ()`);
      await scratch.unsafe(
        `insert into ${relation(next)} select from pg_catalog.generate_series(1::bigint, $1::bigint)`,
        [sample.size],
      );
    }
    probe = next;
    probeSize = count;
    return next;
  }
  async function attachProbeReference(probeTarget: Target, col: Column) {
    const ref = col.references;
    if (!ref) return;
    const physicalRef =
      ref.schema === "work_system" || !resolveRefSchema
        ? ref
        : { ...ref, schema: resolveRefSchema(ref.schema) };
    const localKey =
      physicalRef.schema === target.schema &&
      physicalRef.table === target.table &&
      sourceRows === scratch;
    const mirror = {
      schema:
        physicalRef.schema === "work_system"
          ? "work_system_ref"
          : physicalRef.schema,
      table: physicalRef.table,
    };
    const fk = await applier.reference(
      physicalRef,
      col,
      localKey ? relation(target) : relation(probeTarget),
    );
    if (
      !localKey &&
      !branchParents?.some(
        (p) =>
          p.stagedKeyTypes &&
          p.table === physicalRef.table &&
          p.schema === physicalRef.schema,
      )
    ) {
      const key = quote(physicalRef.column);
      const column = quote(col.name);
      const values = await scratch.unsafe<{ value: string }[]>(
        `select distinct ${column}::text as value from ${relation(probeTarget)} where ${column} is not null`,
      );
      if (values.length) {
        // Resolve the logical product view on this signed reader, never read anchor IDs.
        await new ReadCatalog(
          source,
          ["pg_catalog"],
          readSignals.get(source),
        ).relation([physicalRef.schema, physicalRef.table]);
        // Bind values using the referenced column's native type. Let
        // the scratch FK enforce missing keys and cross-type equality.
        for (let offset = 0; offset < values.length; offset += 256) {
          const keys = values
            .slice(offset, offset + 256)
            .map((row) => row.value);
          const params = keys.map((_, i) => `$${i + 1}`).join(",");
          const found = await source
            .unsafe<{ value: string }[]>(
              `select ${key}::pg_catalog.text as value from ${relation(physicalRef)} where ${key} in (${params})`,
              keys,
            )
            .signal(readSignals.get(source));
          if (found.length) {
            const tuples = found.map((_, i) => `($${i + 1})`).join(",");
            await scratch.unsafe(
              `insert into ${relation(mirror)} (${key}) values ${tuples} on conflict do nothing`,
              found.map((row) => row.value),
            );
          }
        }
      }
    }
    await scratch.unsafe(
      `alter table only ${relation(probeTarget)} add foreign key (${quote(col.name)}) ${fk}`,
    );
  }
  async function add(col: Column, confirmedBackfill?: ColumnBackfill) {
    validatePosition(meta, col);
    const probeTarget = await ensureProbe();
    const { references: _ref, ...base } = col;
    let normalized: Column;
    if (confirmedBackfill !== undefined) {
      if (confirmedBackfill.rows.length !== probeSize)
        throw new OriginalInsertError("conflict");
      if (!confirmedBackfill.rows.length) {
        const definition = await applier.columnSql(
          base,
          target.schema,
          relation(probeTarget),
        );
        normalized = (await runAdd(scratch, probeTarget, col, definition))
          .column;
      } else {
        const isIdentity = /^generated by default as identity$/i.test(
          col.defaultValue.trim(),
        );
        if (isIdentity) {
          for (const r of confirmedBackfill.rows)
            if (!/^-?(0|[1-9][0-9]*)$/.test(r.value.text))
              throw new OriginalInsertError("conflict");
        }
        const colTypeSql = await applier.columnType(col.type, target.schema);
        const probeName = relation(probeTarget);
        await scratch.unsafe(
          `alter table only ${probeName} add column ${quote(col.name)} ${colTypeSql}`,
        );
        const [addedMeta] = await scratch<
          { type: string; sqlType: string }[]
        >`select t.typname as type, pg_catalog.format_type(a.atttypid,a.atttypmod) as "sqlType"
          from pg_catalog.pg_attribute a join pg_catalog.pg_type t on t.oid=a.atttypid
          where a.attrelid=pg_catalog.to_regclass(${probeName}) and a.attname::text=${col.name} and a.attnum>0 and not a.attisdropped`;
        if (!addedMeta) throw new OriginalInsertError("conflict");
        for (const r of confirmedBackfill.rows)
          if (r.value.type !== addedMeta.type)
            throw new OriginalInsertError("conflict");
        const items = confirmedBackfill.rows.map((r, i) => ({
          ord: i + 1,
          val: r.value.text,
        }));
        const updated = await scratch.unsafe(
          `update only ${probeName} r set ${quote(col.name)} = v.val::${addedMeta.sqlType}
           from pg_catalog.jsonb_to_recordset($1::pg_catalog.text::pg_catalog.jsonb) as v(ord int, val text)
           where r.${quote(idxCol)} = v.ord`,
          [JSON.stringify(items)],
        );
        if (updated.count !== confirmedBackfill.rows.length)
          throw new OriginalInsertError("conflict");
        if (!col.nullable || col.primaryKey || isIdentity)
          await scratch.unsafe(
            `alter table only ${probeName} alter column ${quote(col.name)} set not null`,
          );
        if (isIdentity) {
          await scratch.unsafe(
            `alter table only ${probeName} alter column ${quote(col.name)} add generated by default as identity`,
          );
        } else {
          await scratch.unsafe(
            `alter table only ${probeName} alter column ${quote(col.name)} set default ${defaultExpression(col.defaultValue.trim())}`,
          );
        }
        if (col.unique)
          await scratch.unsafe(
            `alter table only ${probeName} add unique (${quote(col.name)})`,
          );
        if (col.primaryKey)
          await scratch.unsafe(
            `alter table only ${probeName} add primary key (${quote(col.name)})`,
          );
        const [result] = await scratch<
          { type: string; nullable: boolean }[]
        >`select pg_catalog.format_type(atttypid,atttypmod) as type, not attnotnull as nullable
          from pg_catalog.pg_attribute
          where attrelid=pg_catalog.to_regclass(${probeName}) and attname::text=${col.name} and attnum>0 and not attisdropped`;
        if (!result) throw invalid("The new column could not be verified.");
        normalized = { ...col, type: result.type, nullable: result.nullable };
      }
    } else {
      const definition = await applier.columnSql(
        base,
        target.schema,
        relation(probeTarget),
      );
      normalized = (await runAdd(scratch, probeTarget, col, definition)).column;
    }
    await attachProbeReference(probeTarget, col);
    meta.names.add(col.name);
    meta.primary ||= col.primaryKey;
    return normalized;
  }
  async function readGeneratedBackfill(col: Column): Promise<ColumnBackfill> {
    if (!backfillRows)
      throw invalid("The existing rows could not be verified for backfill.");
    const probeTarget = await ensureProbe();
    if (backfillRows.length !== probeSize)
      throw new OriginalInsertError("conflict");
    if (!backfillRows.length) return { rows: [] };
    const probeName = relation(probeTarget);
    const [colMeta] = await scratch<
      { type: string }[]
    >`select t.typname as type from pg_catalog.pg_attribute a join pg_catalog.pg_type t on t.oid=a.atttypid
      where a.attrelid=pg_catalog.to_regclass(${probeName}) and a.attname::text=${col.name} and a.attnum>0 and not a.attisdropped`;
    if (!colMeta) throw invalid("The new column could not be verified.");
    const rows = await scratch.unsafe<{ val: string | null }[]>(
      `select ${quote(col.name)}::pg_catalog.text as val from only ${probeName} order by ${quote(idxCol)} asc`,
    );
    if (rows.length !== backfillRows.length)
      throw new OriginalInsertError("conflict");
    return {
      ...(backfillKeyColumnNumbers?.length && {
        keyColumnNumbers: [...backfillKeyColumnNumbers],
      }),
      rows: backfillRows.map((row, i) => {
        const text = rows[i]?.val;
        if (typeof text !== "string")
          throw invalid("The generated column value could not be calculated.");
        return {
          ...row,
          value: { type: colMeta.type, text },
        };
      }),
    };
  }
  async function replay(
    change: ApprovedColumnAdd,
    verified?: (change: ApprovedColumnAdd) => void,
  ) {
    verifyBinding(meta, change);
    const col = change.after.column;
    if (generatedDefault(col) && change.after.backfill === undefined) {
      await ensureProbe();
      if (probeSize > 0) throw new OriginalInsertError("conflict");
    }
    const normalized = await add(col, change.after.backfill);
    verifyColumn(col, normalized);
    verified?.(change);
    return normalized;
  }
  async function hasNull(columnName: string) {
    if (!probe) return false;
    const nulls = await scratch.unsafe(
      `select 1 from ${relation(probe)} where ${quote(columnName)} is null limit 1`,
    );
    return nulls.length > 0;
  }
  async function probeOid() {
    if (!probe) return undefined;
    const [row] = await scratch<
      { oid: number }[]
    >`select to_regclass(${relation(probe)})::oid::bigint::float8 as oid`;
    return row?.oid;
  }
  async function propose(
    requested: Column,
    expected?: ApprovedColumnAdd,
    verified?: (change: ApprovedColumnAdd) => void,
  ) {
    if (expected) verifyBinding(meta, expected);
    if (
      expected &&
      generatedDefault(requested) &&
      expected.after.backfill === undefined
    ) {
      await ensureProbe();
      if (probeSize > 0) throw new OriginalInsertError("conflict");
    }
    const column = await add(requested, expected?.after.backfill);
    let backfill = expected?.after.backfill;
    if (!expected && generatedDefault(requested)) {
      backfill = await readGeneratedBackfill(column);
    }
    if (expected) {
      verifyColumn(expected.after.column, column);
      verified?.(expected);
    }
    const binding = {
      relationOid: meta.relationOid,
      definitionHash: meta.definitionHash,
    };
    return {
      before: { ...binding, column: null },
      after: {
        ...binding,
        column,
        ...(backfill !== undefined && { backfill }),
      },
      structureReadAt: meta.at,
    };
  }
  return { replay, propose, hasNull, probeOid };
}
export async function previewColumnAdd(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  requested: Column,
  prior: readonly ApprovedColumnAdd[],
  rows: readonly ReplayRow[],
  expected?: ApprovedColumnAdd,
  verified?: (change: ApprovedColumnAdd) => void,
) {
  async function calculate(scratch: postgres.ISql, sourceRows: postgres.ISql) {
    const meta = await inspectTarget(source, target);
    // A constant backfill needs at most two rows to exercise NOT NULL and
    // UNIQUE. Identity/UUID generation must exercise every value (e.g. an FK
    // can accept the first two identities and reject the third).
    const perRow = [requested, ...prior.map((c) => c.after.column)].some(
      generatedDefault,
    );
    const applier = await createTableApplier(source, scratch, "overlay");
    const session = createColumnAddSession(
      source,
      scratch,
      sourceRows,
      target,
      meta,
      applier,
      perRow,
    );
    for (const change of prior) await session.replay(change, verified);
    return session.propose(requested, expected, verified);
  }
  if (rows.length)
    return withRowReplay(
      source,
      overlay,
      target,
      {},
      rows,
      async (replay) => {
        if (replay.replayConflicts.length)
          throw new OriginalInsertError("conflict");
        return calculate(replay.scratch, replay.scratch);
      },
      undefined,
      {
        // Rows edited in an earlier added column need that column on the copy.
        // Its foreign key is checked again by calculate() below.
        extendColumns: (scratch) =>
          replayColumnAdds(
            source,
            scratch,
            target,
            prior
              .map(withoutReference)
              .filter((c) => replayableColumn(c, true)),
            true,
          ),
      },
    );
  return withCheckedOrdinaryDdlRead(source, "select 1", async (conn) => {
    await conn`set local search_path=pg_catalog,pg_temp`.signal(
      readSignals.get(conn),
    );
    return overlay.preview((scratch) => calculate(scratch, conn));
  });
}

// ALTER TABLE invalidates witnesses even when the heap tuples are untouched.
// Carry only the receipts needed later in this approval, under its ACCESS
// EXCLUSIVE lock, after proving every live tuple's ctid/xmin/filenode and
// every existing key constraint stay identical across the DDL statement.
export async function preserveApprovalWitnesses(
  conn: postgres.ISql,
  scope: OriginalWriteScope,
  target: Target,
  oid: number,
  ids: readonly string[],
  options?: {
    addedUniqueColumn?: string;
    deleteOnlyIds?: ReadonlySet<string>;
  },
) {
  const wanted = [...new Set(ids)];
  const deleteOnlyIds = options?.deleteOnlyIds ?? new Set<string>();
  const addedUniqueColumn = options?.addedUniqueColumn;
  const meta = await columnsFor(conn, target, undefined, false, true);
  const tracker = meta.tracker;
  if (!tracker || Number(meta.oid) !== oid)
    throw new OriginalInsertError("conflict");
  await conn`reset role`;
  const [stored] = await conn<
    {
      body: string;
      liveBody: string;
      n: number;
      liveCount: number;
      badDeleted: number;
    }[]
  >`
    select
      coalesce(json_agg(w),'[]'::json)::text as body,
      coalesce(json_agg(w) filter (where not w.deleted),'[]'::json)::text as "liveBody",
      count(*)::int as n,
      count(*) filter (where not w.deleted)::int as "liveCount",
      count(*) filter (where w.deleted and not (w.id::text = any(${[...deleteOnlyIds]}::text[])))::int as "badDeleted"
    from work_system_internal.original_row_witness w
    where w.workspace_id=${scope.workspaceId}::uuid and w.relation_oid=${oid} and w.id in ${conn(wanted)}
      and w.watch_oid=${tracker.watch} and w.truncate_oid=${tracker.truncate} and w.fence_version=${tracker.fence}`;
  if (!stored || stored.n !== wanted.length || stored.badDeleted > 0)
    throw new OriginalInsertError("conflict");
  await conn`set local role ws_sql_writer`;
  const stamps = async () => {
    if (!stored.liveCount)
      return [] as {
        keyOid: string;
        id: string;
        tid: string;
        xmin: string;
        filenode: string;
      }[];
    const entries: {
      keyOid: string;
      id: string;
      tid: string;
      xmin: string;
      filenode: string;
    }[] = [];
    for (const key of meta.keys) {
      // Look up each captured key with its native PostgreSQL types, including
      // bigint. The keys and types come from the locked relation's catalog.
      let predicate = conn`true`;
      for (const name of key.columns) {
        const column = meta.columns.find((c) => c.name === name);
        if (!column) throw new OriginalInsertError("conflict");
        const comparison = key.nullsEqual
          ? conn`is not distinct from`
          : conn`=`;
        predicate = conn`${predicate} and r.${conn(name)} ${comparison} (w.current_key->>${name}::text)::pg_catalog.${conn(column.type)}`;
      }
      const rows = await conn<
        { id: string; tid: string; xmin: string; filenode: string }[]
      >`
        select w.id::pg_catalog.text as id,
          r.ctid::pg_catalog.text as tid,
          r.xmin::pg_catalog.text as xmin,
          pg_catalog.pg_relation_filenode(${oid}::oid)::pg_catalog.text as filenode
        from jsonb_to_recordset(${stored.liveBody}::jsonb) w(id uuid,constraint_oid bigint,current_key jsonb)
        join only ${conn(target.schema)}.${conn(target.table)} r on ${predicate}
        where w.constraint_oid=${key.oid}::oid
        order by w.id`;
      for (const row of rows) entries.push({ keyOid: key.oid, ...row });
    }
    if (entries.length !== stored.liveCount)
      throw new OriginalInsertError("conflict");
    return entries;
  };
  const before = await stamps();
  return async (
    tupleMoves?: ReadonlyMap<string, { tid: string; xmin: string }>,
  ) => {
    const next = await columnsFor(conn, target, undefined, false, true);
    const addedUnique = addedUniqueColumn
      ? next.keys.filter(
          (k) =>
            !k.primary &&
            k.columns.length === 1 &&
            k.columns[0] === addedUniqueColumn &&
            !meta.keys.some((m) => m.oid === k.oid),
        )
      : [];
    const existingKeys = addedUniqueColumn
      ? next.keys.filter((k) => !addedUnique.includes(k))
      : next.keys;
    const expected = tupleMoves
      ? before.map((entry) => {
          const moved = tupleMoves.get(`${entry.tid}:${entry.xmin}`);
          if (!moved) throw new OriginalInsertError("conflict");
          return { ...entry, tid: moved.tid, xmin: moved.xmin };
        })
      : before;
    const after = await stamps();
    if (
      next.oid !== meta.oid ||
      next.tracker?.fence !== tracker.fence ||
      (addedUniqueColumn !== undefined && addedUnique.length !== 1) ||
      JSON.stringify(existingKeys) !== JSON.stringify(meta.keys) ||
      JSON.stringify(expected) !== JSON.stringify(after)
    )
      throw new OriginalInsertError("conflict");
    await conn`reset role`;
    await conn`insert into work_system_internal.original_row_witness
      select * from jsonb_populate_recordset(null::work_system_internal.original_row_witness,${stored.body}::jsonb)`;
    await conn`set local role ws_sql_writer`;
  };
}

export async function applyOriginalColumnAdd(
  tx: Transaction,
  scope: OriginalWriteScope,
  target: Target,
  change: ApprovedColumnAdd,
  baselines: Baselines,
  sessionId: string,
  witnessIds: readonly string[] = [],
  options?: {
    deleteOnlyWitnessIds?: ReadonlySet<string>;
    insertedWitnesses?: ReadonlyMap<string, string>;
    laterBackfillWitnessIds?: readonly string[];
    preserveVersions?: boolean;
  },
) {
  const deleteOnlyWitnessIds =
    options?.deleteOnlyWitnessIds ?? new Set<string>();
  const insertedWitnesses = options?.insertedWitnesses;
  const laterBackfillWitnessIds = options?.laterBackfillWitnessIds ?? [];
  const preserveVersions = options?.preserveVersions ?? false;
  try {
    const ids = await withOriginalWriter(
      tx,
      scope,
      [change.before.relationOid],
      async (conn) => {
        const [gate] =
          await conn`select pg_try_advisory_xact_lock(128006,12) as held,current_setting('standard_conforming_strings') as strings`;
        if (!gate?.held) throw new OrdinaryDdlGuardError("busy");
        const meta = await inspectTarget(conn, target);
        const last = baselines.get(meta.relationOid);
        const baseline =
          last?.current === meta.definitionHash ? last : undefined;
        verifyBinding(meta, change, baseline?.approved ?? meta.definitionHash);
        const col = change.after.column;
        validatePosition(meta, col);
        await conn.unsafe(
          `lock table only ${relation(target)} in access exclusive mode nowait`,
        );
        const applier = await createTableApplier(conn, conn, "original");
        let added: { column: Column; number: number };
        let verifiedWitnesses = baseline?.verifiedWitnesses;
        let backfillVersions = baseline?.backfillVersions
          ? new Map(baseline.backfillVersions)
          : undefined;
        let backfillKeyNumbers = baseline?.backfillKeyNumbers
          ? new Set(baseline.backfillKeyNumbers)
          : undefined;
        let nextRowVersions = baseline?.rowVersions;
        const trackRewrite =
          generatedDefault(col) &&
          (preserveVersions || !!baseline?.rowVersions);
        let preRewrite:
          | {
              filenode: string;
              keys: RowVersionsBaseline["keys"];
              original: RowVersionsBaseline["original"];
              rowCount: number;
            }
          | undefined;
        if (trackRewrite) {
          const filenode = await readTableFilenode(conn, meta.relationOid);
          if (baseline?.rowVersions) {
            preRewrite = {
              filenode,
              keys: baseline.rowVersions.keys,
              original: baseline.rowVersions.original,
              rowCount: baseline.rowVersions.rowCount,
            };
          } else {
            const keys = await readPrimaryKeys(conn, meta.relationOid);
            if (keys) {
              const scanned = await scanVersionRuns(
                conn,
                target,
                keys,
                "committed",
              );
              preRewrite = {
                filenode,
                keys,
                original: scanned.runs,
                rowCount: scanned.rowCount,
              };
            }
          }
        }
        if (generatedDefault(col)) {
          const verified = await verifyOriginalBackfillLocked(
            conn,
            scope,
            target,
            meta.relationOid,
            change.after.backfill,
            insertedWitnesses,
            baseline?.verifiedWitnesses,
          );
          verifiedWitnesses = verified.verifiedWitnesses;
          if (change.after.backfill?.rows.length && verified.constraint) {
            backfillKeyNumbers ??= new Set();
            for (const c of verified.constraint.columns)
              backfillKeyNumbers.add(c.number);
          }
          if (laterBackfillWitnessIds.length) {
            verifiedWitnesses = await snapshotLiveBackfillWitnesses(
              conn,
              scope,
              target,
              meta.relationOid,
              laterBackfillWitnessIds,
              verifiedWitnesses,
            );
          }
          const restore =
            witnessIds.length && canPreserveColumnWitnesses(target, col)
              ? await preserveApprovalWitnesses(
                  conn,
                  scope,
                  target,
                  meta.relationOid,
                  witnessIds,
                  {
                    ...(col.unique && { addedUniqueColumn: col.name }),
                    deleteOnlyIds: deleteOnlyWitnessIds,
                  },
                )
              : undefined;
          let tupleMoves:
            | ReadonlyMap<string, { tid: string; xmin: string }>
            | undefined;
          added = change.after.backfill
            ? await applyBackfillColumn(
                conn,
                target,
                col,
                applier,
                change.after.backfill,
                verified.constraint,
                {
                  destination: "original",
                  oid: meta.relationOid,
                  onOriginalTupleMove: (moves) => {
                    tupleMoves = moves;
                  },
                  onOriginalRowVersions: (rows) => {
                    const nextVersions = new Map<string, string>();
                    for (const r of rows) {
                      const priorVersion =
                        backfillVersions?.get(r.oldTid) ?? r.oldVersion;
                      if (priorVersion)
                        nextVersions.set(r.newTid, priorVersion);
                    }
                    backfillVersions = nextVersions;
                  },
                },
              )
            : await runAdd(
                conn,
                target,
                col,
                await applier.columnSql(col, target.schema, ""),
              );
          verifyColumn(col, added.column);
          if (restore) {
            if (change.after.backfill?.rows.length && !tupleMoves)
              throw new OriginalInsertError("conflict");
            await restore(tupleMoves);
          }
          if (preRewrite) {
            const filenodeAfter = await readTableFilenode(
              conn,
              meta.relationOid,
            );
            if (
              filenodeAfter !== preRewrite.filenode ||
              (baseline?.rowVersions && change.after.backfill?.rows.length)
            ) {
              const after = await scanVersionRuns(
                conn,
                target,
                preRewrite.keys,
                "current",
              );
              if (after.rowCount !== preRewrite.rowCount)
                throw new OriginalInsertError("conflict");
              nextRowVersions = {
                keys: preRewrite.keys,
                original: preRewrite.original,
                current: after.runs,
                rowCount: preRewrite.rowCount,
                filenode: filenodeAfter,
              };
            }
          }
        } else {
          if (laterBackfillWitnessIds.length) {
            verifiedWitnesses = await snapshotLiveBackfillWitnesses(
              conn,
              scope,
              target,
              meta.relationOid,
              laterBackfillWitnessIds,
              verifiedWitnesses,
            );
          }
          const sql = await applier.columnSql(
            col,
            target.schema,
            "", // Existing self-reference targets are catalog-checked too.
          );
          const restore =
            witnessIds.length && canPreserveColumnWitnesses(target, col)
              ? await preserveApprovalWitnesses(
                  conn,
                  scope,
                  target,
                  meta.relationOid,
                  witnessIds,
                  {
                    ...(col.unique && { addedUniqueColumn: col.name }),
                    deleteOnlyIds: deleteOnlyWitnessIds,
                  },
                )
              : undefined;
          added = await runAdd(conn, target, col, sql);
          verifyColumn(col, added.column);
          await restore?.();
        }
        const next = await snapshot(conn, target);
        if (!next) throw new OriginalInsertError("conflict");
        const defaults = new Map(baseline?.defaults);
        const identity = /^generated by default as identity$/i.test(
          col.defaultValue.trim(),
        );
        defaults.set(
          added.number,
          identity ? null : col.defaultValue.trim() || null,
        );
        const addedColumns = new Map(baseline?.added);
        addedColumns.set(col.name, added.number);
        baselines.set(meta.relationOid, {
          ...baseline,
          approved: change.before.definitionHash,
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
          added: addedColumns,
          ...(baseline?.createdIndexes && {
            createdIndexes: new Map(baseline.createdIndexes),
          }),
          ...(baseline?.rebuiltIndexes && {
            rebuiltIndexes: new Map(baseline.rebuiltIndexes),
          }),
          ...(verifiedWitnesses && {
            verifiedWitnesses: new Map(verifiedWitnesses),
          }),
          ...(backfillVersions?.size && {
            backfillVersions: new Map(backfillVersions),
          }),
          ...(backfillKeyNumbers?.size && {
            backfillKeyNumbers: new Set(backfillKeyNumbers),
          }),
          ...(nextRowVersions && { rowVersions: nextRowVersions }),
        });
        await conn`select set_config('standard_conforming_strings',${gate.strings},true)`;
        if (
          col.references?.schema !== "work_system" ||
          !col.defaultValue.trim() ||
          /^null$/i.test(col.defaultValue.trim())
        )
          return [];
        const key = quote(col.name);
        return conn.unsafe<{ id: string }[]>(
          `select distinct ${key}::pg_catalog.text as id from only ${relation(target)} where ${key} is not null`,
        );
      },
    );
    const ref = change.after.column.references;
    if (ids.length && ref) {
      // Only the limited writer inspected user data. Verify its actual
      // backfill IDs through the signed product view before History commits.
      const visible = await fixedRowSource(tx, scope, sessionId, ref);
      const missing =
        await visible.query(sql`select 1 from pg_catalog.jsonb_array_elements_text(${JSON.stringify(ids.map((v) => v.id))}::jsonb) requested(id)
        where not exists(select from work_system.${sql.identifier(ref.table)} v where v.id=requested.id) limit 1`);
      if (missing.length) throw new OriginalInsertError("conflict");
    }
  } catch (error) {
    if (
      error instanceof SqlPolicyError ||
      error instanceof UnprovedRead ||
      error instanceof UnsupportedRowPreview
    )
      throw new OriginalInsertError("conflict");
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string"
    ) {
      if (error.code === "55P03") throw new OrdinaryDdlGuardError("busy");
      if (/^(22|23|42)/.test(error.code))
        throw new OriginalInsertError("conflict");
    }
    throw error;
  }
}
