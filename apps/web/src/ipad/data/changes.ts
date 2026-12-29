// The pure edit planner follows apps/local/src/device-data-changes.ts.
// Persistence is a single protected journal replacement, including the receipt.
import { dataBranchCommands } from "@work-system/protocol/data-branches";
import { dataChange } from "@work-system/protocol/data-pulls";
import { countDataRows } from "@work-system/protocol/data-row-count";
import {
  deviceColumnAdd,
  deviceColumnAlteration,
  deviceColumnDrop,
  deviceColumnNarrow,
  deviceColumnRestore,
  deviceColumnTypeChange,
  deviceNarrowRestore,
  deviceSchemaCreate,
  deviceSchemaEdit,
  deviceTableDrop,
  deviceTableIndex,
  deviceTableRestore,
  discardDeviceChanges,
  isValidDeviceRename,
  isValidNewTableProposal,
  isValidTableComment,
  recordDeviceChanges,
  recordedDeviceEntity,
  recordedDeviceMetricView,
  deviceChangeScope as scope,
} from "@work-system/protocol/device-data";
import {
  foldRowChange,
  isRowChange,
  lifetime,
  orderRowChanges,
  RowChainConflict,
} from "@work-system/protocol/fold-row-change";
import {
  columnDependencyKey,
  recordedColumnAdd,
} from "@work-system/protocol/table-column-add";
import { supersededByColumnDrop } from "@work-system/protocol/table-column-drop";
import { calculatedTableComment } from "@work-system/protocol/table-comment";
import { calculatedTableCreate } from "@work-system/protocol/table-create";
import { supersededByTableDrop } from "@work-system/protocol/table-drop";
import {
  calculatedRename,
  parsedRename,
  validRename,
} from "@work-system/protocol/table-rename";
import {
  calculatedViewChange,
  parsedViewChange,
  type ViewState,
} from "@work-system/protocol/view-ddl";
import { z } from "zod";

import { callCommand } from "../../api.ts";
import { LocalCommandError as LocalError } from "../../features/local/client.ts";
import { dataRequestId as postId } from "../../features/projects/data-apply.ts";
import { checkDatabase, checkSource, issue } from "./access.ts";
import {
  clearAcceptedChanges,
  conflict,
  deviceChangeDigest,
  type Journal,
  pendingChangeIds,
  sameValue,
  saveCount,
  storedReceipt,
  type Transaction,
} from "./journal.ts";

type Scope = z.infer<typeof scope>;
type Change = z.infer<typeof dataChange>;
type NewTableChange = Extract<Change, { op: "structure" }> & {
  targetKind: "table";
  tableName: string;
  before: null;
};

const tableProposalFields = calculatedTableCreate
  .omit({ branch: true })
  .strip();

export function isNewTableChange(change: Change): change is NewTableChange {
  if (change.op !== "structure" || change.keptValues !== undefined)
    return false;
  const parsed = tableProposalFields.safeParse(change);
  return parsed.success && isValidNewTableProposal(parsed.data);
}

const commentFields = calculatedTableComment
  .omit({ branch: true })
  .strip()
  .refine(isValidTableComment);
const retainedFields = z.union([
  deviceColumnDrop,
  deviceColumnNarrow,
  deviceTableDrop,
]);
const structureFields = z.union([
  deviceTableIndex,
  deviceTableRestore,
  deviceColumnTypeChange,
  deviceNarrowRestore,
  deviceColumnRestore,
  deviceColumnAdd,
  deviceColumnAlteration,
]);
export function recordedTableEdit(change: Change) {
  if (change.op !== "structure" || change.before === null) return undefined;
  if (change.keptValues !== undefined) {
    const retained = retainedFields.safeParse(change);
    return retained.success ? retained.data : undefined;
  }
  const comment = commentFields.safeParse(change);
  if (comment.success) return comment.data;
  const structure = structureFields.safeParse(change);
  if (structure.success) return structure.data;
  const rename = parsedRename(change);
  return rename && isValidDeviceRename(rename) ? rename : undefined;
}

export function deviceTableKey(c: {
  rdbId: string;
  schemaName: string;
  tableName: string;
  relationOid: number;
}) {
  return JSON.stringify([c.rdbId, c.schemaName, c.tableName, c.relationOid]);
}

