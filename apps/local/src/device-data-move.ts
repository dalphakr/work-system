import type { DatabaseSync } from "node:sqlite";
import { canonicalJson } from "@work-system/protocol/canonical-json";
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
import {
  clearAcceptedChanges,
  confirmedSelection,
  deviceChangeDigest,
  deviceChangeSnapshot,
  deviceTableKey,
  orderedDeviceChanges,
  pendingChangeIds,
  saveCount,
  storedReceipt,
} from "./device-data-changes.ts";
import { attestMove, recordingMoveRequest } from "./device-move-proofs.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore } from "./private-store.ts";

type Change = z.infer<typeof dataChange>;
type Move = z.infer<typeof moveDeviceChanges>;
const conflict = (message: string) => new LocalError("conflict", message, 409);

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

function readSelection(db: DatabaseSync, args: Move) {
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
  for (const c of [
    ...destination,
    ...selected.filter((c) => c.recordedAgent !== null),
    ...selected,
  ]) {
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
  const removed = new Map<string, Change>();
  const writes = new Map<string, Change>();
  const transfers = new Set<string>();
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
        if (!writes.delete(earlier.id)) removed.set(earlier.id, earlier);
        transfers.delete(earlier.id);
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
      transfers.add(incoming.id);
      moved = { ...incoming, seq: position };
    }
    writes.set(moved.id, moved);
    final.set(moved.id, moved);
    if (key && isRowChange(moved)) byRow.set(key, [moved]);
  }
  const regrouped: Change[] = [];
  for (const [id, c] of final) {
    const targetId = targetFor(c);
    if (c.targetId === targetId) continue;
    const grouped = { ...c, targetId };
    if (writes.has(id)) writes.set(id, grouped);
    else {
      if (c.recordedAgent !== null)
        throw conflict(
          "Review the destination table before moving a signed recording.",
        );
      grouped.version++;
      regrouped.push(grouped);
    }
    final.set(id, grouped);
  }
  return {
    regrouped,
    final: [...final.values()].sort((a, b) => a.seq - b.seq),
    removed: [...removed.values()],
    writes,
    transfers,
  };
}

function countOtherRdbRows(db: DatabaseSync, args: Move) {
  const databases = db
    .prepare(
      "SELECT DISTINCT rdb_id FROM working_data_changes WHERE branch=? AND rdb_id<>? ORDER BY rdb_id",
    )
    .all(args.destinationBranch, args.rdb);
  let count = 0;
  for (const row of databases) {
    const { changes } = deviceChangeSnapshot(db, {
      ...args,
      rdb: String(row.rdb_id),
      branch: args.destinationBranch,
    });
    count += countDataRows(changes);
  }
  return count;
}

