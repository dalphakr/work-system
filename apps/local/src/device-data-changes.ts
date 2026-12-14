import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { recordingProof } from "@work-system/protocol/data-apply";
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
  expandTargetSelection,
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
import { allowDataRead, denialGeneration } from "./data-read-access.ts";
import { LocalError } from "./http.ts";
import { postId } from "./post-id.ts";
import type { PrivateStore } from "./private-store.ts";
import { hash } from "./projects.ts";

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

// A selected table brings its new/renamed parent schema and referenced new
// tables. DE-08: a schema removal and the removals of its tables go up
// together. P-284: a parent row change and its cascading child table changes
// go up together.
export function expandDeviceSelection(
  changes: z.infer<typeof dataChange>[],
  targetIds: string[],
) {
  return expandTargetSelection(changes, targetIds);
}

export function deviceChangeDigest(value: unknown) {
  return hash(
    JSON.stringify(value, (_, field: unknown) =>
      field && typeof field === "object" && !Array.isArray(field)
        ? Object.fromEntries(
            Object.entries(field).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          )
        : field,
    ),
  );
}
export function deviceChangeSnapshot(
  db: DatabaseSync,
  { rdb, branch }: Scope,
  verifyOrder = false,
) {
  const rows = db
    .prepare(`SELECT id,data FROM working_data_changes WHERE rdb_id=? AND branch=?
     ORDER BY json_extract(data,'$.seq'),id`)
    .all(rdb, branch);
  const changes = rows.map((row) => {
    try {
      if (typeof row.data === "string") {
        const stored = dataChange.safeParse(JSON.parse(row.data));
        if (
          stored.success &&
          stored.data.id === row.id &&
          stored.data.rdbId === rdb
        )
          return stored.data;
      }
    } catch {
      /* Corrupt payloads are never returned to another caller. */
    }
    throw new LocalError(
      "invalid_store",
      "A saved data change could not be read.",
    );
  });
  const ordered = orderedDeviceChanges(changes, verifyOrder);
  return { changes: ordered, hash: deviceChangeDigest(ordered) };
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
          409,
        );
      // Keep existing recordings readable for correction or discard.
      return changes;
    }
    throw e;
  }
}

export function recordingProofsForChanges(
  db: DatabaseSync,
  changes: readonly Change[],
) {
  const lookup = db.prepare(
    "SELECT proof FROM data_recording_proofs WHERE change_id=? AND version=?",
  );
  const proofs: Record<string, string> = {};
  for (const change of changes) {
    if (change.recordedAgent === null) continue;
    const row = lookup.get(change.id, change.version);
    if (typeof row?.proof !== "string")
      throw new LocalError(
        "conflict",
        "The Agent recording proof is missing for this version.",
        409,
      );
    proofs[change.id] = row.proof;
  }
  return Object.keys(proofs).length ? proofs : undefined;
}

// The saved proof identifies the recording run even after a branch move.
// A registration's current display name can differ from the run's name.
// Rows, structure changes, and Entity or Metric View definitions all carry the name.
function recordedRowNames(db: DatabaseSync, changes: Change[]) {
  const proofFor = db.prepare(
    "SELECT proof FROM data_recording_proofs WHERE change_id=? AND version=?",
  );
  const nameFor = db.prepare(`SELECT json_extract(r.data,'$.agentName') AS name
    FROM runs r JOIN threads t ON t.id=r.thread_id
    WHERE r.id=? AND json_extract(t.data,'$.connectionId')=?`);
  const names: Record<string, string> = {};
  const runs = new Map<string, string | undefined>();
  for (const change of changes) {
    if (!change.recordedAgent) continue;
    const proof = recordingProof.safeParse(
      proofFor.get(change.id, change.version)?.proof,
    );
    if (!proof.success) continue;
    const [prefix, second] = proof.data.split(".");
    const runId = prefix === "issue1" || prefix === "move1" ? second : prefix;
    if (!runId) continue;
    const key = JSON.stringify([runId, change.recordedAgent]);
    if (!runs.has(key)) {
      const name = nameFor.get(runId, change.recordedAgent)?.name;
      runs.set(key, typeof name === "string" && name.trim() ? name : undefined);
    }
    const name = runs.get(key);
    if (name) names[change.id] = name;
  }
  return Object.keys(names).length ? { recordedRowNames: names } : {};
}

