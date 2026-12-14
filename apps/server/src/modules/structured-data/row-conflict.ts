// DE-05 / DR-13: callers establish access to the request or PR. Never use
// the key alone to inspect a replacement row or mint a new witness here.
import type { Transaction } from "@work-system/db";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import { captureOriginalRow } from "@work-system/db/original-row-edits";
import type { rowConflictDetail } from "@work-system/protocol/data-apply";
import type { RowChange } from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-key";
import { z } from "zod";

type Detail = z.infer<typeof rowConflictDetail>;
const cells = z.record(z.string(), sqlCell);
export async function describeRowConflict(
  tx: Transaction,
  scope: { workspaceId: string; memberId: string; rdbId: string },
  change: RowChange,
  includeKeyConflict = true,
  addedColumns?: ReadonlySet<string>,
  droppedColumns?: ReadonlySet<string>,
): Promise<Detail> {
  const unknown: Detail = { kind: "unclassified", choices: [], columns: [] };
  if (change.op === "insert" || change.rdbId !== scope.rdbId) return unknown;
  const unverified: Detail = {
    kind: "identity_unverified",
    choices: ["keep_original"],
    columns: [],
  };
  if (!change.originalRowId || !change.rowKey || !change.relationOid)
    return unverified;
  const keyChange =
    change.op === "update" &&
    change.rowKey.newValues.some(
      (v, i) => v.text !== change.rowKey?.oldValues[i]?.text,
    );
  const before = cells.parse(change.before);
  const after = change.op === "update" ? cells.parse(change.after) : null;
  let current: z.infer<typeof cells>;
  try {
    const observed = await captureOriginalRow(
      tx,
      scope,
      {
        schema: change.schemaName,
        table: change.tableName,
        relationOid: change.relationOid,
      },
      change.rowKey,
      change.originalRowId,
      keyChange && after && includeKeyConflict
        ? { after, newValues: change.rowKey.newValues }
        : undefined,
    );
    current = observed.before;
    if (keyChange) {
      if (
        after &&
        observed.occupied &&
        Object.keys(after).every(
          (name) =>
            Object.hasOwn(current, name) &&
            Object.hasOwn(before, name) &&
            after[name]?.type === current[name]?.type &&
            before[name]?.type === current[name]?.type &&
            before[name]?.text === current[name]?.text,
        )
      ) {
        return {
          kind: "key_occupied",
          choices: ["keep_original"],
          columns: [],
        };
      }
      return unknown;
    }
  } catch (error) {
    if (error instanceof OriginalInsertError && error.code === "conflict")
      return unverified;
    throw error;
  }
  const fields = after
    ? Object.keys(after).sort()
    : Object.keys(current)
        .filter((n) => !droppedColumns?.has(n) || Object.hasOwn(before, n))
        .sort();
  if (!after) {
    const beforeCount = Object.keys(before).filter(
      (n) => !addedColumns?.has(n) || Object.hasOwn(current, n),
    ).length;
    if (
      fields.length !== beforeCount ||
      Object.keys(before).some(
        (name) => !Object.hasOwn(current, name) && !addedColumns?.has(name),
      )
    )
      return unknown;
  }
  const columns: Detail["columns"] = [];
  for (const name of fields) {
    const recorded = before[name],
      actual = current[name],
      mine = after?.[name] ?? null;
    if (after && addedColumns?.has(name) && !Object.hasOwn(current, name)) {
      if (
        !Object.hasOwn(before, name) ||
        !recorded ||
        (mine && mine.type !== recorded.type)
      )
        return unknown;
      continue;
    }
    if (
      !Object.hasOwn(before, name) ||
      !Object.hasOwn(current, name) ||
      !actual ||
      !recorded ||
      recorded.type !== actual.type ||
      (mine && mine.type !== actual.type)
    )
      return unknown;
    if (recorded.text !== actual.text)
      columns.push({ name, current: actual, recorded, mine });
  }
  if (!columns.length) return unknown;
  return {
    kind: after ? "update_update" : "delete_update",
    choices: ["keep_original", "keep_mine"],
    columns,
  };
}
