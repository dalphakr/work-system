import { z } from "zod";
import { defineCommand } from "./command.ts";
import type { dataChange } from "./data-pulls.ts";
import { setTableComment, tableCommentState } from "./table-comment.ts";
import { calculatedTableCreate, calculationProofs } from "./table-create.ts";

const identifier = calculatedTableCreate.shape.tableName;
const schemaRenameNode = z.strictObject({
  name: identifier,
  oid: z.int().positive(),
});
const recordedSchemaRenameStep = z
  .object({
    op: z.literal("structure"),
    targetKind: z.literal("schema"),
    schemaName: identifier,
    name: identifier,
    before: schemaRenameNode,
    after: schemaRenameNode,
    keptValues: z.undefined().optional(),
  })
  .refine(
    (c) =>
      c.name === c.schemaName &&
      c.before.name === c.schemaName &&
      c.after.name !== c.before.name &&
      c.after.oid === c.before.oid,
  );
export const renameState = tableCommentState.omit({ column: true }).extend({
  name: identifier,
  columnNumber: z.int().positive().optional(),
});
export const calculatedRename = calculatedTableCreate.extend({
  targetId: z.uuidv7().optional(),
  before: renameState,
  after: renameState,
});
export function validRename(
  c:
    | z.infer<typeof calculatedRename>
    | Omit<z.infer<typeof calculatedRename>, "branch">,
) {
  const { before, after, tableName, name } = c;
  return (
    name === tableName &&
    before.name !== after.name &&
    (before.columnNumber !== undefined || before.name === tableName) &&
    before.relationOid === after.relationOid &&
    before.columnNumber === after.columnNumber &&
    before.definitionHash === after.definitionHash &&
    before.description === after.description
  );
}
type Recorded = z.infer<typeof dataChange>;
const recordedRename = calculatedRename
  .omit({ branch: true })
  .strip()
  .refine(validRename);
export function parsedRename(c: Recorded) {
  if (c.op !== "structure" || c.keptValues !== undefined || !c.before) return;
  const parsed = recordedRename.safeParse(c);
  return parsed.success ? parsed.data : undefined;
}
export function tableTargetKey(
  rdb: string,
  schema: string,
  table: string,
  oid: unknown,
) {
  return JSON.stringify([rdb, schema, table, oid ?? null]);
}
// Each target follows its recorded address and OID; only a valid table or
// schema rename advances the address for the next change with the same target ID.
export function validTableTargetSequence(changes: readonly Recorded[]) {
  const addresses = new Map<
    string,
    { rdb: string; schema: string; table: string; oid: unknown }
  >();
  for (const c of [...changes].sort((a, b) => a.seq - b.seq)) {
    const schemaRename =
      c.targetKind === "schema"
        ? recordedSchemaRenameStep.safeParse(c)
        : undefined;
    if (schemaRename?.success) {
      for (const addr of addresses.values())
        if (
          addr.rdb === c.rdbId &&
          addr.schema === schemaRename.data.schemaName
        )
          addr.schema = schemaRename.data.after.name;
      continue;
    }
    if (
      c.targetKind !== "table" ||
      !("tableName" in c) ||
      !c.tableName ||
      !c.schemaName
    )
      return false;
    const oid = c.op === "structure" ? c.before?.relationOid : c.relationOid;
    const key = tableTargetKey(c.rdbId, c.schemaName, c.tableName, oid);
    const prior = addresses.get(c.targetId);
    if (
      prior &&
      tableTargetKey(prior.rdb, prior.schema, prior.table, prior.oid) !== key
    )
      return false;
    const rename = parsedRename(c);
    addresses.set(c.targetId, {
      rdb: c.rdbId,
      schema: c.schemaName,
      table:
        rename && rename.before.columnNumber === undefined
          ? rename.after.name
          : c.tableName,
      oid,
    });
  }
  return true;
}
const input = setTableComment.input
  .omit({ column: true, description: true })
  .extend({ newName: identifier, includeTargetId: z.literal(true).optional() });
const output = z.strictObject({
  changes: z.tuple([calculatedRename]),
  calculationProofs: calculationProofs.optional(),
});
export const renameTable = defineCommand({
  name: "table.rename",
  description: "Preview a table rename on this data branch",
  input,
  output,
});
export const renameColumn = defineCommand({
  name: "table.alter",
  description: "Preview a column rename on this data branch",
  input: input.extend({ column: identifier }),
  output,
});