export function clearAcceptedChanges(
  db: DatabaseSync,
  scope: Pick<Scope, "branch" | "rdb">,
  accepted: readonly { id: string; version: number }[],
) {
  const clear = db.prepare(
    "delete from working_data_changes where id=? and branch=? and rdb_id=? and json_extract(data,'$.version')=?",
  );
  for (const c of accepted) clear.run(c.id, scope.branch, scope.rdb, c.version);
}

type RecordingAgent = {
  recordRowCount?: (schema: string, table: string, count: number) => void;
  id: string;
  attest: (change: Change) => Promise<string>;
  signal: AbortSignal;
};

export function pendingChangeIds(db: DatabaseSync) {
  return new Set(
    db
      .prepare(
        "select json_extract(value,'$.id') as id from data_pull_uploads, json_each(payload) where receipt is null UNION ALL SELECT json_extract(value,'$.id') AS id FROM data_apply_requests, json_each(payload) WHERE state IS NULL",
      )
      .all()
      .map((r) => r.id),
  );
}

export function storedReceipt(
  db: DatabaseSync,
  requestId: string,
  fingerprint: string,
) {
  const prior = db
    .prepare(
      "SELECT digest,change_count FROM data_record_receipts WHERE request_id=?",
    )
    .get(requestId);
  if (prior) {
    if (prior.digest !== fingerprint)
      throw new LocalError(
        "conflict",
        "This request ID already identifies a different edit.",
        409,
      );
    return { changeCount: Number(prior.change_count) };
  }
}

export function confirmedSelection(
  db: DatabaseSync,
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
      409,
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
      409,
    );
  return { snapshot, rows };
}

function discard(
  store: PrivateStore,
  args: z.infer<typeof discardDeviceChanges>,
) {
  const { db } = store;
  const fingerprint = deviceChangeDigest({ operation: "discard", args });
  return store.transaction(() => {
    const prior = storedReceipt(db, args.requestId, fingerprint);
    if (prior) return prior;
    const { snapshot, rows } = confirmedSelection(db, args);
    const pending = pendingChangeIds(db);
    if (rows.some((c) => pending.has(c.id)))
      throw new LocalError(
        "conflict",
        "Recover the pending upload or apply before discarding these changes.",
        409,
      );
    clearAcceptedChanges(db, args, rows);
    return saveCount(
      db,
      args.requestId,
      fingerprint,
      snapshot.changes.length - rows.length,
    );
  });
}
export function saveCount(
  db: DatabaseSync,
  requestId: string,
  fingerprint: string,
  changeCount: number,
) {
  db.prepare(
    "INSERT INTO data_record_receipts(request_id,digest,change_count) VALUES(?,?,?)",
  ).run(requestId, fingerprint, changeCount);
  return { changeCount };
}

