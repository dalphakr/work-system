import type { Transaction } from "@work-system/db";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import {
  applyOriginalRowEdit,
  type CascadeApplyContext,
  type PlannedRowEdit,
} from "@work-system/db/original-row-edits";
import type { dataChange } from "@work-system/protocol/data-pulls";
import type { RowChange } from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-edits";
import { z } from "zod";
import { currentRequest } from "../account/request.ts";
import {
  isColumnAdd,
  isColumnDrop,
  isRename,
} from "../projects/data-pull-table-create.ts";
import { reconcileTableRowAnchorsByOid } from "./row-anchor-renames.ts";

const cells = z.record(z.string(), sqlCell);

type ColumnEvent =
  | { index: number; kind: "add"; from: string }
  | { index: number; kind: "rename"; from: string; to: string }
  | { index: number; kind: "drop"; from: string };

export function createCascadeApplyContext(
  changes: readonly z.infer<typeof dataChange>[],
): {
  ctx: CascadeApplyContext;
  advance: (currentIndex: number) => void;
  assertDrained: () => void;
} {
  const byIndex: { index: number; plan: PlannedRowEdit }[] = [];
  const colEventsByOid = new Map<number, ColumnEvent[]>();
  const pushEvent = (oid: number, event: ColumnEvent) => {
    const list = colEventsByOid.get(oid) ?? [];
    list.push(event);
    colEventsByOid.set(oid, list);
  };
  for (const [index, c] of changes.entries()) {
    if (isColumnAdd(c)) {
      pushEvent(c.before.relationOid, {
        index,
        kind: "add",
        from: c.after.column.name,
      });
      continue;
    }
    if (isRename(c) && c.before.columnNumber !== undefined) {
      pushEvent(c.before.relationOid, {
        index,
        kind: "rename",
        from: c.before.name,
        to: c.after.name,
      });
      continue;
    }
    if (isColumnDrop(c)) {
      pushEvent(c.before.relationOid, {
        index,
        kind: "drop",
        from: c.before.column.name,
      });
      continue;
    }
    if (
      (c.op !== "update" && c.op !== "delete") ||
      !c.originalRowId ||
      !c.rowKey ||
      !c.relationOid
    )
      continue;
    const before = cells.safeParse(c.before);
    const after = c.op === "update" ? cells.safeParse(c.after) : undefined;
    if (!before.success || (after && !after.success)) continue;
    byIndex.push({
      index,
      plan: {
        id: c.id,
        op: c.op,
        schemaName: c.schemaName,
        tableName: c.tableName,
        relationOid: c.relationOid,
        originalRowId: c.originalRowId,
        rowKey: c.rowKey,
        before: before.data,
        ...(after ? { after: after.data } : {}),
      },
    });
  }
  const projectPlan = (
    plan: PlannedRowEdit,
    afterIndex: number,
    beforeIndex: number,
  ): PlannedRowEdit => {
    const events = colEventsByOid.get(plan.relationOid);
    if (!events?.length) return plan;
    const branchToPhysical = new Map<string, string>();
    const addedBetween = new Set<string>();
    const droppedBetween = new Set<string>();
    for (const ev of events) {
      if (ev.index <= afterIndex || ev.index >= beforeIndex) continue;
      if (ev.kind === "add") {
        addedBetween.add(ev.from);
      } else if (ev.kind === "rename") {
        if (addedBetween.has(ev.from)) {
          addedBetween.delete(ev.from);
          addedBetween.add(ev.to);
        } else {
          const phys = branchToPhysical.get(ev.from) ?? ev.from;
          branchToPhysical.delete(ev.from);
          branchToPhysical.set(ev.to, phys);
        }
      } else {
        if (addedBetween.has(ev.from)) {
          addedBetween.delete(ev.from);
        } else {
          const phys = branchToPhysical.get(ev.from) ?? ev.from;
          branchToPhysical.delete(ev.from);
          droppedBetween.add(phys);
        }
      }
    }
    const physicalToBranch = new Map<string, string>();
    for (const [b, p] of branchToPhysical) {
      if (b !== p) physicalToBranch.set(p, b);
    }
    if (!addedBetween.size && !physicalToBranch.size && !droppedBetween.size)
      return plan;
    return {
      ...plan,
      ...(addedBetween.size ? { priorAddedColumns: addedBetween } : {}),
      ...(physicalToBranch.size
        ? {
            physicalToBranch,
            branchToPhysical: new Map(
              [...physicalToBranch].map(([p, b]) => [b, p]),
            ),
          }
        : {}),
      ...(droppedBetween.size ? { droppedBetween } : {}),
    };
  };
  const ctx: CascadeApplyContext = {
    remaining: byIndex.map((e) => projectPlan(e.plan, -1, e.index)),
    cascaded: new Map(),
  };
  return {
    ctx,
    advance(currentIndex: number) {
      ctx.remaining = byIndex
        .filter((e) => e.index > currentIndex)
        .map((e) => projectPlan(e.plan, currentIndex, e.index));
    },
    assertDrained() {
      if (ctx.cascaded.size > 0) throw new OriginalInsertError("conflict");
    },
  };
}

export async function applyWitnessedChange(
  tx: Transaction,
  scope: { workspaceId: string; rdbId: string; memberId: string },
  change: Exclude<RowChange, { op: "insert" }>,
  cascadeCtx?: CascadeApplyContext,
) {
  if (
    !change.originalRowId ||
    !change.rowKey ||
    !change.relationOid ||
    change.rdbId !== scope.rdbId
  )
    throw new OriginalInsertError("conflict");
  const before = cells.parse(change.before);
  const target = {
    schema: change.schemaName,
    table: change.tableName,
    relationOid: change.relationOid,
  };
  if (
    change.op === "update" &&
    change.rowKey.kind === "primary" &&
    change.rowKey.newValues
  )
    await reconcileTableRowAnchorsByOid(
      tx,
      scope.workspaceId,
      change.relationOid,
      change.schemaName,
      change.tableName,
    );
  return applyOriginalRowEdit(
    tx,
    scope,
    target,
    change.op === "update"
      ? {
          op: "update",
          rowKey: change.rowKey,
          originalRowId: change.originalRowId,
          before,
          after: cells.parse(change.after),
        }
      : {
          op: "delete",
          rowKey: change.rowKey,
          originalRowId: change.originalRowId,
          before,
        },
    currentRequest().sessionId,
    change.id,
    cascadeCtx,
  );
}
