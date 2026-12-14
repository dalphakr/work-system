import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import { readSchemaOid } from "@work-system/db/schema-edit";
import {
  observeTableDrop,
  observeTableRestore,
} from "@work-system/db/table-drop";
import { countDataRows } from "@work-system/protocol/data-row-count";
import {
  parsedSchemaRename,
  resolveBranchSchema,
  traceSchemaRenames,
} from "@work-system/protocol/schema-edit";
import {
  calculatedTableDrop,
  calculatedTableRestore,
  dropTable,
  supersededByTableDrop,
} from "@work-system/protocol/table-drop";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  isTableDrop,
  isTableRename,
  type TableDrop,
  type TableRestore,
} from "../projects/data-pull-table-create.ts";
import { branchChanges, changesInSchemaChain } from "./branch-changes.ts";
import {
  calculateExternalTableDrop,
  isExternalRdb,
} from "./external-structure-calculate.ts";
import type { QueryRuntime } from "./query.ts";
import { recordingProofs } from "./recording-moves.ts";
import { columnError } from "./table-column-add.ts";
import { historicalChangeEntry, inspect } from "./table-column-drop.ts";

export function registerTableDrop(
  registry: Registry,
  activeRuntime: () => QueryRuntime | undefined,
  ready: () => Promise<boolean>,
) {
  const calculateTableDrop = async (
    input: z.output<typeof dropTable.input>,
    ctx: CommandContext,
  ): Promise<z.output<typeof dropTable.output>> => {
    if (isExternalRdb(ctx, input.rdb))
      return calculateExternalTableDrop(ctx, input);
    const runtime = activeRuntime();
    const changes = await branchChanges(
      input,
      ctx,
      runtime,
      "write",
      undefined,
      {
        allowSchemaRename: true,
      },
    );
    if (!(await ready()))
      throw new CommandError(
        "sql_setup_required",
        "Database roles are required.",
        503,
      );
    if (!runtime)
      throw new CommandError(
        "rdb_unavailable",
        "The database is unavailable.",
        503,
      );
    try {
      const rdb = ctx.actor.workspaceId;
      const trace = traceSchemaRenames(changes, rdb);
      if (trace.renameConflict)
        throw new CommandError(
          "conflict",
          "This branch already changes the schema.",
          409,
        );
      const resolved = resolveBranchSchema(changes, rdb, input.schema);
      if (resolved.status === "dropped")
        throw new CommandError(
          "conflict",
          "This branch renames or deletes the schema.",
          409,
        );
      if (resolved.status === "renamed_away")
        throw new CommandError(
          "not_found",
          "This schema no longer exists.",
          404,
        );
      const schemaChain = changesInSchemaChain(changes, rdb, resolved);
      return await runtime.run(randomUUID(), (signal) =>
        inspect(ctx, runtime, signal, async (c) => {
          if (resolved.status === "renamed") {
            const actualOid = await readSchemaOid(c, resolved.physical);
            if (actualOid !== resolved.oid)
              throw new OriginalInsertError(
                "conflict",
                "This schema no longer exists.",
              );
          }
          const same = schemaChain.filter(
            (v) =>
              "tableName" in v &&
              (v.tableName === input.table ||
                (isTableRename(v) && v.after.name === input.table)),
          );
          if (same.some((v) => v.op === "structure"))
            throw new CommandError(
              "conflict",
              "Reconcile the pending table definition before removing it.",
              409,
            );
          const replaced = new Set(same.map((v) => v.id));
          const observed = await observeTableDrop(
            c,
            { schema: resolved.physical, table: input.table },
            10000 - countDataRows(changes.filter((v) => !replaced.has(v.id))),
            {
              includeIndexes: input.includeTableIndexes === true,
              ...(resolved.status === "renamed" && {
                recordedSchema: input.schema,
              }),
            },
          );
          const binding = {
            rdbId: rdb,
            schemaName: input.schema,
            tableName: input.table,
            relationOid: observed.before.relationOid,
          };
          if (!same.every((v) => supersededByTableDrop(v, binding)))
            throw new OriginalInsertError("conflict");
          return {
            changes: [
              calculatedTableDrop.parse({
                op: "structure",
                targetKind: "table",
                rdbId: binding.rdbId,
                branch: input.branch,
                schemaName: input.schema,
                tableName: input.table,
                name: input.table,
                ...observed,
                ...(input.includeTargetId &&
                  same.length && { targetId: same[0]?.targetId }),
              }),
            ],
          };
        }),
      );
    } catch (e) {
      throw columnError(e);
    }
  };
  registry.register(dropTable, recordingProofs(calculateTableDrop));
}

