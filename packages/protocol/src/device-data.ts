import { z } from "zod";
import type { dataChange } from "./data-pulls.ts";
import { deleteEntity, saveEntity } from "./entities.ts";
import { saveMetricView } from "./metrics.ts";
import { attachFiles, createMixed } from "./mixed-pull.ts";
import { calculatedChange } from "./row-edits.ts";
import {
  calculatedSchemaCreate,
  recordedSchemaCreate,
} from "./schema-create.ts";
import {
  calculatedSchemaDrop,
  calculatedSchemaRename,
  parsedSchemaEdit,
  parsedSchemaRename,
} from "./schema-edit.ts";
import { calculatedColumnAdd, recordedColumnAdd } from "./table-column-add.ts";
import {
  calculatedColumnAlteration,
  recordedColumnAlteration,
  recordedColumnTypeChange,
} from "./table-column-alter.ts";
import {
  calculatedColumnDrop,
  calculatedColumnNarrow,
  calculatedColumnRestore,
  calculatedNarrowRestore,
  recordedColumnDrop,
  recordedColumnNarrow,
  recordedColumnRestore,
  recordedNarrowRestore,
} from "./table-column-drop.ts";
import { calculatedTableComment } from "./table-comment.ts";
import { calculatedTableCreate } from "./table-create.ts";
import { recordedTableDrop, recordedTableRestore } from "./table-drop.ts";
import { calculatedTableIndex, recordedTableIndex } from "./table-index.ts";
import { calculatedRename, validRename } from "./table-rename.ts";
import { calculatedViewChange } from "./view-ddl.ts";
export const deviceChangeScope = z.strictObject({
  rdb: z.uuid(),
  branch: z.string().min(1),
  expectedMemberId: z.string().min(1),
  expectedWorkspaceId: z.string().min(1),
});
const deviceMutation = deviceChangeScope.extend({
  requestId: z.uuidv7(),
  baseHash: z.string().regex(/^[a-f0-9]{64}$/),
});
function editableSchema(name: string) {
  return (
    name !== "work_system" &&
    !name.startsWith("work_system_") &&
    name !== "information_schema" &&
    !name.startsWith("pg_")
  );
}
export function isValidTableComment(
  c: Pick<
    z.infer<typeof calculatedTableComment>,
    "schemaName" | "tableName" | "name" | "before" | "after"
  >,
) {
  return (
    editableSchema(c.schemaName) &&
    c.name === c.tableName &&
    c.before.relationOid === c.after.relationOid &&
    c.before.definitionHash === c.after.definitionHash &&
    c.before.column?.name === c.after.column?.name &&
    c.before.column?.number === c.after.column?.number &&
    c.before.column?.tableDescription === c.after.column?.tableDescription &&
    c.after.description !== ""
  );
}
export function isValidNewTableProposal(proposal: {
  schemaName: string;
  tableName: string;
  name: string;
  after: { name: string; columns: readonly { name: string }[] };
}) {
  const { schemaName, tableName, name, after } = proposal;
  if (!editableSchema(schemaName)) return false;
  return (
    name === tableName &&
    after.name === tableName &&
    new Set(after.columns.map((c) => c.name)).size === after.columns.length
  );
}
export function isValidDeviceRename(
  change: Omit<z.infer<typeof calculatedRename>, "branch">,
) {
  return editableSchema(change.schemaName) && validRename(change);
}
export const deviceColumnAdd = recordedColumnAdd.refine((c) =>
  editableSchema(c.schemaName),
);
export const deviceColumnAlteration = recordedColumnAlteration.refine((c) =>
  editableSchema(c.schemaName),
);
// The database preview has already normalized the type names. Device input
// must not encode a narrowing in the lossless form and omit the old values.
function stringCapacity(type: string) {
  if (type === "text" || type === "character varying") return Infinity;
  const match = /^character varying\(([1-9]\d{0,7})\)$/.exec(type);
  const length = Number(match?.[1]);
  return length <= 10485760 ? length : NaN;
}
export const deviceColumnTypeChange = recordedColumnTypeChange.refine((c) => {
  if (!editableSchema(c.schemaName)) return false;
  const from = c.before.column.type,
    to = c.after.column.type;
  const integers = ["smallint", "integer", "bigint"];
  return (
    (integers.includes(from) &&
      integers.indexOf(to) > integers.indexOf(from)) ||
    stringCapacity(to) >= stringCapacity(from)
  );
});
function sameColumnTable(c: {
  schemaName: string;
  tableName: string;
  name: string;
  before: { relationOid: number; definitionHash: string };
  after: { relationOid: number; definitionHash: string };
}) {
  return (
    editableSchema(c.schemaName) &&
    c.name === c.tableName &&
    c.before.relationOid === c.after.relationOid &&
    c.before.definitionHash === c.after.definitionHash
  );
}
export const deviceColumnRestore =
  recordedColumnRestore.refine(sameColumnTable);