function isViewRow(
  row: z.infer<typeof recordDeviceChanges>["changes"][number],
): row is z.infer<typeof calculatedViewChange> {
  return calculatedViewChange.safeParse(row).success;
}

const stackableRename = calculatedRename.omit({ branch: true }).strip();
function isSchemaRenameStackableTableEdit(
  c: z.infer<typeof recordDeviceChanges>["changes"][number] | Change,
) {
  if (c.op !== "structure" || c.targetKind !== "table") return false;
  if (c.before === null) {
    if ("keptValues" in c && c.keptValues !== undefined) return false;
    const parsed = tableProposalFields.safeParse(c);
    return (
      parsed.success &&
      isValidNewTableProposal(parsed.data) &&
      !parsed.data.after.createdSchema
    );
  }
  if ("keptValues" in c && c.keptValues !== undefined)
    return (
      deviceColumnDrop.safeParse(c).success ||
      deviceTableDrop.safeParse(c).success ||
      deviceColumnNarrow.safeParse(c).success
    );
  if (
    commentFields.safeParse(c).success ||
    deviceColumnAdd.safeParse(c).success ||
    deviceColumnAlteration.safeParse(c).success ||
    deviceColumnTypeChange.safeParse(c).success ||
    deviceTableIndex.safeParse(c).success
  )
    return true;
  const rename = stackableRename.safeParse(c);
  return (
    rename.success &&
    validRename(rename.data) &&
    isValidDeviceRename(rename.data)
  );
}

function migrateTableTargets(
  targets: Map<string, string>,
  rdbId: string,
  fromSchema: string,
  toSchema: string,
) {
  const moved: [string, string][] = [];
  for (const [key, targetId] of targets) {
    const parsed = z
      .tuple([z.string(), z.string(), z.string(), z.number()])
      .safeParse(JSON.parse(key));
    if (!parsed.success) continue;
    const [r, s, t, oid] = parsed.data;
    if (r === rdbId && s === fromSchema) {
      targets.delete(key);
      moved.push([
        deviceTableKey({
          rdbId: r,
          schemaName: toSchema,
          tableName: t,
          relationOid: oid,
        }),
        targetId,
      ]);
    }
  }
  for (const [key, targetId] of moved) targets.set(key, targetId);
}

function trackTableEdit(
  targets: Map<string, string>,
  edit: NonNullable<ReturnType<typeof recordedTableEdit>>,
  targetId: string,
) {
  const physical = { ...edit, relationOid: edit.before.relationOid };
  const key = deviceTableKey(physical);
  if (
    edit.after &&
    "name" in edit.after &&
    edit.after.columnNumber === undefined
  ) {
    targets.delete(key);
    targets.set(
      deviceTableKey({ ...physical, tableName: edit.after.name }),
      targetId,
    );
  } else {
    targets.set(key, targetId);
  }
}

export function deviceChangeSnapshot(
  db: Journal,
  { rdb, branch }: Pick<Scope, "rdb" | "branch">,
  verifyOrder = false,
) {
  const rows = db.rows
    .filter((r) => r.branch === branch && r.change.rdbId === rdb)
    .map((r) => r.change)
    .sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const changes = orderedDeviceChanges(rows, verifyOrder);
  return { changes, hash: deviceChangeDigest(changes) };
}
export function orderedDeviceChanges(changes: Change[], verifyOrder = false) {
  try {
    return orderRowChanges(changes);
  } catch (e) {
    if (e instanceof RowChainConflict) {
      if (verifyOrder)
        throw new LocalError(
          "conflict",
          "The row keys require an intermediate move.",
        );
      // Keep existing recordings readable for correction or discard.
      return changes;
    }
    throw e;
  }
}

export function confirmedSelection(
  db: Journal,
  args: z.infer<typeof discardDeviceChanges>,
) {
  const snapshot = deviceChangeSnapshot(db, args);
  const selected = new Map(args.changes.map((c) => [c.id, c.version]));
  if (selected.size !== args.changes.length)
    throw new LocalError("invalid_input", "Choose each change only once.");
  const rows = snapshot.changes.filter((c) => selected.has(c.id));
  if (
    snapshot.hash !== args.baseHash ||
    rows.length !== selected.size ||
    rows.some(
      (c) =>
        c.version !== selected.get(c.id) ||
        c.recordedBy !== args.expectedMemberId,
    )
  )
    throw new LocalError(
      "conflict",
      "Local changes have changed. Review the selection again.",
    );
  if (
    snapshot.changes.some(
      (c) =>
        (c.op === "update" || c.op === "delete") &&
        c.insertChangeId &&
        selected.has(c.insertChangeId) &&
        !selected.has(c.id),
    )
  )
    throw new LocalError(
      "conflict",
      "Select the dependent edits to this inserted row as well.",
    );
  return { snapshot, rows };
}

