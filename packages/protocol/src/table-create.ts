import { z } from "zod";
import { defineCommand } from "./command.ts";
import { createdTableRef, dataChange } from "./data-pulls.ts";

const name = z
  .string()
  .min(1)
  .refine(
    (s) => !s.includes("\0") && new TextEncoder().encode(s).length <= 63,
    "Choose a PostgreSQL identifier of at most 63 bytes.",
  );
const reference = z.strictObject({
  schema: name,
  table: name,
  column: name,
  onDelete: z.enum([
    "NO ACTION",
    "RESTRICT",
    "CASCADE",
    "SET NULL",
    "SET DEFAULT",
  ]),
});
const column = z.strictObject({
  name,
  type: z.string().min(1),
  defaultValue: z.string().default(""),
  nullable: z.boolean().default(true),
  primaryKey: z.boolean().default(false),
  unique: z.boolean().default(false),
  references: reference.optional(),
  description: z.string().optional(),
});
export const newTableDefinition = z.strictObject({
  name,
  description: z.string().default(""),
  columns: z.array(column).min(1).max(1600),
  indexes: z
    .array(z.strictObject({ name, columns: z.array(name).min(1).max(32) }))
    .optional(),
});
const branch = z.union([z.literal("original"), z.uuid()]);
export const calculatedTableCreate = z.strictObject({
  op: z.literal("structure"),
  targetKind: z.literal("table"),
  rdbId: z.uuid(),
  branch,
  schemaName: name,
  tableName: name,
  name,
  structureReadAt: z.iso.datetime({ offset: true }),
  before: z.null(),
  after: newTableDefinition.extend({
    createdSchema: createdTableRef.optional(),
  }),
});
export const tableCalculationProof = z
  .string()
  .regex(/^table1\.[A-Za-z0-9_-]{43}$/);
// 08 DA-04. One proof per calculated change of an Agent run, null for a row
// change, which its own witnessed row proves.
export const calculationProofs = z.array(tableCalculationProof.nullable());

/**
 * 08 DA-04. The part of a calculated change the server proves for an Agent
 * run. The device adds its own identity, order and target when it records
 * the change, and the branch is proved separately.
 */
export function recordedCalculation(change: Record<string, unknown>) {
  const {
    id,
    seq,
    version,
    targetId,
    recordedAt,
    recordedBy,
    recordedAgent,
    branch,
    ...calculation
  } = change;
  return calculation;
}

export const createTable = defineCommand({
  name: "table.create",
  description: "Preview a new table for this device's data branch",
  input: z.strictObject({
    rdb: z.string().min(1),
    branch,
    recordingRunId: z.uuid().optional(),
    local_changes: z.array(dataChange),
    schema: name,
    table: name,
    description: newTableDefinition.shape.description,
    columns: newTableDefinition.shape.columns,
    indexes: newTableDefinition.shape.indexes,
  }),
  output: z.strictObject({
    changes: z.tuple([calculatedTableCreate]),
    calculationProof: tableCalculationProof.optional(),
  }),
});
