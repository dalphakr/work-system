import { z } from "zod";
import { defineCommand } from "./command.ts";
import type { dataChange } from "./data-pulls.ts";
import { createSchema } from "./schema-create.ts";
import { calculatedTableCreate, calculationProofs } from "./table-create.ts";
import { calculatedTableDrop, dropTable } from "./table-drop.ts";

const ident = calculatedTableCreate.shape.tableName;
export const schemaState = z.strictObject({
  name: ident,
  oid: z.int().positive(),
});
const schemaTarget = calculatedTableCreate
  .omit({ tableName: true, before: true, after: true })
  .extend({
    targetKind: z.literal("schema"),
    targetId: z.uuidv7().optional(),
    before: schemaState,
  });
export const calculatedSchemaRename = schemaTarget.extend({
  after: schemaState,
});
export const calculatedSchemaDrop = schemaTarget.extend({ after: z.null() });

type Recorded = z.infer<typeof dataChange>;
const recordedRename = calculatedSchemaRename
  .omit({ branch: true })
  .strip()
  .refine(
    (c) =>
      c.name === c.schemaName &&
      c.before.name === c.schemaName &&
      c.after.name !== c.before.name &&
      c.after.oid === c.before.oid,
  );
const recordedDrop = calculatedSchemaDrop
  .omit({ branch: true })
  .strip()
  .refine((c) => c.name === c.schemaName && c.before.name === c.schemaName);
export function parsedSchemaRename(c: Recorded) {
  if (c.op !== "structure" || c.keptValues !== undefined || !c.after) return;
  const parsed = recordedRename.safeParse(c);
  return parsed.success ? parsed.data : undefined;
}
export function parsedSchemaDrop(c: Recorded) {
  if (c.op !== "structure" || c.keptValues !== undefined || c.after) return;
  const parsed = recordedDrop.safeParse(c);
  return parsed.success ? parsed.data : undefined;
}
export function parsedSchemaEdit(c: Recorded) {
  return parsedSchemaRename(c) ?? parsedSchemaDrop(c);
}
// A schema edit stays alone with its schema on a branch: later changes are not
// replayed across a renamed or removed namespace (DE-07).
export function touchesSchema(c: Recorded, rdb: string, schema: string) {
  if (c.rdbId !== rdb || c.op === "entity" || c.op === "metric_view")
    return false;
  return (
    c.schemaName === schema || parsedSchemaRename(c)?.after.name === schema
  );
}
export function editsSchema(
  changes: readonly Recorded[],
  rdb: string,
  schema: string,
) {
  return changes.some((c) => {
    const edit = c.rdbId === rdb ? parsedSchemaEdit(c) : undefined;
    return (
      edit !== undefined &&
      (edit.schemaName === schema || edit.after?.name === schema)
    );
  });
}
export function dropsSchema(
  changes: readonly Recorded[],
  rdb: string,
  schema: string,
) {
  return traceSchemaRenames(changes, rdb).droppedSchemas.has(schema);
}

export type SchemaRenameEntry = {
  physical: string;
  current: string;
  oid: number;
  targetId: string;
  chainNames: Set<string>;
};

export type ResolvedBranchSchema =
  | {
      status: "original";
      physical: string;
      current: string;
      chainNames: Set<string>;
    }
  | {
      status: "dropped";
      physical: string;
      current: string;
      chainNames: Set<string>;
    }
  | {
      status: "renamed";
      physical: string;
      current: string;
      oid: number;
      targetId: string;
      chainNames: Set<string>;
    }
  | {
      status: "renamed_away";
      physical: string;
      current: string;
      oid: number;
      targetId: string;
      chainNames: Set<string>;
    };

/**
 * Trace schema renames and drops in effective branch order (e.g. published PR
 * changes followed by local changes, or a single batch sorted by seq).
 */
