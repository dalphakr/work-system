import type postgres from "postgres";
import type { Transaction } from "./index.ts";
import { OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
  withOriginalWriter,
} from "./original-writer.ts";
import { readSignals } from "./read-signal.ts";
import { checkSchema } from "./sql-policy.ts";
import type { Baselines } from "./table-column-add.ts";

type Target = { schema: string; table: string; column?: string };
export type CommentState = {
  column?: {
    name: string;
    number: number | null;
    tableDescription: string | null;
  };
  relationOid: number;
  definitionHash: string;
  description: string | null;
};
export interface TableCommentEdit extends Target {
  before: CommentState;
  after: CommentState;
}

export type Projection = {
  columns: Map<string, string | null>;
  names?: Map<string, string>;
  table?: string | null;
};
export async function snapshot(
  conn: postgres.ISql,
  target: Target,
  projection?: Projection,
) {
  checkSchema(target.schema, false);
  // Read only catalog data. Exclude planner statistics and physical row contents.
  const [row] = await conn<
    {
      relationOid: number;
      definitionHash: string;
      description: string | null;
      at: string;
      columnNumber: number | null;
      columnName: string | null;
      canRenameTable: boolean;
      hasChildren: boolean;
      tableDescription: string | null;
    }[]
  >`
    with projected as (select ${JSON.stringify(Object.fromEntries(projection?.columns ?? []))}::text::jsonb as columns, ${JSON.stringify(Object.fromEntries(projection?.names ?? []))}::text::jsonb as names)
    select c.oid::bigint::float8 as "relationOid", selected.attnum::int as "columnNumber",selected.attname::text as "columnName",
      c.relhassubclass as "hasChildren",has_schema_privilege('ws_sql_writer',n.oid,'CREATE') as "canRenameTable",
      case when ${projection?.table !== undefined} then ${projection?.table ?? null}::text else obj_description(c.oid,'pg_class') end as "tableDescription",
      case when projected.columns ? selected.attname::text then projected.columns ->> selected.attname::text else col_description(c.oid,selected.attnum) end as description,
      statement_timestamp()::text as at,
      encode(sha256(convert_to(jsonb_build_array(c.relkind,c.relowner,c.relpersistence,c.relrowsecurity,c.relforcerowsecurity,c.reloptions,c.relpartbound::text,c.relam,c.relreplident,
        (select to_jsonb(p) from pg_partitioned_table p where p.partrelid=c.oid),
        (select jsonb_agg(to_jsonb(i) order by i.inhparent,i.inhrelid) from pg_inherits i where i.inhparent=c.oid or i.inhrelid=c.oid),
        (select jsonb_agg(jsonb_build_array(a.attnum,coalesce(projected.names ->> a.attname::text,a.attname::text),a.atttypid,a.atttypmod,a.attcollation,a.attnotnull,a.attidentity,a.attgenerated,d.adbin::text,
          case when a.attnum=selected.attnum then null when projected.columns ? a.attname::text then projected.columns ->> a.attname::text else col_description(c.oid,a.attnum) end) order by a.attnum)
         from pg_attribute a left join pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped),
        (select jsonb_agg(to_jsonb(k) order by k.oid) from pg_constraint k where k.conrelid=c.oid),
        (select jsonb_agg(jsonb_build_array(i.relname,to_jsonb(x)-'indcheckxmin') order by x.indexrelid) from pg_index x join pg_class i on i.oid=x.indexrelid where x.indrelid=c.oid),
        (select jsonb_agg(to_jsonb(t) order by t.oid) from pg_trigger t where t.tgrelid=c.oid and not (t.tgisinternal and t.tgconstraint<>0 and exists(select 1 from pg_constraint fk where fk.oid=t.tgconstraint and fk.contype='f' and fk.conrelid<>c.oid))),
        (select jsonb_agg(to_jsonb(p) order by p.oid) from pg_policy p where p.polrelid=c.oid),
        (select jsonb_agg(w.ev_action::text order by w.oid) from pg_rewrite w where w.ev_class=c.oid)
      )::text,'UTF8')),'hex') as "definitionHash"
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    cross join projected left join pg_catalog.pg_attribute selected on selected.attrelid=c.oid
      and coalesce(projected.names ->> selected.attname::text,selected.attname::text)=${target.column ?? null}::text and selected.attnum>0 and not selected.attisdropped
    where (${target.column ?? null}::text is null or selected.attnum is not null) and n.nspname::text=${target.schema} and c.relname::text=${target.table}
      and c.relkind in ('r','p') and pg_get_userbyid(c.relowner)='ws_sql_writer'
      and has_schema_privilege('ws_sql_writer',n.oid,'USAGE') and has_schema_privilege('ws_sql_reader',n.oid,'USAGE') and has_table_privilege('ws_sql_reader',c.oid,'SELECT')
  `.signal(readSignals.get(conn));
  if (!row) return;
  const { at, tableDescription, columnNumber, relationOid, definitionHash } =
    row;
  const state: CommentState = {
    relationOid,
    definitionHash,
    description: tableDescription,
  };
  if (target.column !== undefined && columnNumber !== null) {
    state.column = {
      name: target.column,
      number: columnNumber,
      tableDescription,
    };
    state.description = row.description;
  }
  return {
    state,
    at: new Date(at).toISOString(),
    physicalColumn: row.columnName,
    canRenameTable: row.canRenameTable,
    hasChildren: row.hasChildren,
  };
}

