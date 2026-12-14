import { z } from "zod";
import { canonicalJson } from "./canonical-json.ts";
import { defineCommand } from "./command.ts";
import { dataChange } from "./data-pulls.ts";
import { calculatedTableCreate } from "./table-create.ts";

// 08 DE-09, DQ-12. A view's definition is a structure change of its relation.
// The query is PostgreSQL's own deparse with every name schema-qualified, so
// the same text recreates the view and compares with the original's catalog.
const ident = calculatedTableCreate.shape.tableName;
const description = z
  .string()
  .refine((s) => !s.includes("\0"))
  .nullable();
export const viewColumn = z.strictObject({
  name: ident,
  type: z.string().min(1),
  description,
});
export const viewState = z.strictObject({
  kind: z.literal("view"),
  schema: ident,
  name: ident,
  query: z
    .string()
    .min(1)
    .refine((s) => !s.includes("\0")),
  options: z.array(z.string().regex(/^[a-z_]+=[A-Za-z0-9_]+$/)),
  description,
  columns: z.array(viewColumn).min(1).max(1600),
});
export type ViewState = z.infer<typeof viewState>;

const viewChangeFields = z.strictObject({
  op: z.literal("structure"),
  targetKind: z.literal("table"),
  rdbId: z.uuid(),
  branch: calculatedTableCreate.shape.branch,
  schemaName: ident,
  tableName: ident,
  name: ident,
  structureReadAt: z.iso.datetime({ offset: true }),
  before: viewState.nullable(),
  after: viewState.nullable(),
});

function editableSchema(name: string) {
  return (
    name !== "work_system" &&
    !name.startsWith("work_system_") &&
    name !== "information_schema" &&
    !name.startsWith("pg_")
  );
}

/** A change names the view as it was before the change, or the new view. */
export function isValidViewChange(
  c: Pick<
    z.infer<typeof viewChangeFields>,
    "schemaName" | "tableName" | "name" | "before" | "after"
  >,
) {
  const identity = c.before ?? c.after;
  return (
    identity !== null &&
    c.schemaName === identity.schema &&
    c.tableName === identity.name &&
    c.name === c.tableName &&
    [c.before, c.after].every(
      (state) => state === null || editableSchema(state.schema),
    ) &&
    canonicalJson(c.before) !== canonicalJson(c.after)
  );
}

export const calculatedViewChange = viewChangeFields.refine(
  isValidViewChange,
  "Choose a valid view change.",
);
export const recordedViewChange = viewChangeFields
  .omit({ branch: true })
  .strip()
  .refine(isValidViewChange, "Choose a valid view change.");
export type RecordedViewChange = z.infer<typeof recordedViewChange>;

export function parsedViewChange(
  change: z.infer<typeof dataChange>,
): RecordedViewChange | undefined {
  if (change.op !== "structure" || change.keptValues !== undefined) return;
  return recordedViewChange.safeParse(change).data;
}

/** The reverse change puts the view back the way it was before (DH-03). */
export function reversedViewChange<T extends RecordedViewChange>(change: T) {
  const identity = change.after ?? change.before;
  return {
    ...change,
    schemaName: identity?.schema ?? change.schemaName,
    tableName: identity?.name ?? change.tableName,
    name: identity?.name ?? change.name,
    before: change.after,
    after: change.before,
  };
}

export const executeViewDdl = defineCommand({
  name: "view.execute",
  description:
    "Calculate the view definition changes of one CREATE, ALTER or DROP VIEW statement on a data branch",
  input: z.strictObject({
    rdb: z.string().min(1),
    branch: calculatedTableCreate.shape.branch,
    local_changes: z.array(dataChange),
    sql: z.string().min(1),
  }),
  output: z.strictObject({ changes: z.array(calculatedViewChange) }),
});
