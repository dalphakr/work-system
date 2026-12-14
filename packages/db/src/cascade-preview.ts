// P-284 2b: multi-table isolated PostgreSQL calculation for cascading FK
// actions (CASCADE, SET NULL, SET DEFAULT) across arbitrary depth.
import type postgres from "postgres";
import { withCheckedOrdinaryDdlRead } from "./ordinary-ddl-read.ts";
import { readSignals } from "./read-signal.ts";
import {
  addPreviewReferences,
  addUserReferences,
  type BranchTableRows,
  type Column,
  castPlaceholder,
  columnsFor,
  databaseSemantics,
  type IncomingReference,
  identityFor,
  placeholder,
  quote,
  ReferencedRowChange,
  type ReplayRow,
  RowReplayConflict,
  relation,
  replayOnScratch,
  type Sequence,
  sequencePosition,
  UnsupportedRowPreview,
} from "./row-preview.ts";
import {
  type ApprovedColumnAdd,
  replayColumnAdds,
} from "./table-column-add.ts";
import { createTableApplier } from "./table-create-preview.ts";
import type { openWriteOverlay } from "./write-overlay.ts";

type Overlay = Awaited<ReturnType<typeof openWriteOverlay>>;
type Target = { schema: string; table: string };
type Cell = string | null;
type TypedCell = { type: string; text: Cell };
type Meta = Awaited<ReturnType<typeof columnsFor>>;

export class CascadeLimitError extends Error {
  constructor() {
    super("Data changes are limited to 10,000 rows per branch.");
  }
}

export type CascadeKey = {
  kind: "primary" | "unique";
  columns: { name: string; type: string }[];
  oldValues: TypedCell[];
};

export type CascadeOperation = {
  op: "delete" | "update";
  lifetime?: string;
  key: CascadeKey;
};

export type StagedChildTable = {
  schema: string;
  table: string;
  createdTable: { id: string; version: number; targetId: string };
  columns: readonly {
    name: string;
    type: string;
    defaultValue: string;
    nullable: boolean;
    primaryKey: boolean;
    unique: boolean;
    references?: {
      schema: string;
      table: string;
      column: string;
      onDelete: string;
    };
  }[];
  steps: readonly ReplayRow[];
};

export type CascadeRowResult = {
  kind: "original" | "staged";
  schema: string;
  table: string;
  relationOid?: number;
  createdTable?: { id: string; version: number; targetId: string };
  structureReadAt: string;
  op: "delete" | "update";
  columns: { name: string; type: string }[];
  before: Record<string, TypedCell>;
  after?: Record<string, TypedCell>;
  rowKey: {
    kind: "primary" | "unique";
    columns: { name: string; type: string }[];
    oldValues: TypedCell[];
    newValues?: TypedCell[];
  };
  isRoot: boolean;
};

type ReshapeColumns = (
  conn: postgres.ISql,
  scratch: postgres.ISql,
  columns: Column[],
  context: {
    values?: Readonly<Record<string, Cell>>;
    outgoingBranchRows: readonly BranchTableRows[];
    skipTargets: ReadonlySet<string>;
  },
) => Promise<Column[]>;

type OriginalNode = {
  kind: "original";
  key: string;
  target: Target;
  branchTarget: Target;
  meta: Meta;
  columns: Column[];
  keys: readonly Meta["keys"][number][];
  adds: readonly ApprovedColumnAdd[];
  addedNames: Set<string>;
  columnNames: ReadonlyMap<string, string>;
  originals: ReadonlyMap<string, string>;
  droppedColumns: ReadonlySet<string>;
  reshapeColumns?: ReshapeColumns;
  steps: readonly ReplayRow[];
  conflicts: readonly string[];
  outgoingBranchRows: readonly BranchTableRows[];
};

const fkActionSql: Record<string, string> = {
  a: "NO ACTION",
  r: "RESTRICT",
  c: "CASCADE",
  n: "SET NULL",
  d: "SET DEFAULT",
};

function invertNames(names?: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [from, to] of names ?? []) out.set(to, from);
  return out;
}

function projectKeys(
  keys: readonly Meta["keys"][number][],
  columnNames?: ReadonlyMap<string, string>,
  droppedColumns?: ReadonlySet<string>,
): Meta["keys"][number][] {
  const rename = (n: string) => columnNames?.get(n) ?? n;
  return keys
    .filter((k) => !k.columns.some((n) => droppedColumns?.has(n)))
    .map((k) => ({ ...k, columns: k.columns.map(rename) }));
}

type StagedNode = {
  kind: "staged";
  key: string;
  observed: Date;
  spec: StagedChildTable;
  columns: Column[];
  keys: Meta["keys"];
};

type SubgraphEdge = {
  constraintName: string;
  parentKey: string;
  childKey: string;
  columns: readonly string[];
  keyColumns: readonly string[];
  onDelete: string;
  onUpdate: string;
};

const MAX_CASCADE_EVENTS = 20000;

function extractRowKey(
  keys: readonly Meta["keys"][number][],
  columns: readonly Column[],
  before: Record<string, TypedCell>,
  after?: Record<string, TypedCell>,
) {
  const chosen = keys.find((k) =>
    k.columns.every((name) => before[name]?.text !== null || k.nullsEqual),
  );
  if (!chosen) return undefined;
  const colMeta = chosen.columns.map((name) => {
    const col = columns.find((c) => c.name === name);
    if (!col) throw new UnsupportedRowPreview();
    return { name: col.name, type: col.type };
  });
  const oldValues = colMeta.map((c) => {
    const cell = before[c.name];
    if (!cell) throw new UnsupportedRowPreview();
    return cell;
  });
  if (!after) {
    return {
      kind: chosen.primary ? ("primary" as const) : ("unique" as const),
      columns: colMeta,
      oldValues,
    };
  }
  const newValues = colMeta.map((c) => {
    const cell = after[c.name];
    if (!cell) throw new UnsupportedRowPreview();
    return cell;
  });
  return {
    kind: chosen.primary ? ("primary" as const) : ("unique" as const),
    columns: colMeta,
    oldValues,
    newValues,
  };
}

