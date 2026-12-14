import { z } from "zod";
import { calculatedTableCreate } from "./table-create.ts";
import { renameColumn, renameState } from "./table-rename.ts";

export const columnPatch = z
  .strictObject({
    defaultValue: z
      .string()
      .refine((value) => !value.includes("\0"))
      .optional(),
    nullable: z.boolean().optional(),
  })
  .refine((p) => p.defaultValue !== undefined || p.nullable !== undefined);

export const alterColumnInput = renameColumn.input
  .omit({ newName: true })
  .extend({
    alterColumn: z.union([
      columnPatch,
      z.strictObject({ type: z.string().trim().min(1) }),
    ]),
  });
const state = renameState
  .pick({ relationOid: true, definitionHash: true })
  .extend({
    column: z.strictObject({
      name: calculatedTableCreate.shape.tableName,
      number: z.int().positive().nullable(),
      type: z.string().min(1),
      defaultValue: z.string().nullable(),
      nullable: z.boolean(),
    }),
  });
export const calculatedColumnAlteration = calculatedTableCreate.extend({
  targetId: z.uuidv7().optional(),
  before: state,
  after: state,
});
const recordedSettings = calculatedColumnAlteration
  .omit({ branch: true })
  .strip()
  .refine(
    (c) =>
      c.name === c.tableName &&
      c.before.relationOid === c.after.relationOid &&
      c.before.definitionHash === c.after.definitionHash &&
      c.before.column.name === c.after.column.name &&
      c.before.column.number === c.after.column.number,
  );
export const recordedColumnAlteration = recordedSettings.refine(
  ({ before, after }) =>
    before.column.type === after.column.type &&
    (before.column.defaultValue !== after.column.defaultValue ||
      before.column.nullable !== after.column.nullable),
);
export const recordedColumnTypeChange = recordedSettings.refine(
  ({ before, after }) =>
    before.column.type !== after.column.type &&
    before.column.defaultValue === after.column.defaultValue &&
    before.column.nullable === after.column.nullable,
);