function validRetainedValues(
  c: z.infer<typeof recordedColumnDrop> | z.infer<typeof recordedColumnNarrow>,
) {
  if (!sameColumnTable(c)) return false;
  if (c.keptValues.kind === "not_kept") return c.before.versions.length === 0;
  const { column, keys, versions } = c.before;
  return (
    c.keptValues.rows.length === versions.length &&
    c.keptValues.rows.every(
      (row) =>
        row.schemaName === c.schemaName &&
        row.tableName === c.tableName &&
        row.primaryKey !== null &&
        Object.keys(row.primaryKey).length === keys.length &&
        keys.every((key) => typeof row.primaryKey?.[key.name] === "string") &&
        Object.keys(row.values).length === 1 &&
        Object.hasOwn(row.values, column.name),
    )
  );
}
export const deviceColumnDrop = recordedColumnDrop.refine(validRetainedValues);
function sameColumn(
  c:
    | z.infer<typeof recordedColumnNarrow>
    | z.infer<typeof recordedNarrowRestore>,
) {
  const { column: a } = c.before,
    { column: b } = c.after;
  return (
    a.name === b.name &&
    a.number === b.number &&
    a.description === b.description &&
    a.nullable === b.nullable &&
    a.defaultValue === b.defaultValue &&
    a.type !== b.type
  );
}
export const deviceColumnNarrow = recordedColumnNarrow.refine(
  (c) =>
    sameColumn(c) &&
    stringCapacity(c.before.column.type) >
      stringCapacity(c.after.column.type) &&
    validRetainedValues(c),
);
export const deviceNarrowRestore = recordedNarrowRestore.refine(
  (c) =>
    sameColumn(c) &&
    stringCapacity(c.after.column.type) >
      stringCapacity(c.before.column.type) &&
    sameColumnTable(c),
);
export const deviceTableDrop = recordedTableDrop.refine((c) => {
  if (!editableSchema(c.schemaName) || c.name !== c.tableName) return false;
  if (c.keptValues.kind === "not_kept") return true;
  const names = c.before.definition.columns.map((col) => col.name);
  const primary = c.before.definition.keys.find((key) => key.primary);
  return c.keptValues.rows.every((row) => {
    if (
      row.schemaName !== c.schemaName ||
      row.tableName !== c.tableName ||
      Object.keys(row.values).length !== names.length ||
      !names.every((n) => Object.hasOwn(row.values, n))
    )
      return false;
    const key = row.primaryKey;
    if (!primary) return key === null;
    return (
      key !== null &&
      Object.keys(key).length === primary.columns.length &&
      primary.columns.every(
        (n) => typeof key[n] === "string" && key[n] === row.values[n],
      )
    );
  });
});
export const deviceTableRestore = recordedTableRestore.refine(
  (c) => editableSchema(c.schemaName) && c.name === c.tableName,
);
export const deviceTableIndex = recordedTableIndex.refine((c) =>
  editableSchema(c.schemaName),
);
export const deviceSchemaCreate = recordedSchemaCreate.refine((c) =>
  editableSchema(c.schemaName),
);
// DE-07: the public schema and reserved namespaces stay in place.
function editableExistingSchema(c: {
  schemaName: string;
  after: { name: string } | null;
}) {
  return (
    c.schemaName !== "public" &&
    editableSchema(c.schemaName) &&
    (c.after === null || editableSchema(c.after.name))
  );
}
export function deviceSchemaEdit(c: RecordedChange) {
  const edit = parsedSchemaEdit(c);
  return edit && editableExistingSchema(edit) ? edit : undefined;
}
type RecordedChange = z.infer<typeof dataChange>;

