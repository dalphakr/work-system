import {
  type ReplayMetricReader,
  withReplayMetricReader,
} from "@work-system/db/consume-member-query";
import { withCreatedRowReplay } from "@work-system/db/row-preview";
import type { dataChange } from "@work-system/protocol/data-pulls";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { isNewTable } from "../projects/data-pull-table-create.ts";
import { stagedTableRows } from "./created-table-rows.ts";
import type { RowOverlay } from "./row-edits.ts";

export function issueMetricReader(
  base: string | undefined,
  branch: string,
  changes: z.infer<typeof dataChange>[],
  ctx: CommandContext,
  overlay: RowOverlay | undefined,
) {
  if (!base || branch === "original") return;
  // parseMetricDefinition already restricted base to one optionally qualified identifier.
  const names = Array.from(
    base.matchAll(/"((?:[^"]|"")+)"|([a-zA-Z_][\w$]*)/g),
    ([token, quoted]) =>
      quoted !== undefined ? quoted.replaceAll('""', '"') : token.toLowerCase(),
  );
  const table = names.at(-1);
  const schema = names.length === 2 ? names[0] : "public";
  const create = changes
    .filter(isNewTable)
    .find((c) => c.schemaName === schema && c.tableName === table);
  if (!create) return;
  if (ctx.pluginSqlView)
    throw new CommandError("not_found", "Table not found.", 404);
  const target = { schema: create.schemaName, table: create.tableName };
  const { id, version, targetId } = create;
  const staged = stagedTableRows(
    { ...target, branch, createdTable: { id, version, targetId } },
    changes,
    ctx,
  );
  if (!staged || !overlay)
    throw new CommandError(
      "rdb_unavailable",
      "The isolated reader is unavailable.",
      503,
    );
  return <T>(
    conn: Parameters<typeof withCreatedRowReplay>[0],
    signal: AbortSignal,
    work: (reader: ReplayMetricReader) => Promise<T>,
  ) =>
    withCreatedRowReplay(
      conn,
      overlay,
      target,
      {},
      staged.steps,
      staged.setup,
      async (snapshot) => {
        if (snapshot.replayConflicts.length)
          throw new CommandError(
            "conflict",
            "The branch row has changed.",
            409,
          );
        return withReplayMetricReader(
          snapshot.scratch,
          signal,
          (resolved) => {
            if (
              resolved.kind !== "r" ||
              resolved.schema !== target.schema ||
              resolved.table !== target.table
            )
              throw new CommandError(
                "invalid_input",
                "Choose a query on the proposed Metric base table.",
              );
          },
          work,
        );
      },
    );
}