export function sameCommentTarget(left: CommentState, right: CommentState) {
  return (
    left.column?.number === right.column?.number &&
    left.column?.name === right.column?.name &&
    left.column?.tableDescription === right.column?.tableDescription &&
    left.relationOid === right.relationOid &&
    left.definitionHash === right.definitionHash
  );
}

export async function applyOriginalTableComment(
  tx: Transaction,
  scope: OriginalWriteScope,
  edit: TableCommentEdit,
  baselines?: Baselines,
) {
  await withOriginalWriter(
    tx,
    scope,
    [edit.before.relationOid],
    async (conn) => {
      const [lock] =
        await conn`select pg_try_advisory_xact_lock(128006,12) as held`;
      if (!lock?.held) throw new OrdinaryDdlGuardError("busy");
      const column = edit.before.column?.name;
      const tableSnap = await snapshot(conn, {
        schema: edit.schema,
        table: edit.table,
      });
      const current =
        column !== undefined
          ? await snapshot(conn, { ...edit, column })
          : tableSnap;
      if (!tableSnap || !current) throw new OriginalInsertError("conflict");
      const previous = baselines?.get(edit.before.relationOid);
      const baseline =
        previous?.current === tableSnap.state.definitionHash
          ? previous
          : undefined;
      const actualColumnNumber = current.state.column?.number;
      const addedNumber =
        column !== undefined ? baseline?.added?.get(column) : undefined;
      if (edit.before.column) {
        if (edit.before.column.number === null) {
          if (addedNumber === undefined || actualColumnNumber !== addedNumber)
            throw new OriginalInsertError("conflict");
        } else if (
          addedNumber !== undefined ||
          (baseline?.added !== undefined &&
            actualColumnNumber !== undefined &&
            actualColumnNumber !== null &&
            [...baseline.added.values()].includes(actualColumnNumber))
        ) {
          throw new OriginalInsertError("conflict");
        }
      }
      const normalizedCurrent: CommentState =
        edit.before.column?.number === null && current.state.column
          ? {
              ...current.state,
              column: { ...current.state.column, number: null },
            }
          : current.state;
      const matchesLive = sameCommentTarget(normalizedCurrent, edit.before);
      const matchesApproved = baseline
        ? sameCommentTarget(
            { ...normalizedCurrent, definitionHash: baseline.approved },
            edit.before,
          )
        : false;
      const hashMatches = baseline
        ? matchesApproved || (baseline.exact === true && matchesLive)
        : matchesLive;
      if (
        !hashMatches ||
        current.state.description !== edit.before.description ||
        !sameCommentTarget(edit.after, edit.before) ||
        edit.after.description === ""
      )
        throw new OriginalInsertError("conflict");
      // PostgreSQL quotes both identifiers and the nullable literal on this connection.
      const [ddl] =
        column !== undefined
          ? await conn`select format('COMMENT ON COLUMN %I.%I.%I IS %L',${edit.schema}::text,${edit.table}::text,${column}::text,${edit.after.description}::text) as statement`
          : await conn`select format('COMMENT ON TABLE %I.%I IS %L',${edit.schema}::text,${edit.table}::text,${edit.after.description}::text) as statement`;
      if (!ddl) throw new OriginalInsertError("conflict");
      await conn.unsafe(ddl.statement);
      if (baselines) {
        const after = await snapshot(conn, {
          schema: edit.schema,
          table: edit.table,
        });
        if (!after) throw new OriginalInsertError("conflict");
        baselines.set(edit.before.relationOid, {
          ...baseline,
          approved: baseline?.approved ?? tableSnap.state.definitionHash,
          current: after.state.definitionHash,
          exact: baseline ? baseline.exact === true : true,
          ...(baseline?.currentTable && {
            currentTable: baseline.currentTable,
          }),
          ...(baseline?.previousTables && {
            previousTables: new Set(baseline.previousTables),
          }),
          tableRenameCompatible: true,
          ...(baseline?.defaults && { defaults: new Map(baseline.defaults) }),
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
    },
  );
}