// Published parents may be absent from this device. Only a matching local version
// participates in checkbox selection; the server checks the entire PR version.
export function deviceSchemaDependencies(changes: readonly RecordedChange[]) {
  const parents = new Map(
    changes
      .filter(
        (c) =>
          c.targetKind === "schema" && deviceSchemaCreate.safeParse(c).success,
      )
      .map((c) => [c.id, c]),
  );
  const dependencies = new Map<string, string>();
  for (const child of changes) {
    if (
      child.op !== "structure" ||
      child.targetKind !== "table" ||
      child.before !== null
    )
      continue;
    const ref = calculatedTableCreate.shape.after.shape.createdSchema.safeParse(
      child.after?.createdSchema,
    ).data;
    if (!ref) continue;
    const parent = parents.get(ref.id);
    if (
      parent?.targetKind === "schema" &&
      parent.version === ref.version &&
      parent.targetId === ref.targetId &&
      parent.targetId !== child.targetId &&
      parent.rdbId === child.rdbId &&
      parent.schemaName === child.schemaName &&
      parent.seq < child.seq
    )
      dependencies.set(child.targetId, parent.targetId);
  }
  const renamedSchemas = new Map<string, { targetId: string; seq: number }>();
  for (const c of [...changes].sort((a, b) => a.seq - b.seq)) {
    const ren = parsedSchemaRename(c);
    if (ren) {
      renamedSchemas.delete(JSON.stringify([c.rdbId, ren.schemaName]));
      renamedSchemas.set(JSON.stringify([c.rdbId, ren.after.name]), {
        targetId: c.targetId,
        seq: c.seq,
      });
      continue;
    }
    if (c.targetKind !== "table" || !("schemaName" in c) || !c.schemaName)
      continue;
    const parent = renamedSchemas.get(JSON.stringify([c.rdbId, c.schemaName]));
    if (
      parent &&
      parent.seq < c.seq &&
      parent.targetId !== c.targetId &&
      !dependencies.has(c.targetId)
    )
      dependencies.set(c.targetId, parent.targetId);
  }
  return dependencies;
}

/**
 * Full target dependency edges for selection expansion: includes schema
 * creation/rename parents and foreign-key dependencies between new tables
 * created on the same branch (including across schema renames).
 */
export function deviceTargetDependencies(changes: readonly RecordedChange[]) {
  const deps = new Map<string, Set<string>>();
  const addDep = (child: string, parent: string) => {
    if (child === parent) return;
    const set = deps.get(child) ?? new Set<string>();
    set.add(parent);
    deps.set(child, set);
  };
  for (const [child, parent] of deviceSchemaDependencies(changes))
    addDep(child, parent);
  const ordered = [...changes].sort((a, b) => a.seq - b.seq);
  // Track created tables by current branch (rdbId, schemaName, tableName).
  const createdTables = new Map<string, string>();
  const renamedSchemas = new Map<string, string>();
  for (const c of ordered) {
    const ren = parsedSchemaRename(c);
    if (ren) {
      renamedSchemas.delete(JSON.stringify([c.rdbId, ren.schemaName]));
      renamedSchemas.set(JSON.stringify([c.rdbId, ren.after.name]), c.targetId);
      const moved: [string, string][] = [];
      for (const [key, targetId] of createdTables) {
        const [rdb, schema, table] = JSON.parse(key) as [
          string,
          string,
          string,
        ];
        if (rdb === c.rdbId && schema === ren.schemaName) {
          createdTables.delete(key);
          moved.push([JSON.stringify([rdb, ren.after.name, table]), targetId]);
        }
      }
      for (const [key, targetId] of moved) createdTables.set(key, targetId);
      continue;
    }
    if (c.op !== "structure" || c.targetKind !== "table" || !c.tableName)
      continue;
    const create =
      c.before === null
        ? calculatedTableCreate.shape.after.safeParse(c.after).data
        : undefined;
    const addition = !create ? recordedColumnAdd.safeParse(c).data : undefined;
    const columns =
      create?.columns ?? (addition ? [addition.after.column] : []);
    for (const col of columns) {
      const ref = col.references;
      if (!ref || ref.schema === "work_system") continue;
      const refTarget = createdTables.get(
        JSON.stringify([c.rdbId, ref.schema, ref.table]),
      );
      if (refTarget) addDep(c.targetId, refTarget);
      const refSchemaRename = renamedSchemas.get(
        JSON.stringify([c.rdbId, ref.schema]),
      );
      if (refSchemaRename) addDep(c.targetId, refSchemaRename);
    }
    if (create)
      createdTables.set(
        JSON.stringify([c.rdbId, c.schemaName, c.tableName]),
        c.targetId,
      );
  }
  return deps;
}

