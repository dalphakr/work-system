import { createHash } from "node:crypto";
import type postgres from "postgres";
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
import { readSignals } from "./read-signal.ts";
import { preserveRenameOrDropWitnesses } from "./rename-drop-witnesses.ts";
import { relation } from "./row-preview.ts";
import { readSchemaOid } from "./schema-edit.ts";
import type { Baselines } from "./table-column-add.ts";
import {
  type CommentState,
  type Projection,
  sameCommentTarget,
  snapshot,
} from "./table-comment.ts";

export type RenameState = Omit<CommentState, "column"> & {
  name: string;
  columnNumber?: number;
};
type Edit = {
  id: string;
  tableName: string;
  before: CommentState | RenameState;
  after: CommentState | RenameState;
};
type Target = { table: string; column?: string; newName?: string };
type TableProjection = Projection & { names: Map<string, string> };

export async function columnInfo(
  conn: postgres.ISql,
  oid: number,
  name: string,
  names?: Map<string, string>,
) {
  const [col] = await conn<
    { name: string; num: number; inherited: number }[]
  >`select attname::text as name,attnum::int as num,attinhcount as inherited from pg_attribute
    where attrelid=${oid}::oid and not attisdropped and
    coalesce(${JSON.stringify(Object.fromEntries(names ?? []))}::text::jsonb ->> attname::text,attname::text)=${name}`.signal(
    readSignals.get(conn),
  );
  return col;
}
async function relationOccupied(
  conn: postgres.ISql,
  schema: string,
  name: string,
) {
  const [result] =
    await conn`select exists(select from pg_namespace n where n.nspname::text=${schema} and
    (exists(select from pg_class c where c.relnamespace=n.oid and c.relname::text=${name}) or
     exists(select from pg_type t where t.typnamespace=n.oid and t.typname::text=${name}))) as occupied`.signal(
      readSignals.get(conn),
    );
  return result?.occupied === true;
}

async function renameSource(
  conn: postgres.ISql,
  schema: string,
  physical: string,
  target: Target,
  projection?: TableProjection,
) {
  const row = await snapshot(conn, { schema, table: physical }, projection);
  if (!row || (target.column === undefined && !row.canRenameTable)) return;
  const col =
    target.column === undefined
      ? undefined
      : await columnInfo(
          conn,
          row.state.relationOid,
          target.column,
          projection?.names,
        );
  if (target.column !== undefined && (!col || col.num < 1 || col.inherited > 0))
    return;
  const state: RenameState = {
    relationOid: row.state.relationOid,
    definitionHash: row.state.definitionHash,
    description: row.state.description,
    name: target.column ?? target.table,
    ...(col && { columnNumber: col.num }),
  };
  // PostgreSQL renames an inherited column through the hierarchy. Bind the
  // participating relations/columns and check the destination on each child.
  let childNameTaken = false;
  if (col && row.hasChildren) {
    const [family] = await conn`with recursive descendants(id) as (
      select inhrelid from pg_inherits where inhparent=${state.relationOid}::oid
      union select i.inhrelid from pg_inherits i join descendants d on i.inhparent=d.id
    ) select count(*)::int as n,
      bool_and(c.relowner='ws_sql_writer'::regrole and has_schema_privilege('ws_sql_reader',ns.oid,'USAGE')
        and has_table_privilege('ws_sql_reader',c.oid,'SELECT') and ns.nspname<>'work_system' and
        not starts_with(ns.nspname::text,'work_system_') and not starts_with(ns.nspname::text,'pg_') and ns.nspname<>'information_schema') as allowed,
      bool_or(exists(select from pg_attribute other where other.attrelid=c.oid and not other.attisdropped and
        coalesce(${JSON.stringify(Object.fromEntries(projection?.names ?? []))}::text::jsonb ->> other.attname::text,other.attname::text)=${target.newName ?? null}::text)) as occupied,
      jsonb_agg(jsonb_build_array(c.oid,ns.oid,c.relname,a.attnum,a.atttypid,a.atttypmod,a.attinhcount,
        (select jsonb_agg(i.inhparent order by i.inhparent) from pg_inherits i where i.inhrelid=c.oid))
        order by c.oid)::text as signature
      from descendants d join pg_class c on c.oid=d.id join pg_namespace ns on ns.oid=c.relnamespace
      left join pg_attribute a on a.attrelid=c.oid and not a.attisdropped and a.attname::text=${col.name}`.signal(
      readSignals.get(conn),
    );
    if (family?.n) {
      if (!family.allowed) return;
      state.definitionHash = createHash("sha256")
        .update(state.definitionHash)
        .update(family.signature)
        .digest("hex");
      childNameTaken = family.occupied === true;
    }
  }
  return { state, at: row.at, physicalColumn: col?.name, childNameTaken };
}
function matchesRename(actual: RenameState, expected: RenameState) {
  return (
    sameCommentTarget(actual, expected) &&
    actual.name === expected.name &&
    actual.description === expected.description &&
    actual.columnNumber === expected.columnNumber
  );
}

