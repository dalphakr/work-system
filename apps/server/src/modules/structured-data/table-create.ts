import { randomUUID } from "node:crypto";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import { checkSchema, SqlPolicyError } from "@work-system/db/sql-policy";
import {
  type NewTable,
  type OverlaySchemaResolution,
  previewTableCreate,
} from "@work-system/db/table-create-preview";
import {
  resolveBranchSchema,
  traceSchemaRenames,
} from "@work-system/protocol/schema-edit";
import {
  calculatedTableCreate,
  createTable,
} from "@work-system/protocol/table-create";
import type { z } from "zod";
import { CommandError, type Registry } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import {
  isColumnAdd,
  isColumnAlteration,
  isColumnDrop,
  isColumnNarrow,
  isColumnRename,
  isIndexCreate,
  isIndexDrop,
  isNewSchema,
  isSchemaRename,
  isSchemaRenameStackable,
  isTableComment,
  isTableDrop,
  isTableRename,
  schemaParentsInOrder,
} from "../projects/data-pull-table-create.ts";
import { branchChanges } from "./branch-changes.ts";
import {
  calculateExternalTableCreate,
  isExternalRdb,
} from "./external-structure-calculate.ts";
import type { QueryRuntime } from "./query.ts";
import { tablePreviewProof } from "./recording-moves.ts";
import { moveRowCount } from "./row-change-limit.ts";
import type { RowOverlay } from "./row-edits.ts";

function makeOverlayResolver(
  activeSchemas: ReadonlyMap<string, { physical: string; oid: number }>,
  renamedAway: ReadonlySet<string>,
  droppedSchemas: ReadonlySet<string>,
): (schema: string) => OverlaySchemaResolution {
  const activeCopy = new Map(activeSchemas);
  const awayCopy = new Set(renamedAway);
  const droppedCopy = new Set(droppedSchemas);
  return (schema: string) => {
    if (droppedCopy.has(schema))
      throw new SqlPolicyError("This branch renames or deletes the schema.");
    if (awayCopy.has(schema))
      throw new SqlPolicyError("This schema no longer exists.");
    const active = activeCopy.get(schema);
    return active
      ? { physical: active.physical, expectedOid: active.oid }
      : { physical: schema };
  };
}

