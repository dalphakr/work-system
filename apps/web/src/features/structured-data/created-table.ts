import type { createdTableRef } from "@work-system/protocol/data-pulls";
import type { OriginalTableDescription } from "@work-system/protocol/rdb-structure";
import { schemaAtRenameEnd } from "@work-system/protocol/schema-edit";
import { calculatedTableCreate } from "@work-system/protocol/table-create";
import type { z } from "zod";
import type { Change } from "./device-edits";

export type CreatedTableRef = z.infer<typeof createdTableRef>;

export function findCreatedTable(
  changes: readonly Change[],
  address: { rdb: string; schema: string; table: string },
): { ref: CreatedTableRef; detail: OriginalTableDescription } | undefined {
  const [change, ...others] = changes.filter(
    (change) =>
      change.op === "structure" &&
      change.targetKind === "table" &&
      change.rdbId === address.rdb &&
      (change.schemaName === address.schema ||
        schemaAtRenameEnd(changes, address.rdb, change.schemaName) ===
          address.schema) &&
      change.tableName === address.table &&
      change.before === null &&
      !change.keptValues,
  );
  if (!change || others.length || change.op !== "structure") return;
  const definition = calculatedTableCreate.shape.after.safeParse(change.after);
  if (!definition.success || definition.data.name !== address.table) return;
  const resolveRefSchema = (schema: string) =>
    schema === "work_system"
      ? schema
      : schemaAtRenameEnd(changes, address.rdb, schema);
  return {
    ref: { id: change.id, version: change.version, targetId: change.targetId },
    detail: {
      schema: address.schema,
      name: definition.data.name,
      kind: "table",
      description: definition.data.description || null,
      columns: definition.data.columns.map((column) => ({
        name: column.name,
        type: column.type,
        default_value: column.defaultValue || null,
        nullable: column.nullable,
        primary_key: column.primaryKey,
        unique: column.unique,
        description: null,
      })),
      indexes: [],
      // Foreign keys recorded with the new table, so its rows pick the target like an original table (08 DE-02).
      constraints: definition.data.columns.flatMap((column) =>
        column.references
          ? [
              {
                name: `${definition.data.name}_${column.name}_fkey`,
                kind: "foreign key" as const,
                columns: [column.name],
                definition: "",
                references: {
                  schema: resolveRefSchema(column.references.schema),
                  table: column.references.table,
                  columns: [column.references.column],
                  on_delete: column.references.onDelete,
                  on_update: "NO ACTION",
                },
              },
            ]
          : [],
      ),
      view_definition: null,
      linked_entities: [],
    },
  };
}

export function sameCreatedTable(
  expected: CreatedTableRef,
  actual?: CreatedTableRef,
) {
  return (
    actual?.id === expected.id &&
    actual.version === expected.version &&
    actual.targetId === expected.targetId
  );
}
