import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import { withCheckedOrdinaryDdlRead } from "@work-system/db/ordinary-ddl-read";
import { dataPullHistory } from "@work-system/db/schema/data-pulls";
import { readSchemaOid } from "@work-system/db/schema-edit";
import {
  narrowColumn,
  observeColumnDrop,
  observeColumnRestore,
} from "@work-system/db/table-column-drop";
import { dataChange } from "@work-system/protocol/data-pulls";
import { countDataRows } from "@work-system/protocol/data-row-count";
import {
  resolveBranchSchema,
  schemaAtRenameEnd,
} from "@work-system/protocol/schema-edit";
import {
  calculatedColumnDrop,
  calculatedColumnNarrow,
  calculatedColumnRestore,
  calculatedNarrowRestore,
  type dropColumnInput,
  type narrowColumnInput,
  supersededByColumnDrop,
} from "@work-system/protocol/table-column-drop";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { requireThread } from "../conversations/access.ts";
import {
  type AppliedColumnNarrow,
  type ColumnDrop,
  type ColumnNarrow,
  type ColumnRestore,
  isAppliedNarrow,
  isColumnDrop,
  isColumnNarrow,
  isTableRename,
  type NarrowRestore,
} from "../projects/data-pull-table-create.ts";
import { branchChanges, changesInSchemaChain } from "./branch-changes.ts";
import type { QueryRuntime } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";
import {
  collectRelatedTableNames,
  columnError,
  isStackableChange,
  previewTableEdit,
  resolveTableTargetId,
} from "./table-column-add.ts";