function buildTriggerFunctionSql(
  fnName: string,
  tableKey: string,
  columns: readonly Column[],
) {
  const objExpr = (record: "OLD" | "NEW") => {
    // jsonb_build_object accepts at most 100 arguments (50 pairs), so chunk
    // wide tables and concatenate with ||.
    const chunks: string[] = [];
    for (let i = 0; i < columns.length; i += 40) {
      const slice = columns.slice(i, i + 40);
      const args = slice
        .map(
          (c) =>
            `'${c.name.replaceAll("'", "''")}', ${record}.${quote(c.name)}::pg_catalog.text`,
        )
        .join(", ");
      chunks.push(`pg_catalog.jsonb_build_object(${args})`);
    }
    return chunks.length ? chunks.join(" || ") : "'{}'::pg_catalog.jsonb";
  };
  const keyLiteral = `'${tableKey.replaceAll("'", "''")}'`;
  return `create function pg_temp.${quote(fnName)}() returns trigger language plpgsql as $ws_log$
    declare cnt integer;
    begin
      select count(*) into cnt from pg_temp.ws_cascade_log;
      if cnt >= ${MAX_CASCADE_EVENTS + 1} then
        raise exception 'ws_cascade_limit' using errcode = 'P0001';
      end if;
      if TG_OP = 'DELETE' then
        insert into pg_temp.ws_cascade_log(table_key, op, old_ctid, new_ctid, old_row, new_row)
        values (${keyLiteral}, 'DELETE', OLD.ctid::pg_catalog.text, null, ${objExpr("OLD")}, null);
        return OLD;
      else
        insert into pg_temp.ws_cascade_log(table_key, op, old_ctid, new_ctid, old_row, new_row)
        values (${keyLiteral}, 'UPDATE', OLD.ctid::pg_catalog.text, NEW.ctid::pg_catalog.text, ${objExpr("OLD")}, ${objExpr("NEW")});
        return NEW;
      end if;
    end
  $ws_log$`;
}

function parseJsonRow(
  raw: Record<string, string | null> | string,
  columns: readonly Column[],
): Record<string, TypedCell> {
  const obj =
    typeof raw === "string"
      ? (JSON.parse(raw) as Record<string, string | null>)
      : raw;
  const out: Record<string, TypedCell> = {};
  for (const col of columns) {
    const val = obj[col.name];
    out[col.name] = {
      type: col.type,
      text: val === undefined || val === null ? null : String(val),
    };
  }
  return out;
}

function validKeyMatches(
  keys: readonly Meta["keys"][number][],
  columns: readonly Column[],
  key: CascadeKey,
) {
  return (
    key.columns.length > 0 &&
    key.columns.length === key.oldValues.length &&
    keys.some(
      (k) =>
        k.primary === (key.kind === "primary") &&
        k.columns.length === key.columns.length &&
        k.columns.every(
          (n, i) =>
            key.columns[i]?.name === n &&
            columns.some(
              (c) =>
                c.name === n &&
                c.type === key.columns[i]?.type &&
                c.type === key.oldValues[i]?.type,
            ) &&
            (k.nullsEqual || key.oldValues[i]?.text !== null),
        ),
    )
  );
}

/** P-284 2b: execute a root row delete or key update in a multi-table scratch
 * PostgreSQL containing the reachable incoming FK subgraph, returning every
 * actually affected row (root + cascaded descendants) in topological execution
 * order. */