export async function readChanges(tx: Transaction, input: unknown) {
  const args = scope.parse(input);
  const snapshot = deviceChangeSnapshot(tx.db, args);
  const pendingApplies = tx.db.applies
    .filter((a) => a.rdb === args.rdb && a.state === "pending")
    .sort((a, b) => a.requestId.localeCompare(b.requestId))
    .map(({ requestId, targets }) => ({ requestId, targetIds: targets }));
  if (
    snapshot.changes.length ||
    (args.branch === "original" && pendingApplies.length)
  ) {
    await checkDatabase(tx, args.rdb);
    await checkSource(tx, args.branch);
    await tx.unchanged();
  }
  return args.branch === "original"
    ? { ...snapshot, pendingApplies }
    : snapshot;
}

export async function discard(tx: Transaction, input: unknown) {
  const args = discardDeviceChanges.parse(input);
  const { db } = tx;
  const fingerprint = deviceChangeDigest({ operation: "discard", args });
  const prior = storedReceipt(db, args.requestId, fingerprint);
  if (prior) return prior;
  const { snapshot, rows } = confirmedSelection(db, args);
  const pending = pendingChangeIds(db);
  if (rows.some((c) => pending.has(c.id)))
    throw conflict(
      "Recover the pending upload or apply before discarding these changes.",
    );
  await checkDatabase(tx, args.rdb);
  await checkSource(tx, args.branch);
  clearAcceptedChanges(db, args.branch, rows);
  return saveCount(
    tx,
    args.requestId,
    fingerprint,
    snapshot.changes.length - rows.length,
  );
}