export type TargetSelectionGraph = {
  /** Directional: selecting child requires selecting parent; excluding parent excludes child. */
  parents: Map<string, Set<string>>;
  /** Bidirectional atomic bundles: selecting or excluding any member toggles the entire bundle. */
  bundles: Set<string>[];
};

/** 08 DR-01, DE-14, DE-08, P-284. Compute target selection relationships across
 * created schemas, renamed schemas, created-table foreign keys, schema removals
 * with their dropped tables, and cascading FK cause/child groups. */
export function deviceTargetSelectionGraph(
  changes: readonly RecordedChange[],
): TargetSelectionGraph {
  const parents = deviceTargetDependencies(changes);
  const bundles: Set<string>[] = [];
  for (const drop of changes) {
    const edit = deviceSchemaEdit(drop);
    if (!edit || edit.after !== null) continue;
    const group = new Set(
      changes
        .filter(
          (c) =>
            c.targetId === drop.targetId ||
            (c.op === "structure" &&
              c.targetKind === "table" &&
              c.after === null &&
              c.rdbId === edit.rdbId &&
              c.schemaName === edit.schemaName &&
              c.seq < drop.seq),
        )
        .map((c) => c.targetId),
    );
    if (group.size > 1) bundles.push(group);
  }
  const byCascade = new Map<string, Set<string>>();
  for (const change of changes) {
    if (
      (change.op !== "insert" &&
        change.op !== "update" &&
        change.op !== "delete") ||
      !change.cascadeGroups?.length
    )
      continue;
    for (const group of change.cascadeGroups) {
      const set = byCascade.get(group) ?? new Set<string>();
      set.add(change.targetId);
      byCascade.set(group, set);
    }
  }
  for (const set of byCascade.values()) {
    if (set.size > 1) bundles.push(set);
  }
  return { parents, bundles };
}

/** Expand a set of selected target IDs to include every required dependency and
 * connected atomic bundle (fixed-point closure). */
export function expandTargetSelection(
  changes: readonly RecordedChange[],
  targetIds: readonly string[],
): Set<string> {
  const graph = deviceTargetSelectionGraph(changes);
  const ids = new Set(targetIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of [...ids]) {
      for (const parent of graph.parents.get(id) ?? []) {
        if (!ids.has(parent)) {
          ids.add(parent);
          grew = true;
        }
      }
    }
    for (const bundle of graph.bundles) {
      if ([...bundle].some((id) => ids.has(id))) {
        for (const id of bundle) {
          if (!ids.has(id)) {
            ids.add(id);
            grew = true;
          }
        }
      }
    }
  }
  return ids;
}

/** Toggle a target ID in an excluded list (PR composer: all targets start
 * selected) while respecting directional dependencies and bidirectional bundles. */
export function toggleExcludedTargetSelection(
  excluded: readonly string[],
  graph: TargetSelectionGraph,
  id: string,
  checked: boolean,
): string[] {
  const next = new Set(excluded);
  if (checked) {
    const include = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const current of [...include]) {
        for (const parent of graph.parents.get(current) ?? []) {
          if (!include.has(parent)) {
            include.add(parent);
            grew = true;
          }
        }
      }
      for (const bundle of graph.bundles) {
        if ([...bundle].some((member) => include.has(member))) {
          for (const member of bundle) {
            if (!include.has(member)) {
              include.add(member);
              grew = true;
            }
          }
        }
      }
    }
    for (const member of include) next.delete(member);
  } else {
    const exclude = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [child, parents] of graph.parents) {
        if (
          !exclude.has(child) &&
          [...parents].some((parent) => exclude.has(parent))
        ) {
          exclude.add(child);
          grew = true;
        }
      }
      for (const bundle of graph.bundles) {
        if ([...bundle].some((member) => exclude.has(member))) {
          for (const member of bundle) {
            if (!exclude.has(member)) {
              exclude.add(member);
              grew = true;
            }
          }
        }
      }
    }
    for (const member of exclude) next.add(member);
  }
  return [...next];
}

/** Toggle a target ID in an explicit selected list (Original Apply selected)
 * while respecting directional dependencies and bidirectional bundles. */