export async function moveDeviceData(
  store: PrivateStore,
  member: string,
  workspace: string | undefined,
  input: unknown,
  send: (name: string, body: unknown) => Promise<unknown>,
  stillBound: () => boolean,
) {
  const args = moveDeviceChanges.parse(input);
  if (
    args.expectedMemberId !== member ||
    args.expectedWorkspaceId !== workspace
  )
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  if (args.branch === args.destinationBranch)
    throw new LocalError("invalid_input", "Choose a different destination.");
  const db = store.db;
  const fingerprint = deviceChangeDigest({ operation: "move", args });
  const receipt = storedReceipt(db, args.requestId, fingerprint);
  if (receipt) return receipt;
  const { rows, destination, remaining, source } = readSelection(db, args);
  const plan = planMove(
    rows,
    destination.changes,
    moveTableTargets(source, destination.changes, rows),
  );
  const final = orderedDeviceChanges(plan.final);
  const sourceAfter = orderedDeviceChanges(remaining);
  const signing = recordingMoveRequest(
    db,
    args,
    source,
    destination.changes,
    sourceAfter,
    final,
  );
  const otherRdbRows = countOtherRdbRows(db, args);
  const result = await send(checkBranchMove.name, {
    rdb: args.rdb,
    branch: args.destinationBranch,
    expectedWorkspaceId: workspace,
    expectedMemberId: member,
    local_changes: final,
    otherRdbRows,
  });
  if (!stillBound())
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  const { rowCount } = checkBranchMove.output.parse(result);
  if (rowCount > 10000)
    throw new LocalError(
      "too_many_changes",
      "Data changes are limited to 10,000 rows per branch.",
    );
  const destinationScope = { ...args, branch: args.destinationBranch };
  const proofs = signing ? await attestMove(signing, send) : undefined;
  if (!stillBound())
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  return store.transaction(() => {
    const prior = storedReceipt(db, args.requestId, fingerprint);
    if (prior) return prior;
    const checked = readSelection(db, args);
    if (signing) {
      const verified = recordingMoveRequest(
        db,
        args,
        checked.source,
        checked.destination.changes,
        sourceAfter,
        final,
      );
      if (!verified || canonicalJson(verified) !== canonicalJson(signing))
        throw conflict(
          "The recorded source or destination changed. Review the move again.",
        );
    }
    const pending = pendingChangeIds(db);
    if (plan.regrouped.some((c) => pending.has(c.id)))
      throw conflict(
        "Recover the pending upload or apply before moving these changes.",
      );
    if (countOtherRdbRows(db, args) !== otherRdbRows)
      throw conflict("The destination changed. Review the move again.");
    clearAcceptedChanges(
      db,
      { ...args, branch: args.destinationBranch },
      plan.removed,
    );
    const updateBranch = db.prepare(
      "UPDATE working_data_changes SET branch=?,data=? WHERE id=? AND branch=? AND rdb_id=?",
    );

    const clearMarker = db.prepare(
      "DELETE FROM data_original_conflicts WHERE change_id=?",
    );
    const regroup = db.prepare(
      "UPDATE working_data_changes SET data=? WHERE id=? AND branch=? AND rdb_id=?",
    );
    for (const c of plan.regrouped) {
      regroup.run(JSON.stringify(c), c.id, args.destinationBranch, args.rdb);
      clearMarker.run(c.id);
    }
    const insert = db.prepare(
      "INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)",
    );
    const writes = new Map(plan.writes);
    for (const c of rows) {
      const transfer = writes.get(c.id);
      if (transfer && plan.transfers.has(c.id)) {
        updateBranch.run(
          args.destinationBranch,
          JSON.stringify(transfer),
          c.id,
          args.branch,
          args.rdb,
        );
        clearMarker.run(c.id);
        writes.delete(c.id);
      } else clearAcceptedChanges(db, args, [c]);
    }
    for (const c of writes.values())
      insert.run(c.id, args.destinationBranch, JSON.stringify(c));
    if (proofs) {
      const saveProof = db.prepare(
        "INSERT INTO data_recording_proofs(change_id,version,proof) VALUES(?,?,?) ON CONFLICT(change_id) DO UPDATE SET version=excluded.version,proof=excluded.proof",
      );
      const persistOrder = db.prepare(
        "UPDATE working_data_changes SET data=json_set(data,'$.seq',?) WHERE id=? AND branch=? AND rdb_id=? AND json_extract(data,'$.seq')<>?",
      );
      for (const [branch, changes] of [
        [args.branch, sourceAfter],
        [args.destinationBranch, final],
      ] as const) {
        for (const c of changes) {
          const changed = persistOrder.run(
            c.seq,
            c.id,
            branch,
            args.rdb,
            c.seq,
          );
          if ((changed.changes || proofs[c.id]) && pending.has(c.id))
            throw conflict(
              "Recover the pending upload or apply before moving these changes.",
            );
          const proof = proofs[c.id];
          if (proof) saveProof.run(c.id, c.version, proof);
        }
      }
    }
    if (
      deviceChangeSnapshot(db, destinationScope).hash !==
        deviceChangeDigest(final) ||
      deviceChangeSnapshot(db, args).hash !== deviceChangeDigest(sourceAfter)
    )
      throw conflict(
        "The resulting branch order changed. Review the move again.",
      );
    return saveCount(db, args.requestId, fingerprint, remaining.length);
  });
}