export async function historicalChangeEntry(
  ctx: CommandContext,
  t: { rdbId: string; schemaName: string; tableName: string },
  historyId: string,
  changeId: string,
) {
  const [history] = await ctx.db
    .select()
    .from(dataPullHistory)
    .where(
      and(
        eq(dataPullHistory.id, historyId),
        eq(dataPullHistory.rdbId, t.rdbId),
      ),
    );
  if (history?.pullId) await requireThread(ctx, history.pullId);
  const all = history
    ? z
        .array(dataChange)
        .parse(history.changes)
        .sort((a, b) => a.seq - b.seq)
    : [];
  const drop = all.find((c) => c.id === changeId);
  if (
    !drop ||
    !("schemaName" in drop) ||
    !("tableName" in drop) ||
    drop.rdbId !== t.rdbId ||
    (drop.schemaName !== t.schemaName &&
      schemaAtRenameEnd(all, t.rdbId, drop.schemaName) !== t.schemaName) ||
    drop.tableName !== t.tableName
  )
    throw new OriginalInsertError("conflict");
  return { change: drop, all };
}
export async function historicalChange(
  ctx: CommandContext,
  t: { rdbId: string; schemaName: string; tableName: string },
  historyId: string,
  changeId: string,
) {
  return (await historicalChangeEntry(ctx, t, historyId, changeId)).change;
}
export async function historicalDrop(
  ctx: CommandContext,
  t: { rdbId: string; schemaName: string; tableName: string },
  historyId: string,
  changeId: string,
) {
  const drop = await historicalChange(ctx, t, historyId, changeId);
  if (
    !(isColumnDrop(drop) || isAppliedNarrow(drop)) ||
    drop.keptValues.kind !== "rows"
  )
    throw new OriginalInsertError("conflict");
  return drop;
}
export function inspect<T>(
  ctx: CommandContext,
  runtime: QueryRuntime,
  signal: AbortSignal,
  work: (conn: Parameters<typeof observeColumnDrop>[0]) => Promise<T>,
) {
  return runtime.pool.withProductViewer(
    { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
    ctx.pluginSqlView ?? "member",
    (conn) =>
      withCheckedOrdinaryDdlRead(conn, "select 1", async (c) => {
        await c`set local search_path=pg_catalog,pg_temp`;
        return work(c);
      }),
    { signal },
  );
}
export async function calculateDrop(
  ctx: CommandContext,
  input: z.infer<typeof dropColumnInput> | z.infer<typeof narrowColumnInput>,
  runtime: QueryRuntime | undefined,
  ready: () => Promise<boolean>,
  overlay?: RowOverlay,
) {
  const column = "dropColumn" in input ? input.dropColumn : input.column;
  const isDrop = "dropColumn" in input;
  const changes = await branchChanges(input, ctx, runtime, "write", undefined, {
    allowSchemaRename: true,
  });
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
    const rdbId = ctx.actor.workspaceId;
    const resolved = resolveBranchSchema(changes, rdbId, input.schema);
    if (resolved.status === "dropped")
      throw new CommandError(
        "conflict",
        "This branch renames or deletes the schema.",
        409,
      );
    if (resolved.status === "renamed_away")
      throw new CommandError("not_found", "This schema no longer exists.", 404);
    const schemaChain = changesInSchemaChain(changes, rdbId, resolved);
    const relatedNames = collectRelatedTableNames(schemaChain, [input.table]);
    const exactTable = schemaChain.filter(
      (c) =>
        "tableName" in c &&
        (c.tableName === input.table ||
          (isTableRename(c) && c.after.name === input.table)),
    );
    const hasRelatedTableRename = schemaChain.some(
      (c) =>
        c.rdbId === rdbId &&
        isTableRename(c) &&
        (relatedNames.has(c.before.name) || relatedNames.has(c.after.name)),
    );
    const hasStackableStructure =
      hasRelatedTableRename ||
      exactTable.some((c) => c.op === "structure" && isStackableChange(c));
    const structureOid = exactTable.find(
      (c) =>
        c.op === "structure" &&
        c.before &&
        typeof c.before === "object" &&
        "relationOid" in c.before &&
        typeof c.before.relationOid === "number",
    );
    const oid =
      exactTable.find((c) => c.op === "update")?.relationOid ??
      (structureOid?.op === "structure" &&
      structureOid.before &&
      "relationOid" in structureOid.before &&
      typeof structureOid.before.relationOid === "number"
        ? structureOid.before.relationOid
        : undefined);
    const target = {
      rdbId,
      schemaName: input.schema,
      tableName: input.table,
      column,
      relationOid: oid ?? 0,
    };
    if (
      !hasRelatedTableRename &&
      exactTable.some(
        (c) =>
          !(
            (isDrop && supersededByColumnDrop(c, target)) ||
            (c.op === "structure" && isStackableChange(c))
          ),
      )
    )
      throw new CommandError(
        "conflict",
        "The pending table changes must be reconciled first.",
        409,
      );
    const { observed, targetId } =
      hasStackableStructure || !isDrop
        ? await (async () => {
            if (!overlay)
              throw new CommandError(
                "rdb_unavailable",
                "The isolated writer is unavailable.",
                503,
              );
            const keptChanges =
              isDrop && !hasRelatedTableRename
                ? changes.filter((c) => !supersededByColumnDrop(c, target))
                : changes;
            const budget = 10000 - countDataRows(keptChanges);
            const observed = await runtime.run(randomUUID(), async (signal) =>
              isDrop
                ? await previewTableEdit(
                    ctx,
                    runtime,
                    overlay,
                    signal,
                    {
                      schema: input.schema,
                      table: input.table,
                      dropColumn: input.dropColumn,
                      budget,
                    },
                    keptChanges,
                  )
                : await previewTableEdit(
                    ctx,
                    runtime,
                    overlay,
                    signal,
                    {
                      schema: input.schema,
                      table: input.table,
                      column: input.column,
                      narrowType: input.alterColumn.type,
                      budget,
                    },
                    keptChanges,
                  ),
            );
            if (
              !hasRelatedTableRename &&
              oid &&
              observed.before.relationOid !== oid
            )
              throw new OriginalInsertError("conflict");
            const targetId = input.includeTargetId
              ? resolveTableTargetId(
                  changes,
                  rdbId,
                  input.schema,
                  input.table,
                  observed.before.relationOid,
                )
              : undefined;
            return { observed, targetId };
          })()
        : await runtime.run(randomUUID(), (signal) =>
            inspect(ctx, runtime, signal, async (conn) => {
              if (resolved.status === "renamed") {
                const actualOid = await readSchemaOid(conn, resolved.physical);
                if (actualOid !== resolved.oid)
                  throw new OriginalInsertError("conflict");
              }
              const observed = await observeColumnDrop(
                conn,
                { schema: resolved.physical, table: input.table },
                column,
                10000 -
                  countDataRows(
                    changes.filter((c) => !supersededByColumnDrop(c, target)),
                  ),
                { recordedSchema: input.schema },
              );
              if (oid && observed.before.relationOid !== oid)
                throw new OriginalInsertError("conflict");
              return {
                observed,
                targetId: input.includeTargetId
                  ? resolveTableTargetId(
                      changes,
                      rdbId,
                      input.schema,
                      input.table,
                      observed.before.relationOid,
                    )
                  : undefined,
              };
            }),
          );
    return {
      changes: [
        ("retainValues" in input
          ? calculatedColumnNarrow
          : calculatedColumnDrop
        ).parse({
          op: "structure",
          targetKind: "table",
          rdbId: ctx.actor.workspaceId,
          branch: input.branch,
          schemaName: input.schema,
          tableName: input.table,
          name: input.table,
          ...observed,
          ...(targetId && { targetId }),
        }),
      ],
    };
  } catch (e) {
    throw columnError(e);
  }
}
export async function calculateRestore(
  ctx: CommandContext,
  runtime: QueryRuntime,
  signal: AbortSignal,
  branch: string,
  drop: ColumnDrop | AppliedColumnNarrow,
  id: string,
  targetSchema?: string,
) {
  const schemaName = targetSchema ?? drop.schemaName;
  const observed = await inspect(ctx, runtime, signal, (c) =>
    observeColumnRestore(
      c,
      { schema: schemaName, table: drop.tableName },
      drop,
      id,
      drop.id,
    ),
  );
  return (
    isAppliedNarrow(drop) ? calculatedNarrowRestore : calculatedColumnRestore
  ).parse({
    op: "structure",
    targetKind: "table",
    rdbId: drop.rdbId,
    branch,
    schemaName,
    tableName: drop.tableName,
    name: drop.name,
    ...observed,
  });
}
export async function checkRetention(
  ctx: CommandContext,
  runtime: QueryRuntime,
  signal: AbortSignal,
  c: ColumnDrop | ColumnRestore | ColumnNarrow | NarrowRestore,
  remaining: number,
  options?: { physicalSchema?: string; expectedSchemaOid?: number },
) {
  const t = {
    schema: options?.physicalSchema ?? c.schemaName,
    table: c.tableName,
  };
  try {
    if (isColumnDrop(c) || isColumnNarrow(c)) {
      const observed = await inspect(ctx, runtime, signal, async (conn) => {
        if (options?.expectedSchemaOid !== undefined) {
          const actualOid = await readSchemaOid(conn, t.schema);
          if (actualOid !== options.expectedSchemaOid)
            throw new OriginalInsertError("conflict");
        }
        return observeColumnDrop(conn, t, c.before.column.name, remaining, {
          recordedSchema: c.schemaName,
          allowRetainedIndexes: isColumnNarrow(c),
        });
      });
      const checked = isColumnNarrow(c)
        ? narrowColumn(observed, c.after.column.type)
        : observed;
      return (
        equal(checked.before, c.before) &&
        equal(checked.after, c.after) &&
        equal(observed.keptValues, c.keptValues)
      );
    }
    const { historyId, changeId } = c.before;
    const drop = await historicalDrop(ctx, c, historyId, changeId);
    const observed = await inspect(ctx, runtime, signal, (conn) =>
      observeColumnRestore(conn, t, drop, historyId, changeId),
    );
    return equal(observed.before, c.before) && equal(observed.after, c.after);
  } catch (e) {
    const error = columnError(e);
    if (
      error instanceof CommandError &&
      ["conflict", "invalid_input"].includes(error.code)
    )
      return false;
    throw error;
  }
}
