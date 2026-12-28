import { z } from "zod";
import { defineCommand } from "./command.ts";
import { dataChange } from "./data-pulls.ts";
import { tableCommands } from "./rdb-structure.ts";
import { tableCalculationProof } from "./table-create.ts";

export const entityName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-z0-9_]+$/);
const column = z
  .string()
  .min(1)
  .max(63)
  .refine((v) => !v.includes("\0"));
const keys = z
  .array(column)
  .min(1)
  .max(32)
  .refine((v) => new Set(v).size === v.length);
export const entityDefinition = z.strictObject({
  display_name: z.string().min(1).max(200),
  description: z.string().max(16384),
  synonyms: z.array(z.string().min(1).max(200)).max(100),
  key_schema: column,
  key_table: column,
  key_columns: keys,
  label_column: column.nullable(),
});

const linkAddress = z.strictObject({
  schema_name: column,
  table_name: column,
  columns: keys,
});
export const entityYamlDefinition = entityDefinition.extend({
  name: entityName,
  manual_links: z.array(linkAddress).min(1).optional(),
});
const boundLink = linkAddress.extend({
  relationOid: z.int().positive(),
  attnums: z.array(z.int().positive()).min(1).max(32),
  types: z
    .array(z.tuple([z.int().positive(), z.int()]))
    .min(1)
    .max(32),
});
// DV-01, DV-05: a table the Issue branch creates has no relation yet. The
// change records the address, and the merge binds it after creating the table.
const pendingLink = linkAddress.extend({ pending: z.literal(true) });
const manualLinks = z
  .array(z.union([boundLink, pendingLink]))
  .min(1)
  .optional();
const boundSnapshot = z.strictObject({
  id: z.uuid(),
  yaml: z.string().min(1).max(65536),
  relationOid: z.int().positive(),
  keyAttnums: z.array(z.int().positive()).min(1).max(32),
  labelAttnum: z.int().positive().nullable(),
  manualLinks,
});
const pendingSnapshot = z.strictObject({
  id: z.uuid(),
  yaml: z.string().min(1).max(65536),
  pending: z.literal(true),
  manualLinks,
});
export const entitySnapshot = z.union([boundSnapshot, pendingSnapshot]);

const branch = z.union([z.literal("original"), z.uuid()]);
const calculated = z.strictObject({
  op: z.literal("entity"),
  targetKind: z.literal("entity"),
  name: entityName,
  rdbId: z.uuid(),
  branch,
  before: entitySnapshot.nullable(),
  after: entitySnapshot,
});
export const saveEntity = defineCommand({
  name: "entity.save",
  description: "Calculate a change to an Entity definition on this data branch",
  input: z.strictObject({
    rdb: z.string().min(1),
    branch,
    local_changes: z.array(dataChange).max(10000),
    name: entityName,
    definition: entityDefinition,
    includeManualLinks: z.literal(true).optional(),
    // A local Agent run binds the server's calculated change to its recording.
    recordingRunId: z.uuid().optional(),
  }),
  output: z.strictObject({
    changes: z.array(calculated).max(1),
    calculationProof: tableCalculationProof.optional(),
  }),
});
const linkInput = saveEntity.input
  .omit({ definition: true, includeManualLinks: true })
  .extend({
    entityId: z.uuid(),
    ...linkAddress.shape,
  });
export const linkEntity = defineCommand({
  name: "entity.link",
  description:
    "Calculate a manual link from table columns to the ordered Entity key",
  input: linkInput,
  output: saveEntity.output,
});
export const unlinkEntity = defineCommand({
  name: "entity.unlink",
  description: "Calculate removal of a manual Entity link",
  input: linkInput,
  output: saveEntity.output,
});
// EN-10: removing an Entity is a definition change with no after value.
const deletion = calculated.extend({
  before: entitySnapshot,
  after: z.null(),
});
export const deleteEntity = defineCommand({
  name: "entity.delete",
  description: "Calculate removal of an Entity definition on this data branch",
  input: saveEntity.input
    .omit({ definition: true, includeManualLinks: true })
    .extend({ entityId: z.uuid() }),
  output: z.strictObject({
    changes: z.array(deletion).max(1),
    calculationProof: tableCalculationProof.optional(),
  }),
});
export const listEntities = defineCommand({
  name: "entity.list",
  description: "Read Entity definitions and their visible foreign-key links",
  agentReadable: true,
  input: z.strictObject({
    rdb: z.string().min(1),
    includeManualLinks: z.literal(true).optional(),
    /** Overlay this branch's published and device changes (08 DV-01, DV-05). Omit for Original as saved. */
    branch: branch.optional(),
    local_changes: z.array(dataChange).max(10000).optional(),
  }),
  output: z.strictObject({
    entities: z.array(
      entityDefinition.extend({
        id: z.uuid(),
        rdb_id: z.uuid(),
        name: entityName,
        broken: z.boolean(),
        links: z.array(
          z.strictObject({
            kind: z.enum(["foreign_key", "manual"]),
            schema_name: column,
            table_name: column,
            columns: keys,
          }),
        ),
      }),
    ),
  }),
});

const detailRow = tableCommands.rows.output.shape.rows.element.pick({
  values: true,
  references: true,
  row_anchor: true,
});
export const getEntity = defineCommand({
  name: "entity.get",
  description:
    "Read an Entity key row, its related rows and visible row threads",
  agentReadable: true,
  input: z.strictObject({
    excludePrivateThreads: z.boolean().optional(),
    rdb: z.string().min(1),
    entity: entityName,
    entityId: z.uuid().optional(),
    includeManualLinks: z.literal(true).optional(),
    key: z.array(z.string()).min(1).max(32),
    branch: branch.default("original"),
    local_changes: z.array(dataChange).max(10000).default([]),
  }),
  output: z.strictObject({
    entity: listEntities.output.shape.entities.element,
    state: z.enum(["ready", "missing_row", "broken"]),
    row: detailRow.nullable(),
    linked: z.array(
      z.strictObject({
        schema_name: column,
        table_name: column,
        column_groups: z.array(keys),
        rows: z.array(detailRow).max(20),
        row_count: z.int().nonnegative(),
        count_kind: tableCommands.rows.output.shape.count_kind,
      }),
    ),
    threads: z.array(z.strictObject({ id: z.string(), firstLine: z.string() })),
  }),
});
