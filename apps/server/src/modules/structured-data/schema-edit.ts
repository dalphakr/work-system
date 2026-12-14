import { randomUUID } from "node:crypto";
import {
  observeSchemaEdit,
  SchemaContentsError,
  SchemaOwnerError,
} from "@work-system/db/schema-edit";
import { observeTableDrop } from "@work-system/db/table-drop";
import { countDataRows } from "@work-system/protocol/data-row-count";
import {
  dropSchema,
  parsedSchemaRename,
  renameSchema,
  resolveBranchSchema,
  touchesSchema,
  traceSchemaRenames,
} from "@work-system/protocol/schema-edit";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { isSchemaRenameStackable } from "../projects/data-pull-table-create.ts";
import { branchChanges, changesInSchemaChain } from "./branch-changes.ts";
import {
  calculateExternalSchemaDrop,
  calculateExternalSchemaRename,
  isExternalRdb,
} from "./external-structure-calculate.ts";
import type { QueryRuntime } from "./query.ts";
import { recordingProofs } from "./recording-moves.ts";
import { columnError } from "./table-column-add.ts";
import { inspect } from "./table-column-drop.ts";

function editError(e: unknown) {
  if (e instanceof SchemaContentsError || e instanceof SchemaOwnerError)
    return new CommandError("invalid_input", e.message);
  return columnError(e);
}

async function prepareDrop(
  input: z.infer<typeof dropSchema.input>,
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  ready: () => Promise<boolean>,
) {
  const changes = await branchChanges(input, ctx, runtime, "write", undefined, {
    allowSchemaRename: true,
  });
  if (!(await ready()))
    throw new CommandError(
      "sql_setup_required",
      "Database roles are required to run SQL or change the schema.",
      503,
    );
  if (!runtime)
    throw new CommandError(
      "rdb_unavailable",
      "The database is unavailable.",
      503,
    );
  const rdb = ctx.actor.workspaceId;
  const trace = traceSchemaRenames(changes, rdb);
  const resolved = resolveBranchSchema(changes, rdb, input.schema);
  if (
    trace.renameConflict ||
    resolved.status === "dropped" ||
    trace.createdSchemas.has(input.schema)
  )
    throw new CommandError(
      "conflict",
      "This branch already changes the schema.",
      409,
    );
  if (resolved.status === "renamed_away")
    throw new CommandError("not_found", "This schema no longer exists.", 404);
  const ownChain = changesInSchemaChain(changes, rdb, resolved);
  if (ownChain.some((c) => !parsedSchemaRename(c)))
    throw new CommandError(
      "conflict",
      "This branch already changes the schema.",
      409,
    );
  return { changes, runtime, resolved };
}

