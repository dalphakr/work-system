import { checkSchema, SqlPolicyError } from "@work-system/db/sql-policy";
import { wideningType } from "@work-system/db/table-column-alter";
import { narrowingType } from "@work-system/db/table-column-drop";
import { sameCommentTarget } from "@work-system/db/table-comment";
import {
  type NewTable,
  productReferenceColumns,
} from "@work-system/db/table-create-preview";
import type { dataChange } from "@work-system/protocol/data-pulls";
import { deviceSchemaEdit } from "@work-system/protocol/device-data";
import {
  isRowChange,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-key";
import { recordedSchemaCreate } from "@work-system/protocol/schema-create";
import type {
  calculatedSchemaDrop,
  calculatedSchemaRename,
} from "@work-system/protocol/schema-edit";
import {
  type calculatedColumnAdd,
  recordedColumnAdd,
} from "@work-system/protocol/table-column-add";
import {
  type calculatedColumnAlteration,
  recordedColumnAlteration,
  recordedColumnTypeChange,
} from "@work-system/protocol/table-column-alter";
import {
  appliedColumnNarrow,
  recordedColumnDrop,
  recordedColumnNarrow,
  recordedColumnRestore,
  recordedNarrowRestore,
  supersededByColumnDrop,
} from "@work-system/protocol/table-column-drop";
import {
  calculatedTableComment,
  type tableCommentState,
} from "@work-system/protocol/table-comment";
import { calculatedTableCreate } from "@work-system/protocol/table-create";
import {
  recordedTableDrop,
  recordedTableRestore,
} from "@work-system/protocol/table-drop";
import { recordedTableIndex } from "@work-system/protocol/table-index";
import {
  parsedRename,
  type renameState,
  tableTargetKey,
  validTableTargetSequence,
} from "@work-system/protocol/table-rename";
import {
  parsedViewChange,
  type RecordedViewChange,
  type ViewState,
} from "@work-system/protocol/view-ddl";
import { z } from "zod";
import { CommandError } from "../../registry.ts";
import {
  type EntityChange,
  isEntityChange,
} from "../structured-data/entities.ts";
import { isMetricViewChange } from "../structured-data/metric-views.ts";
import { productReferenceValues } from "../structured-data/product-row-write.ts";

type Change = z.infer<typeof dataChange>;
export type Proposal = Extract<Change, { op: "structure" }> & {
  targetKind: "table";
  before: null;
  tableName: string;
};
type CommentState = z.infer<typeof tableCommentState>;
export type CommentChange = Extract<Change, { op: "structure" }> & {
  targetKind: "table";
  tableName: string;
  before: CommentState;
  after: CommentState;
};
export type RenameChange = Extract<Change, { op: "structure" }> & {
  targetKind: "table";
  tableName: string;
  before: z.infer<typeof renameState>;
  after: z.infer<typeof renameState>;
};
export type ColumnRenameChange = RenameChange & {
  before: RenameChange["before"] & { columnNumber: number };
  after: RenameChange["after"] & { columnNumber: number };
};

export function isRename(c: Change): c is RenameChange {
  if (c.op !== "structure" || c.keptValues !== undefined) return false;
  const parsed = parsedRename(c);
  if (!parsed) return false;
  try {
    checkSchema(c.schemaName, false);
  } catch (e) {
    if (e instanceof SqlPolicyError) return false;
    throw e;
  }
  return true;
}
export function isColumnRename(c: Change): c is ColumnRenameChange {
  return (
    isRename(c) &&
    c.before.columnNumber !== undefined &&
    c.after.columnNumber !== undefined
  );
}
export type TableRenameChange = RenameChange & {
  before: RenameChange["before"] & { columnNumber?: undefined };
  after: RenameChange["after"] & { columnNumber?: undefined };
};
export function isTableRename(c: Change): c is TableRenameChange {
  return (
    isRename(c) &&
    c.before.columnNumber === undefined &&
    c.after.columnNumber === undefined
  );
}
export type ColumnAddChange = Extract<Change, { op: "structure" }> &
  Omit<z.infer<typeof calculatedColumnAdd>, "branch">;
export type ColumnAlteration = Extract<Change, { op: "structure" }> &
  Omit<z.infer<typeof calculatedColumnAlteration>, "branch">;
const widenedColumn = recordedColumnTypeChange.refine(
  ({ before, after }) =>
    wideningType(before.column.type, after.column.type) === after.column.type,
);
export function isColumnAlteration(c: Change): c is ColumnAlteration {
  return (
    validColumnChange(c, recordedColumnAlteration) ||
    validColumnChange(c, widenedColumn)
  );
}
export function isColumnAdd(c: Change): c is ColumnAddChange {
  return validColumnChange(c, recordedColumnAdd);
}
function validColumnChange(
  c: Change,
  schema: typeof recordedColumnAdd | typeof recordedColumnAlteration,
) {
  if (
    c.op !== "structure" ||
    c.keptValues !== undefined ||
    !schema.safeParse(c).success
  )
    return false;
  try {
    checkSchema(c.schemaName, false);
  } catch (error) {
    if (error instanceof SqlPolicyError) return false;
    throw error;
  }
  return true;
}
export type ColumnDrop = Extract<Change, { op: "structure" }> &
  z.infer<typeof recordedColumnDrop>;
export type ColumnRestore = Extract<Change, { op: "structure" }> &
  z.infer<typeof recordedColumnRestore>;
export type ColumnNarrow = Extract<Change, { op: "structure" }> &
  z.infer<typeof recordedColumnNarrow>;
export type AppliedColumnNarrow = Extract<Change, { op: "structure" }> &
  z.infer<typeof appliedColumnNarrow>;
export type NarrowRestore = Extract<Change, { op: "structure" }> &
  z.infer<typeof recordedNarrowRestore>;
const checkedNarrow = recordedColumnNarrow.refine(
  ({ before, after }) =>
    before.relationOid === after.relationOid &&
    before.definitionHash === after.definitionHash &&
    before.column.number === after.column.number &&
    before.column.name === after.column.name &&
    before.column.nullable === after.column.nullable &&
    before.column.description === after.column.description &&
    before.column.defaultValue === after.column.defaultValue &&
    narrowingType(before.column.type, after.column.type) === after.column.type,
);
export function isColumnNarrow(c: Change): c is ColumnNarrow {
  return (
    c.op === "structure" &&
    c.name === c.tableName &&
    !!c.keptValues &&
    checkedNarrow.safeParse(c).success
  );
}
export function isAppliedNarrow(c: Change): c is AppliedColumnNarrow {
  return (
    c.op === "structure" &&
    c.name === c.tableName &&
    !!c.keptValues &&
    appliedColumnNarrow.safeParse(c).success
  );
}
export function isNarrowRestore(c: Change): c is NarrowRestore {
  return (
    c.op === "structure" &&
    c.name === c.tableName &&
    !c.keptValues &&
    recordedNarrowRestore.safeParse(c).success
  );
}
export function isColumnDrop(c: Change): c is ColumnDrop {
  return (
    c.op === "structure" &&
    c.tableName === c.name &&
    recordedColumnDrop.safeParse(c).success
  );
}
export function isColumnRestore(c: Change): c is ColumnRestore {
  return (
    c.op === "structure" &&
    c.tableName === c.name &&
    !c.keptValues &&
    recordedColumnRestore.safeParse(c).success
  );
}
export type TableDrop = Extract<Change, { op: "structure" }> &
  z.infer<typeof recordedTableDrop>;
export type TableRestore = Extract<Change, { op: "structure" }> &
  z.infer<typeof recordedTableRestore>;
export function isTableDrop(c: Change): c is TableDrop {
  return (
    c.op === "structure" &&
    c.name === c.tableName &&
    c.after === null &&
    !!c.keptValues &&
    recordedTableDrop.safeParse(c).success
  );
}
export function isTableRestore(c: Change): c is TableRestore {
  return (
    c.op === "structure" &&
    c.name === c.tableName &&
    !c.keptValues &&
    recordedTableRestore.safeParse(c).success
  );
}
export function effectiveRetainedDrops<T extends Change>(changes: T[]): T[] {
  const removedAt = new Map<string, number>();
  for (const c of changes) {
    if (!isTableDrop(c)) continue;
    const key = tableTargetKey(
      c.rdbId,
      c.schemaName,
      c.tableName,
      c.before.relationOid,
    );
    removedAt.set(key, Math.max(c.seq, removedAt.get(key) ?? 0));
  }
  if (removedAt.size)
    changes = changes.filter(
      (c) =>
        !isRowChange(c) ||
        c.seq >=
          (removedAt.get(
            tableTargetKey(c.rdbId, c.schemaName, c.tableName, c.relationOid),
          ) ?? 0),
    );
  const drops: ColumnDrop[] = [];
  for (const change of changes) if (isColumnDrop(change)) drops.push(change);
  if (!drops.length) return changes;
  return changes.filter(
    (c) =>
      c.op !== "update" ||
      !drops.some(
        (d) =>
          d.seq > c.seq &&
          supersededByColumnDrop(c, {
            rdbId: d.rdbId,
            schemaName: d.schemaName,
            tableName: d.tableName,
            relationOid: d.before.relationOid,
            column: d.before.column.name,
          }),
      ),
  );
}
export type TableIndexChange = Extract<Change, { op: "structure" }> &
  z.infer<typeof recordedTableIndex>;
export type TableIndexCreateChange = TableIndexChange & {
  before: TableIndexChange["before"] & { index: null };
  after: TableIndexChange["after"] & {
    index: NonNullable<TableIndexChange["after"]["index"]>;
  };
};
export type TableIndexDropChange = TableIndexChange & {
  before: TableIndexChange["before"] & {
    index: NonNullable<TableIndexChange["before"]["index"]>;
  };
  after: TableIndexChange["after"] & { index: null };
};
export function isTableIndex(c: Change): c is TableIndexChange {
  return (
    c.op === "structure" &&
    !c.keptValues &&
    !!c.before &&
    "index" in c.before &&
    recordedTableIndex.safeParse(c).success
  );
}
export function isIndexCreate(c: Change): c is TableIndexCreateChange {
  return isTableIndex(c) && c.before.index === null && c.after.index !== null;
}
export function isIndexDrop(c: Change): c is TableIndexDropChange {
  return isTableIndex(c) && c.before.index !== null && c.after.index === null;
}
export type SchemaProposal = Extract<Change, { op: "structure" }> &
  z.infer<typeof recordedSchemaCreate> & { tableName?: undefined };
export type ViewChange = Extract<Change, { op: "structure" }> &
  RecordedViewChange;
export function isViewChange(c: Change): c is ViewChange {
  return parsedViewChange(c) !== undefined;
}
export function isNewSchema(c: Change): c is SchemaProposal {
  if (
    c.op !== "structure" ||
    c.targetKind !== "schema" ||
    c.tableName !== undefined ||
    c.keptValues ||
    !recordedSchemaCreate.safeParse(c).success
  )
    return false;
  try {
    checkSchema(c.schemaName, false);
    return true;
  } catch (e) {
    if (e instanceof SqlPolicyError) return false;
    throw e;
  }
}
export type PullChange =
  | Extract<Change, { op: "metric_view" }>
  | EntityChange
  | SchemaProposal
  | SchemaEdit
  | TableIndexChange
  | TableDrop
  | TableRestore
  | ColumnNarrow
  | NarrowRestore
  | ColumnDrop
  | ColumnRestore
  | RowChange
  | Proposal
  | CommentChange
  | RenameChange
  | ColumnAddChange
  | ColumnAlteration
  | ViewChange;
export type SchemaEdit = Extract<Change, { op: "structure" }> & {
  targetKind: "schema";
  tableName?: undefined;
} & (
    | Omit<z.infer<typeof calculatedSchemaRename>, "branch">
    | Omit<z.infer<typeof calculatedSchemaDrop>, "branch">
  );
export function isSchemaEdit(c: Change): c is SchemaEdit {
  return (
    c.op === "structure" &&
    c.targetKind === "schema" &&
    c.tableName === undefined &&
    deviceSchemaEdit(c) !== undefined
  );
}
export type SchemaRename = Extract<SchemaEdit, { after: { name: string } }>;
export function isSchemaRename(c: Change): c is SchemaRename {
  return isSchemaEdit(c) && c.after !== null;
}
export function isSchemaRenameStackable(c: Change) {
  return (
    (isNewTable(c) && !parseNewTable(c).proposedSchema) ||
    isTableDrop(c) ||
    isTableComment(c) ||
    isColumnNarrow(c) ||
    isColumnAdd(c) ||
    isColumnAlteration(c) ||
    isColumnRename(c) ||
    isColumnDrop(c) ||
    isTableIndex(c) ||
    isTableRename(c)
  );
}
const commentFields = calculatedTableComment.omit({ branch: true }).strip();
export function isTableComment(change: Change): change is CommentChange {
  if (
    change.op !== "structure" ||
    change.before === null ||
    change.keptValues !== undefined
  )
    return false;
  const parsed = commentFields.safeParse(change);
  if (!parsed.success) return false;
  const { before, after, schemaName, tableName, name } = parsed.data;
  try {
    checkSchema(schemaName, false);
  } catch (e) {
    if (e instanceof SqlPolicyError) return false;
    throw e;
  }
  return (
    tableName === name &&
    sameCommentTarget(before, after) &&
    after.description !== ""
  );
}
export function supportedChange(c: Change): c is PullChange {
  return (
    isRowChange(c) ||
    isEntityChange(c) ||
    isMetricViewChange(c) ||
    isNewSchema(c) ||
    isSchemaEdit(c) ||
    isTableIndex(c) ||
    isTableDrop(c) ||
    isTableRestore(c) ||
    isColumnNarrow(c) ||
    isNarrowRestore(c) ||
    isColumnDrop(c) ||
    isColumnRestore(c) ||
    isNewTable(c) ||
    isTableComment(c) ||
    isRename(c) ||
    isColumnAdd(c) ||
    isColumnAlteration(c) ||
    isViewChange(c)
  );
}

const proposalFields = calculatedTableCreate.omit({ branch: true }).strip();

export function parseNewTable(change: Proposal): NewTable {
  const { schemaName, after } = proposalFields.parse(change);
  return {
    schema: schemaName,
    definition: after,
    proposedSchema: !!after.createdSchema,
  };
}

export function isNewTable(change: Change): change is Proposal {
  if (change.op !== "structure" || change.keptValues !== undefined)
    return false;
  const proposal = proposalFields.safeParse(change);
  if (!proposal.success) return false;
  const { name, tableName, after, schemaName } = proposal.data;
  try {
    checkSchema(schemaName, false);
  } catch (e) {
    if (e instanceof SqlPolicyError) return false;
    throw e;
  }
  return (
    name === tableName &&
    after.name === tableName &&
    new Set(after.columns.map((c) => c.name)).size === after.columns.length
  );
}

export function matchesCreatedTable(
  change: Extract<RowChange, { op: "insert" }>,
  create: Proposal,
) {
  const ref = change.createdTable;
  return (
    ref?.id === create.id &&
    ref.version === create.version &&
    ref.targetId === create.targetId &&
    change.targetId === create.targetId &&
    change.rdbId === create.rdbId &&
    change.schemaName === create.schemaName &&
    change.tableName === create.tableName
  );
}

export function createdRowReferences(
  changes: readonly PullChange[],
  selected: readonly Change[] = changes,
) {
  const columns = new Map(
    changes
      .filter(isNewTable)
      .map((create) => [
        create.id,
        productReferenceColumns(parseNewTable(create).definition),
      ]),
  );
  return selected.flatMap((change) => {
    if (change.op !== "insert" || !change.createdTable) return [];
    const refs = columns.get(change.createdTable.id) ?? [];
    return productReferenceValues(
      refs,
      change.id,
      (column) => sqlCell.safeParse(change.after[column]).data?.text,
    );
  });
}

function tableKey(c: PullChange) {
  if (c.op === "entity" || c.op === "metric_view")
    return JSON.stringify([c.op, c.rdbId, c.name]);
  const table = c.tableName;
  if (!table) return JSON.stringify(["schema", c.rdbId, c.schemaName]);
  const oid = c.op === "structure" ? c.before?.relationOid : c.relationOid;
  return tableTargetKey(c.rdbId, c.schemaName, table, oid);
}

function viewTargetKey(rdbId: string, view: ViewState) {
  return JSON.stringify(["view", rdbId, view.schema, view.name]);
}

// Follow a target only across an explicitly proposed table or schema rename of
// the same OID.
export function indexPullTarget(targets: Map<string, string>, c: PullChange) {
  if (isSchemaRename(c)) {
    targets.delete(JSON.stringify(["schema", c.rdbId, c.schemaName]));
    targets.set(JSON.stringify(["schema", c.rdbId, c.after.name]), c.targetId);
    const moved: [string, string][] = [];
    for (const [key, targetId] of targets) {
      const parsed = z
        .tuple([z.string(), z.string(), z.string(), z.number().nullable()])
        .safeParse(JSON.parse(key));
      if (!parsed.success) continue;
      const [rdb, schema, table, oid] = parsed.data;
      if (rdb === c.rdbId && schema === c.schemaName) {
        targets.delete(key);
        moved.push([tableTargetKey(rdb, c.after.name, table, oid), targetId]);
      }
    }
    for (const [key, targetId] of moved) targets.set(key, targetId);
    return;
  }
  // A view keeps its target across its own renames and schema moves.
  if (isViewChange(c)) {
    if (c.before) targets.delete(viewTargetKey(c.rdbId, c.before));
    if (c.after) targets.set(viewTargetKey(c.rdbId, c.after), c.targetId);
    return;
  }
  targets.set(tableKey(c), c.targetId);
  if (isRename(c) && c.before.columnNumber === undefined) {
    targets.delete(tableKey({ ...c, tableName: c.before.name }));
    targets.set(tableKey({ ...c, tableName: c.after.name }), c.targetId);
  }
}
export function existingPullTarget(
  targets: Map<string, string>,
  c: PullChange,
) {
  if (isViewChange(c))
    return c.before ? targets.get(viewTargetKey(c.rdbId, c.before)) : undefined;
  return targets.get(tableKey(c));
}
// A branch appends device changes after its published version. The caller supplies
// that effective order, or the locked PR version's sequence order at upload/merge.
export function schemaParentsInOrder(changes: readonly Change[]) {
  const parents = new Map<string, SchemaProposal>();
  const schemaIds = new Set<string>();
  const tables = new Set<string>();
  for (const c of changes) {
    if (isNewSchema(c)) {
      if (
        parents.has(c.schemaName) ||
        schemaIds.has(c.targetId) ||
        tables.has(c.targetId)
      )
        throw new CommandError(
          "invalid_input",
          "Choose distinct schema targets.",
        );
      parents.set(c.schemaName, c);
      schemaIds.add(c.targetId);
    } else if (c.targetKind === "table") {
      if (schemaIds.has(c.targetId))
        throw new CommandError(
          "invalid_input",
          "Choose distinct schema targets.",
        );
      tables.add(c.targetId);
      if (!isNewTable(c)) continue;
      const parent = parents.get(c.schemaName),
        ref = proposalFields.parse(c).after.createdSchema;
      if (
        (ref || parent) &&
        (!ref ||
          !parent ||
          ref.id !== parent.id ||
          ref.targetId !== parent.targetId ||
          ref.version !== parent.version ||
          c.rdbId !== parent.rdbId)
      )
        throw new CommandError(
          "invalid_input",
          "Choose the preceding schema creation with its table.",
        );
    }
  }
  return parents;
}
export function checkTableTargets(changes: readonly PullChange[]) {
  const definitionTargets = new Map<string, string>();
  const definitionNames = new Map<string, string>();
  const otherTargets = new Set(
    changes
      .filter((c) => c.op !== "entity" && c.op !== "metric_view")
      .map((c) => c.targetId),
  );
  for (const c of changes) {
    if (c.op !== "entity" && c.op !== "metric_view") continue;
    const key = tableKey(c);
    if (
      otherTargets.has(c.targetId) ||
      (definitionTargets.has(key) &&
        definitionTargets.get(key) !== c.targetId) ||
      (definitionNames.has(c.targetId) &&
        definitionNames.get(c.targetId) !== key)
    )
      throw new CommandError(
        "invalid_input",
        "Choose distinct definition targets.",
      );
    definitionTargets.set(key, c.targetId);
    definitionNames.set(c.targetId, key);
  }
  const proposals = new Set<string>();
  const created = new Map<string, Proposal>();
  const schemaParents = schemaParentsInOrder(
    [...changes].sort((a, b) => a.seq - b.seq),
  );
  const tableChanges = changes.filter(
    (c) => (c.targetKind === "table" && !isViewChange(c)) || isSchemaRename(c),
  );
  if (!validTableTargetSequence(tableChanges))
    throw new CommandError("invalid_input", "Choose distinct table targets.");
  checkSchemaEdits(changes);

  const orderedForCreates = [...changes].sort((a, b) => a.seq - b.seq);
  const activeSchemaPhysical = new Map<string, string>();
  for (const c of orderedForCreates) {
    if (isSchemaRename(c)) {
      const fromKey = JSON.stringify([c.rdbId, c.schemaName]);
      const toKey = JSON.stringify([c.rdbId, c.after.name]);
      const physical = activeSchemaPhysical.get(fromKey) ?? c.schemaName;
      activeSchemaPhysical.delete(fromKey);
      activeSchemaPhysical.set(toKey, physical);
      continue;
    }
    if (isNewTable(c)) {
      const parent = schemaParents.get(c.schemaName);
      if (parent && parent.seq >= c.seq)
        throw new CommandError(
          "invalid_input",
          "Choose the preceding schema creation with its table.",
        );
      const physicalSchema =
        activeSchemaPhysical.get(JSON.stringify([c.rdbId, c.schemaName])) ??
        c.schemaName;
      const key = JSON.stringify([c.rdbId, physicalSchema, c.tableName]);
      if (proposals.has(key))
        throw new CommandError(
          "invalid_input",
          "Choose distinct table targets.",
        );
      proposals.add(key);
      created.set(c.id, c);
    }
  }
  for (const c of changes) {
    if (!isRowChange(c)) continue;
    const key = JSON.stringify([c.rdbId, c.schemaName, c.tableName]);
    if (c.op !== "insert" || !c.createdTable) {
      if (proposals.has(key))
        throw new CommandError(
          "invalid_input",
          "Choose the approved table creation with its rows.",
        );
      continue;
    }
    const create = created.get(c.createdTable.id);
    if (!create || !matchesCreatedTable(c, create) || c.seq <= create.seq)
      throw new CommandError(
        "invalid_input",
        "Choose the approved table creation with its rows.",
      );
  }
}

// DE-07: a schema removal stands alone with only the preceding removals of its
// own tables (or immediately after pure renames of the same schema OID with no
// other changes). A schema rename allows supported table structure edits in seq
// order (before or after the rename) while rejecting stale old-name edits,
// cascading renames across distinct schemas, row changes, and unsupported edits.
function checkSchemaEdits(changes: readonly PullChange[]) {
  const ordered = [...changes].sort((a, b) => a.seq - b.seq);
  const reject = () =>
    new CommandError(
      "invalid_input",
      "Choose the schema change without other changes to that schema.",
    );
  const hasSchemaEdits = ordered.some(isSchemaEdit);
  if (!hasSchemaEdits) return;
  const renameTargetIds = new Set<string>();
  const dropTargets = new Set<string>();
  const targetByOid = new Map<string, string>();
  const activeByCurrent = new Map<
    string,
    { oid: number; targetId: string; chain: Set<string> }
  >();
  const renamedAway = new Map<string, { oid: number; targetId: string }>();
  const droppedSchemas = new Set<string>();
  const touchedSchemas = new Set<string>();
  const nonTableDropTouched = new Set<string>();
  const renamedSchemaAllNames = new Set<string>();
  for (const edit of ordered) {
    if (!isSchemaEdit(edit)) continue;
    renamedSchemaAllNames.add(JSON.stringify([edit.rdbId, edit.schemaName]));
    if (edit.after)
      renamedSchemaAllNames.add(JSON.stringify([edit.rdbId, edit.after.name]));
  }
  for (const c of ordered) {
    if (c.op === "entity" || c.op === "metric_view") continue;
    if (isSchemaEdit(c) && c.after === null) {
      const fromKey = JSON.stringify([c.rdbId, c.schemaName]);
      const oidKey = JSON.stringify([c.rdbId, c.before.oid]);
      if (
        dropTargets.has(c.targetId) ||
        droppedSchemas.has(fromKey) ||
        renamedAway.has(fromKey)
      )
        throw reject();
      const existing = activeByCurrent.get(fromKey);
      if (existing) {
        if (existing.oid !== c.before.oid || existing.targetId !== c.targetId)
          throw reject();
        // A renamed schema can only be dropped if no other edits touched any
        // name in its rename chain, except table drops on the final name.
        for (const name of existing.chain) {
          const k = JSON.stringify([c.rdbId, name]);
          if (nonTableDropTouched.has(k)) throw reject();
          if (name !== c.schemaName && touchedSchemas.has(k)) throw reject();
        }
        activeByCurrent.delete(fromKey);
        for (const name of existing.chain) {
          const k = JSON.stringify([c.rdbId, name]);
          droppedSchemas.add(k);
          renamedAway.delete(k);
        }
      } else {
        if (
          targetByOid.has(oidKey) ||
          renameTargetIds.has(c.targetId) ||
          nonTableDropTouched.has(fromKey)
        )
          throw reject();
        droppedSchemas.add(fromKey);
      }
      dropTargets.add(c.targetId);
      renameTargetIds.add(c.targetId);
      continue;
    }
    if (isSchemaRename(c)) {
      const fromKey = JSON.stringify([c.rdbId, c.schemaName]);
      const toKey = JSON.stringify([c.rdbId, c.after.name]);
      const oidKey = JSON.stringify([c.rdbId, c.before.oid]);
      if (
        droppedSchemas.has(fromKey) ||
        droppedSchemas.has(toKey) ||
        renamedAway.has(fromKey) ||
        activeByCurrent.has(toKey)
      )
        throw reject();
      const existing = activeByCurrent.get(fromKey);
      const awayAtDest = renamedAway.get(toKey);
      if (awayAtDest && awayAtDest.targetId !== existing?.targetId)
        throw reject();
      if (existing) {
        if (existing.oid !== c.before.oid || existing.targetId !== c.targetId)
          throw reject();
        if (touchedSchemas.has(toKey) && !existing.chain.has(c.after.name))
          throw reject();
        activeByCurrent.delete(fromKey);
        existing.chain.add(c.after.name);
        activeByCurrent.set(toKey, existing);
      } else {
        if (
          targetByOid.has(oidKey) ||
          renameTargetIds.has(c.targetId) ||
          touchedSchemas.has(toKey)
        )
          throw reject();
        targetByOid.set(oidKey, c.targetId);
        renameTargetIds.add(c.targetId);
        activeByCurrent.set(toKey, {
          oid: c.before.oid,
          targetId: c.targetId,
          chain: new Set([c.schemaName, c.after.name]),
        });
      }
      renamedAway.delete(toKey);
      renamedAway.set(fromKey, { oid: c.before.oid, targetId: c.targetId });
      continue;
    }
    if (!("schemaName" in c) || !c.schemaName) continue;
    const key = JSON.stringify([c.rdbId, c.schemaName]);
    if (renameTargetIds.has(c.targetId) || dropTargets.has(c.targetId))
      throw reject();
    if (droppedSchemas.has(key) || renamedAway.has(key)) throw reject();
    if (renamedSchemaAllNames.has(key) && !isSchemaRenameStackable(c))
      throw reject();
    touchedSchemas.add(key);
    if (!isTableDrop(c)) nonTableDropTouched.add(key);
  }
  for (const c of ordered) {
    if (c.op === "entity" || c.op === "metric_view" || isSchemaEdit(c))
      continue;
    if (renameTargetIds.has(c.targetId) || dropTargets.has(c.targetId))
      throw reject();
  }
}
