import { randomUUID } from "node:crypto";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import { checkSchema, SqlPolicyError } from "@work-system/db/sql-policy";
import { replaySchemaEdits } from "@work-system/db/table-rename";
import { resolveBranchSchema } from "@work-system/protocol/schema-edit";
import { alterTable } from "@work-system/protocol/table-column-add";
import { setTableComment } from "@work-system/protocol/table-comment";
import { renameColumn, renameTable } from "@work-system/protocol/table-rename";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import {
  type CommentChange,
  isColumnRename,
  isNewTable,
  isRename,
  isSchemaRename,
  isTableComment,
  isTableRename,
  type RenameChange,
  type SchemaRename,
} from "../projects/data-pull-table-create.ts";
import { branchChanges, changesInSchemaChain } from "./branch-changes.ts";
import {
  calculateExternalAlter,
  calculateExternalComment,
  calculateExternalTableRename,
  isExternalRdb,
} from "./external-structure-calculate.ts";
import type { QueryRuntime } from "./query.ts";
import { recordingProofs, tablePreviewProof } from "./recording-moves.ts";
import type { RowOverlay } from "./row-edits.ts";
import {
  activeSchemaIndexNames,
  calculateColumnChange,
  calculateStackedColumnRename,
  calculateStackedComment,
  collectRelatedTableNames,
  columnError,
  isStackableChange,
  previewTableEdit,
  resolveTableTargetId,
} from "./table-column-add.ts";
import { calculateDrop } from "./table-column-drop.ts";

type Target = {
  schema: string;
  table: string;
  column?: string;
  newName?: string;
};
async function observed(
  ctx: CommandContext,
  runtime: QueryRuntime,
  target: Target,
  changes: (CommentChange | RenameChange)[],
  includeCurrent: boolean,
  signal: AbortSignal,
  expectedSchemaOid?: number,
  stackedTableOids?: ReadonlySet<number>,
) {
  try {
    return await runtime.pool.withProductViewer(
      { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
      "member",
      (conn) =>
        replaySchemaEdits(
          conn,
          target.schema,
          changes,
          includeCurrent ? target : undefined,
          expectedSchemaOid,
          stackedTableOids?.size ? { stackedTableOids } : undefined,
        ),
      { signal },
    );
  } catch (error) {
    if (error instanceof OrdinaryDdlGuardError)
      throw new CommandError(
        error.reason === "busy" ? "conflict" : "rdb_unavailable",
        error.message,
        error.reason === "busy" ? 409 : 503,
      );
    if (error instanceof SqlPolicyError)
      throw new CommandError("invalid_input", error.message);
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "sql_setup_required"
    )
      throw new CommandError("sql_setup_required", error.message, 503);
    throw error;
  }
}

export async function inspectTableComments(
  ctx: CommandContext,
  runtime: QueryRuntime,
  signal: AbortSignal,
  changes: (CommentChange | RenameChange)[],
  schemaRenames: readonly SchemaRename[] = [],
  stackedTableOids?: ReadonlySet<number>,
) {
  const conflicts = new Set<string>();
  const bySchema = new Map<
    string,
    { edits: (CommentChange | RenameChange)[]; expectedSchemaOid?: number }
  >();
  const activeSchemas = new Map<string, { physical: string; oid: number }>();
  const renamedAway = new Set<string>();
  const timeline = [...changes, ...schemaRenames].sort((a, b) => a.seq - b.seq);
  for (const item of timeline) {
    if (isSchemaRename(item)) {
      const existing = activeSchemas.get(item.schemaName);
      const physical = existing?.physical ?? item.schemaName;
      if (existing) {
        activeSchemas.delete(item.schemaName);
        activeSchemas.set(item.after.name, existing);
      } else {
        activeSchemas.set(item.after.name, {
          physical: item.schemaName,
          oid: item.before.oid,
        });
      }
      const priorBatch = bySchema.get(physical);
      if (priorBatch && priorBatch.expectedSchemaOid === undefined)
        priorBatch.expectedSchemaOid = item.before.oid;
      renamedAway.delete(item.after.name);
      renamedAway.add(item.schemaName);
      continue;
    }
    if (renamedAway.has(item.schemaName)) {
      conflicts.add(item.id);
      continue;
    }
    const active = activeSchemas.get(item.schemaName);
    const physical = active?.physical ?? item.schemaName;
    const batch = bySchema.get(physical) ?? {
      edits: [],
      expectedSchemaOid: active?.oid,
    };
    if (active && batch.expectedSchemaOid === undefined)
      batch.expectedSchemaOid = active.oid;
    batch.edits.push(item);
    bySchema.set(physical, batch);
  }
  for (const [physical, batch] of bySchema) {
    const first = batch.edits[0];
    if (!first) continue;
    const checked = await observed(
      ctx,
      runtime,
      { schema: physical, table: first.tableName },
      batch.edits,
      false,
      signal,
      batch.expectedSchemaOid,
      stackedTableOids,
    );
    for (const id of checked.conflicts) conflicts.add(id);
  }
  return conflicts;
}

