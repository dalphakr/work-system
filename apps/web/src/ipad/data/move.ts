import type { dataChange } from "@work-system/protocol/data-pulls";
import {
  countDataRows,
  scopedLife,
} from "@work-system/protocol/data-row-count";
import { moveDeviceChanges } from "@work-system/protocol/device-data";
import {
  foldRowChange,
  isRowChange,
  lifetime,
  mergeCascadeGroups,
  mergeWholeTable,
  RowChainConflict,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import { checkBranchMove } from "@work-system/protocol/row-edits";
import { sqlCell } from "@work-system/protocol/row-key";
import type { z } from "zod";

import { callCommand } from "../../api.ts";
import { LocalCommandError } from "../../features/local/client.ts";
import { checkDatabase, checkSource } from "./access.ts";
import {
  confirmedSelection,
  deviceChangeSnapshot,
  deviceTableKey,
  orderedDeviceChanges,
} from "./changes.ts";
import {
  conflict,
  deviceChangeDigest,
  type Journal,
  pendingChangeIds,
  saveCount,
  storedReceipt,
  type Transaction,
} from "./journal.ts";

type Change = z.infer<typeof dataChange>;
type Move = z.infer<typeof moveDeviceChanges>;

function rowIdentity(c: Change) {
  if (!isRowChange(c)) return;
  const witness = lifetime(c);
  if (witness) return scopedLife(c, witness);
}

// A sequential edit folds against the initial observation. Independent
// observations on different branches keep the incoming row (including its
// original comparison values) so branch preview can still detect conflicts.
function mergeRow(destination: RowChange, incoming: RowChange) {
  try {
    return foldRowChange(destination, incoming);
  } catch (error) {
    if (!(error instanceof RowChainConflict)) throw error;
    if (destination.op === "insert")
      throw conflict("Review the dependent edits to this inserted row.");
    if (
      destination.op !== "update" ||
      incoming.op !== "update" ||
      !incoming.rowKey
    )
      return incoming;
    // Preserve destination-only columns and their original comparison values.
    // A conflicting incoming column keeps both its observed and proposed value.
    const before = { ...incoming.before },
      after = { ...incoming.after };
    for (const [name, value] of Object.entries(destination.after)) {
      if (Object.hasOwn(after, name)) continue;
      const observed = destination.before[name];
      if (observed === undefined)
        throw conflict("The recorded column is missing.");
      before[name] = observed;
      after[name] = value;
    }
    const { columns, kind } = incoming.rowKey;
    const oldValues = columns.map((c) => sqlCell.parse(before[c.name]));
    const newValues = columns.map((c) =>
      sqlCell.parse(after[c.name] ?? before[c.name]),
    );
    const cascadeGroups = mergeCascadeGroups(
      destination.cascadeGroups,
      incoming.cascadeGroups,
    );
    const wholeTable = mergeWholeTable(
      destination.wholeTable,
      incoming.wholeTable,
    );
    return {
      ...incoming,
      before,
      after,
      ...(cascadeGroups ? { cascadeGroups } : {}),
      ...(wholeTable ? { wholeTable } : {}),
      rowKey: { kind, columns, oldValues, newValues },
      primaryKey:
        kind === "primary"
          ? Object.fromEntries(
              columns.map((c) => [c.name, sqlCell.parse(before[c.name])]),
            )
          : undefined,
    };
  }
}

function readSelection(db: Journal, args: Move) {
  const { snapshot, rows } = confirmedSelection(db, args);
  const destination = deviceChangeSnapshot(db, {
    ...args,
    branch: args.destinationBranch,
  });
  if (destination.hash !== args.destinationHash)
    throw conflict("The destination changed. Review the move again.");
  const touched = new Set(rows.map(rowIdentity).filter(Boolean));
  const selected = new Set(rows.map((c) => c.id));
  const pending = pendingChangeIds(db);
  if (
    [...snapshot.changes, ...destination.changes].some((c) => {
      const identity = rowIdentity(c);
      return (
        pending.has(c.id) &&
        (selected.has(c.id) || (identity && touched.has(identity)))
      );
    })
  )
    throw conflict(
      "Recover the pending upload or apply before moving these changes.",
    );
  if (
    snapshot.changes.some(
      (c) => !selected.has(c.id) && touched.has(rowIdentity(c)),
    )
  )
    throw conflict("Select the inserted row with its dependent edits.");
  return {
    source: snapshot.changes,
    remaining: snapshot.changes.filter((c) => !selected.has(c.id)),
    rows,
    destination,
  };
}

// A target ID can group structure/legacy changes with a witnessed row. A
// name alone cannot identify a recreated table or a table in another schema.
function moveTableTargets(
  source: Change[],
  destination: Change[],
  selected: Change[],
) {
  const byTarget = new Map<string, string>();
  function reference(c: Change) {
    if (!("tableName" in c) || !c.tableName || c.targetKind !== "table") return;
    return JSON.stringify([c.rdbId, c.schemaName, c.tableName, c.targetId]);
  }
  for (const c of [...source, ...destination]) {
    if (!isRowChange(c) || c.relationOid === undefined) continue;
    const ref = reference(c);
    if (ref) {
      const key = deviceTableKey({ ...c, relationOid: c.relationOid });
      if (byTarget.has(ref) && byTarget.get(ref) !== key)
        throw conflict("The saved target identifies different tables.");
      byTarget.set(ref, key);
    }
  }
  function table(c: Change) {
    if (isRowChange(c) && c.relationOid !== undefined)
      return deviceTableKey({ ...c, relationOid: c.relationOid });
    const ref = reference(c);
    return ref && byTarget.get(ref);
  }
  const touched = new Set(selected.map(table));
  const canonical = new Map<string, string>();
  for (const c of [...destination, ...selected]) {
    const key = table(c);
    if (key && touched.has(key) && !canonical.has(key))
      canonical.set(key, c.targetId);
  }
  return (c: Change) => {
    const key = table(c);
    return (key && canonical.get(key)) || c.targetId;
  };
}

function planMove(
  rows: Change[],
  destination: Change[],
  targetFor: (change: Change) => string,
) {
  const final = new Map(destination.map((c) => [c.id, c]));
  const byRow = new Map<string, RowChange[]>();
  let seq = 0;
  for (const c of destination) {
    seq = Math.max(seq, c.seq);
    const key = rowIdentity(c);
    if (key && isRowChange(c)) {
      const group = byRow.get(key);
      if (group) group.push(c);
      else byRow.set(key, [c]);
    }
  }
  for (const incoming of rows) {
    let moved: Change | null = incoming;
    const key = rowIdentity(incoming);
    let prior: RowChange | null = null;
    if (key && isRowChange(incoming)) {
      for (const earlier of byRow.get(key) ?? []) {
        prior = prior ? mergeRow(prior, earlier) : earlier;
        final.delete(earlier.id);
      }
      byRow.delete(key);
      if (prior) moved = mergeRow(prior, incoming);
    }
    if (!moved) continue;
    const position = prior ? prior.seq : Math.max(seq + 1, moved.seq);
    seq = Math.max(seq, position);
    if (prior) {
      moved = {
        ...moved,
        seq: position,
        version: Math.max(prior.version, incoming.version) + 1,
        recordedAt: new Date().toISOString(),
        recordedBy: incoming.recordedBy,
        recordedAgent: null,
      };
    } else {
      moved = { ...incoming, seq: position };
    }
    final.set(moved.id, moved);
    if (key && isRowChange(moved)) byRow.set(key, [moved]);
  }

  const existing = new Map(destination.map((c) => [c.id, c]));
  for (const [id, c] of final) {
    const targetId = targetFor(c);
    if (targetId !== c.targetId)
      final.set(id, {
        ...c,
        targetId,
        version: existing.get(id) === c ? c.version + 1 : c.version,
      });
  }
  return [...final.values()].sort((a, b) => a.seq - b.seq);
}

export async function move(tx: Transaction, input: unknown) {
  const args = moveDeviceChanges.parse(input);
  if (args.branch === args.destinationBranch)
    throw new LocalCommandError(
      "invalid_input",
      "Choose a different destination.",
    );
  const { db } = tx;
  const fingerprint = deviceChangeDigest({ operation: "move", args });
  const receipt = storedReceipt(db, args.requestId, fingerprint);
  if (receipt) return receipt;
  const { rows, destination, remaining, source } = readSelection(db, args);
  const final = orderedDeviceChanges(
    planMove(
      rows,
      destination.changes,
      moveTableTargets(source, destination.changes, rows),
    ),
    true,
  );
  const sourceAfter = orderedDeviceChanges(remaining, true);
  const pending = pendingChangeIds(db);
  const kept = new Map([...final, ...sourceAfter].map((c) => [c.id, c]));
  for (const c of [...source, ...destination.changes]) {
    if (
      pending.has(c.id) &&
      deviceChangeDigest(kept.get(c.id) ?? null) !== deviceChangeDigest(c)
    )
      throw conflict(
        "Recover the pending upload or apply before moving these changes.",
      );
  }
  const others = db.rows
    .filter(
      (r) => r.branch === args.destinationBranch && r.change.rdbId !== args.rdb,
    )
    .map((r) => r.change)
    .sort((a, b) => a.seq - b.seq);
  const otherRdbRows = countDataRows(others);
  await checkDatabase(tx, args.rdb, true, args.destinationBranch);
  await checkSource(tx, args.branch);
  const { rowCount } = await callCommand(
    checkBranchMove,
    {
      ...tx.id,
      rdb: args.rdb,
      branch: args.destinationBranch,
      local_changes: final,
      otherRdbRows,
    },
    tx.signal,
  );
  if (rowCount > 10000 || countDataRows(final) + otherRdbRows > 10000)
    throw new LocalCommandError(
      "too_many_changes",
      "Data changes are limited to 10,000 rows per branch.",
    );
  // Persist both branch orders and the request receipt in one CAS.
  db.rows = db.rows.filter(
    (r) =>
      r.change.rdbId !== args.rdb ||
      (r.branch !== args.branch && r.branch !== args.destinationBranch),
  );
  for (const change of final)
    db.rows.push({ branch: args.destinationBranch, change });
  for (const change of sourceAfter)
    db.rows.push({ branch: args.branch, change });
  if (
    deviceChangeSnapshot(db, { rdb: args.rdb, branch: args.destinationBranch })
      .hash !== deviceChangeDigest(final) ||
    deviceChangeSnapshot(db, args).hash !== deviceChangeDigest(sourceAfter)
  )
    throw conflict(
      "The resulting branch order changed. Review the move again.",
    );
  return saveCount(tx, args.requestId, fingerprint, remaining.length);
}
