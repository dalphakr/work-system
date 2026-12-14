import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import type { StagedChildTable } from "@work-system/db/cascade-preview";
import type {
  BranchRowKey,
  BranchTableRows,
  ReplayRow,
  StagedIncomingReference,
} from "@work-system/db/row-preview";
import type { dataChange } from "@work-system/protocol/data-pulls";
import { lifetime } from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-edits";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import {
  isNewTable,
  matchesCreatedTable,
  parseNewTable,
} from "../projects/data-pull-table-create.ts";
import { branchRowReplay } from "./branch-row-replay.ts";
import {
  branchReplaySets,
  projectSourceTable,
  resolveCatalogRelationByOid,
} from "./branch-table-projection.ts";
import { stagedReferenceParents } from "./created-table-rows.ts";
import type { QueryRuntime } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";

type Change = z.infer<typeof dataChange>;
type Target = { schema: string; table: string; relationOid?: number };
const cells = z.record(z.string(), sqlCell);

const deleteActionCode: Record<string, string> = {
  "NO ACTION": "a",
  RESTRICT: "r",
  CASCADE: "c",
  "SET NULL": "n",
  "SET DEFAULT": "d",
};

/** P-284 2a. Compute the current branch's row state for tables that have an
 * incoming FK to target (both existing original tables and new tables created
 * on this branch), so parent deletes and referenced-key updates are judged
 * against the branch rather than the original alone. */
export async function incomingBranchState(
  ctx: CommandContext,
  target: Target,
  changes: readonly Change[],
  stagedOnly = false,
): Promise<{
  branchRows: BranchTableRows[];
  stagedIncoming: StagedIncomingReference[];
}> {
  const rdb = ctx.actor.workspaceId;
  const branchRows: BranchTableRows[] = [];

  if (!stagedOnly) {
    const referencing = await ctx.db.execute<{
      schema: string;
      table: string;
      oid: number;
      schemaOid: number;
    }>(
      target.relationOid !== undefined
        ? sql`
            select distinct cn.nspname as schema, ch.relname as table,
              ch.oid::int8::float8 as oid, ch.relnamespace::int8::float8 as "schemaOid"
            from pg_catalog.pg_constraint k
            join pg_catalog.pg_class ch on ch.oid = k.conrelid
            join pg_catalog.pg_namespace cn on cn.oid = ch.relnamespace
            where k.confrelid = ${target.relationOid}::oid
              and k.contype = 'f' and k.conrelid <> k.confrelid`
        : sql`
            select distinct cn.nspname as schema, ch.relname as table,
              ch.oid::int8::float8 as oid, ch.relnamespace::int8::float8 as "schemaOid"
            from pg_catalog.pg_constraint k
            join pg_catalog.pg_class p on p.oid = k.confrelid
            join pg_catalog.pg_namespace pn on pn.oid = p.relnamespace
            join pg_catalog.pg_class ch on ch.oid = k.conrelid
            join pg_catalog.pg_namespace cn on cn.oid = ch.relnamespace
            where pn.nspname = ${target.schema} and p.relname = ${target.table}
              and k.contype = 'f' and k.conrelid <> k.confrelid`,
    );

    for (const child of referencing) {
      let projected: ReturnType<typeof projectSourceTable>;
      try {
        projected = projectSourceTable(
          changes,
          rdb,
          { schema: child.schema, table: child.table },
          child.oid,
          child.schemaOid,
        );
      } catch (e) {
        if (
          e instanceof CommandError &&
          (e.code === "conflict" ||
            e.code === "invalid_input" ||
            e.code === "not_found")
        )
          continue;
        throw e;
      }
      if (!projected.own.rows.length) continue;
      const sets = branchReplaySets(projected.own);
      try {
        const replay = await branchRowReplay(
          ctx,
          { schema: child.schema, table: child.table, relationOid: child.oid },
          projected.own.rows,
          undefined,
          sets.added.size ? sets.added : undefined,
          sets.dropped.size ? sets.dropped : undefined,
          sets.defaulted.size ? sets.defaulted : undefined,
        );
        branchRows.push(replay.branchRows());
      } catch (e) {
        if (e instanceof OriginalInsertError && e.code === "conflict") continue;
        throw e;
      }
    }
  }

  // Also check new tables created on this branch whose columns refer to target.
  let parentCurrent: { schema: string; table: string } | undefined;
  let parentFinals: ReadonlyMap<string, string> | undefined;
  if (!stagedOnly && target.relationOid !== undefined) {
    const catalog = await resolveCatalogRelationByOid(
      ctx,
      rdb,
      target.relationOid,
    );
    if (catalog && catalog.kind === "r") {
      try {
        const proj = projectSourceTable(
          changes,
          rdb,
          catalog.source,
          catalog.oid,
          catalog.schemaOid,
        );
        parentCurrent = proj.current;
        parentFinals = proj.own.finals;
      } catch {
        // Ignore conflicting parent structure when scanning staged children.
      }
    }
  }
  const stagedIncoming: StagedIncomingReference[] = [];
  for (const c of changes) {
    if (c.rdbId !== rdb || !isNewTable(c)) continue;
    const def = parseNewTable(c);
    const fks = def.definition.columns.filter(
      (col) =>
        col.references &&
        ((col.references.schema === target.schema &&
          col.references.table === target.table) ||
          (parentCurrent !== undefined &&
            col.references.schema === parentCurrent.schema &&
            col.references.table === parentCurrent.table)),
    );
    if (!fks.length) continue;
    const rows: Record<string, string | null>[] = [];
    for (const row of changes) {
      if (
        row.op === "insert" &&
        row.createdTable &&
        row.rdbId === rdb &&
        matchesCreatedTable(row, c)
      ) {
        const parsed = cells.safeParse(row.after);
        if (!parsed.success) continue;
        rows.push(
          Object.fromEntries(
            Object.entries(parsed.data).map(([k, v]) => [k, v.text]),
          ),
        );
      }
    }
    if (!rows.length) continue;
    for (const col of fks) {
      const ref = col.references;
      if (!ref) continue;
      stagedIncoming.push({
        onDelete: deleteActionCode[ref.onDelete] ?? "a",
        onUpdate: "a",
        columns: [col.name],
        keyColumns: [parentFinals?.get(ref.column) ?? ref.column],
        rows,
      });
    }
  }

  return { branchRows, stagedIncoming };
}

