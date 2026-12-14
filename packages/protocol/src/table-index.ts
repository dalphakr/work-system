import { z } from "zod";
import { defineCommand } from "./command.ts";
import { calculatedTableCreate, calculationProofs } from "./table-create.ts";
import { renameState, renameTable } from "./table-rename.ts";

const identifier = calculatedTableCreate.shape.tableName;
const columns = z
  .array(identifier)
  .min(1)
  .max(32)
  .refine((names) => new Set(names).size === names.length);
export const tableIndexDefinition = z.strictObject({
  name: identifier,
  columns,
});
const observedIndex = tableIndexDefinition.extend({
  indexOid: z.int().positive().nullable(),
});
const binding = renameState.pick({ relationOid: true, definitionHash: true });
const fields = calculatedTableCreate.extend({
  targetId: z.uuidv7().optional(),
  before: binding.extend({ index: observedIndex.nullable() }),
  after: binding.extend({ index: tableIndexDefinition.nullable() }),
});
function valid(c: Omit<z.infer<typeof fields>, "branch">) {
  return (
    c.name === c.tableName &&
    c.before.relationOid === c.after.relationOid &&
    c.before.definitionHash === c.after.definitionHash &&
    (c.before.index === null) !== (c.after.index === null)
  );
}
export const calculatedTableIndex = fields.refine(valid);
export const recordedTableIndex = fields
  .omit({ branch: true })
  .strip()
  .refine(valid);
const input = renameTable.input
  .omit({ newName: true })
  .extend({ index: identifier });
const output = z.strictObject({
  changes: z.tuple([calculatedTableIndex]),
  calculationProofs: calculationProofs.optional(),
});
export const createIndex = defineCommand({
  name: "index.create",
  description: "Propose a non-unique index on existing table columns",
  input: input.extend({ columns }),
  output,
});
export const dropIndex = defineCommand({
  name: "index.drop",
  description: "Propose removal of an independent table index",
  input,
  output,
});