export function registerTableComment(
  registry: Registry,
  activeRuntime: () => QueryRuntime | undefined,
  sqlAvailable: () => Promise<boolean>,
  rowOverlay?: RowOverlay,
) {
  type Input =
    | z.infer<typeof setTableComment.input>
    | (z.infer<typeof renameTable.input> & { column?: string });
  async function calculate(input: Input, ctx: CommandContext) {
    const runtime = activeRuntime();
    const changes = await branchChanges(
      input,
      ctx,
      runtime,
      "write",
      undefined,
      { allowSchemaRename: true },
    );
    try {
      checkSchema(input.schema, false);
    } catch (e) {
      if (e instanceof SqlPolicyError)
        throw new CommandError("invalid_input", e.message);
      throw e;
    }
    if (!(await sqlAvailable()))
      throw new CommandError(
        "sql_setup_required",
        "Database roles are required to run SQL or change the schema.",
        503,
      );
    if (!runtime) {
      throw new CommandError(
        "rdb_unavailable",
        "Database reads are unavailable during maintenance.",
        503,
      );
    }
    const rdbId = ctx.actor.workspaceId;
    const resolved = resolveBranchSchema(changes, rdbId, input.schema);
    if (resolved.status === "dropped")
      throw new CommandError(
        "conflict",
        "This branch renames or deletes the schema.",
        409,
      );
    if (resolved.status === "renamed_away")
      throw new CommandError(
        "not_found",
        "Editable table or column not found.",
        404,
      );
    const schemaChain = changesInSchemaChain(changes, rdbId, resolved);
    if ("newName" in input && input.column !== undefined) {
      const names = collectRelatedTableNames(schemaChain, [input.table]);
      const related = schemaChain.filter(
        (c) =>
          c.rdbId === rdbId &&
          c.op === "structure" &&
          "tableName" in c &&
          !!c.tableName &&
          names.has(c.tableName),
      );
      if (
        related.some(
          (c) => !isTableComment(c) && !isRename(c) && isStackableChange(c),
        ) &&
        related.every((c) => isStackableChange(c) || isTableRename(c))
      )
        return calculateStackedColumnRename(
          ctx,
          { ...input, column: input.column },
          runtime,
          rowOverlay,
          changes,
        );
    }
    if (!("newName" in input)) {
      const names = collectRelatedTableNames(schemaChain, [input.table]);
      const related = schemaChain.filter(
        (c) =>
          c.rdbId === rdbId &&
          c.op === "structure" &&
          "tableName" in c &&
          !!c.tableName &&
          names.has(c.tableName),
      );
      if (
        related.some(
          (c) => !isTableComment(c) && !isRename(c) && isStackableChange(c),
        ) &&
        related.every((c) => isStackableChange(c) || isTableRename(c))
      )
        return calculateStackedComment(
          ctx,
          input,
          runtime,
          rowOverlay,
          changes,
        );
    }
    return runtime.run(randomUUID(), async (signal) => {
      const isTableRenameInput =
        "newName" in input && input.column === undefined;
      const names = collectRelatedTableNames(
        schemaChain,
        isTableRenameInput ? [input.table, input.newName] : [input.table],
      );
      if (isTableRenameInput) {
        if (
          schemaChain.some(
            (c) =>
              c.rdbId === rdbId &&
              isNewTable(c) &&
              c.tableName === input.newName,
          ) ||
          activeSchemaIndexNames(schemaChain).has(input.newName)
        )
          throw new CommandError(
            "conflict",
            "The destination name is already in use.",
            409,
          );
      }
      const prior: (CommentChange | RenameChange)[] = [];
      let hasStackedColumnEdits = false;
      for (const c of schemaChain) {
        if (
          c.rdbId !== rdbId ||
          c.op !== "structure" ||
          !("tableName" in c) ||
          !c.tableName ||
          !names.has(c.tableName)
        )
          continue;
        if (
          isTableRenameInput &&
          isStackableChange(c) &&
          !isTableComment(c) &&
          !isColumnRename(c)
        ) {
          hasStackedColumnEdits = true;
          continue;
        }
        if (!isTableComment(c) && !isRename(c))
          throw new CommandError(
            "conflict",
            "The table definition has changed.",
            409,
          );
        prior.push(c);
      }
      if (isTableRenameInput && hasStackedColumnEdits) {
        const stackedTableOids = new Set(
          changes.flatMap((c) =>
            c.rdbId === rdbId && isStackableChange(c)
              ? [c.before.relationOid]
              : [],
          ),
        );
        const priorTableRenames = prior.filter(isTableRename);
        const { rename, taken, conflicts, schemaMismatch } = await observed(
          ctx,
          runtime,
          { ...input, schema: resolved.physical },
          priorTableRenames,
          true,
          signal,
          resolved.status === "renamed" ? resolved.oid : undefined,
          stackedTableOids,
        );
        if (schemaMismatch || conflicts.length)
          throw new CommandError(
            "conflict",
            "The table definition has changed.",
            409,
          );
        if (taken)
          throw new CommandError(
            "conflict",
            "The destination name is already in use.",
            409,
          );
        if (!rename)
          throw new CommandError(
            "not_found",
            "Editable table or column not found.",
            404,
          );
        if (!rowOverlay)
          throw new CommandError(
            "rdb_unavailable",
            "The isolated writer is unavailable.",
            503,
          );
        try {
          const proposed = await previewTableEdit(
            ctx,
            runtime,
            rowOverlay,
            signal,
            {
              schema: input.schema,
              table: input.table,
              renameTo: input.newName,
            },
            changes,
          );
          const targetId =
            "includeTargetId" in input && input.includeTargetId
              ? resolveTableTargetId(
                  changes,
                  rdbId,
                  input.schema,
                  input.table,
                  proposed.before.relationOid,
                )
              : undefined;
          return {
            changes: [
              {
                op: "structure",
                targetKind: "table",
                schemaName: input.schema,
                tableName: input.table,
                name: input.table,
                rdbId,
                branch: input.branch,
                structureReadAt: proposed.structureReadAt,
                ...(targetId && { targetId }),
                before: proposed.before,
                after: proposed.after,
              },
            ],
          };
        } catch (error) {
          throw columnError(error);
        }
      }
      const { comment, rename, taken, conflicts, schemaMismatch } =
        await observed(
          ctx,
          runtime,
          { ...input, schema: resolved.physical },
          prior,
          true,
          signal,
          resolved.status === "renamed" ? resolved.oid : undefined,
        );
      if (schemaMismatch)
        throw new CommandError(
          "conflict",
          "This schema no longer exists.",
          409,
        );
      if (conflicts.length)
        throw new CommandError(
          "conflict",
          "The table definition has changed.",
          409,
        );
      if (taken)
        throw new CommandError(
          "conflict",
          "The destination name is already in use.",
          409,
        );
      const current = "newName" in input ? rename : comment;
      if (!current)
        throw new CommandError(
          "not_found",
          "Editable table or column not found.",
          404,
        );
      const before = current.state;
      const targetId =
        "includeTargetId" in input && input.includeTargetId
          ? resolveTableTargetId(
              changes,
              rdbId,
              input.schema,
              input.table,
              before.relationOid,
            )
          : undefined;
      return {
        changes: [
          {
            op: "structure",
            targetKind: "table",
            schemaName: input.schema,
            tableName: input.table,
            name: input.table,
            rdbId,
            branch: input.branch,
            structureReadAt: current.at,
            ...(targetId && { targetId }),
            before,
            after:
              "newName" in input
                ? { ...before, name: input.newName }
                : { ...before, description: input.description || null },
          },
        ],
      };
    });
  }
  registry.register(
    setTableComment,
    recordingProofs(async (input, ctx) =>
      setTableComment.output.parse(
        isExternalRdb(ctx, input.rdb)
          ? await calculateExternalComment(ctx, input)
          : await calculate(input, ctx),
      ),
    ),
  );
  registry.register(
    renameTable,
    recordingProofs(async (input, ctx) =>
      renameTable.output.parse(
        isExternalRdb(ctx, input.rdb)
          ? await calculateExternalTableRename(ctx, input)
          : await calculate(input, ctx),
      ),
    ),
  );
  async function calculateAlter(
    input: z.output<typeof alterTable.input>,
    ctx: CommandContext,
  ) {
    return isExternalRdb(ctx, input.rdb)
      ? alterTable.output.parse(await calculateExternalAlter(ctx, input))
      : "dropColumn" in input || "retainValues" in input
        ? alterTable.output.parse(
            await calculateDrop(
              ctx,
              input,
              activeRuntime(),
              sqlAvailable,
              rowOverlay,
            ),
          )
        : "addColumn" in input || "alterColumn" in input
          ? alterTable.output.parse(
              await calculateColumnChange(
                ctx,
                input,
                activeRuntime(),
                rowOverlay,
                sqlAvailable,
              ),
            )
          : renameColumn.output.parse(await calculate(input, ctx));
  }
  const provedAlter = recordingProofs(calculateAlter);
  // A column addition proves its preview itself (calculationProof).
  registry.register(alterTable, async (input, ctx) => {
    if (!("addColumn" in input)) return provedAlter(input, ctx);
    const preview = await calculateAlter(input, ctx);
    if (!input.recordingRunId || !isExternalRdb(ctx, input.rdb)) return preview;
    return {
      ...preview,
      calculationProof: tablePreviewProof(
        ctx,
        input.recordingRunId,
        preview.changes[0],
        "table.alter",
      ),
    };
  });
}