/** Merge additional deleted original keys (e.g. child inserts being reverted
 * in the same History entry) into an existing BranchTableRows list. */
export function withExtraRemovedKeys(
  branchRows: readonly BranchTableRows[],
  extra: readonly { schema: string; table: string; key: BranchRowKey }[],
): BranchTableRows[] {
  if (!extra.length) return [...branchRows];
  const byTable = new Map<
    string,
    {
      schema: string;
      table: string;
      removed: BranchRowKey[];
      rows: BranchTableRows["rows"];
    }
  >();
  for (const b of branchRows) {
    byTable.set(JSON.stringify([b.schema, b.table]), {
      schema: b.schema,
      table: b.table,
      removed: [...b.removed],
      rows: b.rows,
    });
  }
  for (const item of extra) {
    const id = JSON.stringify([item.schema, item.table]);
    const entry = byTable.get(id) ?? {
      schema: item.schema,
      table: item.table,
      removed: [],
      rows: [],
    };
    entry.removed.push(item.key);
    byTable.set(id, entry);
  }
  return [...byTable.values()];
}

/** P-284 2b. Compute the current branch's row state for parent tables that
 * target references via outgoing FKs, so branch-added or branch-rekeyed parent
 * keys satisfy FK checks in branch replay, PR conflict checks, and Revert. */
