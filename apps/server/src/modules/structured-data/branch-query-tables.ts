import {
  type ReplaySnapshot,
  relation,
  withCreatedRowReplay,
  withRowReplay,
} from "@work-system/db/row-preview";
import type { QueryTable } from "@work-system/db/view-ddl";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { type CommandContext, CommandError } from "../../registry.ts";
import { isColumnAdd, isNewTable } from "../projects/data-pull-table-create.ts";
import { branchRowReplay } from "./branch-row-replay.ts";
import {
  branchReplaySets,
  type Change,
  onBranchColumns,
  ownTable,
  prepareBranchReplay,
  resolveBranchTarget,
} from "./branch-table-projection.ts";
import { verifyBranchAddBackfills } from "./column-backfill.ts";
import { stagedTableRows } from "./created-table-rows.ts";
import type { RowOverlay } from "./row-edits.ts";

// Each projection uses the same checked row replay as table.rows. Finish each
// lease before opening the overlay that evaluates the complete SELECT.
export async function branchQueryTables(
  ctx: CommandContext,
  conn: Parameters<typeof withRowReplay>[0],
  overlay: RowOverlay,
  changes: Change[],
  signal: AbortSignal,
) {
  const targets = new Map<string, { schema: string; table: string }>();
  const result = new Map<string, QueryTable>();
  const rdb = ctx.actor.workspaceId;
  for (const c of changes) {
    if (c.rdbId !== rdb || !(isRowChange(c) || isColumnAdd(c) || isNewTable(c)))
      continue;
    targets.set(JSON.stringify([c.schemaName, c.tableName]), {
      schema: c.schemaName,
      table: c.tableName,
    });
  }
  for (const [key, target] of targets) {
    const created = changes
      .filter(isNewTable)
      .find(
        (c) => c.schemaName === target.schema && c.tableName === target.table,
      );
    const staged =
      created &&
      stagedTableRows(
        {
          ...target,
          createdTable: {
            id: created.id,
            targetId: created.targetId,
            version: created.version,
          },
        },
        changes,
        ctx,
      );
    const capture = async (snapshot: ReplaySnapshot, source: typeof target) => {
      if (snapshot.replayConflicts.length)
        throw new CommandError("conflict", "The branch row has changed.", 409);
      const rows = await snapshot.scratch
        .unsafe<{ encoded: string }[]>(
          `select pg_catalog.row_to_json(r)::text as encoded from ${relation(source)} r`,
        )
        .signal(signal);
      result.set(key, {
        columns: snapshot.columns.map((c) => ({
          name: c.name,
          type: c.sqlType,
        })),
        rows: rows.map((r) => r.encoded),
      });
    };
    await conn`set local search_path=public,work_system`;
    if (staged) {
      const source = { ...target, schema: staged.physicalSchema };
      await withCreatedRowReplay(
        conn,
        overlay,
        source,
        {},
        staged.steps,
        staged.setup,
        (s) => capture(s, source),
      );
      continue;
    }
    const physical = await resolveBranchTarget(ctx, changes, rdb, target);
    const own = ownTable(changes, rdb, target, physical);
    const sets = branchReplaySets(own);
    const replay = await branchRowReplay(
      ctx,
      { ...own.source, relationOid: physical.oid },
      own.rows,
      undefined,
      sets.added,
      sets.dropped,
      sets.defaulted,
    );
    if (replay.conflicts.length)
      throw new CommandError("conflict", "The branch row has changed.", 409);
    const backfills = await verifyBranchAddBackfills(
      ctx,
      own.source,
      own.adds,
      replay.branchStates,
      "preview",
    );
    const steps = onBranchColumns(replay.steps, own.dropped, own.finals);
    await withRowReplay(
      conn,
      overlay,
      own.source,
      {},
      steps,
      async (s) => {
        if (Number(s.oid) !== physical.oid)
          throw new CommandError("conflict", "The table has changed.", 409);
        await capture(s, own.source);
      },
      undefined,
      prepareBranchReplay(conn, own, steps, signal, {
        backfills,
        rowChanges: own.rows,
      }),
    );
  }
  await conn`set local search_path=public,work_system`;
  return result;
}