// Resolve names in recorded order on one guarded reader. Keys in the projection
// refer to the physical table and columns so a second rename retains identity.
export function replaySchemaEdits(
  conn: postgres.ISql,
  schema: string,
  edits: readonly Edit[],
  request?: Target,
  expectedSchemaOid?: number,
  options?: { stackedTableOids?: ReadonlySet<number> },
) {
  return withCheckedOrdinaryDdlRead(conn, "select 1", async (reader) => {
    await reader`set local search_path=pg_catalog,pg_temp`.signal(
      readSignals.get(reader),
    );
    if (expectedSchemaOid !== undefined) {
      const actualOid = await readSchemaOid(reader, schema);
      if (actualOid !== expectedSchemaOid)
        return {
          conflicts: edits.map((e) => e.id),
          comment: undefined,
          rename: undefined,
          taken: false,
          schemaMismatch: true,
        };
    }
    const aliases = new Map<string, string | null>();
    const projections = new Map<string, TableProjection>();
    const conflicts: string[] = [];
    const physicalName = (name: string) =>
      aliases.has(name) ? aliases.get(name) : name;
    const occupied = (name: string) =>
      aliases.has(name)
        ? Promise.resolve(aliases.get(name) !== null)
        : relationOccupied(reader, schema, name);
    let lastComment: Awaited<ReturnType<typeof snapshot>> | undefined;
    let lastTable: string | undefined;
    const inspect = async (target: Target) => {
      const physical = physicalName(target.table);
      if (!physical) return {};
      const projection = projections.get(physical);
      if (target.newName === undefined) {
        if (
          !lastComment ||
          lastTable !== physical ||
          lastComment.state.column?.name !== target.column
        ) {
          lastComment = await snapshot(
            reader,
            { schema, table: physical, column: target.column },
            projection,
          );
          lastTable = physical;
        }
        return { comment: lastComment };
      }
      const rename = await renameSource(
        reader,
        schema,
        physical,
        target,
        projection,
      );
      if (!rename) return {};
      const taken =
        target.column === undefined
          ? await occupied(target.newName)
          : !!(await columnInfo(
              reader,
              rename.state.relationOid,
              target.newName,
              projection?.names,
            ));
      return { rename, taken: taken || rename.childNameTaken };
    };
    for (const edit of edits) {
      const { before, after } = edit;
      const physical = physicalName(edit.tableName);
      if (!physical) {
        conflicts.push(edit.id);
        continue;
      }
      const projection: TableProjection = projections.get(physical) ?? {
        columns: new Map(),
        names: new Map(),
      };
      projections.set(physical, projection);
      if ("name" in before && "name" in after) {
        const column =
          before.columnNumber === undefined ? undefined : before.name;
        const { rename, taken } = await inspect({
          table: edit.tableName,
          column,
          newName: after.name,
        });
        const stackedTableRename =
          column === undefined &&
          options?.stackedTableOids?.has(before.relationOid) === true;
        const matched =
          !taken &&
          rename &&
          (stackedTableRename
            ? rename.state.relationOid === before.relationOid &&
              rename.state.name === before.name &&
              before.name !== after.name &&
              before.relationOid === after.relationOid &&
              before.definitionHash === after.definitionHash &&
              before.description === after.description
            : matchesRename(rename.state, before));
        if (!matched) {
          conflicts.push(edit.id);
          continue;
        }
        lastComment = undefined;
        if (rename.physicalColumn !== undefined)
          projection.names.set(rename.physicalColumn, after.name);
        else {
          aliases.set(edit.tableName, null);
          aliases.set(after.name, physical);
        }
      } else if (!("name" in before) && !("name" in after)) {
        const { comment } = await inspect({
          table: edit.tableName,
          column: before.column?.name,
        });
        if (
          !comment ||
          !sameCommentTarget(comment.state, before) ||
          comment.state.description !== before.description
        ) {
          conflicts.push(edit.id);
          continue;
        }
        if (comment.physicalColumn !== null)
          projection.columns.set(comment.physicalColumn, after.description);
        else projection.table = after.description;
        lastComment = { ...comment, state: after };
      }
    }
    const checked = request ? await inspect(request) : undefined;
    return {
      conflicts,
      comment: checked?.comment,
      rename: checked?.rename,
      taken: checked?.taken,
    };
  });
}