export function traceSchemaRenames(changes: readonly Recorded[], rdb: string) {
  const currentToState = new Map<string, SchemaRenameEntry>();
  const renamedAway = new Map<string, SchemaRenameEntry>();
  const droppedChains = new Map<string, SchemaRenameEntry>();
  const droppedSchemas = new Set<string>();
  const createdSchemas = new Set<string>();
  let renameConflict = false;
  for (const c of changes) {
    if (c.rdbId !== rdb || c.op !== "structure" || c.targetKind !== "schema")
      continue;
    const drop = parsedSchemaDrop(c);
    if (drop) {
      const existing = currentToState.get(drop.schemaName);
      if (existing) {
        if (existing.oid !== drop.before.oid) renameConflict = true;
        currentToState.delete(drop.schemaName);
        for (const name of existing.chainNames) {
          droppedSchemas.add(name);
          droppedChains.set(name, existing);
          renamedAway.delete(name);
        }
      } else {
        if (renamedAway.has(drop.schemaName)) renameConflict = true;
        droppedSchemas.add(drop.schemaName);
      }
      continue;
    }
    if (c.before === null && c.after !== null) {
      createdSchemas.add(c.schemaName);
      continue;
    }
    const ren = parsedSchemaRename(c);
    if (!ren) continue;
    if (
      droppedSchemas.has(ren.schemaName) ||
      droppedSchemas.has(ren.after.name)
    )
      renameConflict = true;
    const existing = currentToState.get(ren.schemaName);
    if (existing) {
      const awayAtDest = renamedAway.get(ren.after.name);
      if (
        existing.oid !== ren.before.oid ||
        currentToState.has(ren.after.name) ||
        (awayAtDest !== undefined && awayAtDest !== existing)
      )
        renameConflict = true;
      currentToState.delete(ren.schemaName);
      existing.current = ren.after.name;
      existing.chainNames.add(ren.after.name);
      currentToState.set(ren.after.name, existing);
      renamedAway.delete(ren.after.name);
      renamedAway.set(ren.schemaName, existing);
    } else {
      if (
        renamedAway.has(ren.schemaName) ||
        renamedAway.has(ren.after.name) ||
        currentToState.has(ren.after.name)
      )
        renameConflict = true;
      const entry: SchemaRenameEntry = {
        physical: ren.schemaName,
        current: ren.after.name,
        oid: ren.before.oid,
        targetId: c.targetId,
        chainNames: new Set([ren.schemaName, ren.after.name]),
      };
      currentToState.set(ren.after.name, entry);
      renamedAway.delete(ren.after.name);
      renamedAway.set(ren.schemaName, entry);
    }
  }
  return {
    currentToState,
    renamedAway,
    droppedChains,
    droppedSchemas,
    createdSchemas,
    renameConflict,
  };
}

export function resolveBranchSchema(
  changes: readonly Recorded[],
  rdb: string,
  schema: string,
): ResolvedBranchSchema {
  const { currentToState, renamedAway, droppedSchemas } = traceSchemaRenames(
    changes,
    rdb,
  );
  if (droppedSchemas.has(schema))
    return {
      status: "dropped",
      physical: schema,
      current: schema,
      chainNames: new Set([schema]),
    };
  const renamed = currentToState.get(schema);
  if (renamed) return { status: "renamed", ...renamed };
  const away = renamedAway.get(schema);
  if (away) return { status: "renamed_away", ...away };
  return {
    status: "original",
    physical: schema,
    current: schema,
    chainNames: new Set([schema]),
  };
}

/** Trace a schema name forward through recorded schema renames in order. */
export function schemaAtRenameEnd(
  changes: readonly Recorded[],
  rdb: string,
  schema: string,
) {
  let current = schema;
  for (const c of changes) {
    if (c.rdbId !== rdb) continue;
    const ren = parsedSchemaRename(c);
    if (ren && ren.schemaName === current) current = ren.after.name;
  }
  return current;
}

const input = createSchema.input.extend({
  includeTargetId: z.literal(true).optional(),
});
export const renameSchema = defineCommand({
  name: "schema.rename",
  description: "Preview a schema rename on this data branch",
  input: input.extend({ newName: ident }),
  output: z.strictObject({
    changes: z.tuple([calculatedSchemaRename]),
    calculationProofs: calculationProofs.optional(),
  }),
});
// DE-08: the schema's tables are removed first, each with its own retained
// rows (DV-20), followed by the schema itself.
export const dropSchema = defineCommand({
  name: "schema.drop",
  description:
    "Preview removal of a schema with its tables and retention of their rows",
  input: input.extend({
    includeTableIndexes: dropTable.input.shape.includeTableIndexes,
  }),
  output: z.strictObject({
    changes: z
      .array(z.union([calculatedTableDrop, calculatedSchemaDrop]))
      .min(1)
      .refine(
        (changes) =>
          changes.at(-1)?.targetKind === "schema" &&
          changes.slice(0, -1).every((c) => c.targetKind === "table"),
        "List the table removals before the schema removal.",
      ),
    calculationProofs: calculationProofs.optional(),
  }),
});
