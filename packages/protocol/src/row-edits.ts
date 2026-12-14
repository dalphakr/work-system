import { z } from "zod";
import { defineCommand } from "./command.ts";
import { createdTableRef, dataChange, wholeTableWrites } from "./data-pulls.ts";
import { calculatedMetricViewChange } from "./metrics.ts";
import { insertRowKey, oldRowKey, sqlCell, updatedRowKey } from "./row-key.ts";
import {
  calculatedColumnRestore,
  calculatedNarrowRestore,
} from "./table-column-drop.ts";
import { calculationProofs } from "./table-create.ts";
import { calculatedTableRestore } from "./table-drop.ts";
import { calculatedViewChange } from "./view-ddl.ts";

export { sqlCell } from "./row-key.ts";
export const calculatedInsert = z
  .strictObject({
    op: z.literal("insert"),
    rdbId: z.uuid(),
    branch: z.union([z.literal("original"), z.uuid()]),
    schemaName: z.string(),
    tableName: z.string(),
    relationOid: z.int().positive().optional(),
    createdTable: createdTableRef.optional(),
    structureReadAt: z.iso.datetime({ offset: true }),
    after: z.record(z.string(), sqlCell),
    primaryKey: z.array(z.string()),
    rowKey: insertRowKey.optional(),
    cascadeGroups: z.array(z.uuid()).min(1).optional(),
    wholeTable: wholeTableWrites,
  })
  .refine(
    ({ relationOid, createdTable }) =>
      createdTable ? relationOid === undefined : relationOid !== undefined,
    "Choose an original table OID or a recorded table.",
  )
  .refine(({ rowKey, primaryKey, after }) => {
    if (!rowKey) return true;
    const primary = rowKey.kind === "primary" ? rowKey.columns : [];
    return (
      primaryKey.length === primary.length &&
      primary.every((c, i) => c.name === primaryKey[i]) &&
      rowKey.columns.every((c, i) => {
        const value = after[c.name];
        return (
          Object.hasOwn(after, c.name) &&
          value?.type === c.type &&
          value.text === rowKey.newValues[i]?.text
        );
      })
    );
  }, "The key must match the calculated row.");
export const insertRow = defineCommand({
  name: "row.insert",
  description: "Calculate a row addition for this device",
  input: z.strictObject({
    rdb: z.string().min(1),
    schema: z.string().min(1),
    table: z.string().min(1),
    branch: z.union([z.literal("original"), z.uuid()]),
    local_changes: z.array(dataChange),
    createdTable: createdTableRef.optional(),
    values: z.record(z.string(), z.string().nullable()),
  }),
  output: z.strictObject({
    changes: z.tuple([calculatedInsert]),
    conflicts: z.array(z.uuid()).optional(),
  }),
});

const usesRowTarget = (input: {
  relationOid?: number;
  createdTable?: z.infer<typeof createdTableRef>;
}) =>
  input.createdTable
    ? input.relationOid === undefined
    : input.relationOid !== undefined;
const selection = z.strictObject({
  rdb: insertRow.input.shape.rdb,
  schema: insertRow.input.shape.schema,
  table: insertRow.input.shape.table,
  branch: calculatedInsert.shape.branch,
  local_changes: z.array(dataChange),
  relationOid: z.int().positive().optional(),
  createdTable: createdTableRef.optional(),
  row_key: oldRowKey,
});
const cells = z.record(z.string(), sqlCell);
const observed = z.strictObject({
  originalRowId: z.uuid().optional(),
  insertChangeId: z.uuid().optional(),
  before: cells,
});
const identified = (r: { originalRowId?: string; insertChangeId?: string }) =>
  Boolean(r.originalRowId) !== Boolean(r.insertChangeId);
export const beginRowEdit = defineCommand({
  name: "row.beginEdit",
  description: "Observe an original row for editing",
  input: selection
    .extend({
      editStamp: z
        .string()
        .regex(/^[A-Za-z0-9_-]{43}$/)
        .optional(),
    })
    .refine(usesRowTarget),
  output: observed
    .extend({ conflicts: z.array(z.uuid()).optional() })
    .refine(identified),
});
const calculated = z.strictObject({
  rdbId: z.uuid(),
  branch: calculatedInsert.shape.branch,
  schemaName: z.string(),
  tableName: z.string(),
  relationOid: z.int().positive().optional(),
  createdTable: createdTableRef.optional(),
  structureReadAt: z.iso.datetime({ offset: true }),
  cascadeGroups: z.array(z.uuid()).min(1).optional(),
  wholeTable: wholeTableWrites,
  ...observed.shape,
});
const usesWitnessedTarget = (
  input: z.infer<typeof calculated> | z.infer<typeof edit>,
) =>
  usesRowTarget(input) &&
  identified(input) &&
  (!input.createdTable || input.insertChangeId !== undefined);