export function registerTableCreate(
  registry: Registry,
  current: () => QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  sqlAvailable: () => Promise<boolean>,
) {
  registry.register(createTable, async (input, ctx) => {
    const proved = (preview: z.output<typeof createTable.output>) =>
      input.recordingRunId
        ? {
            ...preview,
            calculationProof: tablePreviewProof(
              ctx,
              input.recordingRunId,
              preview.changes[0],
            ),
          }
        : preview;
    if (isExternalRdb(ctx, input.rdb))
      return proved(await calculateExternalTableCreate(ctx, input));
    const runtime = current();
    // First verify the RDB and branch. DB-14 has its own reserved-schema error.
    const changes = await branchChanges(
      {
        rdb: input.rdb,
        branch: input.branch,
        local_changes: input.local_changes,
      },
      ctx,
      runtime,
      "write",
      undefined,
      { allowSchemaRename: true },
    );
    try {
      checkSchema(input.schema, false);
      if (!runtime || !overlay) {
        if (!(await sqlAvailable()))
          throw new CommandError(
            "sql_setup_required",
            "Database roles are required to run SQL or change the schema.",
            503,
          );
        throw new CommandError(
          "rdb_unavailable",
          "The isolated writer is unavailable.",
          503,
        );
      }
      moveRowCount(changes, 0);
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
      for (const col of input.columns) {
        const ref = col.references;
        if (!ref || ref.schema === "work_system") continue;
        const refResolved = resolveBranchSchema(changes, rdb, ref.schema);
        if (refResolved.status === "dropped")
          throw new CommandError(
            "conflict",
            "This branch renames or deletes the schema.",
            409,
          );
        if (refResolved.status === "renamed_away")
          throw new CommandError(
            "not_found",
            "This schema no longer exists.",
            404,
          );
      }
      const prior: NewTable[] = [];
      const parent = schemaParentsInOrder(changes).get(input.schema);
      const activeSchemas = new Map<
        string,
        { physical: string; oid: number }
      >();
      const renamedAway = new Set<string>();
      const droppedSchemas = new Set<string>();
      const droppedTables = new Set<string>();
      const occupiedNames = new Set<string>();
      const modifiedTables = new Set<string>();
      const physicalFor = (schema: string) =>
        activeSchemas.get(schema)?.physical ?? schema;
      for (const c of changes) {
        if (c.rdbId !== rdb || c.op !== "structure") continue;
        if (isNewSchema(c)) continue;
        if (isSchemaRename(c)) {
          const existing = activeSchemas.get(c.schemaName);
          if (existing) {
            activeSchemas.delete(c.schemaName);
            activeSchemas.set(c.after.name, existing);
          } else {
            activeSchemas.set(c.after.name, {
              physical: c.schemaName,
              oid: c.before.oid,
            });
          }
          renamedAway.delete(c.after.name);
          renamedAway.add(c.schemaName);
          continue;
        }
        const definition = calculatedTableCreate.shape.after.safeParse(c.after);
        if (
          c.targetKind === "table" &&
          c.before === null &&
          definition.success &&
          definition.data.name === c.tableName &&
          c.name === c.tableName
        ) {
          prior.push({
            schema: c.schemaName,
            definition: definition.data,
            proposedSchema: !!definition.data.createdSchema,
            overlayResolve: makeOverlayResolver(
              activeSchemas,
              renamedAway,
              droppedSchemas,
            ),
            overlayDroppedTables: new Set(droppedTables),
            overlayOccupiedNames: new Set(occupiedNames),
          });
          continue;
        }
        if (isSchemaRenameStackable(c) && "tableName" in c && c.tableName) {
          const phys = physicalFor(c.schemaName);
          if (isTableDrop(c)) {
            droppedTables.add(JSON.stringify([phys, c.tableName]));
          } else if (isTableRename(c)) {
            occupiedNames.add(JSON.stringify([phys, c.after.name]));
            modifiedTables.add(JSON.stringify([phys, c.tableName]));
            modifiedTables.add(JSON.stringify([phys, c.after.name]));
          } else if (isIndexCreate(c)) {
            occupiedNames.add(JSON.stringify([phys, c.after.index.name]));
          } else if (isIndexDrop(c)) {
            occupiedNames.delete(JSON.stringify([phys, c.before.index.name]));
          } else if (
            isColumnAdd(c) ||
            isColumnAlteration(c) ||
            isColumnDrop(c) ||
            isColumnRename(c) ||
            isColumnNarrow(c)
          ) {
            modifiedTables.add(JSON.stringify([phys, c.tableName]));
          } else if (isTableComment(c)) {
            // Comments do not alter relation names or column keys.
          }
          continue;
        }
        throw new CommandError(
          "invalid_input",
          "This branch's structure changes cannot be previewed yet.",
        );
      }
      for (const col of input.columns) {
        const ref = col.references;
        if (!ref || ref.schema === "work_system") continue;
        const refPhys = physicalFor(ref.schema);
        if (modifiedTables.has(JSON.stringify([refPhys, ref.table])))
          throw new CommandError(
            "invalid_input",
            "This branch's structure changes cannot be previewed yet.",
          );
      }
      const proposedResolver = makeOverlayResolver(
        activeSchemas,
        renamedAway,
        droppedSchemas,
      );
      const result = await runtime.run(randomUUID(), (signal) =>
        runtime.pool.withProductViewer(
          {
            db: ctx.db,
            actor: ctx.actor,
            sessionId: currentRequest().sessionId,
          },
          "member",
          (conn) =>
            previewTableCreate(
              conn,
              overlay,
              {
                schema: input.schema,
                proposedSchema: !!parent,
                definition: {
                  name: input.table,
                  description: input.description,
                  columns: input.columns,
                  ...(input.indexes && { indexes: input.indexes }),
                },
                overlayResolve: proposedResolver,
                overlayDroppedTables: droppedTables,
                overlayOccupiedNames: occupiedNames,
              },
              prior,
            ),
          { signal },
        ),
      );
      const preview = createTable.output.parse({
        changes: [
          {
            op: "structure",
            targetKind: "table",
            rdbId: ctx.actor.workspaceId,
            branch: input.branch,
            schemaName: input.schema,
            tableName: input.table,
            name: input.table,
            before: null,
            ...result,
            after: {
              ...result.after,
              ...(parent && {
                createdSchema: {
                  id: parent.id,
                  version: parent.version,
                  targetId: parent.targetId,
                },
              }),
            },
          },
        ],
      });
      return proved(preview);
    } catch (error) {
      if (error instanceof CommandError) throw error;
      if (error instanceof OriginalInsertError)
        throw new CommandError(
          error.code,
          error.message,
          error.code === "conflict"
            ? 409
            : error.code === "forbidden"
              ? 403
              : 503,
        );
      if (error instanceof SqlPolicyError)
        throw new CommandError("invalid_input", error.message);
      if (error instanceof OrdinaryDdlGuardError)
        throw new CommandError(
          error.reason === "busy" ? "conflict" : "rdb_unavailable",
          error.message,
          error.reason === "busy" ? 409 : 503,
        );
      if (error instanceof Error && "code" in error) {
        if (error.code === "sql_setup_required")
          throw new CommandError("sql_setup_required", error.message, 503);
        if (typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code))
          throw new CommandError("invalid_input", error.message);
      }
      throw error;
    }
  });
}
