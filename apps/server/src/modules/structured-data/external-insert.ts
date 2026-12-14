import { isDeepStrictEqual } from "node:util";
import { previewOriginalRow } from "@work-system/db/row-preview";
import { insertRow } from "@work-system/protocol/row-edits";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { collectBranchChanges } from "./branch-changes.ts";
import { externalDetail, externalMembershipTarget } from "./external-rdb.ts";
import {
  checkExternalReferences,
  externalReplaySteps,
  externalScratch,
  scratchTarget,
  unsupportedExternalTable,
  withExternalTable,
} from "./external-table-replay.ts";
import type { QueryRuntime } from "./query.ts";
import { checkRowLimit } from "./row-change-limit.ts";
import type { RowOverlay } from "./row-edits.ts";

const collision = () =>
  new CommandError(
    "conflict",
    "The proposed row conflicts with an existing row.",
    409,
  );

async function participant(ctx: CommandContext, key: string) {
  const db = await externalMembershipTarget(ctx, key, false);
  if (!db.role)
    throw new CommandError("forbidden", "Join the database to edit it.", 403);
  return db.id;
}

export async function proposeExternalInsert(
  ctx: CommandContext,
  input: z.output<typeof insertRow.input>,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  if (ctx.pluginSqlView || isAgentActor(ctx.actor))
    throw new CommandError("forbidden", "Permission denied.", 403);
  const rdb = await participant(ctx, input.rdb);
  // 08 DE-13: Original takes direct edits only with Require review off.
  if (
    input.branch === "original" &&
    (await externalDetail(ctx, rdb)).require_review
  )
    throw new CommandError(
      "review_required",
      "Use an Issue branch to make this change.",
      409,
    );
  if (input.createdTable) throw unsupportedExternalTable();
  const changes = await collectBranchChanges(input, ctx, "write", rdb);
  const result = await withExternalTable(
    ctx,
    runtime,
    overlay,
    { rdb, schema: input.schema, table: input.table },
    "insert",
    async ({ session, table }, signal, runtime, overlay) => {
      let preview: Awaited<ReturnType<typeof previewOriginalRow>>;
      try {
        // The copy holds every original row, so a key used by an original
        // row or an earlier row of this branch fails as a unique violation.
        preview = await runtime.pool.withProductViewer(
          {
            db: ctx.db,
            actor: ctx.actor,
            sessionId: currentRequest().sessionId,
          },
          "member",
          (source) =>
            previewOriginalRow(
              source,
              overlay,
              scratchTarget,
              input.values,
              { op: "insert" },
              externalReplaySteps(changes, rdb, input, table),
              externalScratch(session, table, input, signal),
            ),
          { signal },
        );
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (error instanceof CommandError) throw error;
        if (error instanceof Error && "code" in error && error.code === "23505")
          throw collision();
        throw new CommandError(
          "invalid_input",
          "The proposed row could not be reproduced.",
        );
      }
      if (preview.replayConflicts.length) throw collision();
      // An approved row is found again by its key after an unconfirmed commit.
      if (!preview.rowKey) throw unsupportedExternalTable();
      await checkExternalReferences(session, table, null, preview.row, signal);
      return insertRow.output.parse({
        changes: [
          {
            op: "insert",
            branch: input.branch,
            rdbId: rdb,
            schemaName: input.schema,
            tableName: input.table,
            relationOid: Number(table.oid),
            structureReadAt: table.observed.toISOString(),
            primaryKey: preview.primaryKey,
            rowKey: preview.rowKey,
            after: Object.fromEntries(
              preview.columns.map((c) => [
                c.name,
                { type: c.type, text: preview.row[c.name] ?? null },
              ]),
            ),
          },
        ],
      });
    },
  );
  await participant(ctx, rdb);
  const current = await collectBranchChanges(input, ctx, "write", rdb);
  if (!isDeepStrictEqual(changes, current))
    throw new CommandError(
      "conflict",
      "The Issue data changed. Refresh the table.",
      409,
    );
  checkRowLimit(current, result.changes);
  return result;
}
