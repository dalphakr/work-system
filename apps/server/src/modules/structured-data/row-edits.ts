import { randomUUID } from "node:crypto";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import {
  previewOriginalRow,
  UnsupportedRowPreview,
} from "@work-system/db/row-preview";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import type { openWriteOverlay } from "@work-system/db/write-overlay";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { checkBranchMove, insertRow } from "@work-system/protocol/row-edits";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { branchChanges, collectBranchChanges } from "./branch-changes.ts";
import { branchRowReplay } from "./branch-row-replay.ts";
import {
  branchReplaySets,
  hasStaleTableIndex,
  onBranchColumns,
  ownTable,
  prepareBranchReplay,
  resolveBranchTarget,
} from "./branch-table-projection.ts";
import { verifyBranchAddBackfills } from "./column-backfill.ts";
import { stagedTableRows } from "./created-table-rows.ts";
import { registerDataExecute } from "./execute.ts";
import { proposeExternalInsert } from "./external-insert.ts";
import { externalDetail, externalMembershipTarget } from "./external-rdb.ts";
import { outgoingBranchState } from "./incoming-branch-rows.ts";
import {
  invalidProductReference,
  productReferenceValues,
  unavailableProductReferences,
} from "./product-row-write.ts";
import type { QueryRuntime } from "./query.ts";
import { checkRowLimit, moveRowCount } from "./row-change-limit.ts";
import { registerWitnessEdits } from "./witness-edits.ts";

export type RowOverlay = Awaited<ReturnType<typeof openWriteOverlay>>;

