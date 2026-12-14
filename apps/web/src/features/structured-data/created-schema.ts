import { recordedSchemaCreate } from "@work-system/protocol/schema-create";
import { parsedSchemaRename } from "@work-system/protocol/schema-edit";
import { calculatedTableCreate } from "@work-system/protocol/table-create";
import type { Change } from "./device-edits.ts";

export function deviceSchemas(changes: readonly Change[], rdb: string) {
  const parents = new Map<
    string,
    { id: string; version: number; targetId: string; tables: Set<string> }
  >();
  for (const change of changes) {
    if (
      change.rdbId !== rdb ||
      !recordedSchemaCreate.safeParse(change).success ||
      change.op !== "structure"
    )
      continue;
    parents.set(change.schemaName, {
      id: change.id,
      version: change.version,
      targetId: change.targetId,
      tables: new Set(),
    });
  }
  for (const change of changes) {
    if (
      change.rdbId !== rdb ||
      change.op !== "structure" ||
      change.targetKind !== "table" ||
      change.before !== null ||
      !change.tableName
    )
      continue;
    const parent = parents.get(change.schemaName);
    const ref = calculatedTableCreate.shape.after.safeParse(change.after).data
      ?.createdSchema;
    if (
      parent &&
      ref &&
      parent.id === ref.id &&
      parent.version === ref.version &&
      parent.targetId === ref.targetId
    )
      parent.tables.add(change.tableName);
  }
  return parents;
}

export function schemaDependencies(changes: readonly Change[], rdb: string) {
  const schemas = deviceSchemas(changes, rdb);
  const parents = new Map<string, string>();
  for (const change of changes) {
    if (
      change.op !== "structure" ||
      change.targetKind !== "table" ||
      change.before !== null
    )
      continue;
    const ref = calculatedTableCreate.shape.after.safeParse(change.after).data
      ?.createdSchema;
    if (
      ref &&
      change.rdbId === rdb &&
      change.tableName &&
      schemas.get(change.schemaName)?.tables.has(change.tableName)
    )
      parents.set(change.targetId, ref.targetId);
  }
  const renamedSchemas = new Map<string, { targetId: string; seq: number }>();
  for (const change of [...changes].sort((a, b) => a.seq - b.seq)) {
    if (change.rdbId !== rdb) continue;
    const ren = parsedSchemaRename(change);
    if (ren) {
      renamedSchemas.delete(ren.schemaName);
      renamedSchemas.set(ren.after.name, {
        targetId: change.targetId,
        seq: change.seq,
      });
      continue;
    }
    if (
      change.targetKind !== "table" ||
      !("schemaName" in change) ||
      !change.schemaName
    )
      continue;
    const parent = renamedSchemas.get(change.schemaName);
    if (
      parent &&
      parent.seq < change.seq &&
      parent.targetId !== change.targetId &&
      !parents.has(change.targetId)
    )
      parents.set(change.targetId, parent.targetId);
  }
  return parents;
}

export function toggleSchemaSelection(
  excluded: readonly string[],
  dependencies: ReadonlyMap<string, string>,
  id: string,
  checked: boolean,
) {
  const next = new Set(excluded);
  if (checked) {
    next.delete(id);
    const parent = dependencies.get(id);
    if (parent) next.delete(parent);
  } else {
    next.add(id);
    for (const [child, parent] of dependencies)
      if (id === parent) next.add(child);
  }
  return [...next];
}
