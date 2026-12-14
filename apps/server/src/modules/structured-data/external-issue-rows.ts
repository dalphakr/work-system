import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  BranchRowsInput,
  OriginalRowsInput,
} from "@work-system/protocol/rdb-structure";
import { type CommandContext, CommandError } from "../../registry.ts";
import { isNewTable } from "../projects/data-pull-table-create.ts";
import { externalBranch } from "./branch-changes.ts";
import { displayChanges, readDisplayPage } from "./branch-table-rows.ts";
import { externalTableNames } from "./external-structure-replay.ts";
import { readExternalRows } from "./external-table.ts";
import { scratchTarget, withExternalReplay } from "./external-table-replay.ts";
import type { QueryRuntime } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";
import { attachCommentCounts } from "./table-comments.ts";
import type { EntityRowMatch } from "./table-rows.ts";

/**
 * Rows of an external table on an Issue branch: the original rows with this
 * branch's row changes replayed in the isolated copy (08 DX-05, P-311).
 */
export async function readExternalIssueRows(
  input: BranchRowsInput & { entityMatch?: EntityRowMatch },
  ctx: CommandContext,
  runtime?: QueryRuntime,
  overlay?: RowOverlay,
) {
  if (input.createdTable) {
    const ref = input.createdTable;
    const { rdb, changes } = await externalBranch(ctx, input, runtime, "read");
    const created = changes.some(
      (c) =>
        c.id === ref.id &&
        c.version === ref.version &&
        c.targetId === ref.targetId &&
        c.rdbId === rdb &&
        isNewTable(c) &&
        c.schemaName === input.schema &&
        c.tableName === input.table,
    );
    if (!created) throw new CommandError("not_found", "Table not found.", 404);
    // A table this branch creates in an external database has no rows until
    // it exists there.
    return {
      rows: [],
      row_count: 0,
      count_kind: "exact" as const,
      next_cursor: null,
      conflicts: [],
      createdTable: ref,
    };
  }
  async function visibleChanges() {
    const { rdb, changes } = await externalBranch(ctx, input, runtime, "read");
    const names = externalTableNames(changes, rdb, input);
    return {
      rdb,
      changes: changes.filter(
        (c) =>
          "schemaName" in c &&
          c.schemaName === input.schema &&
          "tableName" in c &&
          typeof c.tableName === "string" &&
          names.includes(c.tableName),
      ),
    };
  }
  const { rdb, changes } = await visibleChanges();
  const original: OriginalRowsInput & { entityMatch?: EntityRowMatch } = {
    ...input,
    branch: "original",
    local_changes: [],
  };
  async function composed() {
    if (!changes.length)
      return {
        ...(await readExternalRows(original, ctx, input.branch)),
        conflicts: [],
      };
    const { marks, applied } = displayChanges();
    return withExternalReplay(
      ctx,
      runtime,
      overlay,
      { ...input, rdb },
      changes,
      async (snapshot, { table }, signal) => {
        const scope = createHash("sha256")
          .update(
            JSON.stringify([
              ctx.actor.workspaceId,
              ctx.actor.memberId,
              rdb,
              input.branch,
              input.schema,
              input.table,
              table.oid,
              input.sort,
              input.filters,
              input.entityMatch,
              changes,
            ]),
          )
          .digest("base64url");
        const rows = await readDisplayPage(
          snapshot,
          original,
          marks,
          scope,
          signal,
          undefined,
          scratchTarget,
        );
        return {
          ...rows,
          relationOid: Number(table.oid),
          conflicts: snapshot.replayConflicts,
        };
      },
      { applied },
    );
  }
  const result = await composed();
  if (!isDeepStrictEqual(changes, (await visibleChanges()).changes))
    throw new CommandError(
      "conflict",
      "The Issue data changed. Refresh the table.",
      409,
    );
  return changes.length
    ? {
        ...(await attachCommentCounts(ctx, input, result)),
        conflicts: result.conflicts,
      }
    : result;
}
