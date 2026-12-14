import { randomUUID } from "node:crypto";
import type { Transaction } from "@work-system/db";
import { user } from "@work-system/db/schema/account";
import {
  dataApplyRequests,
  dataPullHistory,
} from "@work-system/db/schema/data-pulls";
import { dataApply } from "@work-system/protocol/data-apply";
import type { dataChange } from "@work-system/protocol/data-pulls";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import {
  isColumnAdd,
  isColumnAlteration,
  isColumnDrop,
  isRename,
  isTableComment,
  isTableDrop,
  isTableIndex,
  isTableRename,
} from "../projects/data-pull-table-create.ts";
import { emitAppliedTables } from "./data-change-events.ts";
import {
  moveIncludedSchemas,
  withApprovedExternalInserts,
} from "./external-rdb.ts";
import {
  applyExternalStructureChange,
  ExternalStructureConflict,
  followSchemaChanges,
  prepareStructureTransaction,
  schemaRenames,
} from "./external-structure.ts";
import { loadKeptValues } from "./external-structure-kept.ts";
import {
  checkExternalMetricChanges,
  emitUpdatedMetricViews,
  isMetricViewChange,
  revertExternalMetricChanges,
  saveExternalMetricChanges,
} from "./metric-views.ts";

import { writeExternalRowChange } from "./reviewed-external-inserts.ts";

// Original Apply of a member's structure changes to an external RDB (08 DE-14,
// DX-05, P-311), with any Metric View changes of the same request. The
// structure changes run in one external transaction, and the Metric Views are
// checked against its result. The receipt, History entry and Metric View
// definitions commit just before the external COMMIT together with that
// transaction's ID, so a resent request reads the outcome instead of applying
// the changes again.

type Result = z.infer<typeof dataApply.output>;
type Change = z.infer<typeof dataChange>;
type MetricChange = Parameters<typeof saveExternalMetricChanges>[2][number];

const externalWitness = z.strictObject({
  external: z.strictObject({
    revision: z.string(),
    xid: z.string().regex(/^\d+$/),
  }),
});

const unconfirmed = () =>
  new CommandError(
    "busy",
    "The earlier apply to this database couldn't be confirmed yet.",
    503,
  );

async function clearReceipt(
  db: Transaction,
  ctx: CommandContext,
  requestId: string,
  metrics: MetricChange[],
) {
  await revertExternalMetricChanges(db, ctx.actor, metrics);
  await db
    .delete(dataPullHistory)
    .where(eq(dataPullHistory.applyRequestId, requestId));
  await db
    .delete(dataApplyRequests)
    .where(eq(dataApplyRequests.requestId, requestId));
}

