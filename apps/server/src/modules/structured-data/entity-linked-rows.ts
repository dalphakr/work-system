import { isDeepStrictEqual } from "node:util";
import type { dataChange } from "@work-system/protocol/data-pulls";
import type { entityLink } from "@work-system/protocol/rdb-structure";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { isNewTable } from "../projects/data-pull-table-create.ts";
import { readBranchTableRows } from "./branch-table-rows.ts";
import { entityChanges, entityViewAt } from "./entities.ts";
import { readExternalIssueRows } from "./external-issue-rows.ts";
import { readExternalRows } from "./external-table.ts";
import type { QueryRuntime } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";

type EntityRowsInput = Parameters<typeof readBranchTableRows>[0];

/** Reads Entity key or linked rows on the built-in or an external database.
 * A link on a table that the branch creates (DV-01) reads its staged rows. */
export async function readEntityRows(
  input: EntityRowsInput,
  rdb: string,
  ctx: CommandContext,
  runtime?: QueryRuntime,
  overlay?: RowOverlay,
  changes: readonly z.output<typeof dataChange>[] = [],
) {
  if (rdb === ctx.actor.workspaceId) {
    const create = changes
      .filter(isNewTable)
      .find(
        (c) =>
          c.rdbId === rdb &&
          c.schemaName === input.schema &&
          c.tableName === input.table,
      );
    const createdTable =
      input.createdTable ??
      (create && {
        id: create.id,
        version: create.version,
        targetId: create.targetId,
      });
    return readBranchTableRows(
      { ...input, ...(createdTable && { createdTable }) },
      ctx,
      runtime,
      overlay,
    );
  }
  if (input.branch !== "original")
    return readExternalIssueRows(
      { ...input, branch: input.branch },
      ctx,
      runtime,
      overlay,
    );
  if (input.local_changes.length)
    throw new CommandError(
      "invalid_input",
      "External table reads require the original branch.",
    );
  return {
    ...(await readExternalRows(
      { ...input, branch: "original", local_changes: [] },
      ctx,
    )),
    conflicts: [],
  };
}

export async function readEntityLinkedRows(
  input: EntityRowsInput,
  link: z.output<typeof entityLink>,
  ctx: CommandContext,
  runtime?: QueryRuntime,
  overlay?: RowOverlay,
) {
  if (ctx.pluginSqlView && input.local_changes.length)
    throw new CommandError(
      "invalid_input",
      "This view cannot supply device changes.",
    );
  const missing = () =>
    new CommandError("not_found", "Entity link not found.", 404);
  const scope = () => entityChanges(input, ctx, runtime, "read");
  const { rdb, changes } = await scope();
  // Show all reads the same effective link groups as entity.get, manual links included.
  const observed = await entityViewAt(ctx, rdb, link.entity, changes, true);
  const { entity } = observed;
  if (entity.id !== link.entityId || entity.broken) throw missing();
  if (link.key.length !== entity.key_columns.length)
    throw new CommandError(
      "invalid_input",
      "Choose one value for each Entity key column in definition order.",
    );
  const groups = entity.links
    .filter(
      (row) =>
        row.schema_name === input.schema && row.table_name === input.table,
    )
    .map((row) => row.columns);
  if (!groups.length) throw missing();
  const keyRow = await readEntityRows(
    {
      rdb: input.rdb,
      branch: input.branch,
      local_changes: input.local_changes,
      schema: entity.key_schema,
      table: entity.key_table,
      limit: 1,
      entityMatch: { groups: [entity.key_columns], key: link.key },
    },
    rdb,
    ctx,
    runtime,
    overlay,
    changes,
  );
  if (keyRow.conflicts?.length || keyRow.row_count > 1)
    throw new CommandError(
      "conflict",
      "The Entity key row changed. Refresh and retry.",
      409,
    );
  if (!keyRow.rows.length) throw missing();
  const page = await readEntityRows(
    { ...input, entityMatch: { groups, key: link.key } },
    rdb,
    ctx,
    runtime,
    overlay,
    changes,
  );
  const current = await scope();
  if (
    current.rdb !== rdb ||
    !isDeepStrictEqual(current.changes, changes) ||
    !isDeepStrictEqual(
      observed,
      await entityViewAt(ctx, rdb, link.entity, current.changes, true),
    )
  )
    throw new CommandError(
      "conflict",
      "The Entity or its branch changed. Refresh and retry.",
      409,
    );
  return page;
}
