import { isDeepStrictEqual } from "node:util";
import { getEntity } from "@work-system/protocol/entities";
import type { OriginalRowsPage } from "@work-system/protocol/rdb-structure";
import type { z } from "zod";
import { CommandError, type Registry } from "../../registry.ts";
import { entityChanges, entityViewAt } from "./entities.ts";
import { readEntityRows } from "./entity-linked-rows.ts";
import type { QueryRuntime } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";
import { entityRowThreads } from "./table-comments.ts";

type Detail = z.output<typeof getEntity.output>;
function detailRow({
  values,
  references,
  row_anchor,
}: OriginalRowsPage["rows"][number]) {
  return {
    values,
    ...(references && { references }),
    ...(row_anchor && { row_anchor }),
  };
}

export function registerEntityDetail(
  registry: Registry,
  getRuntime: () => QueryRuntime | undefined,
  overlay?: RowOverlay,
) {
  registry.register(getEntity, async (input, ctx) => {
    if (ctx.pluginSqlView && input.local_changes.length)
      throw new CommandError(
        "invalid_input",
        "This view cannot supply device changes.",
      );
    const runtime = getRuntime();
    const scope = () => entityChanges(input, ctx, runtime, "read");
    const { rdb, changes: branch } = await scope();
    const observed = await entityViewAt(
      ctx,
      rdb,
      input.entity,
      branch,
      input.includeManualLinks,
    );
    const { entity } = observed;
    if (input.entityId && entity.id !== input.entityId)
      throw new CommandError("not_found", "Entity not found.", 404);
    if (input.key.length !== entity.key_columns.length)
      throw new CommandError(
        "invalid_input",
        "Choose one value for each Entity key column in definition order.",
      );
    const result: Detail = {
      entity,
      state: entity.broken ? "broken" : "missing_row",
      row: null,
      linked: [],
      threads: [],
    };
    const read = async (
      schema: string,
      table: string,
      groups: string[][],
      limit: number,
    ) => {
      const page = await readEntityRows(
        {
          ...input,
          schema,
          table,
          limit,
          entityMatch: { groups, key: input.key },
        },
        rdb,
        ctx,
        runtime,
        overlay,
        branch,
      );
      if (page.conflicts?.length)
        throw new CommandError("conflict", "The branch row has changed.", 409);
      return page;
    };
    if (!entity.broken) {
      const page = await read(
        entity.key_schema,
        entity.key_table,
        [entity.key_columns],
        1,
      );
      const row = page.rows[0];
      if (page.row_count > 1)
        throw new CommandError(
          "conflict",
          "The Entity key no longer identifies one row.",
          409,
        );
      if (row) {
        result.state = "ready";
        result.row = detailRow(row);
        const tables = new Map<
          string,
          { schema_name: string; table_name: string; column_groups: string[][] }
        >();
        for (const link of entity.links) {
          const key = JSON.stringify([link.schema_name, link.table_name]);
          const table = tables.get(key) ?? {
            schema_name: link.schema_name,
            table_name: link.table_name,
            column_groups: [],
          };
          table.column_groups.push(link.columns);
          tables.set(key, table);
        }
        for (const table of tables.values()) {
          const linked = await read(
            table.schema_name,
            table.table_name,
            table.column_groups,
            20,
          );
          result.linked.push({
            ...table,
            rows: linked.rows.map(detailRow),
            row_count: linked.row_count,
            count_kind: linked.count_kind,
          });
        }
      }
    }
    if (result.row?.row_anchor)
      result.threads = await entityRowThreads(
        ctx,
        {
          rdb: entity.rdb_id,
          schema: entity.key_schema,
          table: entity.key_table,
        },
        result.row.row_anchor,
        input.excludePrivateThreads,
      );
    const current = await scope();
    if (
      current.rdb !== rdb ||
      !isDeepStrictEqual(current.changes, branch) ||
      !isDeepStrictEqual(
        observed,
        await entityViewAt(
          ctx,
          rdb,
          input.entity,
          current.changes,
          input.includeManualLinks,
        ),
      )
    )
      throw new CommandError(
        "conflict",
        "The Entity or its branch changed. Refresh and retry.",
        409,
      );
    return result;
  });
}