export function toggleIncludedTargetSelection(
  selected: readonly string[],
  graph: TargetSelectionGraph,
  id: string,
  checked: boolean,
): string[] {
  const next = new Set(selected);
  if (checked) {
    const include = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const current of [...include]) {
        for (const parent of graph.parents.get(current) ?? []) {
          if (!include.has(parent)) {
            include.add(parent);
            grew = true;
          }
        }
      }
      for (const bundle of graph.bundles) {
        if ([...bundle].some((member) => include.has(member))) {
          for (const member of bundle) {
            if (!include.has(member)) {
              include.add(member);
              grew = true;
            }
          }
        }
      }
    }
    for (const member of include) next.add(member);
  } else {
    const exclude = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [child, parents] of graph.parents) {
        if (
          !exclude.has(child) &&
          [...parents].some((parent) => exclude.has(parent))
        ) {
          exclude.add(child);
          grew = true;
        }
      }
      for (const bundle of graph.bundles) {
        if ([...bundle].some((member) => exclude.has(member))) {
          for (const member of bundle) {
            if (!exclude.has(member)) {
              exclude.add(member);
              grew = true;
            }
          }
        }
      }
    }
    for (const member of exclude) next.delete(member);
  }
  return [...next];
}

/** Filter selected targets for a source given excluded target IDs, enforcing
 * that any target whose required dependency or bundle partner is excluded is
 * also treated as excluded. */
export function isTargetExcluded(
  id: string,
  excluded: readonly string[],
  graph: TargetSelectionGraph,
): boolean {
  if (!excluded.length) return false;
  const blocked = new Set(excluded);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [child, parents] of graph.parents) {
      if (
        !blocked.has(child) &&
        [...parents].some((parent) => blocked.has(parent))
      ) {
        blocked.add(child);
        grew = true;
      }
    }
    for (const bundle of graph.bundles) {
      if ([...bundle].some((member) => blocked.has(member))) {
        for (const member of bundle) {
          if (!blocked.has(member)) {
            blocked.add(member);
            grew = true;
          }
        }
      }
    }
  }
  return blocked.has(id);
}

const entityEdit = saveEntity.output.shape.changes.element;
const sameEntity = ({
  before,
  after,
}: Pick<z.infer<typeof entityEdit>, "before" | "after">) =>
  before === null || before.id === after.id;
const calculatedDeviceEntity = entityEdit.refine(
  sameEntity,
  "Keep the Entity identity from the preview.",
);
// entity.delete has after: null and keeps the removed definition as before.
const entityRemoval = deleteEntity.output.shape.changes.element;
export const recordedDeviceEntity = z.union([
  entityEdit
    .omit({ branch: true })
    .strip()
    .refine(sameEntity, "Keep the Entity identity from the preview."),
  entityRemoval.omit({ branch: true }).strip(),
]);

const metricViewEdit = saveMetricView.output.shape.changes.element;
// A save or a removal changes the definition. metricView.delete has after: null.
const changedMetricView = (change: {
  before: { yaml: string } | null;
  after: { yaml: string } | null;
}) => change.before?.yaml !== change.after?.yaml;
const calculatedDeviceMetricView = metricViewEdit.refine(
  changedMetricView,
  "Choose a changed Metric View.",
);
export const recordedDeviceMetricView = metricViewEdit
  .omit({ branch: true })
  .strip()
  .refine(changedMetricView);

export const calculatedDeviceChange = z.union([
  calculatedViewChange,
  calculatedDeviceEntity,
  entityRemoval,
  calculatedDeviceMetricView,
  deviceSchemaCreate
    .safeExtend({ branch: calculatedSchemaCreate.shape.branch })
    .strict(),
  calculatedSchemaRename.refine(
    (c) =>
      c.name === c.schemaName &&
      c.before.name === c.schemaName &&
      c.after.name !== c.before.name &&
      c.after.oid === c.before.oid &&
      editableExistingSchema(c),
    "Choose a valid schema rename.",
  ),
  calculatedSchemaDrop.refine(
    (c) =>
      c.name === c.schemaName &&
      c.before.name === c.schemaName &&
      editableExistingSchema(c),
    "Choose a valid schema removal.",
  ),
  deviceTableIndex
    .safeExtend({ branch: calculatedTableIndex.shape.branch })
    .strict(),
  deviceTableDrop
    .safeExtend({ branch: calculatedTableCreate.shape.branch })
    .strict(),
  deviceTableRestore
    .safeExtend({ branch: calculatedTableCreate.shape.branch })
    .strict(),
  deviceColumnTypeChange
    .safeExtend({ branch: calculatedColumnAlteration.shape.branch })
    .strict(),
  deviceColumnNarrow
    .safeExtend({ branch: calculatedColumnNarrow.shape.branch })
    .strict(),
  deviceNarrowRestore
    .safeExtend({ branch: calculatedNarrowRestore.shape.branch })
    .strict(),
  deviceColumnDrop
    .safeExtend({ branch: calculatedColumnDrop.shape.branch })
    .strict(),
  deviceColumnRestore
    .safeExtend({ branch: calculatedColumnRestore.shape.branch })
    .strict(),
  deviceColumnAlteration
    .safeExtend({ branch: calculatedColumnAlteration.shape.branch })
    .strict(),
  deviceColumnAdd
    .safeExtend({ branch: calculatedColumnAdd.shape.branch })
    .strict(),
  calculatedChange,
  calculatedRename.refine(
    isValidDeviceRename,
    "Choose a valid table or column rename.",
  ),
  calculatedTableComment.refine(
    isValidTableComment,
    "Choose a description for the same existing table or column.",
  ),
  calculatedTableCreate.refine(
    isValidNewTableProposal,
    "Choose a valid new table.",
  ),
]);
export const recordDeviceChanges = deviceMutation.extend({
  // The device refuses a request with neither changes nor discards.
  changes: z.array(calculatedDeviceChange),
  // 08 DE-09, P-318. Recorded changes a SQL batch replaces, removed in the
  // same write as the changes.
  discards: z
    .array(z.strictObject({ id: z.uuid(), version: z.int().positive() }))
    .max(10000)
    .optional(),
});
export const recordDeviceInserts = recordDeviceChanges;

