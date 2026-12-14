// 08 DE-09. CREATE, ALTER and DROP VIEW from the SQL editor and data.execute
// become view definition changes on the member's data branch.
import { randomUUID } from "node:crypto";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import {
  type BranchRelations,
  previewViewDdl,
  ViewPreviewUnsupported,
  type ViewState,
} from "@work-system/db/view-ddl";
import type { dataChange } from "@work-system/protocol/data-pulls";
import {
  executeViewDdl,
  parsedViewChange,
} from "@work-system/protocol/view-ddl";
import type { z } from "zod";
import { CommandError, type Registry } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import {
  isColumnAdd,
  isNewSchema,
  isNewTable,
  isSchemaRename,
  isTableComment,
  isTableIndex,
  parseNewTable,
} from "../projects/data-pull-table-create.ts";
import { branchChanges } from "./branch-changes.ts";
import { type QueryRuntime, queryError } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";

const relationKey = (schema: string, name: string) =>
  JSON.stringify([schema, name]);

/** The relations a view statement can reach, as the data branch has them. */
export function viewBranchRelations(
  changes: readonly z.infer<typeof dataChange>[],
  rdbId: string,
): BranchRelations {
  const schemas = new Set<string>();
  const tables = new Map<string, { name: string; type: string }[]>();
  const addedColumns = new Map<string, { name: string; type: string }[]>();
  const views = new Map<string, ViewState | null>();
  const unsupported = new Set<string>();
  const unsupportedSchemas = new Set<string>();
  for (const c of changes) {
    if (c.rdbId !== rdbId) continue;
    if (c.op !== "structure") continue;
    const view = parsedViewChange(c);
    if (view) {
      if (view.before)
        views.set(relationKey(view.before.schema, view.before.name), null);
      if (view.after)
        views.set(relationKey(view.after.schema, view.after.name), view.after);
      continue;
    }
    if (isNewSchema(c)) {
      schemas.add(c.schemaName);
      continue;
    }
    if (isNewTable(c)) {
      tables.set(
        relationKey(c.schemaName, c.tableName),
        parseNewTable(c).definition.columns.map(({ name, type }) => ({
          name,
          type,
        })),
      );
      continue;
    }
    if (isColumnAdd(c)) {
      const key = relationKey(c.schemaName, c.tableName);
      const column = {
        name: c.after.column.name,
        type: c.after.column.type,
      };
      const created = tables.get(key);
      if (created) created.push(column);
      else addedColumns.set(key, [...(addedColumns.get(key) ?? []), column]);
      continue;
    }
    if (isTableComment(c) || isTableIndex(c)) continue;
    if (c.targetKind === "schema") {
      unsupportedSchemas.add(c.schemaName);
      if (isSchemaRename(c)) unsupportedSchemas.add(c.after.name);
      continue;
    }
    unsupported.add(relationKey(c.schemaName, c.tableName ?? c.name));
    const renamed =
      c.after && typeof c.after.name === "string" ? c.after.name : undefined;
    if (renamed) unsupported.add(relationKey(c.schemaName, renamed));
  }
  return {
    schemas,
    tables,
    addedColumns,
    views,
    unsupported,
    unsupportedSchemas,
  };
}

export function registerViewDdl(
  registry: Registry,
  current: () => QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  sqlAvailable: () => Promise<boolean>,
) {
  registry.register(executeViewDdl, async (input, ctx) => {
    const runtime = current();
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
    try {
      const result = await runtime.run(randomUUID(), (signal) =>
        runtime.pool.withProductViewer(
          {
            db: ctx.db,
            actor: ctx.actor,
            sessionId: currentRequest().sessionId,
          },
          "member",
          (conn) =>
            previewViewDdl(
              conn,
              overlay,
              viewBranchRelations(changes, ctx.actor.workspaceId),
              input.sql,
            ),
          { signal },
        ),
      );
      return executeViewDdl.output.parse({
        changes: result.changes.map(({ before, after }) => {
          const identity = before ?? after;
          return {
            op: "structure",
            targetKind: "table",
            rdbId: ctx.actor.workspaceId,
            branch: input.branch,
            schemaName: identity?.schema,
            tableName: identity?.name,
            name: identity?.name,
            structureReadAt: result.structureReadAt,
            before,
            after,
          };
        }),
      });
    } catch (caught) {
      const error = queryError(caught);
      if (error instanceof CommandError) throw error;
      if (error instanceof ViewPreviewUnsupported)
        throw new CommandError("invalid_input", error.message);
      if (error instanceof OriginalInsertError)
        throw new CommandError(
          error.code,
          error.message,
          error.code === "conflict" ? 409 : 503,
        );
      if (
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string" &&
        /^[0-9A-Z]{5}$/.test(error.code)
      )
        throw new CommandError("sql_error", error.message, 400, {
          sqlstate: error.code,
          statement_index: 1,
          line: 1,
        });
      throw error;
    }
  });
}
