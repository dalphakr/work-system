import { applyOriginalTableCreate } from "@work-system/db/apply-original-table-create";
import { applyOriginalSchemaCreate } from "@work-system/db/schema-create";
import {
  applySchemaDrop,
  applySchemaRename,
} from "@work-system/db/schema-edit";
import {
  applyOriginalColumnAdd,
  type Baselines,
  canPreserveColumnWitnesses,
} from "@work-system/db/table-column-add";
import { applyOriginalColumnAlteration } from "@work-system/db/table-column-alter";
import {
  applyColumnDrop,
  applyColumnRestore,
  applyOriginalNarrow,
} from "@work-system/db/table-column-drop";
import { applyOriginalTableComment } from "@work-system/db/table-comment";
import { applyTableDrop, applyTableRestore } from "@work-system/db/table-drop";
import { applyIndexEdit } from "@work-system/db/table-index";
import { applyTableRename } from "@work-system/db/table-rename";
import { applyViewChange } from "@work-system/db/view-ddl";
import { countDataRows } from "@work-system/protocol/data-row-count";
import { sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import {
  isColumnAdd,
  isColumnAlteration,
  isColumnDrop,
  isColumnNarrow,
  isColumnRestore,
  isNarrowRestore,
  isNewSchema,
  isRename,
  isSchemaEdit,
  isTableComment,
  isTableDrop,
  isTableIndex,
  isTableRestore,
  isViewChange,
  type PullChange,
  parseNewTable,
} from "../projects/data-pull-table-create.ts";
import { followSchemaChannel } from "./channel-hierarchy.ts";
import { renamePrimaryKeyRowAnchors } from "./row-anchor-renames.ts";
import { historicalDrop } from "./table-column-drop.ts";
import { historicalTableDropInfo } from "./table-drop.ts";

type StructureChange = Extract<PullChange, { op: "structure" }>;
type OriginalWriteScope = Parameters<typeof applyTableDrop>[1];

/** What one applied structure change leaves for the caller's History and events. */
export type AppliedStructure = {
  trackedTableDrop?: true;
  narrowed?: Awaited<ReturnType<typeof applyOriginalNarrow>>;
  restoredOid?: number;
  createdOid?: number;
};

/** Apply one approved or directly applied structure change in `ctx.db`'s
 * transaction. `changes` is the whole ordered batch: retained values share
 * the 10,000 row budget and a nullable added column witnesses the rows that
 * later updates in the batch fill (08 DE-07, DE-14). */
export async function applyStructureChange(
  ctx: CommandContext,
  scope: OriginalWriteScope,
  change: StructureChange,
  changes: readonly PullChange[],
  columnBaselines: Baselines,
  insertedWitnesses?: ReadonlyMap<string, string>,
): Promise<AppliedStructure> {
  const db = ctx.db;
  const target = { schema: change.schemaName, table: change.tableName ?? "" };
  const physicalTargetFor = (oid: number) => {
    const baseline = columnBaselines.get(oid);
    if (
      baseline?.currentTable &&
      (target.table === baseline.currentTable ||
        baseline.previousTables?.has(target.table))
    )
      return { schema: target.schema, table: baseline.currentTable };
    return target;
  };
  const rowBudget = () =>
    10000 - countDataRows(changes.filter((c) => c.id !== change.id));
  const hasLaterRetained = (oid: number) =>
    changes
      .slice(changes.indexOf(change) + 1)
      .some(
        (c) =>
          c.rdbId === change.rdbId &&
          (isColumnDrop(c) || isColumnNarrow(c)) &&
          c.before.relationOid === oid,
      );
  if (isNewSchema(change)) {
    await applyOriginalSchemaCreate(db, scope, change.schemaName);
    return {};
  }
  if (isViewChange(change)) {
    await applyViewChange(db, scope, change);
    return {};
  }
  if (isSchemaEdit(change)) {
    if (change.after) {
      await applySchemaRename(db, scope, change.before, change.after);
      await followSchemaChannel(ctx, change.schemaName, change.after.name);
    } else await applySchemaDrop(db, scope, change.before);
    return {};
  }
  const laterBackfillWitnessesFor = (relationOid: number) =>
    changes
      .slice(changes.indexOf(change) + 1)
      .flatMap((c) =>
        isColumnAdd(c) &&
        c.before.relationOid === relationOid &&
        c.rdbId === change.rdbId &&
        c.after.backfill
          ? c.after.backfill.rows.flatMap((r) =>
              r.originalRowId ? [r.originalRowId] : [],
            )
          : [],
      );
  if (isColumnNarrow(change)) {
    return {
      narrowed: await applyOriginalNarrow(
        db,
        scope,
        physicalTargetFor(change.before.relationOid),
        change,
        rowBudget(),
        columnBaselines,
        hasLaterRetained(change.before.relationOid),
        laterBackfillWitnessesFor(change.before.relationOid),
        change.tableName,
      ),
    };
  }
  if (isTableIndex(change)) {
    await applyIndexEdit(
      db,
      scope,
      physicalTargetFor(change.before.relationOid),
      change,
      columnBaselines,
    );
    return {};
  }
  if (isTableDrop(change))
    return (await applyTableDrop(db, scope, target, change, rowBudget()))
      ? { trackedTableDrop: true }
      : {};
  if (isTableRestore(change)) {
    const info = await historicalTableDropInfo(ctx, change);
    return {
      restoredOid: await applyTableRestore(
        db,
        scope,
        target,
        info.proposal,
        change,
        {
          sourceSchema: info.sourceSchema,
          expectedSchemaOid: info.expectedSchemaOid,
        },
      ),
    };
  }
  const laterRowWitnessIds = (oid: number) =>
    changes
      .slice(changes.indexOf(change) + 1)
      .flatMap((c) =>
        (c.op === "update" || c.op === "delete") &&
        c.originalRowId &&
        c.relationOid === oid &&
        c.rdbId === change.rdbId
          ? [c.originalRowId]
          : [],
      );
  if (isColumnDrop(change)) {
    await applyColumnDrop(
      db,
      scope,
      physicalTargetFor(change.before.relationOid),
      change,
      rowBudget(),
      laterRowWitnessIds(change.before.relationOid),
      columnBaselines,
      laterBackfillWitnessesFor(change.before.relationOid),
      change.tableName,
    );
    return {};
  }
  if (isColumnRestore(change) || isNarrowRestore(change)) {
    columnBaselines.delete(change.before.relationOid);
    const source = await historicalDrop(
      ctx,
      change,
      change.before.historyId,
      change.before.changeId,
    );
    await applyColumnRestore(db, scope, target, change, source);
    return {};
  }
  if (isColumnAlteration(change)) {
    await applyOriginalColumnAlteration(
      db,
      scope,
      physicalTargetFor(change.before.relationOid),
      change,
      columnBaselines,
      laterBackfillWitnessesFor(change.before.relationOid),
      hasLaterRetained(change.before.relationOid),
    );
    return {};
  }
  if (isColumnAdd(change)) {
    const addTarget = physicalTargetFor(change.before.relationOid);
    const later = canPreserveColumnWitnesses(addTarget, change.after.column)
      ? changes
          .slice(changes.indexOf(change) + 1)
          .filter(
            (c): c is Extract<PullChange, { op: "update" | "delete" }> =>
              (c.op === "update" || c.op === "delete") &&
              Boolean(c.originalRowId) &&
              c.relationOid === change.before.relationOid &&
              c.rdbId === change.rdbId,
          )
      : [];
    const updateWitnessIds = new Set(
      later.flatMap((c) =>
        c.op === "update" && c.originalRowId ? [c.originalRowId] : [],
      ),
    );
    const deleteOnlyWitnessIds = new Set(
      later.flatMap((c) =>
        c.op === "delete" &&
        c.originalRowId &&
        !updateWitnessIds.has(c.originalRowId)
          ? [c.originalRowId]
          : [],
      ),
    );
    await applyOriginalColumnAdd(
      db,
      scope,
      addTarget,
      change,
      columnBaselines,
      currentRequest().sessionId,
      later.flatMap((c) => (c.originalRowId ? [c.originalRowId] : [])),
      {
        deleteOnlyWitnessIds,
        insertedWitnesses,
        laterBackfillWitnessIds: laterBackfillWitnessesFor(
          change.before.relationOid,
        ),
        preserveVersions: hasLaterRetained(change.before.relationOid),
      },
    );
    return {};
  }
  if (isRename(change)) {
    const renameTableName =
      change.before.columnNumber === undefined
        ? change.tableName
        : physicalTargetFor(change.before.relationOid).table;
    await applyTableRename(
      db,
      scope,
      change.schemaName,
      renameTableName,
      change.before,
      change.after,
      laterRowWitnessIds(change.before.relationOid),
      columnBaselines,
      laterBackfillWitnessesFor(change.before.relationOid),
    );
    // A deleted table can be recreated and renamed before DB-09's next refresh.
    // Bind the retained source discussion to the verified replacement; the
    // existing name/occupancy reconciliation still chooses the final channel.
    if (change.before.columnNumber === undefined)
      await db.execute(sql`update work_system_internal.table_channels t set last_known_oid=${change.before.relationOid}
          where t.workspace_id=${scope.workspaceId}::uuid and t.schema_name=${change.schemaName} and t.table_name=${change.before.name}
          and t.last_known_oid is distinct from ${change.before.relationOid}::bigint
          and not exists(select from pg_catalog.pg_class where oid=t.last_known_oid::oid)
          and not exists(select from work_system_internal.table_channels tracked where tracked.workspace_id=t.workspace_id
            and tracked.last_known_oid=${change.before.relationOid}::bigint)`);
    else
      await renamePrimaryKeyRowAnchors(db, scope.workspaceId, {
        schema: change.schemaName,
        table: renameTableName,
        relationOid: change.before.relationOid,
        columnNumber: change.before.columnNumber,
        oldName: change.before.name,
        newName: change.after.name,
      });
    return {};
  }
  if (isTableComment(change)) {
    await applyOriginalTableComment(
      db,
      scope,
      {
        ...physicalTargetFor(change.before.relationOid),
        before: change.before,
        after: change.after,
      },
      columnBaselines,
    );
    return {};
  }
  return {
    createdOid: await applyOriginalTableCreate(
      db,
      scope,
      parseNewTable(change),
    ),
  };
}
