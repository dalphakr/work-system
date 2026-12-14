import { createHash, randomUUID } from "node:crypto";
import type { Transaction } from "@work-system/db";
import {
  dataPullHistory,
  dataPullRdbApply as receipts,
} from "@work-system/db/schema/data-pulls";
import {
  isRowChange,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import { and, eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { type CommandContext, CommandError } from "../../registry.ts";
import { emitAppliedTables } from "../structured-data/data-change-events.ts";
import {
  checkExternalEntityChanges,
  emitEntityChange,
  isEntityChange,
  revertExternalEntityChanges,
  saveExternalEntityChanges,
} from "../structured-data/entities.ts";
import { moveIncludedSchemas } from "../structured-data/external-rdb.ts";
import {
  applyExternalStructureChange,
  followSchemaChanges,
  prepareStructureTransaction,
  schemaRenames,
} from "../structured-data/external-structure.ts";
import { loadKeptValues } from "../structured-data/external-structure-kept.ts";
import {
  checkExternalMetricChanges,
  emitUpdatedMetricViews,
  isMetricViewChange,
  revertExternalMetricChanges,
  saveExternalMetricChanges,
} from "../structured-data/metric-views.ts";
import { applyReviewedExternalRows } from "../structured-data/reviewed-external-inserts.ts";
import type { PullChange } from "./data-pull-table-create.ts";
import {
  externalChangeSupported,
  externalPullAccess,
} from "./pull-rdb-access.ts";

export async function applyPullDatabases(
  ctx: CommandContext,
  pullId: string,
  version: number,
  changes: PullChange[],
  signal: AbortSignal,
  writeBuiltin: (
    tx: Transaction,
    changes: PullChange[],
    id: string,
  ) => Promise<void>,
  beforeCommit?: () => Promise<void>,
) {
  if (!ctx.commitNow)
    throw new CommandError(
      "rdb_unavailable",
      "Independent database commits are unavailable.",
      503,
    );
  const commit = ctx.commitNow;
  const workspace = ctx.actor.workspaceId,
    actor = ctx.actor;
  const grouped = new Map<string, PullChange[]>();
  for (const c of changes) {
    const group = grouped.get(c.rdbId) ?? [];
    group.push(c);
    grouped.set(c.rdbId, group);
  }
  // Independent commits may outlive the command. The Issue and pull locks
  // serialize every invocation; the FK takes only KEY SHARE on the parent.
  const targets = await commit(async (db) => {
    const saved = [];
    for (const [rdbId, batch] of grouped) {
      const hash = createHash("sha256")
        .update(JSON.stringify(batch))
        .digest("hex");
      const key = and(eq(receipts.pullId, pullId), eq(receipts.rdbId, rdbId));
      let [receipt] = await db.select().from(receipts).where(key);
      if (
        receipt &&
        receipt.hash !== hash &&
        (receipt.state === "applied" || receipt.witness !== null)
      )
        throw new CommandError(
          "pull_request_changed",
          "Applied database changes cannot be replaced.",
          409,
        );
      if (!receipt || receipt.state !== "applied") {
        [receipt] = await db
          .insert(receipts)
          .values({
            id: randomUUID(),
            pullId,
            rdbId,
            version,
            hash,
            state: "applying",
          })
          .onConflictDoUpdate({
            target: [receipts.pullId, receipts.rdbId],
            set: { version, hash, state: "applying" },
          })
          .returning();
      }
      if (!receipt) throw new Error("Missing apply receipt");
      saved.push({ receipt, batch });
    }
    return saved;
  });
  const builtin = targets.find((t) => t.receipt.rdbId === workspace);
  const pending = targets
    .filter(
      (t) => t.receipt.rdbId !== workspace && t.receipt.state !== "applied",
    )
    .sort((a, b) => a.receipt.rdbId.localeCompare(b.receipt.rdbId));
  // Stage every pending transaction before committing any of them (DR-15).
  // Return from the callbacks to commit in order: Workspace, then each external RDB.
  let currentTarget = workspace;
  async function stage(index: number): Promise<void> {
    signal.throwIfAborted();
    const target = pending[index];
    if (!target) {
      if (builtin && builtin.receipt.state !== "applied") {
        currentTarget = workspace;
        await commit(async (db) => {
          await writeBuiltin(db, builtin.batch, builtin.receipt.id);
          await db
            .update(receipts)
            .set({ state: "applied" })
            .where(eq(receipts.id, builtin.receipt.id));
        });
      } else if (beforeCommit) await beforeCommit();
      return;
    }
    const { receipt, batch } = target;
    currentTarget = receipt.rdbId;
    // The batch keeps the recorded order, so row and table structure changes
    // run in that order (08 DV-20, DR-15).
    const ordered = batch.filter(
      (c): c is RowChange | Extract<PullChange, { op: "structure" }> =>
        isRowChange(c) || (c.op === "structure" && externalChangeSupported(c)),
    );
    const rows = ordered.filter(isRowChange);
    const entityChanges = batch.filter(isEntityChange);
    const metricChanges = batch.filter(isMetricViewChange);
    if (
      ordered.length + entityChanges.length + metricChanges.length !==
      batch.length
    )
      throw new CommandError(
        "invalid_input",
        "Choose approved row or table changes, Entities, or Metric Views for an external database.",
      );
    // Schema edits move the registration's shown schemas in this request's
    // transaction, also on a retry after the external COMMIT (DX-03).
    const schemaEdits = ordered.filter(
      (c) => c.op === "structure" && c.targetKind === "schema",
    );
    let movedChannels: string[] = [];
    const appliedBy = await applyReviewedExternalRows(
      ctx,
      receipt.rdbId,
      ordered,
      receipt.witness,
      async (w) => {
        await stage(index + 1);
        currentTarget = receipt.rdbId;
        // Entity and Metric View definitions commit with the witness, before the external COMMIT.
        await commit(async (db) => {
          await saveExternalEntityChanges(db, actor, entityChanges);
          await saveExternalMetricChanges(db, actor, metricChanges);
          if (w)
            await db
              .update(receipts)
              .set({ witness: w })
              .where(eq(receipts.id, receipt.id));
        });
        if (schemaEdits.length)
          movedChannels = await moveIncludedSchemas(
            ctx.db,
            receipt.rdbId,
            (shown) => followSchemaChanges(shown, schemaEdits),
            schemaRenames(schemaEdits),
          );
      },
      async () => {
        await commit(async (db) => {
          await revertExternalMetricChanges(db, actor, metricChanges);
          await revertExternalEntityChanges(db, actor, entityChanges);
          await db
            .update(receipts)
            .set({ witness: null })
            .where(eq(receipts.id, receipt.id));
        });
      },
      signal,
      async (session, schemas) => {
        await prepareStructureTransaction(session.tx);
        const state = {
          includedSchemas: schemas,
          baselines: new Map<number, string>(),
          kept: await loadKeptValues(ctx.db, ordered),
        };
        return {
          structure: (change) =>
            applyExternalStructureChange(session.tx, state, change),
          check: async () => {
            const included = [...state.includedSchemas];
            await checkExternalEntityChanges(
              ctx,
              session,
              included,
              entityChanges,
            );
            await checkExternalMetricChanges(
              ctx,
              session,
              included,
              metricChanges,
              signal,
            );
          },
        };
      },
    );
    await commit(async (db) => {
      await db.insert(dataPullHistory).values({
        id: receipt.id,
        pullId,
        rdbId: receipt.rdbId,
        memberId: appliedBy,
        version,
        changes: batch,
        cloudAgentId: ctx.onBehalfOfCloudAgent?.id,
        agentAlias: ctx.onBehalfOfCloudAgent?.alias,
      });
      await db
        .update(receipts)
        .set({ state: "applied" })
        .where(eq(receipts.id, receipt.id));
      const committed = context(db, actor);
      await emitAppliedTables(committed, rows);
      for (const c of entityChanges) await emitEntityChange(committed, c);
      await emitUpdatedMetricViews(committed, metricChanges);
      if (schemaEdits.length)
        await committed.emit(
          "rdb.updated",
          { rdbId: receipt.rdbId },
          { type: "rdb", id: receipt.rdbId },
        );
      for (const id of movedChannels)
        await committed.emit(
          "channel.updated",
          { channelId: id },
          { type: "channel", id },
        );
      await committed.emit(
        "projects.pull.updated",
        { threadId: pullId },
        { type: "thread", id: pullId },
      );
    });
  }
  try {
    await stage(0);
  } catch (e) {
    await commit(async (db) => {
      await db
        .update(receipts)
        .set({ state: "failed" })
        .where(
          and(eq(receipts.pullId, pullId), eq(receipts.state, "applying")),
        );
      await context(db, actor).emit(
        "projects.pull.updated",
        { threadId: pullId },
        { type: "thread", id: pullId },
      );
    });
    if (e instanceof CommandError && e.code !== "rdb_unavailable") throw e;
    const visible =
      currentTarget !== workspace &&
      (await externalPullAccess(ctx, currentTarget));
    throw new CommandError(
      "not_mergeable",
      visible
        ? `Couldn't apply data to ${visible.display_name}`
        : "Couldn't apply data changes.",
      409,
    );
  }
  const first =
    builtin ??
    targets.sort((a, b) => a.receipt.rdbId.localeCompare(b.receipt.rdbId))[0];
  if (!first) throw new Error("Missing apply target");
  return first.receipt.id;
}
