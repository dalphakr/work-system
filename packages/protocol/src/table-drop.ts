import { z } from "zod";
import { defineCommand } from "./command.ts";
import { type dataChange, keptValues } from "./data-pulls.ts";
import { calculatedTableCreate, calculationProofs } from "./table-create.ts";
import { tableIndexDefinition } from "./table-index.ts";
import { renameState, renameTable } from "./table-rename.ts";

const ident = calculatedTableCreate.shape.tableName;
const binding = renameState.pick({ relationOid: true, definitionHash: true });
const sequence = z.strictObject({
  name: ident,
  value: z.string().regex(/^-?\d+$/),
  called: z.boolean(),
  start: z.string(),
  increment: z.string(),
  min: z.string(),
  max: z.string(),
  cycle: z.boolean(),
  acl: z.string(),
});
export const tableArchive = z.strictObject({
  description: z.string().nullable(),
  acl: z.string(),
  columns: z
    .array(
      z.strictObject({
        name: ident,
        type: z.string(),
        nullable: z.boolean(),
        notNullName: ident.nullable(),
        defaultValue: z.string().nullable(),
        description: z.string().nullable(),
        identity: z.enum(["", "d", "a"]),
        sequence: sequence.nullable(),
        // A generated column of an external RDB, stored or virtual;
        // defaultValue is its expression.
        generated: z.enum(["s", "v"]).optional(),
      }),
    )
    .min(1),
  indexes: z.array(tableIndexDefinition).min(1).optional(),
  keys: z.array(
    z.strictObject({
      name: ident,
      primary: z.boolean(),
      columns: z.array(ident).min(1),
    }),
  ),
  // An external RDB's CHECK, foreign key and exclusion constraints as
  // PostgreSQL prints them, added back when the table is restored.
  constraints: z
    .array(z.strictObject({ name: ident, definition: z.string().min(1) }))
    .min(1)
    .optional(),
});
export const missingExternalRestoreEvidence =
  "This deletion cannot be reverted because the original table’s restore checks were not recorded.";

const original = binding.extend({
  // An external writer checks this against the live catalog under the drop lock.
  externalRestore: z
    .strictObject({
      version: z.literal(1),
      ownerOid: z.number().int().positive(),
      access: z.literal("owner-default"),
      rowSecurity: z.literal(false),
      userTriggers: z.literal(0),
      referencedSchemas: z.array(z.string().min(1)),
      owner: z.string().min(1),
    })
    .optional(),
  definition: tableArchive,
  dataHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export const calculatedTableDrop = calculatedTableCreate.extend({
  targetId: z.uuidv7().optional(),
  before: original,
  after: z.null(),
  keptValues,
});
export const calculatedTableRestore = calculatedTableCreate.extend({
  targetId: z.uuidv7().optional(),
  before: binding.extend({ historyId: z.uuid(), changeId: z.uuid() }),
  after: tableArchive,
});
export const recordedTableDrop = calculatedTableDrop
  .omit({ branch: true })
  .strip();
export function externalTableRevertBlock(
  changes: readonly z.infer<typeof dataChange>[],
) {
  for (const change of changes) {
    if (
      change.op !== "structure" ||
      change.targetKind !== "table" ||
      change.after !== null ||
      !change.before ||
      !("definition" in change.before)
    )
      continue;
    const drop = recordedTableDrop.safeParse(change);
    if (!drop.success || !drop.data.before.externalRestore)
      return missingExternalRestoreEvidence;
  }
}

export const recordedTableRestore = calculatedTableRestore
  .omit({ branch: true })
  .strip();
export const dropTable = defineCommand({
  name: "table.drop",
  description: "Preview removal of an existing table and retention of its rows",
  input: renameTable.input
    .omit({ newName: true })
    .extend({ includeTableIndexes: z.literal(true).optional() }),
  output: z.strictObject({
    changes: z.tuple([calculatedTableDrop]),
    calculationProofs: calculationProofs.optional(),
  }),
});

export function supersededByTableDrop(
  c: z.infer<typeof dataChange>,
  target: {
    rdbId: string;
    schemaName: string;
    tableName: string;
    relationOid: number;
  },
) {
  return (
    (c.op === "update" || c.op === "insert" || c.op === "delete") &&
    c.rdbId === target.rdbId &&
    c.schemaName === target.schemaName &&
    c.tableName === target.tableName &&
    c.relationOid === target.relationOid
  );
}
