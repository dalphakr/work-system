import { z } from "zod";
import { defineCommand } from "./command.ts";
import { rowAnchor } from "./data-channels.ts";
import { createdTableRef, dataChange } from "./data-pulls.ts";
import { sqlCell } from "./row-key.ts";

const original = z.strictObject({
  rdb: z.string().min(1),
  branch: z.literal("original").optional(),
  local_changes: z.tuple([]).optional(),
});
/**
 * 08 DA-05, DV-01: structure reads on a data branch show the schemas, tables
 * and columns that branch's published changes and the reader's own device
 * changes create, rename, change or remove. Without them the read shows the
 * original database.
 */
const structureRead = z.strictObject({
  rdb: z.string().min(1),
  branch: z.union([z.literal("original"), z.uuid()]).optional(),
  local_changes: z.array(dataChange).max(10000).optional(),
});
const table = z.object({
  /** null for a table the data branch creates. */
  oid: z.int().positive().nullable(),
  name: z.string(),
  kind: z.enum(["table", "view", "materialized_view"]),
  description: z.string().nullable(),
  estimated_rows: z.int().nonnegative().nullable(),
  thread_count: z.int().nonnegative(),
  branch_status: z.literal("added").nullable(),
});
export type OriginalTable = z.infer<typeof table>;
export const schemaCommands = {
  list: defineCommand({
    name: "schema.list",
    description:
      "List schemas and their relation counts in a database, as a data branch has them when one is given",
    input: structureRead,
    output: z.object({
      schemas: z.array(
        z.object({ name: z.string(), table_count: z.int().nonnegative() }),
      ),
      /**
       * Enum types a new or changed Column can use, labels in declared order
       * (08 DE-02, P-309). An external database lists those in its shown
       * schemas that its connection can use.
       */
      enum_types: z
        .array(
          z.object({
            schema: z.string(),
            name: z.string(),
            labels: z.array(z.string()),
          }),
        )
        .optional(),
    }),
    agentReadable: true,
  }),
};
const names = z.array(z.string());
const reference = z.object({
  schema: z.string(),
  table: z.string(),
  columns: names,
  on_delete: z.string(),
  on_update: z.string(),
});
const description = z.object({
  schema: z.string(),
  name: z.string(),
  kind: table.shape.kind,
  description: z.string().nullable(),
  columns: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      default_value: z.string().nullable(),
      nullable: z.boolean(),
      primary_key: z.boolean(),
      unique: z.boolean(),
      description: z.string().nullable(),
      enum_values: z.array(z.string()).optional(),
    }),
  ),
  indexes: z.array(
    z.object({
      name: z.string(),
      method: z.string(),
      unique: z.boolean(),
      primary: z.boolean(),
      columns: names,
      definition: z.string(),
    }),
  ),
  constraints: z.array(
    z.object({
      name: z.string(),
      kind: z.enum([
        "primary key",
        "unique",
        "foreign key",
        "check",
        "exclude",
        "not null",
      ]),
      columns: names,
      definition: z.string(),
      references: reference.nullable(),
    }),
  ),
  view_definition: z.string().nullable(),
  linked_entities: z.array(
    z.object({ name: z.string(), display_name: z.string() }),
  ),
  /**
   * Built-in original tables only (08 DE-13 5-1, 5-2). Rows of pending and
   * unavailable tables can be added but existing rows can't be updated or
   * deleted: pending tables get row tracking on the server's next pass,
   * unavailable ones can't get it. unsupported: the definition can't be
   * reproduced for any row change.
   */
  row_editing: z
    .enum(["supported", "pending", "unavailable", "unsupported"])
    .optional(),
});
export type OriginalTableDescription = z.infer<typeof description>;
const columnName = z
  .string()
  .min(1)
  .max(63)
  .refine((v) => !v.includes("\0"));
