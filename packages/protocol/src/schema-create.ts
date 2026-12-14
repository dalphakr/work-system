import { z } from "zod";
import { defineCommand } from "./command.ts";
import {
  calculatedTableCreate,
  calculationProofs,
  createTable,
} from "./table-create.ts";

export const calculatedSchemaCreate = calculatedTableCreate
  .omit({ tableName: true })
  .extend({
    targetKind: z.literal("schema"),
    after: z.strictObject({ name: calculatedTableCreate.shape.name }),
  });
export const recordedSchemaCreate = calculatedSchemaCreate
  .omit({ branch: true })
  .strip()
  .refine((c) => c.name === c.schemaName && c.after.name === c.schemaName);
export const createSchema = defineCommand({
  name: "schema.create",
  description: "Propose a new schema on this data branch",
  input: createTable.input.pick({
    rdb: true,
    branch: true,
    local_changes: true,
    schema: true,
    recordingRunId: true,
  }),
  output: z.strictObject({
    changes: z.tuple([calculatedSchemaCreate]),
    calculationProofs: calculationProofs.optional(),
  }),
});
