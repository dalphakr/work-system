import { randomUUID } from "node:crypto";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import { readSchemaOid } from "@work-system/db/schema-edit";
import { observeIndexEdit } from "@work-system/db/table-index";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { resolveBranchSchema } from "@work-system/protocol/schema-edit";
import {
  calculatedTableIndex,
  createIndex,
  dropIndex,
} from "@work-system/protocol/table-index";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  isNewTable,
  isTableRename,
} from "../projects/data-pull-table-create.ts";
import { branchChanges, changesInSchemaChain } from "./branch-changes.ts";
import {
  calculateExternalIndex,
  isExternalRdb,
} from "./external-structure-calculate.ts";
import type { QueryRuntime } from "./query.ts";
import { recordingProofs } from "./recording-moves.ts";
import type { RowOverlay } from "./row-edits.ts";
import {
  activeSchemaIndexNames,
  collectRelatedTableNames,
  columnError,
  isStackableChange,
  previewTableEdit,
  resolveTableTargetId,
} from "./table-column-add.ts";
import { inspect } from "./table-column-drop.ts";

export function registerTableIndexes(
  registry: Registry,
  activeRuntime: () => QueryRuntime | undefined,
  ready: () => Promise<boolean>,
  overlay?: RowOverlay,
) {
  async function calculate(
    input: z.infer<typeof createIndex.input> | z.infer<typeof dropIndex.input>,
    ctx: CommandContext,
  ) {
    if (isExternalRdb(ctx, input.rdb))
      return calculateExternalIndex(ctx, input);
    const runtime = activeRuntime();
    const changes = await branchChanges(
      input,
      ctx,
      runtime,
      "write",
      undefined,
      { allowSchemaRename: true },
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
    const same = schemaChain.filter(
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
    const isCreate = "columns" in input;
    const hasPendingStructure =
      hasRelatedTableRename || same.some((c) => c.op === "structure");
    if (
      !hasRelatedTableRename &&
      hasPendingStructure &&
      same.some((c) => c.op === "structure" && !isStackableChange(c))
    )
      throw new CommandError(
        "conflict",
        "Reconcile the pending table definition first.",
        409,
      );
    if (isCreate) {
      const occupiedRenames = new Set<string>();
      for (const c of schemaChain) {
        if (isNewTable(c) && c.tableName === input.index)
          throw new CommandError(
            "invalid_input",
            "A relation with this name already exists.",
          );
        if (c.rdbId === rdbId && isTableRename(c)) {
          occupiedRenames.delete(c.before.name);
          occupiedRenames.add(c.after.name);
        }
      }
      if (occupiedRenames.has(input.index))
        throw new CommandError(
          "invalid_input",
          "A relation with this name already exists.",
        );
    }
    try {
      const observed = hasPendingStructure
        ? await (() => {
            if (!overlay)
              throw new CommandError(
                "rdb_unavailable",
                "The isolated writer is unavailable.",
                503,
              );
            return runtime.run(randomUUID(), (signal) =>
              previewTableEdit(
                ctx,
                runtime,
                overlay,
                signal,
                isCreate
                  ? {
                      schema: input.schema,
                      table: input.table,
                      index: input.index,
                      columns: input.columns,
                    }
                  : {
                      schema: input.schema,
                      table: input.table,
                      index: input.index,
                    },
                changes,
              ),
            );
          })()
        : await runtime.run(randomUUID(), (signal) =>
            inspect(ctx, runtime, signal, async (c) => {
              if (resolved.status === "renamed") {
                const actualOid = await readSchemaOid(c, resolved.physical);
                if (actualOid !== resolved.oid)
                  throw new OriginalInsertError("conflict");
              }
              return observeIndexEdit(
                c,
                { schema: resolved.physical, table: input.table },
                input.index,
                isCreate ? input.columns : undefined,
              );
            }),
          );
      if (
        isCreate &&
        activeSchemaIndexNames(schemaChain, observed.before.relationOid).has(
          input.index,
        )
      ) {
        throw new CommandError(
          "invalid_input",
          "A relation with this name already exists.",
        );
      }
      if (
        !hasRelatedTableRename &&
        same.some((c) => {
          const oid =
            c.op === "structure"
              ? c.before?.relationOid
              : isRowChange(c)
                ? c.relationOid
                : undefined;
          return oid !== observed.before.relationOid;
        })
      )
        throw new CommandError("conflict", "The table has changed.", 409);
      const targetId = input.includeTargetId
        ? resolveTableTargetId(
            changes,
            rdbId,
            input.schema,
            input.table,
            observed.before.relationOid,
          )
        : undefined;
      return {
        changes: [
          calculatedTableIndex.parse({
            op: "structure",
            targetKind: "table",
            rdbId,
            branch: input.branch,
            schemaName: input.schema,
            tableName: input.table,
            name: input.table,
            ...observed,
            ...(targetId && { targetId }),
          }),
        ] satisfies [z.infer<typeof calculatedTableIndex>],
      };
    } catch (e) {
      throw columnError(e);
    }
  }
  registry.register(createIndex, recordingProofs(calculate));
  registry.register(dropIndex, recordingProofs(calculate));
}