export const calculatedUpdate = calculated
  .extend({
    op: z.literal("update"),
    rowKey: updatedRowKey,
    after: cells,
  })
  .refine(usesWitnessedTarget);
export const calculatedDelete = calculated
  .extend({
    op: z.literal("delete"),
    rowKey: oldRowKey,
  })
  .refine(usesWitnessedTarget);
export const calculatedChange = z.union([
  calculatedInsert,
  calculatedUpdate,
  calculatedDelete,
]);
const edit = selection.extend(observed.shape);
export const updateRow = defineCommand({
  name: "row.update",
  description: "Calculate a witnessed row update",
  input: edit
    .extend({ values: insertRow.input.shape.values })
    .refine(usesWitnessedTarget),
  output: z.strictObject({
    changes: z.array(calculatedUpdate),
    conflicts: z.array(z.uuid()).optional(),
  }),
});
export const deleteRow = defineCommand({
  name: "row.delete",
  description: "Calculate a witnessed row deletion",
  input: edit.refine(usesWitnessedTarget),
  output: z.strictObject({
    changes: z.array(z.union([calculatedDelete, calculatedUpdate])),
    conflicts: z.array(z.uuid()).optional(),
  }),
});
export const revertDataHistory = defineCommand({
  name: "dataHistory.revert",
  description: "Calculate reverse edits from applied history",
  input: z.strictObject({
    id: z.uuid(),
    branch: calculatedInsert.shape.branch,
    local_changes: z.array(dataChange),
    recordingRunId: z.uuid().optional(),
  }),
  output: z.strictObject({
    changes: z.array(z.union([calculatedChange, calculatedMetricViewChange])),
    conflicts: z.array(z.uuid()),
    calculationProofs: calculationProofs.optional(),
  }),
});

// The device has already folded its selected edits into the receiving branch.
// Only the current RDB supplies records; other device RDBs contribute a count.
export const checkBranchMove = defineCommand({
  name: "dataBranch.checkMove",
  description:
    "Check the receiving data branch's final row count before a device move",
  input: z.strictObject({
    rdb: z.string().min(1),
    branch: calculatedInsert.shape.branch,
    expectedWorkspaceId: z.uuid(),
    expectedMemberId: z.string().min(1),
    local_changes: z.array(dataChange),
    otherRdbRows: z.int().nonnegative(),
  }),
  output: z.strictObject({ rowCount: z.int().nonnegative() }),
});

export const revertHistoryWithColumnDrops = defineCommand({
  ...revertDataHistory,
  input: revertDataHistory.input.extend({
    includeColumnDrops: z.literal(true).optional(),
  }),
  output: revertDataHistory.output.extend({
    changes: z.array(
      z.union([
        calculatedChange,
        calculatedMetricViewChange,
        calculatedColumnRestore,
      ]),
    ),
  }),
});

export const revertHistoryWithRetainedTypes = defineCommand({
  ...revertHistoryWithColumnDrops,
  input: revertHistoryWithColumnDrops.input.extend({
    includeRetainedTypeChanges: z.literal(true).optional(),
  }),
  output: revertHistoryWithColumnDrops.output.extend({
    changes: z.array(
      z.union([
        calculatedChange,
        calculatedMetricViewChange,
        calculatedColumnRestore,
        calculatedNarrowRestore,
      ]),
    ),
  }),
});

export const revertHistoryWithTableDrops = defineCommand({
  ...revertHistoryWithRetainedTypes,
  input: revertHistoryWithRetainedTypes.input.extend({
    includeTableDrops: z.literal(true).optional(),
    includeTableIndexes: z.literal(true).optional(),
    includeViews: z.literal(true).optional(),
  }),
  output: revertHistoryWithRetainedTypes.output.extend({
    changes: z.array(
      z.union([
        calculatedChange,
        calculatedMetricViewChange,
        calculatedColumnRestore,
        calculatedNarrowRestore,
        calculatedTableRestore,
        calculatedViewChange,
      ]),
    ),
  }),
});

/** The History revert preview also reverses view changes (08 DE-09, DH-03). */
export const revertHistoryWithViews = defineCommand({
  ...revertHistoryWithColumnDrops,
  input: revertHistoryWithColumnDrops.input.extend({
    includeViews: z.literal(true).optional(),
  }),
  output: revertHistoryWithColumnDrops.output.extend({
    changes: z.array(
      z.union([
        calculatedChange,
        calculatedMetricViewChange,
        calculatedColumnRestore,
        calculatedViewChange,
      ]),
    ),
  }),
});