export async function previewCascadingRowChange(
  source: postgres.ISql,
  overlay: Overlay,
  rootTarget: Target,
  values: Readonly<Record<string, Cell>>,
  operation: CascadeOperation,
  options: {
    rootCreatedTable?: StagedChildTable["createdTable"];
    rootSteps: readonly ReplayRow[];
    rootConflicts: readonly string[];
    rootBranchTarget?: Target;
    rootAdds?: readonly ApprovedColumnAdd[];
    rootColumnNames?: ReadonlyMap<string, string>;
    rootDroppedColumns?: ReadonlySet<string>;
    rootReshapeColumns?: ReshapeColumns;
    loadBranchReplay: (target: {
      schema: string;
      table: string;
      relationOid: number;
    }) => Promise<{
      branchTarget?: Target;
      steps: readonly ReplayRow[];
      conflicts: readonly string[];
      branchRows: BranchTableRows;
      adds?: readonly ApprovedColumnAdd[];
      columnNames?: ReadonlyMap<string, string>;
      droppedColumns?: ReadonlySet<string>;
      reshapeColumns?: ReshapeColumns;
    }>;
    loadOutgoingBranchRows: (target: {
      schema: string;
      table: string;
      relationOid: number;
    }) => Promise<readonly BranchTableRows[]>;
    stagedChildren?: readonly StagedChildTable[];
    addedReferences?: readonly {
      parent: Target;
      child: () => Promise<Target>;
      oid: number;
    }[];
  },
): Promise<{
  rows: CascadeRowResult[];
  replayConflicts: string[];
}> {
  const signal = readSignals.get(source);
  const rootName = relation(rootTarget);

  return withCheckedOrdinaryDdlRead(
    source,
    options.rootCreatedTable ? "select 1" : `select * from ${rootName}`,
    async (conn) => {
      await conn`set local search_path=pg_catalog,pg_temp`.signal(signal);
      // Discover reachable incoming FK subgraph via BFS from root.
      const originalNodes = new Map<string, OriginalNode>();
      const unsupportedEdges: {
        parentKey: string;
        fk: IncomingReference;
      }[] = [];

      const ref = options.rootCreatedTable;
      const stagedRoot =
        ref &&
        options.stagedChildren?.find(
          (child) =>
            child.createdTable.id === ref.id &&
            child.createdTable.version === ref.version &&
            child.createdTable.targetId === ref.targetId &&
            child.schema === rootTarget.schema &&
            child.table === rootTarget.table,
        );
      let rootKey: string;
      if (ref) {
        if (!stagedRoot) throw new RowReplayConflict();
        rootKey = `staged:${ref.id}`;
      } else {
        const rootMeta = await columnsFor(
          conn,
          rootTarget,
          undefined,
          false,
          true,
        );
        rootKey = `orig:${rootMeta.oid}`;

        const rootAdds = options.rootAdds ?? [];
        const rootColumnNames =
          options.rootColumnNames ?? new Map<string, string>();
        const rootDropped = options.rootDroppedColumns ?? new Set<string>();
        const rootKeys = projectKeys(
          rootMeta.keys,
          rootColumnNames,
          rootDropped,
        );
        const rootOutgoing = await options.loadOutgoingBranchRows({
          schema: rootTarget.schema,
          table: rootTarget.table,
          relationOid: Number(rootMeta.oid),
        });
        const rootNode: OriginalNode = {
          kind: "original",
          key: rootKey,
          target: rootTarget,
          branchTarget: options.rootBranchTarget ?? rootTarget,
          meta: rootMeta,
          columns: rootMeta.columns,
          keys: rootKeys,
          adds: rootAdds,
          addedNames: new Set(),
          columnNames: rootColumnNames,
          originals: invertNames(rootColumnNames),
          droppedColumns: rootDropped,
          reshapeColumns: options.rootReshapeColumns,
          steps: options.rootSteps,
          conflicts: options.rootConflicts,
          outgoingBranchRows: rootOutgoing,
        };
        originalNodes.set(rootKey, rootNode);
      }
      const includedStaged: StagedChildTable[] = stagedRoot ? [stagedRoot] : [];
      const includedTableNames = new Set([
        rootName,
        relation(options.rootBranchTarget ?? rootTarget),
      ]);
      const branchRowsByTable = new Map<string, BranchTableRows>();
      const queue = [...originalNodes.values()];
      async function addOriginal(target: Target, childMeta: Meta) {
        if (originalNodes.has("orig:" + childMeta.oid)) return;
        const childReplay = await options.loadBranchReplay({
          schema: target.schema,
          table: target.table,
          relationOid: Number(childMeta.oid),
        });
        branchRowsByTable.set(
          relation({ schema: target.schema, table: target.table }),
          childReplay.branchRows,
        );
        const childOutgoing = await options.loadOutgoingBranchRows({
          schema: target.schema,
          table: target.table,
          relationOid: Number(childMeta.oid),
        });
        const childKey = `orig:${childMeta.oid}`;
        const childColumnNames =
          childReplay.columnNames ?? new Map<string, string>();
        const childDropped = childReplay.droppedColumns ?? new Set<string>();
        const childNode: OriginalNode = {
          kind: "original",
          key: childKey,
          target: { schema: target.schema, table: target.table },
          branchTarget: childReplay.branchTarget ?? {
            schema: target.schema,
            table: target.table,
          },
          meta: childMeta,
          columns: childMeta.columns,
          keys: projectKeys(childMeta.keys, childColumnNames, childDropped),
          adds: childReplay.adds ?? [],
          addedNames: new Set(),
          columnNames: childColumnNames,
          originals: invertNames(childColumnNames),
          droppedColumns: childDropped,
          reshapeColumns: childReplay.reshapeColumns,
          steps: childReplay.steps,
          conflicts: childReplay.conflicts,
          outgoingBranchRows: childOutgoing,
        };
        originalNodes.set(childKey, childNode);
        includedTableNames.add(relation(childNode.target));
        includedTableNames.add(relation(childNode.branchTarget));
        queue.push(childNode);
      }
      let expanded = true;
      while (expanded) {
        const beforeSize = includedTableNames.size;
        while (queue.length) {
          const parent = queue.shift();
          if (!parent) break;
          for (const fk of parent.meta.incoming) {
            if (
              fk.childOid === parent.meta.oid ||
              originalNodes.has("orig:" + fk.childOid)
            )
              continue;
            if (!fk.readable) {
              unsupportedEdges.push({ parentKey: parent.key, fk });
              continue;
            }
            const target = { schema: fk.schema, table: fk.table };
            let meta: Meta;
            try {
              meta = await columnsFor(conn, target, undefined, false, true);
            } catch (error) {
              if (!(error instanceof UnsupportedRowPreview)) throw error;
              unsupportedEdges.push({ parentKey: parent.key, fk });
              continue;
            }
            await addOriginal(target, meta);
          }
        }
        for (const child of options.stagedChildren ?? []) {
          const name = relation(child);
          if (
            !includedTableNames.has(name) &&
            child.columns.some(
              (c) =>
                c.references && includedTableNames.has(relation(c.references)),
            )
          ) {
            includedStaged.push(child);
            includedTableNames.add(name);
          }
        }
        for (const edge of options.addedReferences ?? []) {
          if (
            !includedTableNames.has(relation(edge.parent)) ||
            originalNodes.has("orig:" + edge.oid)
          )
            continue;
          const child = await edge.child();
          const meta = await columnsFor(conn, child, undefined, false, true);
          if (Number(meta.oid) !== edge.oid) throw new RowReplayConflict();
          await addOriginal(child, meta);
        }
        expanded = queue.length > 0 || beforeSize !== includedTableNames.size;
      }

      // An affected original child can also refer to a second staged parent.
      // Materialize its keys without treating that parent as a cascade root.
      const stagedByName = new Map(
        options.stagedChildren?.map((child) => [relation(child), child]),
      );
      for (const node of originalNodes.values()) {
        for (const add of node.adds) {
          const ref = add.after.column.references;
          if (!ref || node.droppedColumns.has(add.after.column.name)) continue;
          const name = relation(ref),
            parent = stagedByName.get(name);
          if (parent && !includedTableNames.has(name)) {
            includedTableNames.add(name);
            includedStaged.push(parent);
          }
        }
      }

      // Load identity sequence definitions for every original node before opening scratch.
      const identitiesByKey = new Map<
        string,
        (Sequence & {
          column: string;
          state: { value: string; called: boolean };
        })[]
      >();
      for (const node of originalNodes.values()) {
        const list: (Sequence & {
          column: string;
          state: { value: string; called: boolean };
        })[] = [];
        for (const col of node.meta.columns) {
          if (!col.identity) continue;
          const seq = await identityFor(conn, node.meta.oid, col.name);
          const state = await sequencePosition(conn, seq);
          list.push({ column: col.name, ...seq, state });
        }
        identitiesByKey.set(node.key, list);
      }

      const sourceSemantics = await databaseSemantics(conn, signal);
      const [rendering] = await conn<
        { zone: string; style: string; interval: string; digits: string }[]
      >`select current_setting('TimeZone') as zone,current_setting('DateStyle') as style,
        current_setting('IntervalStyle') as interval,current_setting('extra_float_digits') as digits`.signal(
        signal,
      );

      // Run the multi-table simulation in ONE scratch PostgreSQL transaction.
      const simResult = await overlay.preview(async (scratch) => {
        await scratch`set local search_path=pg_catalog,pg_temp`.signal(signal);
        if (
          !sourceSemantics ||
          sourceSemantics !== (await databaseSemantics(scratch, signal))
        )
          throw new UnsupportedRowPreview();
        if (rendering)
          await scratch`select set_config('TimeZone',${rendering.zone},true),set_config('DateStyle',${rendering.style},true),
            set_config('IntervalStyle',${rendering.interval},true),set_config('extra_float_digits',${rendering.digits},true)`.signal(
            signal,
          );
        signal?.throwIfAborted();

        const createdEnums = new Set<string>();
        const allReplayConflicts: string[] = [];

        // 1. Materialize all original tables in the subgraph.
        for (const node of originalNodes.values()) {
          const tblName = relation(node.target);
          if (node.target.schema !== "public") {
            await scratch
              .unsafe(
                `create schema if not exists ${quote(node.target.schema)}`,
              )
              .signal(signal);
          }
          for (const e of node.meta.enums) {
            const enumKey = relation({ schema: e.schema, table: e.name });
            if (createdEnums.has(enumKey)) continue;
            createdEnums.add(enumKey);
            await scratch
              .unsafe(`create schema if not exists ${quote(e.schema)}`)
              .signal(signal);
            await scratch
              .unsafe(
                `create type ${enumKey} as enum (${e.labels.map((label) => `'${label.replaceAll("'", "''")}'`).join(",")})`,
              )
              .signal(signal);
          }
          const identities = identitiesByKey.get(node.key) ?? [];
          const defs: string[] = [];
          for (const c of node.meta.columns) {
            let def = quote(c.name) + " " + c.sqlType;
            if (c.identity) {
              const seq = identities.find((s) => s.column === c.name);
              if (!seq) throw new UnsupportedRowPreview();
              def += ` generated ${c.identity === "a" ? "always" : "by default"} as identity (start with ${seq.start} increment by ${seq.increment} minvalue ${seq.min} maxvalue ${seq.max}${seq.cycle ? " cycle" : " no cycle"})`;
            }
            if (c.defaultExpression) def += " default " + c.defaultExpression;
            if (c.notnull) def += " not null";
            defs.push(def);
          }
          for (const k of [...node.meta.keys, ...node.meta.checks])
            defs.push(`constraint ${quote(k.name)} ${k.definition}`);
          await scratch
            .unsafe(`create table ${tblName} (${defs.join(",")})`)
            .signal(signal);

          const copyProjection = node.meta.columns
            .map((c) =>
              ["json", "jsonb"].includes(c.type)
                ? quote(c.name)
                : `${quote(c.name)}::pg_catalog.text as ${quote(c.name)}`,
            )
            .join(",");
          const readSql = `select pg_catalog.row_to_json(snapshot.*)::text as encoded from (select ${copyProjection} from ${tblName}) snapshot`;
          const copySql = `insert into ${tblName} overriding system value select * from pg_catalog.json_populate_recordset(null::${tblName},$1::pg_catalog.text::pg_catalog.json)`;
          for await (const rows of conn
            .unsafe<{ encoded: string }[]>(readSql)
            .signal(signal)
            .cursor(256)) {
            await scratch
              .unsafe(copySql, [
                "[" + rows.map((row) => row.encoded).join(",") + "]",
              ])
              .signal(signal);
          }

          await addPreviewReferences(
            conn,
            scratch,
            node.meta.oid,
            node.target,
            node.key === rootKey ? values : {},
            node.steps,
            undefined,
            node.columnNames,
          );
          await addUserReferences(
            conn,
            scratch,
            node.target,
            node.meta.references,
            node.key === rootKey ? values : {},
            node.steps,
            undefined,
            node.columnNames,
            node.outgoingBranchRows,
            includedTableNames,
          );
          for (const s of identities) {
            await scratch`select pg_catalog.setval(pg_catalog.pg_get_serial_sequence(${tblName},${s.column}),${s.state.value}::bigint,${s.state.called})`.signal(
              signal,
            );
          }

          if (node.reshapeColumns) {
            node.columns = await node.reshapeColumns(
              conn,
              scratch,
              node.meta.columns,
              {
                values: node.key === rootKey ? values : undefined,
                outgoingBranchRows: node.outgoingBranchRows,
                skipTargets: includedTableNames,
              },
            );
            for (const add of node.adds)
              node.addedNames.add(add.after.column.name);
          } else {
            if (node.adds.length) {
              const extraCols = await replayColumnAdds(
                conn,
                scratch,
                node.target,
                node.adds,
                true,
                {
                  enforceReferences: true,
                  replay: node.steps,
                  values: node.key === rootKey ? values : undefined,
                  outgoingBranchRows: node.outgoingBranchRows,
                  skipTargets: includedTableNames,
                },
              );
              node.columns = node.meta.columns.concat(extraCols);
              for (const col of extraCols) node.addedNames.add(col.name);
            }
            if (node.droppedColumns.size || node.columnNames.size) {
              for (const col of node.droppedColumns) {
                await scratch
                  .unsafe(`alter table ${tblName} drop column ${quote(col)}`)
                  .signal(signal);
              }
              const renames = [...node.columnNames].filter(
                ([from, to]) => from !== to,
              );
              for (const [idx, [from]] of renames.entries()) {
                await scratch
                  .unsafe(
                    `alter table ${tblName} rename column ${quote(from)} to ${quote(`_ws_rename_${idx}`)}`,
                  )
                  .signal(signal);
              }
              for (const [idx, [, to]] of renames.entries()) {
                await scratch
                  .unsafe(
                    `alter table ${tblName} rename column ${quote(`_ws_rename_${idx}`)} to ${quote(to)}`,
                  )
                  .signal(signal);
              }
              node.columns = node.columns
                .filter((c) => !node.droppedColumns.has(c.name))
                .map((c) => ({
                  ...c,
                  name: node.columnNames.get(c.name) ?? c.name,
                }));
            }
            node.addedNames = new Set(
              [...node.addedNames]
                .filter((n) => !node.droppedColumns.has(n))
                .map((n) => node.columnNames.get(n) ?? n),
            );
          }
          const replayedIdentities = identities
            .filter((s) => !node.droppedColumns.has(s.column))
            .map((s) => ({
              ...s,
              column: node.columnNames.get(s.column) ?? s.column,
            }));
          const addedIdentities = node.columns.filter(
            (c) =>
              c.identity &&
              !replayedIdentities.some((s) => s.column === c.name),
          );
          if (addedIdentities.length) {
            const [scratchTable] =
              await scratch`select to_regclass(${tblName})::oid::text as oid`.signal(
                signal,
              );
            if (scratchTable?.oid) {
              for (const col of addedIdentities) {
                const seq = await identityFor(
                  scratch,
                  scratchTable.oid,
                  col.name,
                );
                replayedIdentities.push({
                  column: col.name,
                  ...seq,
                  state: { value: seq.start, called: false },
                });
              }
            }
          }
          if (
            node.key === rootKey &&
            Object.keys(values).some(
              (k) => !node.columns.some((c) => c.name === k),
            )
          ) {
            throw new UnsupportedRowPreview();
          }

          // Replay branch steps on this table before adding internal FKs.
          const stepResult = await replayOnScratch(
            scratch,
            node.target,
            {
              oid: node.meta.oid,
              observed: node.meta.observed,
              columns: node.columns,
              keys: node.keys,
              incoming: node.meta.incoming,
            },
            replayedIdentities,
            node.steps,
            async ({ blocked, replayConflicts }) => ({
              blocked,
              replayConflicts,
            }),
            signal,
            undefined,
            Number(node.meta.oid),
            node.addedNames,
          );
          if (
            node.key === rootKey &&
            operation.lifetime &&
            stepResult.blocked.has(operation.lifetime)
          ) {
            throw new RowReplayConflict();
          }
          allReplayConflicts.push(
            ...node.conflicts,
            ...stepResult.replayConflicts,
          );
        }

        // 2. Materialize staged child tables in the subgraph (without FKs yet).
        const stagedNodes = new Map<string, StagedNode>();
        let ddl: Awaited<ReturnType<typeof createTableApplier>> | undefined;
        for (const staged of includedStaged) {
          ddl ??= await createTableApplier(conn, scratch, "overlay");
          const stagedKey = `staged:${staged.createdTable.id}`;
          const tblName = relation({
            schema: staged.schema,
            table: staged.table,
          });
          if (staged.schema !== "public") {
            await scratch
              .unsafe(`create schema if not exists ${quote(staged.schema)}`)
              .signal(signal);
          }
          const defs: string[] = [];
          const pks: string[] = [];
          for (const col of staged.columns) {
            const def = await ddl.columnSql(
              { ...col, references: undefined },
              staged.schema,
              tblName,
            );
            if (col.primaryKey) pks.push(quote(col.name));
            defs.push(def);
          }
          if (pks.length) defs.push(`primary key (${pks.join(",")})`);
          await scratch
            .unsafe(`create table ${tblName} (${defs.join(",")})`)
            .signal(signal);

          const [fresh] =
            await scratch`select to_regclass(${tblName})::oid::text as oid`.signal(
              signal,
            );
          if (!fresh?.oid) throw new UnsupportedRowPreview();
          const stagedMeta = await columnsFor(
            scratch,
            { schema: staged.schema, table: staged.table },
            fresh.oid,
            true,
          );
          const identities = await Promise.all(
            stagedMeta.columns
              .filter((col) => col.identity)
              .map(async ({ name }) => ({
                ...(await identityFor(scratch, stagedMeta.oid, name)),
                column: name,
              })),
          );
          await replayOnScratch(
            scratch,
            { schema: staged.schema, table: staged.table },
            stagedMeta,
            identities,
            staged.steps,
            async ({ replayConflicts }) => {
              if (replayConflicts.length) throw new RowReplayConflict();
            },
            signal,
          );
          stagedNodes.set(stagedKey, {
            kind: "staged",
            key: stagedKey,
            observed: stagedMeta.observed,
            spec: staged,
            columns: stagedMeta.columns,
            keys: stagedMeta.keys,
          });
        }

        // 3. Add all internal FK constraints between tables in the subgraph.
        const subgraphEdges: SubgraphEdge[] = [];
        const noActionConstraintNames = new Set<string>();
        const originalByOid = new Map(
          [...originalNodes.values()].map((n) => [n.meta.oid, n]),
        );

        for (const parent of originalNodes.values()) {
          for (const fk of parent.meta.incoming) {
            const child = originalByOid.get(fk.childOid);
            if (!child) continue;
            if (
              fk.columns.some((c) => child.droppedColumns.has(c)) ||
              fk.keyColumns.some((c) => parent.droppedColumns.has(c))
            )
              continue;
            const childRel = relation(child.target);
            const parentRel = relation(parent.target);
            const childCols = fk.columns.map(
              (c) => child.columnNames.get(c) ?? c,
            );
            const parentCols = fk.keyColumns.map(
              (c) => parent.columnNames.get(c) ?? c,
            );
            const onUpdateSql = fkActionSql[fk.onUpdate];
            const onDeleteSql = fkActionSql[fk.onDelete];
            if (!onUpdateSql || !onDeleteSql) throw new UnsupportedRowPreview();
            await scratch
              .unsafe(
                `alter table ${childRel} add constraint ${quote(fk.name)} foreign key (${childCols.map(quote).join(", ")}) references ${parentRel} (${parentCols.map(quote).join(", ")}) on update ${onUpdateSql} on delete ${onDeleteSql}`,
              )
              .signal(signal);
            subgraphEdges.push({
              constraintName: fk.name,
              parentKey: parent.key,
              childKey: child.key,
              columns: childCols,
              keyColumns: parentCols,
              onDelete: fk.onDelete,
              onUpdate: fk.onUpdate,
            });
            if (
              fk.onDelete === "a" ||
              fk.onDelete === "r" ||
              fk.onUpdate === "a" ||
              fk.onUpdate === "r"
            ) {
              noActionConstraintNames.add(fk.name);
            }
          }
        }

        const keyByRel = new Map<string, string>();
        for (const n of originalNodes.values()) {
          keyByRel.set(relation(n.target), n.key);
          keyByRel.set(relation(n.branchTarget), n.key);
        }
        for (const n of stagedNodes.values())
          keyByRel.set(
            relation({ schema: n.spec.schema, table: n.spec.table }),
            n.key,
          );

        let stagedFkIdx = 0;
        const deleteActionCode: Record<string, string> = {
          "NO ACTION": "a",
          RESTRICT: "r",
          CASCADE: "c",
          "SET NULL": "n",
          "SET DEFAULT": "d",
        };
        for (const staged of stagedNodes.values()) {
          const childRel = relation({
            schema: staged.spec.schema,
            table: staged.spec.table,
          });
          for (const col of staged.spec.columns) {
            const ref = col.references;
            if (!ref) continue;
            const refRel = relation({
              schema: ref.schema,
              table: ref.table,
            });
            const parentKey = keyByRel.get(refRel);
            if (!parentKey) continue;
            const parentOrig = originalNodes.get(parentKey);
            const parentRel = parentOrig ? relation(parentOrig.target) : refRel;
            const parentCol = parentOrig
              ? (parentOrig.columnNames.get(ref.column) ?? ref.column)
              : ref.column;
            const action = fkActionSql[deleteActionCode[ref.onDelete] ?? ""];
            if (!action) throw new UnsupportedRowPreview();
            const conName = `ws_staged_fk_${++stagedFkIdx}`;
            await scratch
              .unsafe(
                `alter table ${childRel} add constraint ${quote(conName)} foreign key (${quote(col.name)}) references ${parentRel} (${quote(parentCol)}) on delete ${action}`,
              )
              .signal(signal);
            const delCode = deleteActionCode[ref.onDelete] ?? "a";
            subgraphEdges.push({
              constraintName: conName,
              parentKey,
              childKey: staged.key,
              columns: [col.name],
              keyColumns: [parentCol],
              onDelete: delCode,
              onUpdate: "a",
            });
            if (delCode === "a" || delCode === "r") {
              noActionConstraintNames.add(conName);
            }
          }
        }

        let addedFkIdx = 0;
        for (const child of originalNodes.values()) {
          const childRel = relation(child.target);
          for (const add of child.adds) {
            const ref = add.after.column.references;
            if (!ref || ref.schema === "work_system") continue;
            if (child.droppedColumns.has(add.after.column.name)) continue;
            const refRel = relation({
              schema: ref.schema,
              table: ref.table,
            });
            const parentKey = keyByRel.get(refRel);
            if (!parentKey) continue;
            const parentOrig = originalNodes.get(parentKey);
            const parentRel = parentOrig ? relation(parentOrig.target) : refRel;
            const childCol =
              child.columnNames.get(add.after.column.name) ??
              add.after.column.name;
            const parentCol = parentOrig
              ? (parentOrig.columnNames.get(ref.column) ?? ref.column)
              : ref.column;
            const conName = `ws_added_fk_${++addedFkIdx}`;
            await scratch
              .unsafe(
                `alter table ${childRel} add constraint ${quote(conName)} foreign key (${quote(childCol)}) references ${parentRel} (${quote(parentCol)}) on delete ${ref.onDelete}`,
              )
              .signal(signal);
            const delCode = deleteActionCode[ref.onDelete] ?? "a";
            subgraphEdges.push({
              constraintName: conName,
              parentKey,
              childKey: child.key,
              columns: [childCol],
              keyColumns: [parentCol],
              onDelete: delCode,
              onUpdate: "a",
            });
            if (delCode === "a" || delCode === "r") {
              noActionConstraintNames.add(conName);
            }
          }
        }

        // 4. Attach per-table audit triggers to capture every row mutation.
        await scratch`create temp table pg_temp.ws_cascade_log (
          seq serial primary key,
          table_key text not null,
          op text not null,
          old_ctid text not null,
          new_ctid text,
          old_row jsonb not null,
          new_row jsonb
        ) on commit drop`.signal(signal);

        let fnIndex = 0;
        for (const node of originalNodes.values()) {
          const fnName = `ws_log_${++fnIndex}`;
          await scratch
            .unsafe(buildTriggerFunctionSql(fnName, node.key, node.columns))
            .signal(signal);
          await scratch
            .unsafe(
              `create trigger ${quote(fnName)} after update or delete on ${relation(node.target)} for each row execute function pg_temp.${quote(fnName)}()`,
            )
            .signal(signal);
        }
        for (const node of stagedNodes.values()) {
          const fnName = `ws_log_${++fnIndex}`;
          await scratch
            .unsafe(buildTriggerFunctionSql(fnName, node.key, node.columns))
            .signal(signal);
          await scratch
            .unsafe(
              `create trigger ${quote(fnName)} after update or delete on ${relation({ schema: node.spec.schema, table: node.spec.table })} for each row execute function pg_temp.${quote(fnName)}()`,
            )
            .signal(signal);
        }

        // 5. Execute the single root DELETE or UPDATE statement.
        const rootNode = originalNodes.get(rootKey) ?? stagedNodes.get(rootKey);
        if (
          !rootNode ||
          !validKeyMatches(rootNode.keys, rootNode.columns, operation.key)
        )
          throw new UnsupportedRowPreview();
        const supplied = Object.keys(values);
        if (
          (operation.op === "update" && !supplied.length) ||
          supplied.some((n) => !rootNode.columns.some((c) => c.name === n))
        )
          throw new UnsupportedRowPreview();
        const typeOf = (n: string) =>
          rootNode.columns.find((c) => c.name === n)?.type;
        const params = supplied.map((n, i) => placeholder(typeOf(n), i + 1));
        const bindings: Cell[] = Object.values(values);
        const where = operation.key.columns
          .map(
            (col, i) =>
              `${quote(col.name)} is not distinct from ${placeholder(col.type, bindings.length + i + 1)}`,
          )
          .join(" and ");
        bindings.push(...operation.key.oldValues.map((v) => v.text));
        const stmt =
          operation.op === "delete"
            ? `delete from ${rootName} where ${where}`
            : `update ${rootName} set ${supplied.map((n, i) => `${quote(n)}=${params[i]}`).join(",")} where ${where}`;

        try {
          const res = await scratch.unsafe(stmt, bindings).signal(signal);
          if (res.count !== 1) throw new UnsupportedRowPreview();
        } catch (err) {
          if (
            err instanceof Error &&
            "code" in err &&
            err.code === "P0001" &&
            err.message.includes("ws_cascade_limit")
          ) {
            throw new CascadeLimitError();
          }
          if (
            err instanceof Error &&
            "code" in err &&
            (err.code === "23503" || err.code === "23001")
          ) {
            const constraint =
              "constraint_name" in err ? String(err.constraint_name) : "";
            const detail =
              "detail" in err && typeof err.detail === "string"
                ? err.detail
                : "";
            if (
              noActionConstraintNames.has(constraint) &&
              /is (still )?referenced from table/.test(detail)
            ) {
              throw new ReferencedRowChange(false, operation.op);
            }
          }
          throw err;
        }

        // 6. Read captured log entries and collapse chained events per tuple.
        const rawLog = await scratch<
          {
            seq: number;
            table_key: string;
            op: "DELETE" | "UPDATE";
            old_ctid: string;
            new_ctid: string | null;
            old_row: Record<string, string | null> | string;
            new_row: Record<string, string | null> | string | null;
          }[]
        >`select seq, table_key, op, old_ctid, new_ctid, old_row, new_row from pg_temp.ws_cascade_log order by seq`.signal(
          signal,
        );

        type Chain = {
          firstSeq: number;
          tableKey: string;
          initialOld: Record<string, TypedCell>;
          finalOp: "delete" | "update";
          finalNew: Record<string, TypedCell> | null;
        };
        const chains: Chain[] = [];
        const activeByCtid = new Map<string, Chain>();

        const columnsForKey = (tableKey: string) =>
          originalNodes.get(tableKey)?.columns ??
          stagedNodes.get(tableKey)?.columns;

        for (const entry of rawLog) {
          const cols = columnsForKey(entry.table_key);
          if (!cols) throw new UnsupportedRowPreview();
          const ctidKey = `${entry.table_key}:${entry.old_ctid}`;
          const existing = activeByCtid.get(ctidKey);
          const newParsed =
            entry.op === "UPDATE" && entry.new_row !== null
              ? parseJsonRow(entry.new_row, cols)
              : null;
          if (existing) {
            activeByCtid.delete(ctidKey);
            existing.finalOp = entry.op === "DELETE" ? "delete" : "update";
            existing.finalNew = newParsed;
            if (entry.op === "UPDATE" && entry.new_ctid) {
              activeByCtid.set(
                `${entry.table_key}:${entry.new_ctid}`,
                existing,
              );
            }
          } else {
            const chain: Chain = {
              firstSeq: entry.seq,
              tableKey: entry.table_key,
              initialOld: parseJsonRow(entry.old_row, cols),
              finalOp: entry.op === "DELETE" ? "delete" : "update",
              finalNew: newParsed,
            };
            chains.push(chain);
            if (entry.op === "UPDATE" && entry.new_ctid) {
              activeByCtid.set(`${entry.table_key}:${entry.new_ctid}`, chain);
            }
          }
        }

        return {
          chains,
          subgraphEdges,
          stagedNodes,
          allReplayConflicts,
        };
      });

      // 7. Filter out no-op updates (except root if root wasn't a no-op; root
      //    was already checked by caller, and non-root no-op updates like SET
      //    DEFAULT to current value should not be recorded).
      const effectiveChains = simResult.chains.filter((chain) => {
        if (chain.finalOp === "delete") return true;
        if (!chain.finalNew) return false;
        return Object.keys(chain.initialOld).some(
          (col) => chain.initialOld[col]?.text !== chain.finalNew?.[col]?.text,
        );
      });

      // 8. Check unsupportedEdges lazily against every actually affected row.
      for (const edge of unsupportedEdges) {
        const parentNode = originalNodes.get(edge.parentKey);
        const affectedParents = effectiveChains.filter(
          (c) => c.tableKey === edge.parentKey,
        );
        if (!affectedParents.length) continue;
        for (const parentChain of affectedParents) {
          const action =
            parentChain.finalOp === "delete"
              ? edge.fk.onDelete
              : edge.fk.onUpdate;
          const parentKeyCols = edge.fk.keyColumns.map(
            (col) => parentNode?.columnNames.get(col) ?? col,
          );
          const keyChanged =
            parentChain.finalOp === "delete" ||
            parentKeyCols.some(
              (col) =>
                parentChain.initialOld[col]?.text !==
                parentChain.finalNew?.[col]?.text,
            );
          if (!keyChanged) continue;
          const keyValues = parentKeyCols.map(
            (col) => parentChain.initialOld[col]?.text ?? null,
          );
          if (keyValues.includes(null)) continue;
          if (!edge.fk.readable) throw new UnsupportedRowPreview();
          const childRel = relation(edge.fk);
          const branch = branchRowsByTable.get(childRel);
          const params: Cell[] = [...keyValues];
          const where = edge.fk.columns.map(
            (n, i) =>
              `${quote(n)} = ${castPlaceholder(edge.fk.keyTypes[i] ?? edge.fk.types[i] ?? "text", i + 1)}`,
          );
          for (const key of branch?.removed ?? []) {
            const same = key.columns.map((col, i) => {
              params.push(key.values[i] ?? null);
              return `${quote(col.name)} is not distinct from ${placeholder(col.type, params.length)}`;
            });
            where.push(`not (${same.join(" and ")})`);
          }
          const [hit] = await conn
            .unsafe<{ found: boolean }[]>(
              `select exists(select from ${childRel} where ${where.join(" and ")}) as found`,
              params,
            )
            .signal(signal);
          if (hit?.found) {
            if (["a", "r"].includes(action)) {
              throw new ReferencedRowChange(false, operation.op);
            }
            throw new UnsupportedRowPreview();
          }
        }
      }

      // 9. Verify ws_sql_writer privileges on every affected original child table.
      const neededPrivs = new Map<
        string,
        {
          oid: string;
          del: boolean;
          updateTable: boolean;
          updateCols: Set<string>;
        }
      >();
      for (const chain of effectiveChains) {
        if (chain.tableKey === rootKey) continue;
        const node = originalNodes.get(chain.tableKey);
        if (!node) continue;
        const entry = neededPrivs.get(node.key) ?? {
          oid: node.meta.oid,
          del: false,
          updateTable: false,
          updateCols: new Set<string>(),
        };
        if (chain.finalOp === "delete") entry.del = true;
        else if (chain.finalNew) {
          for (const col of Object.keys(chain.initialOld)) {
            if (chain.initialOld[col]?.text !== chain.finalNew[col]?.text) {
              if (node.addedNames.has(col)) entry.updateTable = true;
              else entry.updateCols.add(node.originals.get(col) ?? col);
            }
          }
        }
        neededPrivs.set(node.key, entry);
      }
      for (const priv of neededPrivs.values()) {
        if (priv.del) {
          const [ok] = await conn<{ allowed: boolean }[]>`
            select has_table_privilege('ws_sql_writer', ${priv.oid}::oid, 'DELETE') as allowed`.signal(
            signal,
          );
          if (!ok?.allowed) throw new UnsupportedRowPreview();
        }
        if (priv.updateTable) {
          const [ok] = await conn<{ allowed: boolean }[]>`
            select has_table_privilege('ws_sql_writer', ${priv.oid}::oid, 'UPDATE') as allowed`.signal(
            signal,
          );
          if (!ok?.allowed) throw new UnsupportedRowPreview();
        }
        if (priv.updateCols.size) {
          const cols = [...priv.updateCols];
          const [ok] = await conn<{ allowed: boolean }[]>`
            select bool_and(has_column_privilege('ws_sql_writer', ${priv.oid}::oid, col, 'UPDATE')) as allowed
            from unnest(${cols}::text[]) as col`.signal(signal);
          if (!ok?.allowed) throw new UnsupportedRowPreview();
        }
      }

      // 10. Build CascadeRowResult objects with canonical rowKeys.
      const results: {
        chain: (typeof effectiveChains)[number];
        result: CascadeRowResult;
      }[] = [];

      for (const chain of effectiveChains) {
        const orig = originalNodes.get(chain.tableKey);
        const staged = simResult.stagedNodes.get(chain.tableKey);
        const cols = orig ? orig.columns : staged?.columns;
        const keys = orig ? orig.keys : staged?.keys;
        const observed = orig?.meta.observed ?? staged?.observed;
        if (!observed || !cols || !keys || (!orig && !staged))
          throw new UnsupportedRowPreview();

        const isRoot =
          chain.tableKey === rootKey &&
          operation.key.columns.every(
            (c, i) =>
              chain.initialOld[c.name]?.text ===
              operation.key.oldValues[i]?.text,
          );

        const rowKey = isRoot
          ? {
              kind: operation.key.kind,
              columns: operation.key.columns,
              oldValues: operation.key.oldValues,
              ...(chain.finalOp === "update" && chain.finalNew
                ? {
                    newValues: operation.key.columns.map((c) => {
                      const cell = chain.finalNew?.[c.name];
                      if (!cell) throw new UnsupportedRowPreview();
                      return cell;
                    }),
                  }
                : {}),
            }
          : extractRowKey(
              keys,
              cols,
              chain.initialOld,
              chain.finalOp === "update"
                ? (chain.finalNew ?? undefined)
                : undefined,
            );
        if (!rowKey) throw new UnsupportedRowPreview();

        let after: Record<string, TypedCell> | undefined;
        if (chain.finalOp === "update" && chain.finalNew) {
          const changedCols = Object.keys(chain.initialOld).filter(
            (name) =>
              chain.initialOld[name]?.text !== chain.finalNew?.[name]?.text ||
              (isRoot && Object.hasOwn(values, name)),
          );
          after = Object.fromEntries(
            changedCols.map((name) => {
              const cell = chain.finalNew?.[name];
              if (!cell) throw new UnsupportedRowPreview();
              return [name, cell];
            }),
          );
        }

        results.push({
          chain,
          result: {
            kind: orig ? "original" : "staged",
            schema: orig
              ? orig.branchTarget.schema
              : (staged?.spec.schema ?? ""),
            table: orig ? orig.branchTarget.table : (staged?.spec.table ?? ""),
            ...(orig
              ? { relationOid: Number(orig.meta.oid) }
              : staged
                ? { createdTable: staged.spec.createdTable }
                : {}),
            structureReadAt: observed.toISOString(),
            op: chain.finalOp,
            columns: cols.map(({ name, type }) => ({ name, type })),
            before: chain.initialOld,
            ...(after ? { after } : {}),
            rowKey,
            isRoot,
          },
        });
      }

      // 11. Topological execution sort across affected rows:
      //  - Parent DELETE: child row precedes parent row.
      //  - Parent UPDATE (key changed old -> new):
      //      * Child DELETE or child UPDATE setting FK != new: child precedes parent.
      //      * Child UPDATE setting FK == new (ON UPDATE CASCADE / SET DEFAULT to new):
      //        parent precedes child (so PG cascades child once after pre-verification).
      const n = results.length;
      const adj: Set<number>[] = Array.from({ length: n }, () => new Set());
      const inDegree = new Array<number>(n).fill(0);
      const addOrderEdge = (from: number, to: number) => {
        const neighbors = adj[from];
        if (from === to || !neighbors || neighbors.has(to)) return;
        neighbors.add(to);
        inDegree[to] = (inDegree[to] ?? 0) + 1;
      };

      for (const edge of simResult.subgraphEdges) {
        for (let p = 0; p < n; p++) {
          const parentItem = results[p];
          if (!parentItem || parentItem.chain.tableKey !== edge.parentKey)
            continue;
          const parentOldKey = edge.keyColumns.map(
            (col) => parentItem.chain.initialOld[col]?.text ?? null,
          );
          if (parentOldKey.includes(null)) continue;
          const parentNewKey =
            parentItem.chain.finalOp === "update" && parentItem.chain.finalNew
              ? edge.keyColumns.map(
                  (col) => parentItem.chain.finalNew?.[col]?.text ?? null,
                )
              : null;
          if (
            parentItem.chain.finalOp === "update" &&
            parentNewKey &&
            parentOldKey.every((v, i) => v === parentNewKey[i])
          ) {
            continue;
          }
          for (let c = 0; c < n; c++) {
            const childItem = results[c];
            if (!childItem || childItem.chain.tableKey !== edge.childKey)
              continue;
            const childOldFk = edge.columns.map(
              (col) => childItem.chain.initialOld[col]?.text ?? null,
            );
            if (!childOldFk.every((v, i) => v === parentOldKey[i])) continue;

            if (parentItem.chain.finalOp === "delete") {
              addOrderEdge(c, p);
            } else if (
              childItem.chain.finalOp === "update" &&
              childItem.chain.finalNew &&
              parentNewKey &&
              edge.columns.every(
                (col, i) =>
                  childItem.chain.finalNew?.[col]?.text === parentNewKey[i],
              )
            ) {
              addOrderEdge(p, c);
            } else {
              addOrderEdge(c, p);
            }
          }
        }
      }

      const ready: number[] = [];
      for (let i = 0; i < n; i++) {
        if (inDegree[i] === 0) ready.push(i);
      }
      const ordered: CascadeRowResult[] = [];
      const emitted = new Set<number>();
      while (ready.length) {
        ready.sort(
          (a, b) =>
            (results[a]?.chain.firstSeq ?? 0) -
            (results[b]?.chain.firstSeq ?? 0),
        );
        const idx = ready.shift();
        if (idx === undefined) break;
        const item = results[idx];
        if (!item) continue;
        emitted.add(idx);
        ordered.push(item.result);
        for (const next of adj[idx] ?? []) {
          inDegree[next] = (inDegree[next] ?? 1) - 1;
          if (inDegree[next] === 0) ready.push(next);
        }
      }
      if (ordered.length !== n) {
        // Fallback if a mutual cycle exists; preserve trigger order for remaining.
        for (let i = 0; i < n; i++) {
          const item = results[i];
          if (!emitted.has(i) && item) ordered.push(item.result);
        }
      }

      return {
        rows: ordered,
        replayConflicts: [...new Set(simResult.allReplayConflicts)],
      };
    },
  );
}