export function deviceDataChanges(
  store: PrivateStore,
  member: string,
  workspace: string | undefined,
  name: string,
  input: unknown,
  agent?: RecordingAgent,
  confirmPublished?: (
    input: z.input<typeof dataBranchCommands.verifyCreatedTables.input>,
  ) => Promise<unknown>,
) {
  const parsed =
    name === "local.data.getChanges"
      ? { mode: "list" as const, value: scope.parse(input) }
      : name === "local.data.discard"
        ? { mode: "discard" as const, value: discardDeviceChanges.parse(input) }
        : { mode: "record" as const, value: recordDeviceChanges.parse(input) };
  if (
    parsed.value.expectedMemberId !== member ||
    parsed.value.expectedWorkspaceId !== workspace
  )
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  if (parsed.mode === "discard") return discard(store, parsed.value);
  if (parsed.mode === "list") {
    const saved = deviceChangeSnapshot(store.db, parsed.value);
    const snapshot = { ...saved, ...recordedRowNames(store.db, saved.changes) };
    if (parsed.value.branch !== "original") return snapshot;
    const pendingApplies = store.db
      .prepare(
        "SELECT request_id,targets FROM data_apply_requests WHERE rdb_id=? AND state IS NULL ORDER BY request_id",
      )
      .all(parsed.value.rdb)
      .map((row) => ({
        requestId: z.uuidv7().parse(row.request_id),
        targetIds: z.array(z.uuidv7()).parse(JSON.parse(String(row.targets))),
      }));
    return { ...snapshot, pendingApplies };
  }
  const args = parsed.value;
  if (
    args.changes.some((c) => c.rdbId !== args.rdb || c.branch !== args.branch)
  )
    throw new LocalError(
      "invalid_input",
      "The edit belongs to another database or branch.",
    );
  const fingerprint = deviceChangeDigest(
    agent ? { args, recordingAgent: agent.id } : args,
  );
  const { db } = store;
  const prior = storedReceipt(db, args.requestId, fingerprint);
  if (prior) return prior;
  const current = deviceChangeSnapshot(db, args);
  if (current.hash !== args.baseHash)
    throw new LocalError(
      "conflict",
      "Local changes have changed. Preview the edit again.",
      409,
    );
  const discarded = args.discards ?? [];
  if (!args.changes.length && !discarded.length)
    throw new LocalError("invalid_input", "Choose at least one change.");
  if (agent && discarded.length)
    throw new LocalError(
      "forbidden",
      "Agents cannot discard device changes.",
      403,
    );
  const removals = new Set<string>();
  if (discarded.length) {
    const { rows } = confirmedSelection(db, { ...args, changes: discarded });
    const pending = pendingChangeIds(db);
    for (const row of rows) {
      if (pending.has(row.id))
        throw new LocalError(
          "conflict",
          "Recover the pending upload or apply before discarding these changes.",
          409,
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
      throw new LocalError(
        "conflict",
        "Select the dependent changes as well.",
        409,
      );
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
  const changedTables = new Map<
    string,
    { schema: string; table: string; count: number }
  >();
  const published = new Map<
    string,
    z.input<
      typeof dataBranchCommands.verifyCreatedTables.input
    >["tables"][number]
  >();
  for (const row of args.changes) {
    const schemaConflict = () =>
      new LocalError(
        "conflict",
        "This branch already changes the schema.",
        409,
      );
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
      if (isDeepStrictEqual(row.before, row.after)) continue;
      const key = `${row.op}:${row.name}`;
      const target = definitionTargets.get(key);
      const supplied = row.op === "metric_view" ? row.targetId : undefined;
      if (target && !isDeepStrictEqual(row.before, target.snapshot))
        throw new LocalError("conflict", `Preview the ${label} again.`, 409);
      if (
        supplied &&
        (target ? supplied !== target.targetId : usedTargets.has(supplied))
      )
        throw new LocalError("conflict", "Preview the Metric View again.", 409);
      const targetId = target?.targetId ?? supplied ?? postId();
      const currentMetric = target?.metricChange;
      // The server's proof covers an Agent edit's calculated YAML, so only
      // a member's edits fold into an earlier member edit of the definition.
      const folded =
        currentMetric &&
        !agent &&
        currentMetric.recordedAgent === null &&
        !inFlight.has(currentMetric.id)
          ? currentMetric
          : undefined;
      const before = folded ? folded.before : row.before;
      if (folded) {
        if (!writes.delete(folded.id)) removals.add(folded.id);
        changeCount--;
        if (isDeepStrictEqual(before, row.after)) {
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
        recordedAgent: agent?.id ?? null,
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
        recordedAgent: agent?.id ?? null,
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
            409,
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
            409,
          );
        targetId = supplied ?? localTarget ?? postId();
      } else if (row.before !== null) {
        if (isDeepStrictEqual(row.before, row.after)) continue;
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
            409,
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
            409,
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
        recordedAgent: agent?.id ?? null,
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
    if (agent?.recordRowCount) {
      const key = JSON.stringify([row.schemaName, row.tableName]);
      const previous = changedTables.get(key);
      if (previous) previous.count++;
      else
        changedTables.set(key, {
          schema: row.schemaName,
          table: row.tableName,
          count: 1,
        });
    }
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
      if (!proposal && args.branch !== "original" && confirmPublished) {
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
        throw new LocalError("conflict", "The Issue table has changed.", 409);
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
      recordedAgent: agent?.id ?? null,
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
      throw new LocalError("conflict", "The Issue row has changed.", 409);
    if (id && first) {
      let merged: ReturnType<typeof foldRowChange>;
      try {
        merged = foldRowChange(first, change);
      } catch (e) {
        if (e instanceof RowChainConflict)
          throw new LocalError("conflict", "The row has changed.", 409);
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
  const generation = denialGeneration(db);
  function commit(proofs: ReadonlyMap<string, string>) {
    return store.transaction(() => {
      agent?.signal.throwIfAborted();
      const prior = storedReceipt(db, args.requestId, fingerprint);
      if (prior) return prior;
      if (published.size && generation !== denialGeneration(db))
        throw new LocalError(
          "conflict",
          "Access changed. Review the edit again.",
          409,
        );
      if (
        deviceChangeSnapshot(db, args).hash !== args.baseHash ||
        [...pendingChangeIds(db)].some(
          (id) => typeof id === "string" && removals.has(id),
        )
      ) {
        throw new LocalError(
          "conflict",
          "Local changes have changed. Preview the edit again.",
          409,
        );
      }
      const remove = db.prepare(
        "DELETE FROM working_data_changes WHERE id=? AND rdb_id=? AND branch=?",
      );
      for (const id of removals) remove.run(id, args.rdb, args.branch);
      const write = db.prepare(
        "INSERT INTO working_data_changes(id,branch,data) VALUES(?,?,?)",
      );
      const saveProof = db.prepare(
        "INSERT INTO data_recording_proofs(change_id,version,proof) VALUES(?,?,?)",
      );
      for (const row of writes.values()) {
        write.run(row.id, args.branch, JSON.stringify(row));
        const proof = proofs.get(row.id);
        if (proof) saveProof.run(row.id, row.version, proof);
      }
      const upperBound = db
        .prepare(
          "SELECT coalesce(sum(CASE WHEN json_extract(data,'$.op') IN ('insert','update','delete') THEN 1 WHEN json_extract(data,'$.keptValues.kind')='rows' THEN json_array_length(data,'$.keptValues.rows') WHEN json_type(data,'$.after.backfill.rows')='array' THEN json_array_length(data,'$.after.backfill.rows') ELSE 0 END),0) AS n FROM working_data_changes WHERE branch=?",
        )
        .get(args.branch);
      if (Number(upperBound?.n) > 10000) {
        const allBranch = db
          .prepare(
            "SELECT data FROM working_data_changes WHERE branch=? ORDER BY json_extract(data,'$.seq'),id",
          )
          .all(args.branch)
          .map((r) => dataChange.parse(JSON.parse(String(r.data))));
        if (countDataRows(allBranch) > 10000)
          throw new LocalError(
            "too_many_changes",
            "Data changes are limited to 10,000 rows per branch.",
          );
      }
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
      if (proofs.size && generation === denialGeneration(db))
        allowDataRead(db, member, args.rdb, args.branch);
      for (const { schema, table, count } of changedTables.values())
        agent?.recordRowCount?.(schema, table, count);
      return saveCount(db, args.requestId, fingerprint, changeCount);
    });
  }
  if (published.size && confirmPublished) {
    return confirmPublished({
      rdb: args.rdb,
      branch: args.branch,
      memberId: member,
      tables: [...published.values()],
    }).then((result) => {
      dataBranchCommands.verifyCreatedTables.output.parse(result);
      return agent ? attestAndCommit(agent) : commit(new Map());
    });
  }
  if (!agent) return commit(new Map());
  async function attestAndCommit(recorder: RecordingAgent) {
    const proofs = new Map<string, string>();
    for (const change of writes.values()) {
      recorder.signal.throwIfAborted();
      const proof = z
        .string()
        .min(1)
        .parse(await recorder.attest(change));
      proofs.set(change.id, proof);
    }
    return commit(proofs);
  }
  return attestAndCommit(agent);
}