export async function applyTableRename(
  tx: Transaction,
  scope: OriginalWriteScope,
  schema: string,
  table: string,
  before: RenameState,
  after: RenameState,
  witnessIds: readonly string[] = [],
  baselines?: Baselines,
  laterBackfillWitnessIds: readonly string[] = [],
) {
  await withOriginalWriter(tx, scope, [before.relationOid], async (conn) => {
    const [lock] =
      await conn`select pg_try_advisory_xact_lock(128006,12) as held`;
    if (!lock?.held) throw new OrdinaryDdlGuardError("busy");
    const column = before.columnNumber === undefined ? undefined : before.name;
    const row = await renameSource(conn, schema, table, {
      table,
      column,
      newName: after.name,
    });
    const previous = baselines?.get(before.relationOid);
    const baseline =
      previous && row && previous.current === row.state.definitionHash
        ? previous
        : undefined;
    const canUseBaseline = baseline !== undefined;
    const matchesLive = row ? matchesRename(row.state, before) : false;
    const matchesApproved =
      row && canUseBaseline
        ? matchesRename(
            { ...row.state, definitionHash: baseline.approved },
            before,
          )
        : false;
    const hashMatches = baseline
      ? matchesApproved ||
        (canUseBaseline && baseline.exact === true && matchesLive)
      : matchesLive;
    const renamedAddedColumn =
      column !== undefined &&
      before.columnNumber !== undefined &&
      baseline?.added !== undefined &&
      [...baseline.added.values()].includes(before.columnNumber);
    if (
      !row ||
      row.childNameTaken ||
      renamedAddedColumn ||
      !hashMatches ||
      !matchesRename({ ...after, name: before.name }, before) ||
      before.name === after.name ||
      (column === undefined
        ? await relationOccupied(conn, schema, after.name)
        : await columnInfo(conn, before.relationOid, after.name))
    )
      throw new OriginalInsertError("conflict");
    const [ddl] =
      column === undefined
        ? await conn`select format('ALTER TABLE %I.%I RENAME TO %I',${schema}::text,${table}::text,${after.name}::text) as statement`
        : await conn`select format('ALTER TABLE %I.%I RENAME COLUMN %I TO %I',${schema}::text,${table}::text,${column}::text,${after.name}::text) as statement`;
    if (!ddl) throw new OriginalInsertError("conflict");
    try {
      let restore: (() => Promise<void>) | undefined;
      const unverifiedBackfill = laterBackfillWitnessIds.filter(
        (id) => !baseline?.verifiedWitnesses?.has(id),
      );
      const preserveIds = [...new Set([...witnessIds, ...unverifiedBackfill])];
      if (preserveIds.length) {
        await conn.unsafe(
          `lock table only ${relation({ schema, table })} in access exclusive mode nowait`,
        );
        restore = await preserveRenameOrDropWitnesses(
          conn,
          scope,
          { schema, table },
          { schema, table: column === undefined ? after.name : table },
          before.relationOid,
          preserveIds,
          column === undefined ? undefined : { from: column, to: after.name },
        );
      }
      await conn.unsafe(ddl.statement);
      await restore?.();
      if (baselines) {
        const afterTable = column === undefined ? after.name : table;
        const current = await snapshot(conn, { schema, table: afterTable });
        if (!current) throw new OriginalInsertError("conflict");
        const previousTables =
          column === undefined
            ? new Set(baseline?.previousTables).add(table)
            : baseline?.previousTables
              ? new Set(baseline.previousTables)
              : undefined;
        const currentTable =
          column === undefined ? after.name : baseline?.currentTable;
        const verifiedWitnesses = baseline?.verifiedWitnesses
          ? new Map(
              [...baseline.verifiedWitnesses].map(([id, entry]) => {
                if (column === undefined) return [id, entry];
                const parsed = JSON.parse(entry.keyJson) as Record<
                  string,
                  unknown
                >;
                if (!Object.hasOwn(parsed, column)) return [id, entry];
                const renamed = Object.fromEntries(
                  Object.entries(parsed).map(([k, v]) => [
                    k === column ? after.name : k,
                    v,
                  ]),
                );
                return [id, { ...entry, keyJson: JSON.stringify(renamed) }];
              }),
            )
          : undefined;
        const nextRowVersions = baseline?.rowVersions
          ? {
              ...baseline.rowVersions,
              keys:
                column === undefined
                  ? baseline.rowVersions.keys
                  : baseline.rowVersions.keys.map((k) =>
                      k.name === column ? { ...k, name: after.name } : k,
                    ),
            }
          : undefined;
        baselines.set(before.relationOid, {
          approved: baseline?.approved ?? row.state.definitionHash,
          current: current.state.definitionHash,
          exact: baseline ? baseline.exact === true : true,
          ...(currentTable && { currentTable }),
          ...(previousTables?.size && { previousTables }),
          tableRenameCompatible: true,
          ...(baseline?.defaults && { defaults: new Map(baseline.defaults) }),
          ...(baseline?.added && { added: new Map(baseline.added) }),
          ...(baseline?.createdIndexes && {
            createdIndexes: new Map(baseline.createdIndexes),
          }),
          ...(baseline?.rebuiltIndexes && {
            rebuiltIndexes: new Map(baseline.rebuiltIndexes),
          }),
          ...(verifiedWitnesses && { verifiedWitnesses }),
          ...(baseline?.backfillVersions && {
            backfillVersions: new Map(baseline.backfillVersions),
          }),
          ...(baseline?.backfillKeyNumbers && {
            backfillKeyNumbers: new Set(baseline.backfillKeyNumbers),
          }),
          ...(nextRowVersions && { rowVersions: nextRowVersions }),
        });
      }
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string"
      ) {
        if (error.code === "55P03") throw new OrdinaryDdlGuardError("busy");
        if (
          [
            "42P07",
            "42701",
            "42710",
            "42P16",
            "42P17",
            "42P01",
            "42703",
            "2BP01",
            "42501",
          ].includes(error.code)
        )
          throw new OriginalInsertError("conflict");
      }
      throw error;
    }
  });
}
