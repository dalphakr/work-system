import {
  type BackfillLiveRow,
  BackfillRowLimitError,
  type BranchRowState,
  captureOriginalBackfillRows,
  sortBackfillLiveRows,
  type VerifiedColumnBackfill,
  verifyOriginalBackfill,
} from "@work-system/db/column-backfill";
import type { Column, ReplayRow } from "@work-system/db/row-preview";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import {
  type ApprovedColumnAdd,
  generatedDefault,
  type replayColumnAdds,
} from "@work-system/db/table-column-add";
import type { RowChange } from "@work-system/protocol/fold-row-change";
import type { CommandContext } from "../../registry.ts";

type Target = { schema: string; table: string };
type ScratchSql = Parameters<typeof replayColumnAdds>[1];

/** Combine locked original rows with prior branch row states (deletes,
 * key-changing updates, prior inserts) into the deterministic ordered row list
 * whose generated values are confirmed at record time (P-285, Q-70). */
export async function buildLiveBackfillRows(
  ctx: CommandContext,
  target: Target,
  branchStates: readonly BranchRowState[],
): Promise<{
  relationOid: number;
  liveRows: BackfillLiveRow[];
  keyColumnNumbers?: number[];
}> {
  const scope = {
    workspaceId: ctx.actor.workspaceId,
    rdbId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
  };
  const captured = await captureOriginalBackfillRows(ctx.db, scope, target);
  const byOriginal = new Map<string, BranchRowState>();
  const inserts: BackfillLiveRow[] = [];
  for (const s of branchStates) {
    if (s.originalRowId) byOriginal.set(s.originalRowId, s);
    else if (s.insertChangeId && !s.deleted) {
      if (!s.key)
        throw new SqlPolicyError(
          "Every existing row must have a non-null key to assign generated column values.",
        );
      inserts.push({ insertChangeId: s.insertChangeId, rowKey: s.key });
    }
  }
  const live: BackfillLiveRow[] = [];
  for (const row of captured.rows) {
    const id = row.originalRowId;
    const state = id ? byOriginal.get(id) : undefined;
    if (state?.deleted) continue;
    live.push({
      ...row,
      rowKey: state?.key ?? row.rowKey,
    });
  }
  live.push(...inserts);
  if (live.length > 10000) throw new BackfillRowLimitError();
  const keyColumnNumbers = captured.constraint?.columns.map((c) => c.number);
  return {
    relationOid: captured.relationOid,
    liveRows: sortBackfillLiveRows(live),
    ...(keyColumnNumbers?.length && { keyColumnNumbers }),
  };
}

/** Verify recorded generated-default column backfills against the live
 * original table and DV-21 witnesses (read-only). */
export async function verifyBranchAddBackfills<
  T extends ApprovedColumnAdd & { seq?: number },
>(
  ctx: CommandContext,
  target: Target,
  adds: readonly T[],
  branchStates: (beforeSeq?: number) => BranchRowState[],
  legacyMode: "preview" | "check" = "preview",
): Promise<Map<ApprovedColumnAdd, VerifiedColumnBackfill | null>> {
  const verified = new Map<ApprovedColumnAdd, VerifiedColumnBackfill | null>();
  const generated = adds.filter((c) => generatedDefault(c.after.column));
  if (!generated.length) return verified;
  const scope = {
    workspaceId: ctx.actor.workspaceId,
    rdbId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
  };
  for (const add of generated) {
    const entry = await verifyOriginalBackfill(
      ctx.db,
      scope,
      target,
      add.before.relationOid,
      add.after.backfill,
      branchStates(add.seq),
      legacyMode,
    );
    verified.set(add, entry);
  }
  return verified;
}

/** Build an interleaved replay timeline when any row step precedes a
 * generated-default column addition so prior inserts, deletes and key updates
 * materialize before the confirmed backfill is applied on scratch. */
export function buildReplayTimeline<
  T extends ApprovedColumnAdd & { seq: number },
>(
  adds: readonly T[],
  rowChanges: readonly RowChange[],
  steps: readonly ReplayRow[],
  replayAdds: (scratch: ScratchSql, batch: readonly T[]) => Promise<Column[]>,
):
  | (
      | { kind: "rows"; steps: ReplayRow[] }
      | { kind: "extend"; run: (scratch: ScratchSql) => Promise<Column[]> }
    )[]
  | undefined {
  if (!adds.length || !steps.length) return undefined;
  if (!adds.some((a) => generatedDefault(a.after.column))) return undefined;
  const seqById = new Map(rowChanges.map((r) => [r.id, r.seq]));
  const maxAddSeq = Math.max(...adds.map((a) => a.seq));
  if (!steps.some((s) => (seqById.get(s.id) ?? Infinity) < maxAddSeq))
    return undefined;
  const events: (
    | { seq: number; kind: "row"; step: ReplayRow }
    | { seq: number; kind: "add"; add: T }
  )[] = [
    ...adds.map((add) => ({ seq: add.seq, kind: "add" as const, add })),
    ...steps.map((step) => ({
      seq: seqById.get(step.id) ?? Number.MAX_SAFE_INTEGER,
      kind: "row" as const,
      step,
    })),
  ].sort((a, b) => a.seq - b.seq);
  const timeline: (
    | { kind: "rows"; steps: ReplayRow[] }
    | { kind: "extend"; run: (scratch: ScratchSql) => Promise<Column[]> }
  )[] = [];
  let pendingRows: ReplayRow[] = [];
  let pendingAdds: T[] = [];
  const flushRows = () => {
    if (!pendingRows.length) return;
    timeline.push({ kind: "rows", steps: pendingRows });
    pendingRows = [];
  };
  const flushAdds = () => {
    if (!pendingAdds.length) return;
    const batch = pendingAdds;
    timeline.push({
      kind: "extend",
      run: (scratch) => replayAdds(scratch, batch),
    });
    pendingAdds = [];
  };
  for (const ev of events) {
    if (ev.kind === "row") {
      flushAdds();
      pendingRows.push(ev.step);
    } else {
      flushRows();
      pendingAdds.push(ev.add);
    }
  }
  flushAdds();
  flushRows();
  return timeline;
}