export async function outgoingBranchState(
  ctx: CommandContext,
  target: Target,
  changes: readonly Change[],
  read?: {
    runtime: QueryRuntime;
    overlay: RowOverlay;
    extra?: { schema: string; table: string; column: string };
  },
): Promise<BranchTableRows[]> {
  const rdb = ctx.actor.workspaceId;
  const parents = await ctx.db.execute<{
    schema: string;
    table: string;
    oid: number;
    schemaOid: number;
  }>(
    target.relationOid !== undefined
      ? sql`
          select distinct pn.nspname as schema, p.relname as table,
            p.oid::int8::float8 as oid, p.relnamespace::int8::float8 as "schemaOid"
          from pg_catalog.pg_constraint k
          join pg_catalog.pg_class p on p.oid = k.confrelid
          join pg_catalog.pg_namespace pn on pn.oid = p.relnamespace
          where k.conrelid = ${target.relationOid}::oid
            and k.contype = 'f' and k.conrelid <> k.confrelid
            and pn.nspname !~ '^(pg_|work_system)' and pn.nspname <> 'information_schema'`
      : sql`
          select distinct pn.nspname as schema, p.relname as table,
            p.oid::int8::float8 as oid, p.relnamespace::int8::float8 as "schemaOid"
          from pg_catalog.pg_constraint k
          join pg_catalog.pg_class ch on ch.oid = k.conrelid
          join pg_catalog.pg_namespace cn on cn.oid = ch.relnamespace
          join pg_catalog.pg_class p on p.oid = k.confrelid
          join pg_catalog.pg_namespace pn on pn.oid = p.relnamespace
          where cn.nspname = ${target.schema} and ch.relname = ${target.table}
            and k.contype = 'f' and k.conrelid <> k.confrelid
            and pn.nspname !~ '^(pg_|work_system)' and pn.nspname <> 'information_schema'`,
  );

  const branchRows: BranchTableRows[] = [];
  for (const parent of parents) {
    let projected: ReturnType<typeof projectSourceTable>;
    try {
      projected = projectSourceTable(
        changes,
        rdb,
        { schema: parent.schema, table: parent.table },
        parent.oid,
        parent.schemaOid,
      );
    } catch (e) {
      if (
        e instanceof CommandError &&
        (e.code === "conflict" ||
          e.code === "invalid_input" ||
          e.code === "not_found")
      )
        continue;
      throw e;
    }
    if (!projected.own.rows.length) continue;
    const sets = branchReplaySets(projected.own);
    try {
      const replay = await branchRowReplay(
        ctx,
        { schema: parent.schema, table: parent.table, relationOid: parent.oid },
        projected.own.rows,
        undefined,
        sets.added.size ? sets.added : undefined,
        sets.dropped.size ? sets.dropped : undefined,
        sets.defaulted.size ? sets.defaulted : undefined,
      );
      branchRows.push(replay.branchRows());
    } catch (e) {
      if (e instanceof OriginalInsertError && e.code === "conflict") continue;
      throw e;
    }
  }
  if (read)
    branchRows.push(
      ...(await stagedReferenceParents(
        ctx,
        read.runtime,
        read.overlay,
        changes,
        target,
        read.extra,
      )),
    );
  return branchRows;
}

/** P-284 2b. Collect staged new tables created on this branch along with their
 * staged insert steps for multi-table cascade simulation. */
export function stagedChildTablesForBranch(
  rdb: string,
  changes: readonly Change[],
): StagedChildTable[] {
  const result: StagedChildTable[] = [];
  for (const c of changes) {
    if (c.rdbId !== rdb || !isNewTable(c)) continue;
    const def = parseNewTable(c);
    const steps: ReplayRow[] = [];
    for (const row of changes) {
      if (
        row.op === "insert" &&
        row.createdTable &&
        row.rdbId === rdb &&
        matchesCreatedTable(row, c)
      ) {
        const parsed = cells.safeParse(row.after);
        if (!parsed.success) continue;
        steps.push({
          id: row.id,
          lifetime: lifetime(row) ?? row.id,
          op: "insert",
          values: parsed.data,
          match: {},
        });
      }
    }
    result.push({
      schema: c.schemaName,
      table: c.tableName,
      createdTable: { id: c.id, version: c.version, targetId: c.targetId },
      columns: def.definition.columns,
      steps,
    });
  }
  return result;
}