export async function record(tx: Transaction, input: unknown) {
  const args = recordDeviceChanges.parse(input);
  const member = tx.id.expectedMemberId;
  if (
    args.changes.some((c) => c.rdbId !== args.rdb || c.branch !== args.branch)
  )
    throw new LocalError(
      "invalid_input",
      "The edit belongs to another database or branch.",
    );

  const fingerprint = deviceChangeDigest(args);
  const { db } = tx;
  const prior = storedReceipt(db, args.requestId, fingerprint);
  if (prior) return prior;
  const current = deviceChangeSnapshot(db, args);
  if (current.hash !== args.baseHash)
    throw new LocalError(
      "conflict",
      "Local changes have changed. Preview the edit again.",
    );
  const discarded = args.discards ?? [];
  if (!args.changes.length && !discarded.length)
    throw new LocalError("invalid_input", "Choose at least one change.");
  const removals = new Set<string>();
  if (discarded.length) {
    const { rows } = confirmedSelection(db, { ...args, changes: discarded });
    const pending = pendingChangeIds(db);
    for (const row of rows) {
      if (pending.has(row.id))
        throw new LocalError(
          "conflict",
          "Recover the pending upload or apply before discarding these changes.",
        );
      removals.add(row.id);
    }
  }
  const kept = current.changes.filter((c) => !removals.has(c.id));
  for (const c of kept) {
    const ref = "createdTable" in c ? c.createdTable : undefined;
    const parent =
      c.op === "structure" && c.after && "createdSchema" in c.after
        ? c.after.createdSchema
        : undefined;
    if (
      (ref && removals.has(ref.id)) ||
      (parent &&
        typeof parent === "object" &&
        "id" in parent &&
        typeof parent.id === "string" &&
        removals.has(parent.id))
    )
      throw new LocalError("conflict", "Select the dependent changes as well.");
  }
  const targets = new Map<string, string>();
  // 08 DE-09: later definitions of a view keep the target of its first change.
  const viewTargets = new Map<string, string>();
  const viewKey = (rdbId: string, view: ViewState) =>
    JSON.stringify([rdbId, view.schema, view.name]);
  function trackViewTarget(
    rdbId: string,
    view: { before: ViewState | null; after: ViewState | null },
    targetId: string,
  ) {
    if (view.before) viewTargets.delete(viewKey(rdbId, view.before));
    if (view.after) viewTargets.set(viewKey(rdbId, view.after), targetId);
  }
  const usedTargets = new Set(current.changes.map((c) => c.targetId));
  const newTables = new Set<string>();
  const newSchemas = new Map<string, Change>();
  // DE-07: a removed schema stands alone with its own table drops; a renamed
  // schema allows supported table structure edits in seq order while still
  // blocking row writes and unsupported structure edits.
  const droppedSchemas = new Set<string>();
  const activeRenames = new Map<
    string,
    { oid: number; targetId: string; chain: Set<string> }
  >();
  const renamedAway = new Map<string, { oid: number; targetId: string }>();
  const schemaTouches = new Map<
    string,
    { nonStackable: boolean; fromCurrent: boolean; nonTableDrop: boolean }
  >();
  function noteSchemaTouch(c: Change, fromCurrent: boolean) {
    if (c.op === "entity" || c.op === "metric_view") return;
    const key = JSON.stringify([c.rdbId, c.schemaName]);
    const prev = schemaTouches.get(key) ?? {
      nonStackable: false,
      fromCurrent: false,
      nonTableDrop: false,
    };
    const stackable = isSchemaRenameStackableTableEdit(c);
    const isTableDropChange =
      c.op === "structure" &&
      c.targetKind === "table" &&
      c.before !== null &&
      c.after === null;
    schemaTouches.set(key, {
      nonStackable: prev.nonStackable || !stackable,
      fromCurrent: prev.fromCurrent || fromCurrent,
      nonTableDrop: prev.nonTableDrop || !isTableDropChange,
    });
  }
  function rememberSchemaEdit(c: Change) {
    const edit = deviceSchemaEdit(c);
    if (!edit) return;
    const fromKey = JSON.stringify([edit.rdbId, edit.schemaName]);
    if (edit.after === null) {
      const existing = activeRenames.get(fromKey);
      if (existing) {
        activeRenames.delete(fromKey);
        for (const name of existing.chain) {
          const key = JSON.stringify([edit.rdbId, name]);
          droppedSchemas.add(key);
          renamedAway.delete(key);
        }
      } else {
        droppedSchemas.add(fromKey);
      }
      return;
    }
    const toKey = JSON.stringify([edit.rdbId, edit.after.name]);
    const existing = activeRenames.get(fromKey);
    if (existing) {
      activeRenames.delete(fromKey);
      existing.chain.add(edit.after.name);
      activeRenames.set(toKey, existing);
      renamedAway.delete(toKey);
      renamedAway.set(fromKey, {
        oid: existing.oid,
        targetId: existing.targetId,
      });
    } else {
      const entry = {
        oid: edit.before.oid,
        targetId: c.targetId,
        chain: new Set([edit.schemaName, edit.after.name]),
      };
      activeRenames.set(toKey, entry);
      renamedAway.delete(toKey);
      renamedAway.set(fromKey, { oid: edit.before.oid, targetId: c.targetId });
    }
    migrateTableTargets(targets, edit.rdbId, edit.schemaName, edit.after.name);
    const movedNewTables: string[] = [];
    for (const key of newTables) {
      const [r, s, t] = JSON.parse(key) as [string, string, string];
      if (r === edit.rdbId && s === edit.schemaName) {
        newTables.delete(key);
        movedNewTables.push(JSON.stringify([r, edit.after.name, t]));
      }
    }
    for (const key of movedNewTables) newTables.add(key);
  }
  const definitionTargets = new Map<
    string,
    {
      snapshot: Extract<Change, { op: "entity" | "metric_view" }>["after"];
      targetId: string;
      metricChange?: Extract<Change, { op: "metric_view" }>;
    }
  >();
  const additions = new Map<string, number>();
  function rememberAddition(c: Change) {
    if (c.op !== "structure") return;
    const parsed = recordedColumnAdd.safeParse(c);
    if (!parsed.success) return;
    additions.set(
      columnDependencyKey(
        c,
        parsed.data.after.relationOid,
        parsed.data.after.column.name,
      ),
      c.seq,
    );
  }
  for (const c of kept) {
    rememberAddition(c);
    const view = parsedViewChange(c);
    if (view) {
      noteSchemaTouch(c, true);
      trackViewTarget(c.rdbId, view, c.targetId);
      continue;
    }
    if (c.op === "entity" || c.op === "metric_view") {
      const schema =
        c.op === "entity" ? recordedDeviceEntity : recordedDeviceMetricView;
      const definition = schema.safeParse(c);
      if (definition.success)
        definitionTargets.set(`${c.op}:${c.name}`, {
          snapshot: definition.data.after,
          targetId: c.targetId,
          ...(c.op === "metric_view" && { metricChange: c }),
        });
    } else if (
      (c.op === "insert" || c.op === "update" || c.op === "delete") &&
      c.relationOid !== undefined
    ) {
      noteSchemaTouch(c, true);
      targets.set(
        deviceTableKey({ ...c, relationOid: c.relationOid }),
        c.targetId,
      );
    } else if (
      c.targetKind === "schema" &&
      deviceSchemaCreate.safeParse(c).success
    )
      newSchemas.set(c.schemaName, c);
    else if (deviceSchemaEdit(c)) rememberSchemaEdit(c);
    else if (isNewTableChange(c)) {
      noteSchemaTouch(c, true);
      newTables.add(JSON.stringify([c.rdbId, c.schemaName, c.tableName]));
    } else {
      noteSchemaTouch(c, true);
      const edit = recordedTableEdit(c);
      if (edit) trackTableEdit(targets, edit, c.targetId);
    }
  }
  const existingIds = new Set(current.changes.map((c) => c.id));
  let seq = Math.max(0, ...current.changes.map((c) => c.seq));
  const writes = new Map<string, Change>();
  // A send whose reply was lost has an immutable prefix. Later edits start
  // from that prefix so acknowledgement can remove it without losing a delta.
  const inFlight = pendingChangeIds(db);
  const byLifetime = new Map(
    kept.filter(isRowChange).flatMap((c) => {
      const id = lifetime(c);
      return id && !inFlight.has(c.id) ? [[id, c] as const] : [];
    }),
  );
  let changeCount = kept.length;
  const published = new Map<
    string,
    z.input<
      typeof dataBranchCommands.verifyCreatedTables.input
    >["tables"][number]
  >();
  for (const row of args.changes) {
    const schemaConflict = () =>
      new LocalError("conflict", "This branch already changes the schema.");
    if (row.op !== "entity" && row.op !== "metric_view") {
      const schemaKey = JSON.stringify([row.rdbId, row.schemaName]);
      if (droppedSchemas.has(schemaKey)) throw schemaConflict();
      if (row.op === "structure" && row.targetKind === "schema") {
        if (row.before === null) {
          if (
            newSchemas.has(row.schemaName) ||
            activeRenames.has(schemaKey) ||
            renamedAway.has(schemaKey)
          )
            throw schemaConflict();
        } else if (row.after === null) {
          const touch = schemaTouches.get(schemaKey);
          const existing = activeRenames.get(schemaKey);
          const priorChainTouch = existing
            ? [...existing.chain].some((name) => {
                const t = schemaTouches.get(JSON.stringify([row.rdbId, name]));
                return t !== undefined && (t.fromCurrent || t.nonTableDrop);
              })
            : false;
          if (
            newSchemas.has(row.schemaName) ||
            renamedAway.has(schemaKey) ||
            (existing && existing.oid !== row.before.oid) ||
            priorChainTouch ||
            touch?.fromCurrent ||
            touch?.nonTableDrop
          )
            throw schemaConflict();
        } else {
          const destKey = JSON.stringify([row.rdbId, row.after.name]);
          const existing = activeRenames.get(schemaKey);
          const touch = schemaTouches.get(schemaKey);
          const destTouch = schemaTouches.get(destKey);
          const awayAtDest = renamedAway.get(destKey);
          if (
            droppedSchemas.has(destKey) ||
            renamedAway.has(schemaKey) ||
            (awayAtDest !== undefined &&
              awayAtDest.targetId !== existing?.targetId) ||
            newSchemas.has(row.schemaName) ||
            newSchemas.has(row.after.name) ||
            (existing && existing.oid !== row.before.oid) ||
            activeRenames.has(destKey) ||
            touch?.nonStackable ||
            (destTouch && !existing?.chain.has(row.after.name))
          )
            throw schemaConflict();
        }
      } else {
        if (renamedAway.has(schemaKey)) throw schemaConflict();
        if (
          activeRenames.has(schemaKey) &&
          !isSchemaRenameStackableTableEdit(row)
        )
          throw schemaConflict();
      }
    }
    if (row.op === "entity" || row.op === "metric_view") {
      const label = row.op === "entity" ? "Entity" : "Metric View";
      if (sameValue(row.before, row.after)) continue;
      const key = `${row.op}:${row.name}`;
      const target = definitionTargets.get(key);
      const supplied = row.op === "metric_view" ? row.targetId : undefined;
      if (target && !sameValue(row.before, target.snapshot))
        throw new LocalError("conflict", `Preview the ${label} again.`);
      if (
        supplied &&
        (target ? supplied !== target.targetId : usedTargets.has(supplied))
      )
        throw new LocalError("conflict", "Preview the Metric View again.");
      const targetId = target?.targetId ?? supplied ?? postId();
      const currentMetric = target?.metricChange;
      const folded =
        currentMetric &&
        currentMetric.recordedAgent === null &&
        !inFlight.has(currentMetric.id)
          ? currentMetric
          : undefined;
      const before = folded ? folded.before : row.before;
      if (folded) {
        if (!writes.delete(folded.id)) removals.add(folded.id);
        changeCount--;
        if (sameValue(before, row.after)) {
          definitionTargets.set(key, { snapshot: row.after, targetId });
          continue;
        }
      }
      const { branch: _branch, ...fields } = row;
      const change = dataChange.parse({
        ...fields,
        before,
        id: folded?.id ?? postId(),
        version: folded ? folded.version + 1 : 1,
        seq: ++seq,
        targetId,
        recordedBy: member,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      });
      definitionTargets.set(key, {
        snapshot: row.after,
        targetId,
        ...(change.op === "metric_view" && { metricChange: change }),
      });
      usedTargets.add(targetId);
      writes.set(change.id, change);
      changeCount++;
      continue;
    }
    if (isViewRow(row)) {
      const { branch: _branch, ...fields } = row;
      const targetId =
        (row.before && viewTargets.get(viewKey(row.rdbId, row.before))) ||
        postId();
      const change: Change = dataChange.parse({
        ...fields,
        id: postId(),
        version: 1,
        seq: ++seq,
        targetId,
        recordedBy: member,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      });
      trackViewTarget(row.rdbId, row, targetId);
      noteSchemaTouch(change, false);
      usedTargets.add(targetId);
      writes.set(change.id, change);
      changeCount++;
      continue;
    }
    if (row.op === "structure") {
      const tableKey =
        row.targetKind === "table"
          ? JSON.stringify([row.rdbId, row.schemaName, row.tableName])
          : undefined;
      if (tableKey && newTables.has(tableKey))
        throw new LocalError("invalid_input", "Choose a distinct table name.");
      const schema = newSchemas.get(row.schemaName);
      let targetId: string;
      if (row.targetKind === "schema") {
        if (schema)
          throw new LocalError(
            "conflict",
            "This branch already changes the schema.",
          );
        const existingRename =
          row.before !== null
            ? activeRenames.get(JSON.stringify([row.rdbId, row.schemaName]))
            : undefined;
        const localTarget = existingRename?.targetId;
        const supplied = "targetId" in row ? row.targetId : undefined;
        if (
          supplied &&
          supplied !== localTarget &&
          (localTarget || usedTargets.has(supplied))
        )
          throw new LocalError(
            "conflict",
            "The schema target changed. Preview the edit again.",
          );
        targetId = supplied ?? localTarget ?? postId();
      } else if (row.before !== null) {
        if (sameValue(row.before, row.after)) continue;
        const physical = { ...row, relationOid: row.before.relationOid };
        const key = deviceTableKey(physical);
        const localTarget = targets.get(key);
        const supplied = "targetId" in row ? row.targetId : undefined;
        if (
          supplied &&
          supplied !== localTarget &&
          (localTarget || usedTargets.has(supplied))
        )
          throw new LocalError(
            "conflict",
            "The table target changed. Preview the edit again.",
          );
        targetId = supplied ?? localTarget ?? postId();
        trackTableEdit(targets, row, targetId);
      } else {
        // 08 DQ-04. A schema created earlier in the same SQL batch is named
        // by the server's preview of it, so the table points at the schema
        // this device just recorded under that name.
        const preview = row.after.createdSchema;
        if (
          schema &&
          writes.has(schema.id) &&
          preview &&
          !existingIds.has(preview.id)
        )
          row.after.createdSchema = {
            id: schema.id,
            version: schema.version,
            targetId: schema.targetId,
          };
        const ref = row.after.createdSchema;
        if (
          (schema &&
            (!ref ||
              ref.id !== schema.id ||
              ref.targetId !== schema.targetId ||
              ref.version !== schema.version)) ||
          (!schema &&
            ref &&
            (existingIds.has(ref.id) || usedTargets.has(ref.targetId)))
        ) {
          throw new LocalError(
            "conflict",
            "The proposed schema changed. Preview the table again.",
          );
        }
        newTables.add(
          JSON.stringify([row.rdbId, row.schemaName, row.tableName]),
        );
        targetId = postId();
      }
      if (
        "keptValues" in row &&
        (row.after === null || row.after.column === null)
      ) {
        const target = { ...row, relationOid: row.before.relationOid };
        const pending = [
          ...current.changes.filter(
            (c) => !removals.has(c.id) && !writes.has(c.id),
          ),
          ...writes.values(),
        ];
        for (const c of pending) {
          const superseded =
            row.after === null
              ? supersededByTableDrop(c, target)
              : "column" in row.before &&
                supersededByColumnDrop(c, {
                  ...target,
                  column: row.before.column.name,
                });
          if (!superseded) continue;
          writes.delete(c.id);
          if (existingIds.has(c.id)) removals.add(c.id);
          if (isRowChange(c)) {
            const key = lifetime(c);
            if (key && byLifetime.get(key)?.id === c.id) byLifetime.delete(key);
          }
          changeCount--;
        }
      }
      usedTargets.add(targetId);
      const { branch: _branch, ...fields } = row;
      const change: Change = dataChange.parse({
        ...fields,
        id: postId(),
        version: 1,
        seq: ++seq,
        targetId,
        recordedBy: member,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      });
      rememberAddition(change);
      if (deviceSchemaCreate.safeParse(change).success)
        newSchemas.set(row.schemaName, change);
      else if (deviceSchemaEdit(change)) rememberSchemaEdit(change);
      else noteSchemaTouch(change, false);
      writes.set(change.id, change);
      changeCount++;
      continue;
    }
    if (
      row.op === "update" &&
      Object.entries(row.after).every(([name, value]) => {
        const prior = row.before[name];
        return prior && prior.text === value.text && prior.type === value.type;
      })
    )
      continue;
    // 08 DQ-04. Rows added to a table created earlier in the same SQL batch
    // name the server's preview of it. They belong to the table this device
    // just recorded under that name.
    const preview = row.createdTable;
    const batchTable =
      preview && !existingIds.has(preview.id)
        ? [...writes.values()].find(
            (c) =>
              isNewTableChange(c) &&
              c.rdbId === row.rdbId &&
              c.schemaName === row.schemaName &&
              c.tableName === row.tableName,
          )
        : undefined;
    const staged = batchTable
      ? {
          id: batchTable.id,
          version: batchTable.version,
          targetId: batchTable.targetId,
        }
      : preview;
    let targetId: string;
    if (staged) {
      const proposal = kept.find((c) => c.id === staged.id) ?? batchTable;
      if (!proposal && args.branch !== "original") {
        const definition = {
          ...staged,
          schema: row.schemaName,
          table: row.tableName,
        };
        published.set(JSON.stringify(definition), definition);
      } else if (
        !proposal ||
        !isNewTableChange(proposal) ||
        proposal.version !== staged.version ||
        proposal.targetId !== staged.targetId ||
        proposal.schemaName !== row.schemaName ||
        proposal.tableName !== row.tableName
      )
        throw new LocalError("conflict", "The Issue table has changed.");
      targetId = staged.targetId;
    } else {
      if (row.relationOid === undefined)
        throw new LocalError("invalid_input", "Choose a row table.");
      const key = deviceTableKey({ ...row, relationOid: row.relationOid });
      targetId = targets.get(key) ?? postId();
      targets.set(key, targetId);
    }
    const primaryColumns =
      row.op === "insert"
        ? row.primaryKey
        : row.rowKey.kind === "primary"
          ? row.rowKey.columns.map((c) => c.name)
          : [];
    const values = row.op === "insert" ? row.after : row.before;
    const pk = Object.fromEntries(primaryColumns.map((n) => [n, values[n]]));
    if (
      primaryColumns.some(
        (n) => !Object.hasOwn(values, n) || values[n]?.text == null,
      )
    )
      throw new LocalError("invalid_input", "Missing calculated primary key.");
    const change: Change = dataChange.parse({
      op: row.op,
      id: postId(),
      version: 1,
      seq: ++seq,
      rdbId: args.rdb,
      targetKind: "table",
      targetId,
      recordedBy: member,
      recordedAgent: null,
      recordedAt: new Date().toISOString(),
      structureReadAt: row.structureReadAt,
      ...(staged ? { createdTable: staged } : { relationOid: row.relationOid }),
      schemaName: row.schemaName,
      tableName: row.tableName,
      ...(row.rowKey && { rowKey: row.rowKey }),
      ...(primaryColumns.length ? { primaryKey: pk } : {}),
      ...(row.cascadeGroups?.length && { cascadeGroups: row.cascadeGroups }),
      ...(row.wholeTable?.length && { wholeTable: row.wholeTable }),
      ...(row.op !== "delete" && { after: row.after }),
      ...(row.op !== "insert" && {
        before: row.before,
        originalRowId: row.originalRowId,
        insertChangeId: row.insertChangeId,
      }),
    });
    if (!isRowChange(change))
      throw new LocalError("invalid_input", "Choose a row change.");
    noteSchemaTouch(change, false);
    const id = lifetime(change),
      first = id ? byLifetime.get(id) : undefined;
    if (
      staged &&
      row.op !== "insert" &&
      (first?.op !== "insert" ||
        first.createdTable?.id !== staged.id ||
        first.createdTable.version !== staged.version ||
        first.createdTable.targetId !== staged.targetId)
    )
      throw new LocalError("conflict", "The Issue row has changed.");
    if (id && first) {
      let merged: ReturnType<typeof foldRowChange>;
      try {
        merged = foldRowChange(first, change);
      } catch (e) {
        if (e instanceof RowChainConflict)
          throw new LocalError("conflict", "The row has changed.");
        throw e;
      }
      writes.delete(first.id);
      if (existingIds.has(first.id)) removals.add(first.id);
      byLifetime.delete(id);
      changeCount--;
      if (!merged) continue;
      const folded = merged;
      const oid = folded.relationOid;
      const foldedColumns =
        folded.op === "delete" ? folded.before : folded.after;
      const usesLaterAddition =
        oid !== undefined &&
        Object.keys(foldedColumns).some(
          (name) =>
            (additions.get(columnDependencyKey(folded, oid, name)) ?? 0) >
            first.seq,
        );
      merged = {
        ...merged,
        ...(usesLaterAddition && { seq: change.seq }),
        recordedAgent: change.recordedAgent,
        recordedAt: change.recordedAt,
      };
      writes.set(merged.id, merged);
      byLifetime.set(id, merged);
    } else {
      writes.set(change.id, change);
      if (id) byLifetime.set(id, change);
    }
    changeCount++;
  }

  if ([...removals].some((id) => inFlight.has(id)))
    throw conflict(
      "Recover the pending upload or apply before replacing these changes.",
    );
  await checkDatabase(tx, args.rdb, true, args.branch);
  if (args.branch !== "original") await issue(tx, args.branch);
  if (published.size) {
    await callCommand(
      dataBranchCommands.verifyCreatedTables,
      {
        rdb: args.rdb,
        branch: args.branch,
        memberId: member,
        tables: [...published.values()],
      },
      tx.signal,
    );
  }
  db.rows = db.rows.filter(({ change }) => !removals.has(change.id));
  for (const change of writes.values())
    db.rows.push({ branch: args.branch, change });
  const all = db.rows
    .filter((r) => r.branch === args.branch)
    .map((r) => r.change)
    .sort((a, b) => a.seq - b.seq);
  if (countDataRows(all) > 10000)
    throw new LocalError(
      "too_many_changes",
      "Data changes are limited to 10,000 rows per branch.",
    );
  if (
    args.changes.some(
      (c) =>
        c.op === "update" &&
        c.rowKey.oldValues.some(
          (v, i) => v.text !== c.rowKey.newValues[i]?.text,
        ),
    )
  )
    deviceChangeSnapshot(db, args, true);
  return saveCount(tx, args.requestId, fingerprint, changeCount);
}