export function registerSchemaEdits(
  registry: Registry,
  current: () => QueryRuntime | undefined,
  ready: () => Promise<boolean>,
) {
  const calculateSchemaRename = async (
    input: z.output<typeof renameSchema.input>,
    ctx: CommandContext,
  ) => {
    if (isExternalRdb(ctx, input.rdb))
      return calculateExternalSchemaRename(ctx, input);
    try {
      const runtime = current();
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
          "Database roles are required to run SQL or change the schema.",
          503,
        );
      if (!runtime)
        throw new CommandError(
          "rdb_unavailable",
          "The database is unavailable.",
          503,
        );
      const rdb = ctx.actor.workspaceId;
      const trace = traceSchemaRenames(changes, rdb);
      const resolved = resolveBranchSchema(changes, rdb, input.schema);
      const schemaConflict = () =>
        new CommandError(
          "conflict",
          "This branch already changes the schema.",
          409,
        );
      if (
        trace.renameConflict ||
        resolved.status === "dropped" ||
        resolved.status === "renamed_away"
      )
        throw schemaConflict();
      if (
        trace.createdSchemas.has(input.schema) ||
        trace.createdSchemas.has(input.newName) ||
        trace.droppedSchemas.has(input.newName) ||
        trace.currentToState.has(input.newName) ||
        (trace.renamedAway.has(input.newName) &&
          !resolved.chainNames.has(input.newName))
      )
        throw schemaConflict();
      const ownChain = changesInSchemaChain(changes, rdb, resolved);
      const ownSet = new Set(ownChain);
      if (
        ownChain.some(
          (c) => !parsedSchemaRename(c) && !isSchemaRenameStackable(c),
        )
      )
        throw schemaConflict();
      if (
        changes.some(
          (c) =>
            !ownSet.has(c) &&
            touchesSchema(c, rdb, input.newName) &&
            !resolved.chainNames.has(input.newName),
        )
      )
        throw schemaConflict();
      const ignoredOccupiedNames =
        resolved.status === "renamed" &&
        input.newName !== input.schema &&
        resolved.chainNames.has(input.newName)
          ? new Set([input.newName])
          : undefined;
      const observed = await runtime.run(randomUUID(), (signal) =>
        inspect(ctx, runtime, signal, (c) =>
          observeSchemaEdit(c, resolved.physical, input.newName, {
            ignoredOccupiedNames,
          }),
        ),
      );
      if (resolved.status === "renamed" && observed.before.oid !== resolved.oid)
        throw new CommandError(
          "conflict",
          "This schema no longer exists.",
          409,
        );
      return renameSchema.output.parse({
        changes: [
          {
            op: "structure",
            targetKind: "schema",
            rdbId: rdb,
            branch: input.branch,
            schemaName: input.schema,
            name: input.schema,
            structureReadAt: observed.structureReadAt,
            before: { name: input.schema, oid: observed.before.oid },
            after: { name: input.newName, oid: observed.before.oid },
            ...(input.includeTargetId &&
              resolved.status === "renamed" && {
                targetId: resolved.targetId,
              }),
          },
        ],
      });
    } catch (e) {
      throw editError(e);
    }
  };
  registry.register(renameSchema, recordingProofs(calculateSchemaRename));
  const calculateSchemaDrop = async (
    input: z.output<typeof dropSchema.input>,
    ctx: CommandContext,
  ) => {
    if (isExternalRdb(ctx, input.rdb))
      return calculateExternalSchemaDrop(ctx, input);
    try {
      const prepared = await prepareDrop(input, ctx, current(), ready);
      const { resolved } = prepared;
      return await prepared.runtime.run(randomUUID(), (signal) =>
        inspect(ctx, prepared.runtime, signal, async (c) => {
          const observed = await observeSchemaEdit(c, resolved.physical);
          if (
            resolved.status === "renamed" &&
            observed.before.oid !== resolved.oid
          )
            throw new CommandError(
              "conflict",
              "This schema no longer exists.",
              409,
            );
          if (observed.other) throw new SchemaContentsError();
          let budget = 10000 - countDataRows(prepared.changes);
          const base = {
            op: "structure" as const,
            rdbId: ctx.actor.workspaceId,
            branch: input.branch,
            schemaName: input.schema,
          };
          const tables = [];
          for (const table of observed.tables) {
            const drop = await observeTableDrop(
              c,
              { schema: resolved.physical, table },
              Math.max(budget, 0),
              {
                includeIndexes: input.includeTableIndexes === true,
                ...(resolved.status === "renamed" && {
                  recordedSchema: input.schema,
                }),
              },
            );
            if (drop.keptValues.kind === "rows")
              budget -= drop.keptValues.rows.length;
            tables.push({
              ...base,
              targetKind: "table",
              tableName: table,
              name: table,
              ...drop,
            });
          }
          return dropSchema.output.parse({
            changes: [
              ...tables,
              {
                ...base,
                targetKind: "schema",
                name: input.schema,
                structureReadAt: observed.structureReadAt,
                before: { name: input.schema, oid: observed.before.oid },
                after: null,
                ...(input.includeTargetId &&
                  resolved.status === "renamed" && {
                    targetId: resolved.targetId,
                  }),
              },
            ],
          });
        }),
      );
    } catch (e) {
      throw editError(e);
    }
  };
  registry.register(dropSchema, recordingProofs(calculateSchemaDrop));
}
