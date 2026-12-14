import { z } from "zod";
import { keptValues } from "./data-pulls.ts";
import { calculatedTableCreate } from "./table-create.ts";
import { renameColumn, renameState } from "./table-rename.ts";

const identifier = calculatedTableCreate.shape.tableName;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const binding = renameState.pick({ relationOid: true, definitionHash: true });
export const dropColumnInput = renameColumn.input
  .omit({ column: true, newName: true })
  .extend({ dropColumn: identifier });
export const retainedDefinition = z.strictObject({
  name: identifier,
  number: z.int().positive(),
  type: z.string(),
  nullable: z.boolean(),
  defaultValue: z.string().nullable(),
  description: z.string().nullable(),
});
const keys = z
  .array(z.strictObject({ name: identifier, type: z.string() }))
  .min(1);
const observed = binding.extend({
  column: retainedDefinition,
  keys,
  dataHash: hash,
  versions: z.array(z.string().regex(/^\d+$/)).max(10000),
});
export const calculatedColumnDrop = calculatedTableCreate.extend({
  targetId: z.uuidv7().optional(),
  before: observed,
  after: binding.extend({ column: z.null() }),
  keptValues,
});
export const calculatedColumnRestore = calculatedTableCreate.extend({
  targetId: z.uuidv7().optional(),
  before: binding.extend({
    column: z.null(),
    historyId: z.uuid(),
    changeId: z.uuid(),
    skipped: z.array(z.int().nonnegative()).max(10000),
  }),
  after: binding.extend({ column: retainedDefinition }),
});
export const recordedColumnDrop = calculatedColumnDrop
  .omit({ branch: true })
  .strip();
export const recordedColumnRestore = calculatedColumnRestore
  .omit({ branch: true })
  .strip();

// DV-20: the original values retained by the deletion replace earlier
// edits that only changed this column. Never discard a different row field.
export function supersededByColumnDrop(
  c: z.infer<typeof import("./data-pulls.ts").dataChange>,
  target: {
    rdbId: string;
    schemaName: string;
    tableName: string;
    relationOid: number;
    column: string;
  },
) {
  return (
    c.op === "update" &&
    c.rdbId === target.rdbId &&
    c.schemaName === target.schemaName &&
    c.tableName === target.tableName &&
    c.relationOid === target.relationOid &&
    Object.keys(c.after).length === 1 &&
    Object.hasOwn(c.after, target.column)
  );
}

// This opt-in operation uses PostgreSQL's explicit character cast. A cast
// never splits a multi-byte character. Other conversion families need their
// own validation of values, defaults and dependencies.
export function narrowingType(oldType: string, requested: string) {
  const length = (t: string) =>
    /^(?:varchar|character varying)\(([1-9][0-9]{0,7})\)$/u.exec(t)?.[1];
  const from =
    oldType === "text" || oldType === "character varying"
      ? Infinity
      : Number(length(oldType));
  const to = Number(length(requested.trim().toLowerCase()));
  if (!Number.isInteger(to) || to > 10485760 || !(to < from)) return undefined;
  return `character varying(${to})`;
}
export const narrowColumnInput = dropColumnInput
  .omit({ dropColumn: true })
  .extend({
    column: identifier,
    alterColumn: z.strictObject({ type: z.string().min(1) }),
    retainValues: z.literal(true),
  });
const narrowDefinition = retainedDefinition.extend({
  number: z.int().positive().nullable(),
});
export const calculatedColumnNarrow = calculatedColumnDrop.extend({
  before: observed.extend({ column: narrowDefinition }),
  after: binding.extend({ column: narrowDefinition }),
});
export const recordedColumnNarrow = calculatedColumnNarrow
  .omit({ branch: true })
  .strip();
// Only the original writer can supply the post-rewrite versions to History.
export const appliedColumnNarrow = recordedColumnNarrow.extend({
  after: binding.extend({
    column: retainedDefinition,
    appliedVersions: observed.shape.versions,
  }),
});
export const calculatedNarrowRestore = calculatedColumnRestore.extend({
  before: calculatedColumnRestore.shape.before.extend({
    column: retainedDefinition,
  }),
});
export const recordedNarrowRestore = calculatedNarrowRestore
  .omit({ branch: true })
  .strip();