export const discardDeviceChanges = deviceMutation.extend({
  changes: z
    .array(z.strictObject({ id: z.uuid(), version: z.int().positive() }))
    .min(1),
});

export const moveDeviceChanges = discardDeviceChanges.extend({
  destinationBranch: z.union([z.literal("original"), z.uuid()]),
  destinationHash: deviceMutation.shape.baseHash,
});

export const createDataPullUpload = deviceChangeScope.extend({
  branch: z.uuid(),
  baseHash: z.string().regex(/^[a-f0-9]{64}$/),
  targetIds: z.array(z.uuidv7()).min(1),
  destination: z.literal("create_pull_request"),
  title: z.string().min(1).optional(),
  body: z.string(),
  draft: z.boolean(),
});

const devicePullSelection = createDataPullUpload.pick({
  rdb: true,
  baseHash: true,
  targetIds: true,
});
export const multiRdbDataPullUpload = createDataPullUpload
  .omit({ rdb: true, baseHash: true, targetIds: true })
  .extend({
    selections: z
      .array(devicePullSelection)
      .min(1)
      .refine(
        (selections) =>
          new Set(selections.map(({ rdb }) => rdb)).size === selections.length,
        "Choose each database once.",
      ),
  });

export const privateDevicePullUpload = multiRdbDataPullUpload
  .omit({ title: true, body: true })
  .extend({
    destination: z.literal("publish_private_pull_request"),
    pullRequestId: z.uuid(),
    projectId: z.uuid(),
    expectedHeadSha: createMixed.input.shape.headSha.optional(),
    expectedPaths: z.array(z.string()),
    publicationId: z.hash("sha256").optional(),
    scope: z.enum(["thread_only", "with_replies"]),
    includeWorkLogs: z.boolean(),
  });
export const mixedDevicePullUpload = createDataPullUpload
  .omit({ title: true })
  .extend({
    destination: z.literal("create_mixed_pull_request"),
    projectId: z.uuid(),
    attemptId: createMixed.input.shape.id,
    headSha: createMixed.input.shape.headSha,
    body: createMixed.input.shape.body,
    file_mentions: createMixed.input.shape.file_mentions,
    sendToChannel: createMixed.input.shape.sendToChannel,
  });
export const attachDevicePullUpload = mixedDevicePullUpload
  .omit({ body: true, draft: true, file_mentions: true, sendToChannel: true })
  .extend({
    destination: z.literal("attach_files_to_pull_request"),
    pullRequestId: z.uuid(),
    expectedDataVersion: z.int().positive(),
  });
export const attachedDevicePullReceipt = attachFiles.output.required({
  dataUpload: true,
});
export const mixedDevicePullReceipt = createMixed.output;

export const dataPullUpload = z.union([
  createDataPullUpload,
  multiRdbDataPullUpload,
  createDataPullUpload
    .omit({ title: true, body: true, draft: true, destination: true })
    .extend({
      destination: z.literal("add_to_pull_request"),
      pullRequestId: z.uuid(),
      expectedDataVersion: z.int().positive(),
    }),
]);