export async function applyExternalOriginalStructure(
  ctx: CommandContext,
  request: {
    rdbId: string;
    requestId: string;
    requestHash: string;
    changes: Change[];
  },
  signal: AbortSignal,
): Promise<Result> {
  const commit = ctx.commitNow;
  if (!commit)
    throw new CommandError(
      "rdb_unavailable",
      "Independent database commits are unavailable.",
      503,
    );
  const { memberId } = ctx.actor;
  const { rdbId, requestId, requestHash, changes } = request;
  const structure = changes.filter((c) => c.op === "structure");
  const metrics = changes.filter(isMetricViewChange);
  // Schema edits move the shown schemas (DX-03); the rest stays in them.
  const schemaEdits = structure.filter((c) => c.targetKind === "schema");
  const editedSchemas = new Set([
    ...schemaEdits.map((c) => c.schemaName),
    ...schemaRenames(schemaEdits).map((rename) => rename.to),
  ]);
  const schemas = [...new Set(structure.map((c) => c.schemaName))].filter(
    (s) => !editedSchemas.has(s),
  );
  let result: Result;
  let applied = false;
  try {
    result = await withApprovedExternalInserts(
      ctx,
      rdbId,
      schemas,
      async (session, revision, includedSchemas) => {
        const { tx } = session;
        const [saved] = await ctx.db
          .select({
            memberId: dataApplyRequests.memberId,
            rdbId: dataApplyRequests.rdbId,
            requestHash: dataApplyRequests.requestHash,
            result: dataApplyRequests.result,
            witness: dataPullHistory.insertWitnesses,
          })
          .from(dataApplyRequests)
          .leftJoin(
            dataPullHistory,
            eq(dataPullHistory.applyRequestId, dataApplyRequests.requestId),
          )
          .where(eq(dataApplyRequests.requestId, requestId));
        if (saved) {
          if (
            saved.memberId !== memberId ||
            saved.rdbId !== rdbId ||
            saved.requestHash !== requestHash
          )
            throw new CommandError(
              "conflict",
              "This request ID already identifies a different apply request.",
              409,
            );
          const proof = externalWitness.safeParse(saved.witness);
          const savedResult = dataApply.output.parse(saved.result);
          if (!proof.success) return savedResult;
          if (proof.data.external.revision !== revision) throw unconfirmed();
          const [status] = await tx<{ status: string | null }[]>`
            select pg_catalog.pg_xact_status(${proof.data.external.xid}::pg_catalog.xid8) as status`;
          if (status?.status === "committed") return savedResult;
          if (status?.status !== "aborted") throw unconfirmed();
          await commit((db) => clearReceipt(db, ctx, requestId, metrics));
        }
        await prepareStructureTransaction(tx);
        const [transaction] = await tx<{ xid: string }[]>`
          select pg_catalog.pg_current_xact_id()::pg_catalog.text as xid`;
        if (!transaction) throw unconfirmed();
        const state = {
          includedSchemas,
          baselines: new Map<number, string>(),
          kept: await loadKeptValues(ctx.db, structure),
        };
        for (const change of changes) {
          signal.throwIfAborted();
          if (change.op === "structure") {
            await applyExternalStructureChange(tx, state, change);
            continue;
          }
          if (!isRowChange(change)) continue;
          if (!state.includedSchemas.includes(change.schemaName))
            throw new ExternalStructureConflict(change.id);
          try {
            await writeExternalRowChange(
              session,
              change,
              transaction.xid,
              signal,
            );
          } catch (error) {
            // The row no longer holds what the change saw (08 DE-14).
            if (
              error instanceof CommandError &&
              error.message === new ExternalStructureConflict(change.id).message
            )
              throw new ExternalStructureConflict(change.id);
            throw error;
          }
        }
        await checkMetrics(
          ctx,
          session,
          [...state.includedSchemas],
          metrics,
          signal,
        );
        const [by] = await ctx.db
          .select({
            name: user.name,
            image: user.image,
            createdAt: sql<string>`to_char(statement_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          })
          .from(user)
          .where(eq(user.id, memberId));
        if (!by) throw new CommandError("forbidden", "Member not found.", 403);
        const done: Result = {
          state: "applied",
          requestId,
          accepted: changes.map(({ id, version }) => ({ id, version })),
          history: {
            id: randomUUID(),
            rdbId,
            actor: {
              id: memberId,
              name: by.name,
              ...(by.image && { avatarSrc: by.image }),
            },
            createdAt: by.createdAt,
            source: "apply",
            pullRequest: null,
            changes,
          },
        };
        const history = done.history;
        const recorded = await commit(async (db) => {
          const [receipt] = await db
            .insert(dataApplyRequests)
            .values({ requestId, rdbId, memberId, requestHash, result: done })
            .onConflictDoNothing()
            .returning({ requestId: dataApplyRequests.requestId });
          if (!receipt) return false;
          await db.insert(dataPullHistory).values({
            id: history.id,
            applyRequestId: requestId,
            rdbId,
            memberId,
            version: 1,
            changes: history.changes,
            createdAt: history.createdAt,
            insertWitnesses: {
              external: { revision, xid: transaction.xid },
            },
          });
          await saveExternalMetricChanges(db, ctx.actor, metrics);
          return true;
        });
        // Another attempt with this request ID got there first; roll back.
        if (!recorded) throw unconfirmed();
        try {
          // The driver sends COMMIT only after this callback returns.
          await tx`select 1`.signal(signal);
        } catch (error) {
          await commit((db) => clearReceipt(db, ctx, requestId, metrics));
          throw error;
        }
        applied = true;
        return done;
      },
    );
  } catch (error) {
    if (!(error instanceof ExternalStructureConflict)) throw error;
    result = {
      state: "conflicts",
      requestId,
      conflicts: [{ id: error.changeId, reason: error.message }],
    };
    await ctx.db
      .insert(dataApplyRequests)
      .values({ requestId, rdbId, memberId, requestHash, result });
    return result;
  }
  // The shown schemas follow in this request's transaction, also when a
  // retry reads the committed outcome (DX-03).
  const movedChannels =
    result.state === "applied" && schemaEdits.length
      ? await moveIncludedSchemas(
          ctx.db,
          rdbId,
          (shown) => followSchemaChanges(shown, schemaEdits),
          schemaRenames(schemaEdits),
        )
      : [];
  if (applied) {
    const tables = changes.filter((c) => c.op === "structure");
    await emitAppliedTables(ctx, [
      ...changes.filter(isRowChange),
      ...tables.filter(isRename).map((c) => ({
        ...c,
        relationOid: c.before.relationOid,
        tableName: isTableRename(c) ? c.after.name : c.tableName,
      })),
      ...tables
        .filter(
          (c) =>
            isTableComment(c) ||
            isColumnAdd(c) ||
            isColumnAlteration(c) ||
            isTableIndex(c) ||
            isTableDrop(c) ||
            isColumnDrop(c),
        )
        .map((c) => ({ ...c, relationOid: c.before.relationOid })),
    ]);
    await emitUpdatedMetricViews(ctx, metrics);
    if (tables.length)
      await ctx.emit(
        "rdb.schemaChanged",
        { rdbId },
        { type: "rdb", id: rdbId },
      );
    if (schemaEdits.length)
      await ctx.emit("rdb.updated", { rdbId }, { type: "rdb", id: rdbId });
    for (const id of movedChannels)
      await ctx.emit(
        "channel.updated",
        { channelId: id },
        { type: "channel", id },
      );
  }
  return result;
}

/**
 * Checks the Metric Views against the structure this transaction made. A
 * failed check names the first Metric View that no longer applies.
 */
async function checkMetrics(
  ctx: CommandContext,
  session: Parameters<typeof checkExternalMetricChanges>[1],
  schemas: string[],
  metrics: MetricChange[],
  signal: AbortSignal,
) {
  const check = async (checked: MetricChange[]) => {
    try {
      await checkExternalMetricChanges(ctx, session, schemas, checked, signal);
      return true;
    } catch (error) {
      if (error instanceof CommandError && error.code === "not_mergeable")
        return error.message;
      throw error;
    }
  };
  if ((await check(metrics)) === true) return;
  for (const [index, change] of metrics.entries()) {
    const outcome = await check(metrics.slice(0, index + 1));
    if (outcome !== true)
      throw new ExternalStructureConflict(change.id, outcome);
  }
}
