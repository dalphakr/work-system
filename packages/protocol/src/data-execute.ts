import { z } from "zod";
import { defineCommand } from "./command.ts";
import { dataCommands } from "./rdb.ts";
import { calculatedChange } from "./row-edits.ts";
import { calculatedSchemaCreate } from "./schema-create.ts";
import { calculatedSchemaDrop, calculatedSchemaRename } from "./schema-edit.ts";
import { calculatedColumnAdd } from "./table-column-add.ts";
import { calculatedColumnAlteration } from "./table-column-alter.ts";
import {
  calculatedColumnDrop,
  calculatedColumnNarrow,
} from "./table-column-drop.ts";
import { calculatedTableComment } from "./table-comment.ts";
import {
  calculatedTableCreate,
  tableCalculationProof,
} from "./table-create.ts";
import { calculatedTableDrop } from "./table-drop.ts";
import { calculatedTableIndex } from "./table-index.ts";
import { calculatedRename } from "./table-rename.ts";
import { calculatedViewChange } from "./view-ddl.ts";

// 08 DE-09. DDL in the batch is calculated by the Structure view's commands.
const calculatedStructureChange = z.union([
  calculatedViewChange,
  calculatedTableCreate,
  calculatedColumnAdd,
  calculatedColumnNarrow,
  calculatedColumnDrop,
  calculatedColumnAlteration,
  calculatedRename,
  calculatedTableDrop,
  calculatedTableIndex,
  calculatedTableComment,
  calculatedSchemaCreate,
  calculatedSchemaRename,
  calculatedSchemaDrop,
]);

export const executeData = defineCommand({
  name: "data.execute",
  description: "Calculate SQL changes on the member's data branch",
  input: dataCommands.query.input.extend({
    branch: z.union([z.literal("original"), z.uuid()]),
    limit: z.int().min(1).max(1000).default(1000),
    // 08 DA-04. An Agent run asks the server to prove each structure change.
    recordingRunId: z.uuid().optional(),
  }),
  output: dataCommands.query.output.extend({
    changes: z
      .array(z.union([calculatedChange, calculatedStructureChange]))
      .max(10000),
    // 08 DE-09, P-318. A statement that alters, renames or drops a table or
    // schema this branch creates replaces the recorded creation. These are
    // the recorded changes the device removes with the batch.
    discards: z
      .array(z.strictObject({ id: z.uuid(), version: z.int().positive() }))
      .max(10000)
      .optional(),
    // One entry per change, null for row changes.
    calculationProofs: z.array(tableCalculationProof.nullable()).optional(),
  }),
});

/**
 * 08 DA-04. The part of a structure change that data.execute proves. The
 * device gives each change its own id, sequence and target when it records
 * the batch, and names a schema the same batch creates by its own change
 * (DQ-04), so the proof covers the schema by name only.
 */
export function executeProofCalculation(change: Record<string, unknown>) {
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
  const after = calculation.after;
  if (
    after !== null &&
    typeof after === "object" &&
    "createdSchema" in after &&
    after.createdSchema
  )
    return { ...calculation, after: { ...after, createdSchema: true } };
  return calculation;
}