// The generation owner supplies a separate writer only when it can drain and
// reap that cluster together with the serving generation. Stock installs omit it.
export function registerRowEdits(
  registry: Registry,
  current: () => QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  sqlAvailable: () => Promise<boolean>,
) {
  const access = (
    input: Parameters<typeof branchChanges>[0],
    ctx: CommandContext,
  ) => branchChanges(input, ctx, current(), "write");
  registry.register(checkBranchMove, async (input, ctx) => {
    if (
      input.expectedMemberId !== ctx.actor.memberId ||
      input.expectedWorkspaceId !== ctx.actor.workspaceId
    )
      throw new CommandError(
        "forbidden",
        "The workspace registration has changed.",
        403,
      );
    const isBuiltin =
      input.rdb === "workspace" || input.rdb === ctx.actor.workspaceId;
    if (!isBuiltin) {
      const target = await externalMembershipTarget(ctx, input.rdb, false);
      const detail = await externalDetail(ctx, target.id);
      if (!detail.my_role)
        throw new CommandError(
          "forbidden",
          "Join the database to edit it.",
          403,
        );
      if (input.branch === "original" && detail.require_review)
        throw new CommandError(
          "review_required",
          "Use an Issue branch to make this change.",
          409,
        );
      const changes = await collectBranchChanges(input, ctx, "move", target.id);
      return { rowCount: moveRowCount(changes, input.otherRdbRows) };
    }
    const changes = await branchChanges(input, ctx, current(), "move");
    // Only the built-in RDB currently supplies verified published changes.
    // A foreign PR source cannot be counted against a device-only subtotal.
    if (changes.some((c) => c.rdbId !== ctx.actor.workspaceId))
      throw new CommandError(
        "invalid_input",
        "This branch's database changes cannot be counted.",
      );
    return { rowCount: moveRowCount(changes, input.otherRdbRows) };
  });
  registerDataExecute(registry, current, overlay, sqlAvailable);
  registerWitnessEdits(registry, current, overlay, access, sqlAvailable);
  registry.register(insertRow, async (input, ctx) => {
    if (input.rdb !== "workspace" && input.rdb !== ctx.actor.workspaceId)
      return proposeExternalInsert(ctx, input, current(), overlay);
    const changes = await access(input, ctx);
    const runtime = current();
    const rdb = ctx.actor.workspaceId;
    const staged = stagedTableRows(input, changes, ctx);
    if (!runtime || !overlay) {
      if (!(await sqlAvailable()))
        throw new CommandError(
          "sql_setup_required",
          "Database roles are required to run SQL or change the schema.",
          503,
        );
      throw new CommandError(
        "rdb_unavailable",
        "The isolated row writer is unavailable.",
        503,
      );
    }
    const viewer = {
      db: ctx.db,
      actor: ctx.actor,
      sessionId: currentRequest().sessionId,
    };
    try {
      const hasStructure =
        !staged && changes.some((c) => c.op === "structure" && c.rdbId === rdb);
      const branchTarget = hasStructure
        ? await resolveBranchTarget(ctx, changes, rdb, {
            schema: input.schema,
            table: input.table,
          })
        : undefined;
      if (branchTarget && branchTarget.kind !== "r")
        throw new UnsupportedRowPreview();
      if (
        branchTarget &&
        hasStaleTableIndex(
          changes,
          rdb,
          { schema: input.schema, table: input.table },
          branchTarget.oid,
        )
      )
        throw new CommandError("conflict", "The table has changed.", 409);
      const own = branchTarget
        ? ownTable(
            changes,
            rdb,
            { schema: input.schema, table: input.table },
            branchTarget,
          )
        : undefined;
      const result = await runtime.run(randomUUID(), async (signal) => {
        const sets = own ? branchReplaySets(own) : undefined;
        const checked = staged
          ? { steps: staged.steps, conflicts: [], branchStates: () => [] }
          : own && branchTarget
            ? await branchRowReplay(
                ctx,
                { ...own.source, relationOid: branchTarget.oid },
                own.rows,
                undefined,
                sets?.added,
                sets?.dropped,
                sets?.defaulted,
              )
            : await branchRowReplay(ctx, input, changes);
        const verifiedBackfills =
          !staged && own?.rawAdds.length
            ? await verifyBranchAddBackfills(
                ctx,
                own.source,
                own.rawAdds,
                checked.branchStates,
                "preview",
              )
            : undefined;
        const steps = own
          ? onBranchColumns(checked.steps, own.dropped, own.finals)
          : checked.steps;
        const outgoingBranchRows = staged
          ? undefined
          : await outgoingBranchState(
              ctx,
              own && branchTarget
                ? { ...own.source, relationOid: branchTarget.oid }
                : input,
              changes,
              { runtime, overlay },
            );
        const preview = await runtime.pool.withProductViewer(
          viewer,
          "member",
          (conn) =>
            previewOriginalRow(
              conn,
              overlay,
              own ? own.source : { schema: input.schema, table: input.table },
              input.values,
              { op: "insert" },
              steps,
              staged?.setup,
              own
                ? prepareBranchReplay(conn, own, steps, signal, {
                    values: input.values,
                    enforceReferences: true,
                    backfills: verifiedBackfills,
                    rowChanges: own.rows,
                    outgoingBranchRows,
                  })
                : outgoingBranchRows?.length
                  ? { outgoingBranchRows }
                  : undefined,
            ),
          { signal },
        );
        if (branchTarget && preview.relationOid !== branchTarget.oid)
          throw new CommandError("conflict", "The table has changed.", 409);
        return {
          ...preview,
          conflicts: [...checked.conflicts, ...preview.replayConflicts],
        };
      });
      if (
        staged &&
        (
          await unavailableProductReferences(
            ctx,
            productReferenceValues(
              staged.referenceColumns,
              staged.ref.id,
              (column) => result.row[column],
            ),
          )
        ).size
      )
        throw invalidProductReference();
      const output = insertRow.output.parse({
        ...(result.conflicts.length && { conflicts: result.conflicts }),
        changes: [
          {
            op: "insert",
            rdbId: rdb,
            branch: input.branch,
            schemaName: input.schema,
            tableName: input.table,
            ...(staged
              ? { createdTable: staged.ref }
              : { relationOid: result.relationOid }),
            structureReadAt: result.structureReadAt,
            after: Object.fromEntries(
              result.columns.map((c) => [
                c.name,
                { type: c.type, text: result.row[c.name] ?? null },
              ]),
            ),
            primaryKey: result.primaryKey,
            ...(result.rowKey && { rowKey: result.rowKey }),
          },
        ],
      });
      checkRowLimit(changes, output.changes);
      return output;
    } catch (error) {
      if (error instanceof OriginalInsertError) {
        if (error.code === "conflict")
          throw new CommandError("conflict", "The table has changed.", 409);
        throw new CommandError(
          error.code,
          error.message,
          error.code === "forbidden" ? 403 : 503,
        );
      }
      if (
        error instanceof UnsupportedRowPreview ||
        error instanceof SqlPolicyError
      )
        throw new CommandError("invalid_input", error.message);
      if (error instanceof OrdinaryDdlGuardError)
        throw new CommandError(
          error.reason === "busy" ? "conflict" : "rdb_unavailable",
          error.message,
          error.reason === "busy" ? 409 : 503,
        );
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "sql_setup_required"
      )
        throw new CommandError("sql_setup_required", error.message, 503);
      if (
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string" &&
        /^[0-9A-Z]{5}$/.test(error.code)
      )
        throw new CommandError("sql_error", error.message, 400, {
          statement_index: 1,
          line: 1,
          sqlstate: error.code,
        });
      throw error;
    }
  });
}