const comparison = z.strictObject({
  column: columnName,
  operator: z.enum(["=", "≠", ">", "<", "contains"]),
  value: z.string(),
});
const nullTest = z.strictObject({
  column: columnName,
  operator: z.enum(["is null", "is not null"]),
});
export const entityLink = z.strictObject({
  entity: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[a-z0-9_]+$/),
  entityId: z.uuid(),
  key: z.array(z.string()).min(1).max(32),
});
const rowRequest = original.extend({
  excludePrivateThreads: z.boolean().optional(),
  entityLink: entityLink.optional(),
  includeEditSource: z.literal(true).optional(),
  schema: columnName,
  table: columnName,
  sort: z
    .strictObject({ column: columnName, direction: z.enum(["asc", "desc"]) })
    .optional(),
  filters: z.array(z.union([comparison, nullTest])).optional(),
  limit: z.int().min(1).max(100).default(100),
  cursor: z.string().min(1).max(128).optional(),
});
const branchRowRequest = rowRequest.extend({
  branch: z.uuid(),
  createdTable: createdTableRef.optional(),
  local_changes: z.array(dataChange).max(10000).default([]),
});
const originalDeviceRows = rowRequest.extend({
  branch: z.literal("original"),
  createdTable: createdTableRef.optional(),
  includeEditSource: z.literal(true),
  local_changes: z.array(dataChange).max(10000),
});
const linkedDeviceRows = rowRequest.extend({
  branch: z.literal("original").default("original"),
  entityLink,
  local_changes: z.array(dataChange).max(10000),
});
export type BranchRowsInput =
  | z.infer<typeof branchRowRequest>
  | z.infer<typeof originalDeviceRows>;
export type OriginalRowsInput = z.infer<typeof rowRequest>;
const productReference = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("visible"),
    kind: z.enum(["member", "project", "channel", "thread", "issue"]),
    id: z.string(),
    label: z.string(),
    avatarSrc: z.string().optional(),
  }),
  z.strictObject({ state: z.literal("restricted") }),
  z.strictObject({ state: z.literal("deleted") }),
]);
export type ProductCellReference = z.infer<typeof productReference>;
const rowPage = z.object({
  relationOid: z.int().positive().optional(),
  createdTable: createdTableRef.optional(),
  /**
   * Temporary branch-level row editing restriction reported when
   * `includeEditSource` is requested on a valid-definition table:
   * - "schema_rename_pending": schema rename blocks all row writes on this branch
   * - "existing_rows_pending": existing original rows await structure apply while
   *   Insert row and newly inserted rows remain editable
   */
  branch_row_editing: z
    .enum(["schema_rename_pending", "existing_rows_pending"])
    .optional(),
  rows: z.array(
    z.object({
      editStamp: z.string().optional(),
      row_anchor: rowAnchor.optional(),
      references: z.record(z.string(), productReference).optional(),
      values: z.record(z.string(), z.string().nullable()),
      rowKey: z
        .object({
          kind: z.enum(["primary", "unique"]),
          columns: z.array(z.object({ name: z.string(), type: z.string() })),
          oldValues: z.array(sqlCell),
        })
        .nullable(),
      thread_count: z.int().nonnegative(),
      branch_status: z.enum(["added", "modified", "deleted"]).nullable(),
      original_values: z.record(z.string(), z.string().nullable()).optional(),
    }),
  ),
  conflicts: z.array(z.uuid()).optional(),
  row_count: z.int().nonnegative(),
  count_kind: z.enum(["exact", "estimated", "lower_bound"]),
  next_cursor: z.string().nullable(),
});
export type OriginalRowsPage = z.infer<typeof rowPage>;
export const tableCommands = {
  rows: defineCommand({
    name: "table.rows",
    description:
      "Read a page of original table rows and their filtered count for the current viewer",
    input: z.union([
      rowRequest,
      branchRowRequest,
      originalDeviceRows,
      linkedDeviceRows,
    ]),
    output: rowPage,
    agentReadable: true,
  }),
  list: defineCommand({
    name: "table.list",
    description:
      "List tables and views in a database schema, as a data branch has them when one is given",
    input: structureRead.extend({
      schema: z.string().min(1),
      excludePrivateThreads: z.boolean().optional(),
    }),
    output: z.object({ tables: z.array(table) }),
    agentReadable: true,
  }),
  describe: defineCommand({
    name: "table.describe",
    description:
      "Describe columns, keys, indexes, constraints and visible view SQL of a table, as a data branch has it when one is given",
    input: structureRead.extend({
      schema: z.string().min(1),
      table: z.string().min(1),
    }),
    output: description,
    agentReadable: true,
  }),
};
