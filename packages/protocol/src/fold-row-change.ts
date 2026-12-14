// DV-04. Only a witnessed lifetime (or an explicit branch insertion) can
// connect two edits. Equal keys or equal row contents do not establish identity.
import type { z } from "zod";
import type { dataChange } from "./data-pulls.ts";
import { sqlCell } from "./row-key.ts";

type Change = z.infer<typeof dataChange>;
export type RowChange = Extract<Change, { op: "insert" | "update" | "delete" }>;
export const isRowChange = (c: Change): c is RowChange =>
  c.op === "insert" || c.op === "update" || c.op === "delete";
export class RowChainConflict extends Error {}
export function lifetime(c: RowChange) {
  return c.op === "insert"
    ? `insert:${c.id}`
    : c.originalRowId
      ? `original:${c.originalRowId}`
      : c.insertChangeId
        ? `insert:${c.insertChangeId}`
        : undefined;
}
function field(
  row: Extract<RowChange, { op: "insert" }>["after"],
  name: string,
) {
  const value = row[name];
  if (value === undefined || !Object.hasOwn(row, name))
    throw new RowChainConflict();
  return value;
}
function equal(a: unknown, b: unknown) {
  const x = sqlCell.safeParse(a),
    y = sqlCell.safeParse(b);
  return (
    x.success &&
    y.success &&
    x.data.type === y.data.type &&
    x.data.text === y.data.text
  );
}
export function mergeCascadeGroups(
  a?: readonly string[],
  b?: readonly string[],
): string[] | undefined {
  if (!a?.length && !b?.length) return undefined;
  return [...new Set([...(a ?? []), ...(b ?? [])])].sort();
}
export function mergeWholeTable(
  a?: readonly ("update" | "delete")[],
  b?: readonly ("update" | "delete")[],
): ("update" | "delete")[] | undefined {
  if (!a?.length && !b?.length) return undefined;
  return [...new Set([...(a ?? []), ...(b ?? [])])].sort();
}
export function foldRowChange(
  first: RowChange,
  next: RowChange,
): RowChange | null {
  if (
    first.rdbId !== next.rdbId ||
    first.relationOid !== next.relationOid ||
    first.createdTable?.id !== next.createdTable?.id ||
    first.createdTable?.version !== next.createdTable?.version ||
    first.createdTable?.targetId !== next.createdTable?.targetId ||
    first.schemaName !== next.schemaName ||
    first.tableName !== next.tableName ||
    !lifetime(first) ||
    lifetime(first) !== lifetime(next) ||
    first.op === "delete" ||
    next.op === "insert" ||
    !next.rowKey ||
    !first.rowKey
  )
    throw new RowChainConflict();
  if (
    first.rowKey.kind !== next.rowKey.kind ||
    first.rowKey.columns.length !== next.rowKey.columns.length ||
    first.rowKey.columns.some(
      (c, i) =>
        c.name !== next.rowKey?.columns[i]?.name ||
        c.type !== next.rowKey.columns[i]?.type ||
        !equal(first.rowKey?.newValues[i], next.rowKey.oldValues[i]),
    )
  )
    throw new RowChainConflict();
  // Only previously touched columns are fixed by an update. An unrelated
  // column may have changed in the source since the first observation.
  if (
    Object.keys(first.after).some((n) => !equal(first.after[n], next.before[n]))
  )
    throw new RowChainConflict();
  // Retain the position that vacated a key before a subsequent insertion.
  const base = { seq: first.seq, version: first.version + 1 };
  const cascadeGroups = mergeCascadeGroups(
    first.cascadeGroups,
    next.cascadeGroups,
  );
  const wholeTable = mergeWholeTable(first.wholeTable, next.wholeTable);
  if (first.op === "insert") {
    if (next.op === "delete") return null;
    const after = { ...first.after, ...next.after },
      rowKey = { ...first.rowKey, newValues: next.rowKey.newValues };
    return {
      ...first,
      seq: next.cascadeGroups?.length
        ? Math.max(first.seq, next.seq)
        : base.seq,
      version: base.version,
      after,
      rowKey,
      ...(cascadeGroups ? { cascadeGroups } : {}),
      ...(wholeTable ? { wholeTable } : {}),
      primaryKey:
        rowKey.kind === "primary"
          ? Object.fromEntries(
              rowKey.columns.map((c) => [c.name, field(after, c.name)]),
            )
          : undefined,
    };
  }
  const original = {
    ...next.before,
    ...Object.fromEntries(
      Object.keys(first.after).map((n) => [n, field(first.before, n)]),
    ),
  };
  if (next.op === "delete")
    return {
      ...next,
      id: first.id,
      // A delete may rely on child rows removed after the first edit (P-284).
      // orderRowChanges still places any vacated key before a later reuse.
      seq: Math.max(first.seq, next.seq),
      targetId: first.targetId,
      version: base.version,
      before: original,
      ...(cascadeGroups ? { cascadeGroups } : {}),
      ...(wholeTable ? { wholeTable } : {}),
      rowKey: {
        kind: first.rowKey.kind,
        columns: first.rowKey.columns,
        oldValues: first.rowKey.oldValues,
      },
      primaryKey: first.primaryKey,
    };
  const after = Object.fromEntries(
    Object.entries({ ...first.after, ...next.after }).filter(
      ([n, v]) => !equal(original[n], v),
    ),
  );
  if (!Object.keys(after).length) return null;
  const keyMoved = (key: { oldValues: unknown[]; newValues: unknown[] }) =>
    key.oldValues.some((v, i) => !equal(v, key.newValues[i]));
  const advanceSeq =
    keyMoved(next.rowKey) ||
    Boolean(next.cascadeGroups?.length) ||
    (!keyMoved(first.rowKey) &&
      !first.cascadeGroups?.length &&
      Object.keys(next.after).some((n) => !Object.hasOwn(first.after, n)));
  return {
    ...first,
    seq: advanceSeq ? Math.max(first.seq, next.seq) : base.seq,
    version: base.version,
    before: original,
    after,
    ...(cascadeGroups ? { cascadeGroups } : {}),
    ...(wholeTable ? { wholeTable } : {}),
    rowKey: { ...first.rowKey, newValues: next.rowKey.newValues },
  };
}

