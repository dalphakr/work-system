import { withReplayMetricReader } from "@work-system/db/consume-member-query";
import { withCreatedRowReplay } from "@work-system/db/row-preview";
import type { dataChange } from "@work-system/protocol/data-pulls";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { isNewTable } from "../projects/data-pull-table-create.ts";
import { stagedTableRows } from "./created-table-rows.ts";
import { type QueryRuntime, queryKey } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";

export async function readCreatedTables(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  changes: z.infer<typeof dataChange>[],
  branch: string,
  id: string,
  sql: string,
  limit: number,
  forInsert: boolean,
) {
  const tables = changes.filter(isNewTable);
  const last = tables.at(-1);
  if (!last) throw new Error("Missing table creation.");
  const target = { schema: last.schemaName, table: last.tableName };
  const staged = stagedTableRows(
    {
      ...target,
      branch,
      createdTable: {
        id: last.id,
        version: last.version,
        targetId: last.targetId,
      },
    },
    changes,
    ctx,
  );
  if (!staged)
    throw new CommandError("conflict", "The Issue table has changed.", 409);
  return runtime.run(queryKey(ctx, id), (signal) =>
    runtime.pool.withProductViewer(
      { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
      "member",
      (conn) =>
        withCreatedRowReplay(
          conn,
          overlay,
          { ...target, schema: staged.physicalSchema },
          {},
          staged.steps,
          staged.setup,
          async (snapshot) => {
            if (snapshot.replayConflicts.length)
              throw new CommandError(
                "conflict",
                "The branch rows have changed.",
                409,
              );
            return withReplayMetricReader(
              snapshot.scratch,
              signal,
              (rel) => {
                if (
                  !tables.some(
                    (t) =>
                      t.schemaName === rel.schema && t.tableName === rel.table,
                  )
                )
                  throw new CommandError(
                    "invalid_input",
                    "Choose a query on the branch tables.",
                  );
              },
              async (reader) => {
                if (!forInsert) return reader.query(sql, limit);
                await reader.describe(sql);
                const rows: (string | null)[][] = [];
                const result = await snapshot.scratch
                  .unsafe(sql, [], { simple: false })
                  .raw()
                  .signal(signal)
                  .forEach((row) => {
                    if (rows.length >= 10000)
                      throw new CommandError(
                        "too_many_changes",
                        "Data changes are limited to 10,000 rows per branch.",
                      );
                    rows.push(
                      row.map((value) =>
                        value === null ? null : value.toString("utf8"),
                      ),
                    );
                  });
                return {
                  rows,
                  columns: result.columns.map((c) => ({
                    name: c.name,
                    type: String(c.type),
                  })),
                  truncated: false,
                  elapsed_ms: 0,
                };
              },
            );
          },
        ),
      { signal },
    ),
  );
}