// This marker is produced in applied History only. Proposal validators stay
// strict so an uploader cannot turn a new table into a tracked table.
export function appliedTableDrop(
  change: Parameters<typeof isTableDrop>[0],
): TableDrop | undefined {
  if (isTableDrop(change)) return change;
  if (change.op !== "structure" || change.before?.verifiedRowTracking !== true)
    return;
  const { verifiedRowTracking: _, ...before } = change.before;
  const proposal = { ...change, before };
  return isTableDrop(proposal) ? proposal : undefined;
}

export async function historicalTableDropInfo(
  ctx: CommandContext,
  c: TableRestore,
) {
  const { change: source, all } = await historicalChangeEntry(
    ctx,
    c,
    c.before.historyId,
    c.before.changeId,
  );
  const proposal = appliedTableDrop(source);
  if (proposal?.keptValues.kind !== "rows")
    throw new OriginalInsertError("conflict");
  let expectedSchemaOid: number | undefined;
  if (proposal.schemaName !== c.schemaName) {
    let current = proposal.schemaName;
    for (const step of all) {
      if (step.rdbId !== c.rdbId) continue;
      const ren = parsedSchemaRename(step);
      if (ren && ren.schemaName === current) {
        current = ren.after.name;
        expectedSchemaOid = ren.after.oid;
      }
    }
  }
  return {
    proposal,
    sourceSchema: proposal.schemaName,
    expectedSchemaOid,
  };
}

export async function historicalTableDrop(
  ctx: CommandContext,
  c: TableRestore,
) {
  return (await historicalTableDropInfo(ctx, c)).proposal;
}
export async function calculateTableRestore(
  ctx: CommandContext,
  runtime: QueryRuntime,
  signal: AbortSignal,
  branch: string,
  c: TableDrop,
  id: string,
  targetSchema?: string,
  expectedSchemaOid?: number,
) {
  const t = { schema: targetSchema ?? c.schemaName, table: c.tableName };
  const observed = await inspect(ctx, runtime, signal, (conn) =>
    observeTableRestore(
      conn,
      t,
      c,
      id,
      c.id,
      expectedSchemaOid !== undefined ? { expectedSchemaOid } : undefined,
    ),
  );
  return calculatedTableRestore.parse({
    op: "structure",
    targetKind: "table",
    branch,
    rdbId: c.rdbId,
    name: c.name,
    tableName: t.table,
    schemaName: t.schema,
    ...observed,
  });
}
export async function checkTableRetention(
  ctx: CommandContext,
  runtime: QueryRuntime,
  signal: AbortSignal,
  c: TableDrop | TableRestore,
  budget: number,
  options?: { physicalSchema?: string; expectedSchemaOid?: number },
) {
  const t = {
    schema: options?.physicalSchema ?? c.schemaName,
    table: c.tableName,
  };
  try {
    if (isTableDrop(c)) {
      const current = await inspect(ctx, runtime, signal, async (conn) => {
        if (options?.expectedSchemaOid !== undefined) {
          const actualOid = await readSchemaOid(conn, t.schema);
          if (actualOid !== options.expectedSchemaOid)
            throw new OriginalInsertError("conflict");
        }
        return observeTableDrop(conn, t, budget, {
          includeIndexes: !!c.before.definition.indexes,
          ...(options?.physicalSchema &&
            options.physicalSchema !== c.schemaName && {
              recordedSchema: c.schemaName,
            }),
        });
      });
      return (
        equal(current.before, c.before) &&
        equal(current.keptValues, c.keptValues)
      );
    }
    const { proposal: source, expectedSchemaOid } =
      await historicalTableDropInfo(ctx, c);
    const current = await inspect(ctx, runtime, signal, (conn) =>
      observeTableRestore(
        conn,
        t,
        source,
        c.before.historyId,
        c.before.changeId,
        expectedSchemaOid !== undefined ? { expectedSchemaOid } : undefined,
      ),
    );
    return equal(current.before, c.before) && equal(current.after, c.after);
  } catch (e) {
    const err = columnError(e);
    if (
      err instanceof CommandError &&
      ["conflict", "invalid_input"].includes(err.code)
    )
      return false;
    throw err;
  }
}
