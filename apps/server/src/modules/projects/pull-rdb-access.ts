import { dataChange } from "@work-system/protocol/data-pulls";
import { traceSchemaRenames } from "@work-system/protocol/schema-edit";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { entitySchema, isEntityChange } from "../structured-data/entities.ts";
import {
  externalDetail,
  externalMembershipTarget,
} from "../structured-data/external-rdb.ts";
import { isMetricViewChange } from "../structured-data/metric-views.ts";
import {
  isColumnAdd,
  isColumnAlteration,
  isColumnDrop,
  isColumnNarrow,
  isColumnRestore,
  isNarrowRestore,
  isNewSchema,
  isNewTable,
  isRename,
  isSchemaEdit,
  isTableComment,
  isTableDrop,
  isTableIndex,
  isTableRestore,
} from "./data-pull-table-create.ts";
export function rdbIds(changes: unknown) {
  return [
    ...new Set(
      z
        .array(dataChange)
        .parse(changes)
        .map((c) => c.rdbId),
    ),
  ];
}
export async function externalPullAccess(
  ctx: CommandContext,
  id: string,
  memberId = ctx.actor.memberId,
) {
  try {
    return await externalDetail(
      { ...ctx, actor: { ...ctx.actor, memberId } },
      id,
    );
  } catch (e) {
    if (e instanceof CommandError && e.code === "not_found") return null;
    throw e;
  }
}
export async function externalReviewMemberships(
  ctx: CommandContext,
  changes: unknown,
) {
  const ids: string[] = [];
  for (const id of rdbIds(changes))
    if (
      id !== ctx.actor.workspaceId &&
      (await externalPullAccess(ctx, id))?.my_role
    )
      ids.push(id);
  return ids;
}
// External databases take reviewed row changes in existing tables, Entity definitions, and Metric Views.
export function externalChangeSupported(c: z.output<typeof dataChange>) {
  return (
    isEntityChange(c) ||
    isMetricViewChange(c) ||
    ((c.op === "insert" || c.op === "update" || c.op === "delete") &&
      Boolean(c.relationOid) &&
      !c.createdTable) ||
    externalStructureSupported(c)
  );
}
// 08 DX-05: structure changes of an external RDB, the DE-07 kinds.
function externalStructureSupported(c: z.output<typeof dataChange>) {
  if (c.op === "structure" && c.targetKind === "schema")
    return isNewSchema(c) || isSchemaEdit(c);
  return (
    c.op === "structure" &&
    c.targetKind === "table" &&
    (isNewTable(c) ||
      isTableDrop(c) ||
      isTableRestore(c) ||
      isColumnAdd(c) ||
      isColumnAlteration(c) ||
      isColumnDrop(c) ||
      isColumnRestore(c) ||
      isColumnNarrow(c) ||
      isNarrowRestore(c) ||
      isRename(c) ||
      isTableComment(c) ||
      isTableIndex(c))
  );
}
function changeSchema(c: z.output<typeof dataChange>) {
  if (isEntityChange(c)) return entitySchema(c);
  return c.op === "insert" ||
    c.op === "update" ||
    c.op === "delete" ||
    c.op === "structure"
    ? c.schemaName
    : undefined;
}
// 08 DX-03: a pull's readers see the registration's shown schemas and the
// schemas the pull's own schema changes create, rename or delete.
export function externalPullSchemas(
  included: readonly string[],
  changes: readonly z.output<typeof dataChange>[],
  rdbId: string,
) {
  const names = new Set(included);
  for (const c of changes) {
    if (c.rdbId !== rdbId) continue;
    if (isNewSchema(c) || isSchemaEdit(c)) names.add(c.schemaName);
    if (isSchemaEdit(c) && c.after) names.add(c.after.name);
  }
  return names;
}
export async function requireExternalTargets(
  ctx: CommandContext,
  changes: z.output<typeof dataChange>[],
  lock: boolean,
) {
  for (const id of rdbIds(changes)
    .filter((id) => id !== ctx.actor.workspaceId)
    .sort()) {
    const member = await externalMembershipTarget(ctx, id, lock);
    if (!member.role)
      throw new CommandError("forbidden", "Join the database first.", 403);
    const detail = await externalDetail(ctx, id);
    // A schema the same changes create is shown once they merge (DX-03).
    const created = traceSchemaRenames(changes, id).createdSchemas;
    if (
      changes.some(
        (c) =>
          c.rdbId === id &&
          (!externalChangeSupported(c) ||
            (!isMetricViewChange(c) &&
              !detail.included_schemas.includes(changeSchema(c) ?? "") &&
              !created.has(changeSchema(c) ?? ""))),
      )
    )
      throw new CommandError(
        "invalid_input",
        "Choose an external table change, Entity, or Metric View from a selected schema.",
      );
  }
}
