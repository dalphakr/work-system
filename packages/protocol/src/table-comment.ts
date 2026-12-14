import { z } from "zod";
import { defineCommand } from "./command.ts";
import { dataChange } from "./data-pulls.ts";
import { calculatedTableCreate, calculationProofs } from "./table-create.ts";

const description = z
  .string()
  .refine((s) => !s.includes("\0"))
  .nullable();
export const tableCommentState = z.strictObject({
  column: z
    .strictObject({
      name: calculatedTableCreate.shape.tableName,
      number: z.int().positive().nullable(),
      tableDescription: description,
    })
    .optional(),
  relationOid: z.int().positive().max(4294967295),
  definitionHash: z.string().regex(/^[0-9a-f]{64}$/),
  description,
});
export const calculatedTableComment = calculatedTableCreate.extend({
  before: tableCommentState,
  after: tableCommentState,
});
export const setTableComment = defineCommand({
  name: "comment.set",
  description:
    "Record a proposed description change for an existing table or column",
  input: z.strictObject({
    rdb: z.string().min(1),
    schema: calculatedTableCreate.shape.schemaName,
    table: calculatedTableCreate.shape.tableName,
    column: calculatedTableCreate.shape.tableName.optional(),
    branch: calculatedTableCreate.shape.branch,
    local_changes: z.array(dataChange),
    description,
    recordingRunId: z.uuid().optional(),
  }),
  output: z.strictObject({
    changes: z.tuple([calculatedTableComment]),
    calculationProofs: calculationProofs.optional(),
  }),
});