// A folded edit keeps one identity and its initial/final keys. Its position
// may have to move if another approved edit first vacates its destination.
export function orderRowChanges<T extends Change>(changes: T[]): T[] {
  const sorted = [...changes].sort((a, b) => a.seq - b.seq);
  function keySlots(c: Change) {
    if (!isRowChange(c) || !c.rowKey) return {};
    const key = c.rowKey;
    const slot = (values: z.infer<typeof sqlCell>[]) =>
      JSON.stringify([
        c.rdbId,
        c.schemaName,
        c.tableName,
        c.relationOid,
        key.kind,
        key.columns.map((col) => [col.name, col.type]),
        values.map((v) => v.text),
      ]);
    return {
      from: "oldValues" in key ? slot(key.oldValues) : undefined,
      to: "newValues" in key ? slot(key.newValues) : undefined,
    };
  }
  const slots = sorted.map(keySlots);
  const vacated = new Map<string, number>();
  for (const [i, k] of slots.entries())
    if (k.from && k.from !== k.to) vacated.set(k.from, i);
  const done = new Set<number>();
  const order: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (done.has(i)) continue;
    const chain: number[] = [],
      visiting = new Set<number>();
    let j: number | undefined = i;
    while (j !== undefined && !done.has(j)) {
      if (visiting.has(j))
        throw new RowChainConflict(
          "The folded keys require an intermediate move.",
        );
      visiting.add(j);
      chain.push(j);
      const dest: string | undefined = slots[j]?.to;
      j = dest && dest !== slots[j]?.from ? vacated.get(dest) : undefined;
    }
    while (chain.length) {
      const index = chain.pop();
      if (index === undefined) break;
      done.add(index);
      order.push(index);
    }
  }
  return order.map((index, i) => {
    const row = sorted[index],
      position = sorted[i];
    if (!row || !position) throw new RowChainConflict();
    return row.seq === position.seq ? row : { ...row, seq: position.seq };
  });
}
