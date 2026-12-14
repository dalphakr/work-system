import type { VerifiedColumnBackfill } from "@work-system/db/column-backfill";
import {
  type BranchTableRows,
  type Column,
  quote,
  type ReplayRow,
  relation,
  type withRowReplay,
} from "@work-system/db/row-preview";
import {
  type ApprovedColumnAdd,
  replayColumnAdds,
} from "@work-system/db/table-column-add";
import {
  type ApprovedColumnAlteration,
  replayColumnAlterations,
} from "@work-system/db/table-column-alter";
import { narrowingType } from "@work-system/db/table-column-drop";
import type { dataChange } from "@work-system/protocol/data-pulls";
import {
  isRowChange,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import type { oldRowKey, sqlCell } from "@work-system/protocol/row-key";
import {
  parsedSchemaDrop,
  parsedSchemaRename,
} from "@work-system/protocol/schema-edit";
import { recordedColumnAdd } from "@work-system/protocol/table-column-add";
import {
  recordedColumnAlteration,
  recordedColumnTypeChange,
} from "@work-system/protocol/table-column-alter";
import {
  recordedColumnDrop,
  recordedColumnNarrow,
} from "@work-system/protocol/table-column-drop";
import { calculatedTableComment } from "@work-system/protocol/table-comment";
import { recordedTableIndex } from "@work-system/protocol/table-index";
import { parsedRename } from "@work-system/protocol/table-rename";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { builtinReader } from "./builtin-access.ts";
import { listedRelation, listedSchema } from "./catalog-cache.ts";
import { buildReplayTimeline } from "./column-backfill.ts";
import { columnError } from "./table-column-add.ts";

export type Change = z.infer<typeof dataChange>;
export type Address = { schema: string; table: string };
export type TargetRelation = {
  source: Address;
  oid: number;
  schemaOid: number;
  kind: string;
};
type RowKey = z.infer<typeof oldRowKey>;
type SqlCell = z.infer<typeof sqlCell>;
type StructureStep =
  | {
      kind: "add";
      change: ApprovedColumnAdd & { seq: number };
      rawChange: ApprovedColumnAdd & { seq: number };
    }
  | { kind: "alter"; change: ApprovedColumnAlteration }
  | { kind: "narrow"; name: string; type: string }
  | { kind: "rename"; from: string; to: string }
  | { kind: "drop"; name: string };

const tableComment = calculatedTableComment.omit({ branch: true }).strip();
export const unsupportedStructure = () =>
  new CommandError(
    "invalid_input",
    "Cannot reproduce a structure change in this row preview.",
  );
export const definitionChanged = () =>
  new CommandError("conflict", "The table definition has changed.", 409);

export function changeRelationOid(c: Change): number | undefined {
  if (c.op === "structure") {
    if (
      c.before &&
      typeof c.before === "object" &&
      "relationOid" in c.before &&
      typeof c.before.relationOid === "number"
    )
      return c.before.relationOid;
    return undefined;
  }
  if (isRowChange(c)) {
    if ("createdTable" in c && c.createdTable) return undefined;
    return c.relationOid;
  }
  return undefined;
}

function resolveSourceSchema(changes: Change[], rdb: string, schema: string) {
  let sourceSchema = schema;
  let schemaOidHint: number | undefined;
  for (const c of [...changes].reverse()) {
    if (c.op !== "structure" || c.rdbId !== rdb || c.targetKind !== "schema")
      continue;
    const rename = parsedSchemaRename(c);
    if (
      rename &&
      rename.after.name === sourceSchema &&
      (schemaOidHint === undefined || rename.before.oid === schemaOidHint)
    ) {
      sourceSchema = rename.schemaName;
      schemaOidHint = rename.before.oid;
    }
  }
  return { sourceSchema, schemaOidHint };
}

function traceFinalAddress(
  changes: Change[],
  rdb: string,
  candidate: TargetRelation,
) {
  const current = { ...candidate.source };
  const seenSchemas = new Set([candidate.source.schema]);
  const seenTables = new Set([candidate.source.table]);
  let renameConflict = false;
  for (const c of changes) {
    if (c.rdbId !== rdb || c.op !== "structure") continue;
    if (c.targetKind === "schema") {
      const rename = parsedSchemaRename(c);
      if (rename && rename.before.oid === candidate.schemaOid) {
        if (rename.schemaName !== current.schema) renameConflict = true;
        current.schema = rename.after.name;
        seenSchemas.add(rename.after.name);
      }
      continue;
    }
    if (changeRelationOid(c) !== candidate.oid) continue;
    if (!seenSchemas.has(c.schemaName) || !seenTables.has(c.tableName ?? ""))
      continue;
    const rename = parsedRename(c);
    if (rename && rename.before.columnNumber === undefined) {
      if (rename.before.name !== current.table) renameConflict = true;
      current.table = rename.after.name;
      seenTables.add(rename.after.name);
    }
  }
  return { current, seenSchemas, seenTables, renameConflict };
}

export async function resolveBranchTarget(
  ctx: CommandContext,
  changes: Change[],
  rdb: string,
  input: Address,
): Promise<TargetRelation> {
  const { sourceSchema, schemaOidHint } = resolveSourceSchema(
    changes,
    rdb,
    input.schema,
  );
  const renameOids = [
    ...new Set(
      changes.flatMap((c) => {
        if (c.rdbId !== rdb || c.op !== "structure" || c.targetKind !== "table")
          return [];
        const rename = parsedRename(c);
        return rename && rename.before.columnNumber === undefined
          ? [rename.before.relationOid]
          : [];
      }),
    ),
  ];
  const nameOrRenamed = renameOids.length
    ? sql`(c.relname::text=${input.table} or c.oid in (select value::oid from pg_catalog.jsonb_array_elements_text(${JSON.stringify(renameOids.map(String))}::text::jsonb)))`
    : sql`c.relname::text=${input.table}`;
  const schemaFilter =
    schemaOidHint !== undefined
      ? sql`n.nspname::text=${sourceSchema} and n.oid=${schemaOidHint}::oid`
      : sql`n.nspname::text=${sourceSchema}`;
  const candidates = await ctx.db.execute<{
    oid: number;
    schemaOid: number;
    table: string;
    kind: string;
  }>(sql`select c.oid::bigint::float8 as oid, c.relnamespace::bigint::float8 as "schemaOid",
    c.relname::text as table, c.relkind::text as kind
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where ${listedSchema} and ${listedRelation} and ${schemaFilter} and ${nameOrRenamed}
    and exists(${builtinReader(ctx, rdb, false)})
    and not exists(select from work_system_internal.ws_workspace where id<>${rdb}::uuid)`);
  const matched: TargetRelation[] = [];
  for (const row of candidates) {
    const candidate: TargetRelation = {
      source: { schema: sourceSchema, table: row.table },
      oid: row.oid,
      schemaOid: row.schemaOid,
      kind: row.kind,
    };
    const traced = traceFinalAddress(changes, rdb, candidate);
    if (
      traced.renameConflict &&
      traced.seenSchemas.has(input.schema) &&
      traced.seenTables.has(input.table)
    )
      throw definitionChanged();
    if (
      traced.current.schema === input.schema &&
      traced.current.table === input.table
    )
      matched.push(candidate);
  }
  const [found] = matched;
  if (!found) throw new CommandError("not_found", "Table not found.", 404);
  if (matched.length > 1) throw definitionChanged();
  return found;
}

// DV-05: a structure change to another table or schema leaves this table's
// original rows and row changes readable. DV-08: this table's own changes are
// followed in their recorded order, bound by relation/schema OID so concurrent
// PR + device edits on the same target never silently drop or attach to a
// different table sharing the same name.
// The row changes are returned under the original names so they can be
// checked against the original table.
export function ownTable(
  changes: Change[],
  rdb: string,
  input: Address,
  target: Pick<TargetRelation, "source" | "oid" | "schemaOid">,
) {
  const { source } = target;
  const current = { ...source };
  const seenSchemas = new Set([source.schema]);
  const seenTables = new Set([source.table]);
  // Current column name -> original column name.
  const originals = new Map<string, string>();
  const original = (name: string) => originals.get(name) ?? name;
  const dropped = new Set<string>();
  const droppedNumbers = new Set<number>();
  const addedNames = new Set<string>();
  const adds: (ApprovedColumnAdd & { seq: number })[] = [];
  const rawAdds: (ApprovedColumnAdd & { seq: number })[] = [];
  const addIds = new Set<string>();
  const alterations: ApprovedColumnAlteration[] = [];
  const structureSteps: StructureStep[] = [];
  const rows: RowChange[] = [];
  // Per-row snapshots of (branch column name -> original column name) and its
  // inverse (original column name -> branch column name) at each row's seq.
  const rowOriginals = new Map<string, ReadonlyMap<string, string>>();
  const rowBranchNames = new Map<string, ReadonlyMap<string, string>>();
  let reshaped = false;
  let narrowed = false;
  for (const c of changes) {
    if (c.rdbId !== rdb) continue;
    if (c.op === "structure" && c.targetKind === "schema") {
      const rename = parsedSchemaRename(c);
      if (rename) {
        if (rename.before.oid !== target.schemaOid) continue;
        if (rename.schemaName !== current.schema) throw definitionChanged();
        current.schema = rename.after.name;
        seenSchemas.add(rename.after.name);
        continue;
      }
      const drop = parsedSchemaDrop(c);
      if (drop?.before.oid === target.schemaOid) throw unsupportedStructure();
      continue;
    }
    if (changeRelationOid(c) !== target.oid) continue;
    if (
      !("schemaName" in c) ||
      !("tableName" in c) ||
      !c.tableName ||
      !seenSchemas.has(c.schemaName) ||
      !seenTables.has(c.tableName)
    )
      continue;
    if (c.op === "structure") {
      if (tableComment.safeParse(c).success) continue;
      if (recordedTableIndex.safeParse(c).success) continue;
      const rename = parsedRename(c);
      if (rename && rename.before.columnNumber === undefined) {
        if (rename.before.name !== current.table) throw definitionChanged();
        current.table = rename.after.name;
        seenTables.add(rename.after.name);
        continue;
      }
      if (rename) {
        if (
          addedNames.has(rename.before.name) ||
          addedNames.has(rename.after.name)
        )
          throw definitionChanged();
        const from = original(rename.before.name);
        originals.delete(rename.before.name);
        if (rename.after.name !== from) originals.set(rename.after.name, from);
        structureSteps.push({
          kind: "rename",
          from: rename.before.name,
          to: rename.after.name,
        });
        reshaped = true;
        continue;
      }
      const drop = recordedColumnDrop.safeParse(c);
      if (drop.success) {
        const name = drop.data.before.column.name;
        if (addedNames.has(name)) throw definitionChanged();
        dropped.add(original(name));
        droppedNumbers.add(drop.data.before.column.number);
        originals.delete(name);
        structureSteps.push({ kind: "drop", name });
        reshaped = true;
        continue;
      }
      const narrow = recordedColumnNarrow.safeParse(c);
      if (narrow.success) {
        const col = narrow.data.before.column;
        const nextType = narrowingType(col.type, narrow.data.after.column.type);
        const isAdded = addedNames.has(col.name);
        if (
          !nextType ||
          nextType !== narrow.data.after.column.type ||
          (col.number === null) !== isAdded
        )
          throw definitionChanged();
        structureSteps.push({ kind: "narrow", name: col.name, type: nextType });
        narrowed = true;
        continue;
      }
      const alteration =
        recordedColumnAlteration.safeParse(c).data ??
        recordedColumnTypeChange.safeParse(c).data;
      if (alteration) {
        const isAdded = addedNames.has(alteration.before.column.name);
        if ((alteration.before.column.number === null) !== isAdded)
          throw definitionChanged();
        const named = (
          column: ApprovedColumnAlteration["before"]["column"],
        ) => ({
          ...column,
          name: original(column.name),
        });
        alterations.push({
          before: {
            ...alteration.before,
            column: named(alteration.before.column),
          },
          after: {
            ...alteration.after,
            column: named(alteration.after.column),
          },
        });
        structureSteps.push({ kind: "alter", change: alteration });
        continue;
      }
      const add = recordedColumnAdd.safeParse(c);
      if (!add.success) throw unsupportedStructure();
      // Keep both the full approved column (including FK references for write
      // and PR conflict enforcement) and a display-only copy without FKs.
      const { references: _, ...column } = add.data.after.column;
      if (addedNames.has(column.name) || originals.has(column.name))
        throw definitionChanged();
      addedNames.add(column.name);
      addIds.add(c.id);
      const rawAdd = { ...add.data, seq: c.seq };
      rawAdds.push(rawAdd);
      const stripped = {
        ...add.data,
        seq: c.seq,
        after: { ...add.data.after, column },
      };
      adds.push(stripped);
      structureSteps.push({
        kind: "add",
        change: stripped,
        rawChange: rawAdd,
      });
      continue;
    }
    if (isRowChange(c)) {
      rowOriginals.set(c.id, new Map(originals));
      rowBranchNames.set(
        c.id,
        new Map([...originals].map(([now, from]) => [from, now])),
      );
      rows.push(underSource(c, source, original));
    }
  }
  // This address was renamed away on the branch.
  if (current.schema !== input.schema || current.table !== input.table)
    throw new CommandError("not_found", "Table not found.", 404);
  for (const name of addedNames)
    if (originals.has(name)) throw definitionChanged();
  const schemaRenamed = source.schema !== input.schema;
  const moved = schemaRenamed || source.table !== input.table;
  const retyped =
    narrowed ||
    alterations.some((c) => c.before.column.type !== c.after.column.type);
  // Original column name -> name on this branch.
  const finals = new Map([...originals].map(([now, from]) => [from, now]));
  // P-285 / DV-21: a confirmed backfill binds each existing row by its key
  // columns (tracked by attnum across column renames). Dropping any column
  // referenced by a backfill rowKey removes the row identity and must fail
  // with a conflict.
  for (const add of rawAdds) {
    const backfill = add.after.backfill;
    if (!backfill?.rows.length) continue;
    if (backfill.keyColumnNumbers?.some((num) => droppedNumbers.has(num)))
      throw definitionChanged();
    for (const row of backfill.rows) {
      for (const col of row.rowKey.columns) {
        if (dropped.has(col.name)) throw definitionChanged();
      }
    }
  }
  return {
    source,
    schemaRenamed,
    moved,
    reshaped,
    retyped,
    adds,
    rawAdds,
    addIds,
    addedNames,
    alterations,
    structureSteps,
    rows,
    dropped,
    finals,
    originals,
    rowOriginals,
    rowBranchNames,
  };
}

export type OwnTableProjection = ReturnType<typeof ownTable>;

export function underSource(
  c: RowChange,
  source: Address,
  original: (name: string) => string,
): RowChange {
  const named = <V>(cells: Record<string, V>) =>
    Object.fromEntries(Object.entries(cells).map(([n, v]) => [original(n), v]));
  const columns = (key: { columns: { name: string; type: string }[] }) =>
    key.columns.map((col) => ({ ...col, name: original(col.name) }));
  const address = {
    schemaName: source.schema,
    tableName: source.table,
    ...(c.primaryKey && { primaryKey: named(c.primaryKey) }),
  };
  if (c.op === "insert")
    return {
      ...c,
      ...address,
      after: named(c.after),
      ...(c.rowKey && { rowKey: { ...c.rowKey, columns: columns(c.rowKey) } }),
    };
  if (c.op === "update")
    return {
      ...c,
      ...address,
      before: named(c.before),
      after: named(c.after),
      ...(c.newPrimaryKey && { newPrimaryKey: named(c.newPrimaryKey) }),
      ...(c.rowKey && { rowKey: { ...c.rowKey, columns: columns(c.rowKey) } }),
    };
  return {
    ...c,
    ...address,
    before: named(c.before),
    ...(c.rowKey && { rowKey: { ...c.rowKey, columns: columns(c.rowKey) } }),
  };
}

// Steps are checked under the original names. Replay them under the names on
// this branch. A dropped column has no cell left to change.
export function onBranchColumns(
  steps: ReplayRow[],
  dropped: ReadonlySet<string>,
  finals: ReadonlyMap<string, string>,
) {
  const shaped = (cells: ReplayRow["values"]) =>
    Object.fromEntries(
      Object.entries(cells)
        .filter(([n]) => !dropped.has(n))
        .map(([n, v]) => [finals.get(n) ?? n, v]),
    );
  return steps.flatMap((step) => {
    const values = shaped(step.values);
    if (step.op === "update" && !Object.keys(values).length) return [];
    return [{ ...step, values, match: shaped(step.match) }];
  });
}

export function branchRowKeyToSource(
  key: RowKey,
  originals: ReadonlyMap<string, string>,
): RowKey {
  return {
    ...key,
    columns: key.columns.map((col) => ({
      ...col,
      name: originals.get(col.name) ?? col.name,
    })),
  };
}

export function sourceCellsToBranch(
  cells: Record<string, SqlCell>,
  dropped: ReadonlySet<string>,
  finals: ReadonlyMap<string, string>,
): Record<string, SqlCell> {
  return Object.fromEntries(
    Object.entries(cells)
      .filter(([n]) => !dropped.has(n))
      .map(([n, v]) => [finals.get(n) ?? n, v]),
  );
}

export function branchReplaySets(own: OwnTableProjection) {
  return {
    added: new Set(own.adds.map((c) => c.after.column.name)),
    dropped: new Set([...own.dropped].filter((n) => !own.addedNames.has(n))),
    defaulted: new Set(
      own.adds
        .filter((c) => c.after.column.defaultValue)
        .map((c) => c.after.column.name),
    ),
  };
}

export async function reshapeOwnColumns(
  conn: Parameters<typeof withRowReplay>[0],
  scratch: Parameters<
    NonNullable<
      NonNullable<Parameters<typeof withRowReplay>[7]>["reshapeColumns"]
    >
  >[0],
  own: OwnTableProjection,
  steps: readonly ReplayRow[],
  signal: AbortSignal,
  columns: Column[],
  options?: {
    structureSteps?: OwnTableProjection["structureSteps"];
    allowedAdds?: ReadonlyMap<string, ApprovedColumnAdd>;
    enforceReferences?: boolean;
    values?: Readonly<Record<string, string | null>>;
    extraReferenceLiterals?: ReadonlyMap<string, ReadonlySet<string>>;
    outgoingBranchRows?: readonly BranchTableRows[];
    skipTargets?: ReadonlySet<string>;
    backfills?: ReadonlyMap<ApprovedColumnAdd, VerifiedColumnBackfill | null>;
    onTupleMove?: (moves: ReadonlyMap<string, string>) => void;
    wrapError?: boolean;
    onCurrentNames?: (names: Set<string>) => void;
  },
): Promise<Column[]> {
  const { source } = own;
  const structureSteps = options?.structureSteps ?? own.structureSteps;
  const wrapError = options?.wrapError !== false;
  const onColumnError = (error: unknown) => {
    throw wrapError ? columnError(error) : error;
  };
  let current = [...columns];
  const currentNames = new Set(columns.map((c) => c.name));
  const materializedAdded = new Set<string>();
  // Track current <-> original physical column names step-by-step so
  // widened column types and backfills match the exact scratch schema.
  const stepOriginals = new Map<string, string>();
  const physicalToStep = new Map<string, string>();
  const tableName = relation(source);
  try {
    for (const step of structureSteps) {
      if (step.kind === "add") {
        const addChange = options?.allowedAdds
          ? options.allowedAdds.get(step.change.after.column.name)
          : options?.enforceReferences
            ? step.rawChange
            : step.change;
        if (!addChange) continue;
        const added = await replayColumnAdds(
          conn,
          scratch,
          source,
          [addChange],
          true,
          {
            currentNames,
            ...(physicalToStep.size && {
              keyColumnNames: physicalToStep,
            }),
            ...(options?.enforceReferences && {
              enforceReferences: true,
              replay: steps,
              values: options.values,
              literals: options.extraReferenceLiterals,
              outgoingBranchRows: options.outgoingBranchRows,
              skipTargets: options.skipTargets,
            }),
            ...(options?.backfills && { backfills: options.backfills }),
            ...(options?.onTupleMove && {
              onTupleMove: options.onTupleMove,
            }),
          },
        );
        current = current.concat(added);
        for (const c of added) {
          currentNames.add(c.name);
          materializedAdded.add(c.name);
        }
      } else if (step.kind === "alter") {
        const beforeTypes = new Map(current.map((c) => [c.name, c.type]));
        current = await replayColumnAlterations(
          conn,
          scratch,
          source,
          [step.change],
          current,
          materializedAdded,
        );
        for (const column of current) {
          if (column.type === beforeTypes.get(column.name)) continue;
          const finalName = materializedAdded.has(column.name)
            ? column.name
            : (own.finals.get(stepOriginals.get(column.name) ?? column.name) ??
              column.name);
          for (const rowStep of steps)
            for (const cells of [rowStep.values, rowStep.match]) {
              const cell = cells[finalName];
              if (cell) cells[finalName] = { ...cell, type: column.type };
            }
        }
      } else if (step.kind === "narrow") {
        const ident = quote(step.name);
        await scratch
          .unsafe(
            `alter table only ${tableName} alter column ${ident} type ${step.type} using ${ident}::${step.type}`,
          )
          .signal(signal);
        const [updated] = await scratch<{ type: string }[]>`
          select t.typname::text as type
          from pg_attribute a join pg_type t on t.oid=a.atttypid
          where a.attrelid=to_regclass(${tableName}) and a.attname::text=${step.name} and a.attnum>0 and not a.attisdropped`.signal(
          signal,
        );
        if (updated) {
          current = current.map((c) =>
            c.name === step.name ? { ...c, type: updated.type } : c,
          );
          const finalName = materializedAdded.has(step.name)
            ? step.name
            : (own.finals.get(stepOriginals.get(step.name) ?? step.name) ??
              step.name);
          for (const rowStep of steps)
            for (const cells of [rowStep.values, rowStep.match]) {
              const cell = cells[finalName];
              if (cell) cells[finalName] = { ...cell, type: updated.type };
            }
        }
      } else if (step.kind === "drop") {
        await scratch
          .unsafe(`alter table ${tableName} drop column ${quote(step.name)}`)
          .signal(signal);
        current = current.filter((c) => c.name !== step.name);
        currentNames.delete(step.name);
        const orig = stepOriginals.get(step.name) ?? step.name;
        stepOriginals.delete(step.name);
        physicalToStep.delete(orig);
      } else {
        await scratch
          .unsafe(
            `alter table ${tableName} rename column ${quote(step.from)} to ${quote(step.to)}`,
          )
          .signal(signal);
        current = current.map((c) =>
          c.name === step.from ? { ...c, name: step.to } : c,
        );
        currentNames.delete(step.from);
        currentNames.add(step.to);
        const orig = stepOriginals.get(step.from) ?? step.from;
        stepOriginals.delete(step.from);
        if (step.to !== orig) {
          stepOriginals.set(step.to, orig);
          physicalToStep.set(orig, step.to);
        } else {
          physicalToStep.delete(orig);
        }
      }
    }
  } catch (error: unknown) {
    onColumnError(error);
  }
  options?.onCurrentNames?.(currentNames);
  return current;
}

export function prepareBranchReplay(
  conn: Parameters<typeof withRowReplay>[0],
  own: OwnTableProjection,
  steps: ReplayRow[],
  signal: AbortSignal,
  options?: {
    captureTupleVersions?: boolean;
    values?: Readonly<Record<string, string | null>>;
    beforeCopy?: (oid: number) => Promise<void>;
    extraReferenceLiterals?: ReadonlyMap<string, ReadonlySet<string>>;
    enforceReferences?: boolean;
    adds?: readonly (ApprovedColumnAdd & { seq: number })[];
    backfills?: ReadonlyMap<ApprovedColumnAdd, VerifiedColumnBackfill | null>;
    onTupleMove?: (moves: ReadonlyMap<string, string>) => void;
    rowChanges?: readonly RowChange[];
    wrapColumnError?: boolean;
    outgoingBranchRows?: readonly BranchTableRows[];
  },
): NonNullable<Parameters<typeof withRowReplay>[7]> {
  const referenceLiterals = new Map<string, Set<string>>();
  for (const [col, ids] of options?.extraReferenceLiterals ?? []) {
    const orig = own.originals.get(col) ?? col;
    const set = referenceLiterals.get(orig) ?? new Set<string>();
    for (const id of ids) set.add(id);
    referenceLiterals.set(orig, set);
  }
  for (const [from, to] of own.finals) {
    for (const step of steps) {
      const id = step.values[to]?.text;
      if (typeof id !== "string") continue;
      const set = referenceLiterals.get(from) ?? new Set<string>();
      set.add(id);
      referenceLiterals.set(from, set);
    }
    const submitted = options?.values?.[to];
    if (typeof submitted === "string") {
      const set = referenceLiterals.get(from) ?? new Set<string>();
      set.add(submitted);
      referenceLiterals.set(from, set);
    }
  }
  const { source, structureSteps } = own;
  const selectedAdds =
    options?.adds ?? (options?.enforceReferences ? own.rawAdds : own.adds);
  const allowedAdds = options?.adds
    ? new Map(options.adds.map((add) => [add.after.column.name, add]))
    : undefined;
  const selectedAddNames = new Set(
    selectedAdds.map((c) => c.after.column.name),
  );
  const wrapError = options?.wrapColumnError !== false;
  const onColumnError = (error: unknown) => {
    throw wrapError ? columnError(error) : error;
  };
  let timelineCurrentNames: Set<string> | undefined;
  const timeline =
    selectedAdds.length && options?.rowChanges
      ? buildReplayTimeline(
          selectedAdds,
          options.rowChanges,
          steps,
          async (scratch, batch) => {
            const added = await replayColumnAdds(
              conn,
              scratch,
              source,
              batch,
              true,
              {
                ...(timelineCurrentNames && {
                  currentNames: timelineCurrentNames,
                }),
                ...(own.finals.size && { keyColumnNames: own.finals }),
                ...(options?.enforceReferences && {
                  enforceReferences: true,
                  replay: steps,
                  values: options.values,
                  literals: options.extraReferenceLiterals,
                  outgoingBranchRows: options.outgoingBranchRows,
                }),
                ...(options?.backfills && { backfills: options.backfills }),
                ...(options?.onTupleMove && {
                  onTupleMove: options.onTupleMove,
                }),
              },
            ).catch(onColumnError);
            if (timelineCurrentNames) {
              for (const c of added) timelineCurrentNames.add(c.name);
            }
            return added;
          },
        )
      : undefined;
  const preTimelineSteps = timeline
    ? structureSteps.filter(
        (step) =>
          step.kind !== "add" &&
          !(step.kind === "alter" && step.change.before.column.number === null),
      )
    : structureSteps;
  const postTimelineAlterations = timeline
    ? structureSteps.flatMap((step) =>
        step.kind === "alter" && step.change.before.column.number === null
          ? [step.change]
          : [],
      )
    : [];
  return {
    ...(options?.captureTupleVersions && { captureTupleVersions: true }),
    ...(options?.beforeCopy && { beforeCopy: options.beforeCopy }),
    referenceLiterals,
    columnNames: own.finals,
    droppedColumns: own.dropped,
    addedColumns: selectedAddNames,
    ...(options?.outgoingBranchRows?.length && {
      outgoingBranchRows: options.outgoingBranchRows,
    }),
    ...(timeline && { timeline }),
    reshapeColumns: preTimelineSteps.length
      ? (scratch, columns: Column[]) =>
          reshapeOwnColumns(conn, scratch, own, steps, signal, columns, {
            structureSteps: preTimelineSteps,
            allowedAdds,
            enforceReferences: options?.enforceReferences,
            values: options?.values,
            extraReferenceLiterals: options?.extraReferenceLiterals,
            outgoingBranchRows: options?.outgoingBranchRows,
            backfills: options?.backfills,
            onTupleMove: options?.onTupleMove,
            wrapError,
            onCurrentNames: timeline
              ? (names) => {
                  timelineCurrentNames = names;
                }
              : undefined,
          })
      : undefined,
    ...(postTimelineAlterations.length
      ? {
          postTimelineReshape: (scratch, columns: Column[]) =>
            replayColumnAlterations(
              conn,
              scratch,
              source,
              postTimelineAlterations,
              columns,
              selectedAddNames,
            ).catch(onColumnError),
        }
      : {}),
  };
}

export async function resolveCatalogRelationByOid(
  ctx: CommandContext,
  rdb: string,
  relationOid: number,
): Promise<TargetRelation | undefined> {
  const [row] = await ctx.db.execute<{
    oid: number;
    schemaOid: number;
    schema: string;
    table: string;
    kind: string;
  }>(sql`select c.oid::bigint::float8 as oid, c.relnamespace::bigint::float8 as "schemaOid",
    n.nspname::text as schema, c.relname::text as table, c.relkind::text as kind
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where ${listedSchema} and ${listedRelation} and c.oid=${relationOid}::oid
    and exists(${builtinReader(ctx, rdb, false)})
    and not exists(select from work_system_internal.ws_workspace where id<>${rdb}::uuid)`);
  if (!row) return undefined;
  return {
    source: { schema: row.schema, table: row.table },
    oid: row.oid,
    schemaOid: row.schemaOid,
    kind: row.kind,
  };
}

export function hasStaleTableIndex(
  changes: readonly Change[],
  rdb: string,
  input: Address,
  targetOid: number,
): boolean {
  const renamedAwayOids = new Set<number>();
  for (const c of changes) {
    if (c.rdbId !== rdb || c.op !== "structure" || c.targetKind !== "table")
      continue;
    const rename = parsedRename(c);
    if (
      rename &&
      rename.before.columnNumber === undefined &&
      c.schemaName === input.schema &&
      rename.before.name === input.table &&
      rename.after.name !== input.table
    )
      renamedAwayOids.add(rename.before.relationOid);
  }
  for (const c of changes) {
    if (
      c.rdbId !== rdb ||
      c.op !== "structure" ||
      c.schemaName !== input.schema ||
      c.tableName !== input.table
    )
      continue;
    const indexEdit = recordedTableIndex.safeParse(c);
    if (
      indexEdit.success &&
      indexEdit.data.before.relationOid !== targetOid &&
      !renamedAwayOids.has(indexEdit.data.before.relationOid)
    )
      return true;
  }
  return false;
}

/**
 * Project every branch change for a single original catalog table (bound by
 * relation/schema OID), returning its current branch address and original-name
 * normalized row changes. Callers must pass `orderedChanges` in effective
 * branch order (e.g. `branchChanges` output: published PR then local device,
 * or PR changes sorted by `seq`).
 */
export function projectSourceTable(
  orderedChanges: readonly Change[],
  rdb: string,
  source: Address,
  relationOid: number,
  schemaOid: number,
) {
  const current = { ...source };
  for (const c of orderedChanges) {
    if (c.rdbId !== rdb || c.op !== "structure") continue;
    if (c.targetKind === "schema") {
      const rename = parsedSchemaRename(c);
      if (rename?.before.oid === schemaOid) current.schema = rename.after.name;
      continue;
    }
    if (changeRelationOid(c) !== relationOid) continue;
    const rename = parsedRename(c);
    if (rename && rename.before.columnNumber === undefined)
      current.table = rename.after.name;
  }
  const own = ownTable([...orderedChanges], rdb, current, {
    source,
    oid: relationOid,
    schemaOid,
  });
  return { current, own };
}

/**
 * Shared contract helper for PR conflict inspection (`data-only-pulls.ts` /
 * `data-pull-conflicts.ts`, owned by (e)): collects every row change for one
 * target table (including rows recorded under a renamed table address) and
 * returns the original-name row changes plus the column projection needed to
 * replay them against the original catalog table.
 */
export function projectPullTableChanges(
  allChanges: readonly Change[],
  rdb: string,
  targetId: string,
  source: Address,
  relationOid: number,
  schemaOid: number,
) {
  const ordered = [...allChanges].sort((a, b) => a.seq - b.seq);
  const { current, own } = projectSourceTable(
    ordered,
    rdb,
    source,
    relationOid,
    schemaOid,
  );
  const targetRows = own.rows.filter((c) => c.targetId === targetId);
  return { current, own, rows: targetRows };
}
