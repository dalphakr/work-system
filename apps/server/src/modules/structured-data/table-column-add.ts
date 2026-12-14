import { randomUUID } from "node:crypto";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import {
  type BackfillLiveRow,
  BackfillRowLimitError,
} from "@work-system/db/column-backfill";
import { UnprovedRead } from "@work-system/db/fixed-row-source";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import { UnsupportedRowPreview } from "@work-system/db/row-preview";
import { readSchemaOid } from "@work-system/db/schema-edit";
import { checkSchema, SqlPolicyError } from "@work-system/db/sql-policy";
import {
  generatedDefault,
  replayableColumn,
  withoutReference,
} from "@work-system/db/table-column-add";
import {
  type ApprovedColumnEdit,
  type ColumnAddPreviewResult,
  type ColumnAlterationPreviewResult,
  type ColumnDropPreviewResult,
  type ColumnNarrowPreviewResult,
  ColumnRenameError,
  type ColumnRenamePreviewResult,
  type IndexCreatePreviewResult,
  type IndexDropPreviewResult,
  type PreviewColumnEditOptions,
  previewColumnEdit,
  type TableCommentPreviewResult,
  type TableRenamePreviewResult,
} from "@work-system/db/table-column-alter";
import type {
  ApprovedDrop,
  ApprovedNarrow,
} from "@work-system/db/table-column-drop";
import { replaySchemaEdits } from "@work-system/db/table-rename";
import type { dataChange } from "@work-system/protocol/data-pulls";
import { countDataRows } from "@work-system/protocol/data-row-count";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { resolveBranchSchema } from "@work-system/protocol/schema-edit";
import {
  type addColumnInput,
  calculatedColumnAdd,
  columnDependencyOrder,
} from "@work-system/protocol/table-column-add";
import {
  type alterColumnInput,
  calculatedColumnAlteration,
} from "@work-system/protocol/table-column-alter";
import {
  calculatedTableComment,
  type setTableComment,
} from "@work-system/protocol/table-comment";
import {
  calculatedRename,
  type renameColumn,
  tableTargetKey,
} from "@work-system/protocol/table-rename";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import {
  type ColumnAddChange,
  type ColumnAlteration,
  type ColumnDrop,
  type ColumnNarrow,
  type ColumnRenameChange,
  type CommentChange,
  indexPullTarget,
  isColumnAdd,
  isColumnAlteration,
  isColumnDrop,
  isColumnNarrow,
  isColumnRename,
  isIndexCreate,
  isIndexDrop,
  isNewTable,
  isSchemaRename,
  isTableComment,
  isTableIndex,
  isTableRename,
  supportedChange,
  type TableIndexCreateChange,
  type TableIndexDropChange,
  type TableRenameChange,
} from "../projects/data-pull-table-create.ts";
import { branchChanges, changesInSchemaChain } from "./branch-changes.ts";
import { branchRowReplay } from "./branch-row-replay.ts";
import {
  changeRelationOid,
  resolveBranchTarget,
  resolveCatalogRelationByOid,
  underSource,
} from "./branch-table-projection.ts";
import {
  buildLiveBackfillRows,
  verifyBranchAddBackfills,
} from "./column-backfill.ts";
import { outgoingBranchState } from "./incoming-branch-rows.ts";
import type { QueryRuntime } from "./query.ts";
import { tablePreviewProof } from "./recording-moves.ts";
import { checkColumnAddRowLimit } from "./row-change-limit.ts";
import type { RowOverlay } from "./row-edits.ts";

type AddInput = z.infer<typeof addColumnInput>;
type AlterInput = z.infer<typeof alterColumnInput>;
type RenameInput = z.infer<typeof renameColumn.input>;
type SetCommentInput = z.infer<typeof setTableComment.input>;
type Input = AddInput | AlterInput;
type IndexCreateInput = {
  schema: string;
  table: string;
  index: string;
  columns: string[];
};
type IndexDropInput = {
  schema: string;
  table: string;
  index: string;
};
type ColumnRenameInput = {
  schema: string;
  table: string;
  column: string;
  newName: string;
};
type ColumnDropInput = {
  schema: string;
  table: string;
  dropColumn: string;
  budget: number;
};
type CommentInput = {
  schema: string;
  table: string;
  column?: string;
  description: string | null;
};
type ColumnNarrowInput = {
  schema: string;
  table: string;
  column: string;
  narrowType: string;
  budget: number;
};
type TableRenameInput = {
  schema: string;
  table: string;
  renameTo: string;
};
type PreviewInput =
  | Pick<AddInput, "schema" | "table" | "addColumn">
  | Pick<AlterInput, "schema" | "table" | "column" | "alterColumn">
  | IndexCreateInput
  | IndexDropInput
  | ColumnRenameInput
  | ColumnDropInput
  | CommentInput
  | ColumnNarrowInput
  | TableRenameInput;
type Approved = ApprovedColumnEdit;
type StackableChange =
  | ColumnAddChange
  | ColumnAlteration
  | TableIndexCreateChange
  | TableIndexDropChange
  | ColumnRenameChange
  | ColumnDrop
  | CommentChange
  | ColumnNarrow;
type Change = z.infer<typeof dataChange>;

export function isStackableChange(c: Change): c is StackableChange {
  return (
    isColumnAdd(c) ||
    isColumnAlteration(c) ||
    isIndexCreate(c) ||
    isIndexDrop(c) ||
    isColumnRename(c) ||
    isColumnDrop(c) ||
    isTableComment(c) ||
    isColumnNarrow(c)
  );
}

export function collectRelatedTableNames(
  changes: readonly Change[],
  seeds: readonly string[],
) {
  const names = new Set(seeds);
  const renames = changes.filter(isTableRename);
  let previousSize: number;
  do {
    previousSize = names.size;
    for (const { before, after } of renames) {
      if (names.has(before.name) || names.has(after.name)) {
        names.add(before.name);
        names.add(after.name);
      }
    }
  } while (names.size !== previousSize);
  return names;
}

export function activeSchemaIndexNames(
  changes: readonly Change[],
  excludeRelationOid?: number,
) {
  const active = new Map<string, number>();
  for (const change of changes) {
    if (
      isIndexCreate(change) &&
      change.before.relationOid !== excludeRelationOid
    ) {
      active.set(change.after.index.name, change.before.relationOid);
    } else if (
      isIndexDrop(change) &&
      active.get(change.before.index.name) === change.before.relationOid
    ) {
      active.delete(change.before.index.name);
    }
  }
  return new Set(active.keys());
}

export function resolveTableTargetId(
  changes: readonly Change[],
  rdbId: string,
  schema: string,
  table: string,
  relationOid: number,
) {
  const targets = new Map<string, string>();
  for (const c of changes) if (supportedChange(c)) indexPullTarget(targets, c);
  return targets.get(tableTargetKey(rdbId, schema, table, relationOid));
}

export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: Pick<AddInput, "schema" | "table" | "addColumn">,
  changes: Change[],
  expected?: ColumnAddChange,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<ColumnAddPreviewResult>;
export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: Pick<AlterInput, "schema" | "table" | "column" | "alterColumn">,
  changes: Change[],
  expected?: ColumnAlteration,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<ColumnAlterationPreviewResult>;
export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: IndexCreateInput,
  changes: Change[],
  expected?: TableIndexCreateChange,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<IndexCreatePreviewResult>;
export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: IndexDropInput,
  changes: Change[],
  expected?: TableIndexDropChange,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<IndexDropPreviewResult>;
export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: ColumnRenameInput,
  changes: Change[],
  expected?: ColumnRenameChange,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<ColumnRenamePreviewResult>;
export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: ColumnDropInput,
  changes: Change[],
  expected?: ColumnDrop,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<ColumnDropPreviewResult>;
export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: CommentInput,
  changes: Change[],
  expected?: CommentChange,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<TableCommentPreviewResult>;
export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: ColumnNarrowInput,
  changes: Change[],
  expected?: ColumnNarrow,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<ColumnNarrowPreviewResult>;
export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: TableRenameInput,
  changes: Change[],
  expected?: TableRenameChange,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<TableRenamePreviewResult>;
export function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: PreviewInput,
  changes: Change[],
  expected?: StackableChange | TableRenameChange,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
): Promise<
  | ColumnAddPreviewResult
  | ColumnAlterationPreviewResult
  | IndexCreatePreviewResult
  | IndexDropPreviewResult
  | ColumnRenamePreviewResult
  | TableRenamePreviewResult
  | ColumnDropPreviewResult
  | TableCommentPreviewResult
  | ColumnNarrowPreviewResult
>;
export async function previewTableEdit(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  input: PreviewInput,
  changes: Change[],
  expected?: StackableChange | TableRenameChange,
  verified?: (change: Approved) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  allChanges?: Change[],
) {
  const { schema, table } = input;
  const rdbId = ctx.actor.workspaceId;
  const resolvedSchema = resolveBranchSchema(changes, rdbId, schema);
  if (resolvedSchema.status === "dropped")
    throw new CommandError(
      "conflict",
      "This branch renames or deletes the schema.",
      409,
    );
  if (resolvedSchema.status === "renamed_away")
    throw new CommandError("not_found", "This schema no longer exists.", 404);
  const schemaChain = changesInSchemaChain(changes, rdbId, resolvedSchema);
  const schemaTableRenames = schemaChain.filter(isTableRename);
  const occupiedRenameDestinations = new Set<string>();
  for (const r of schemaTableRenames) {
    occupiedRenameDestinations.delete(r.before.name);
    occupiedRenameDestinations.add(r.after.name);
  }
  let source = { schema: resolvedSchema.physical, table };
  let targetOid: number | undefined;
  let related: Change[];
  let hasTableRename = false;
  if (schemaTableRenames.length) {
    let expectedCatalog:
      | Awaited<ReturnType<typeof resolveCatalogRelationByOid>>
      | undefined;
    if (expected) {
      expectedCatalog = await resolveCatalogRelationByOid(
        ctx,
        rdbId,
        expected.before.relationOid,
      );
      if (
        expectedCatalog?.kind !== "r" ||
        expectedCatalog.source.schema !== resolvedSchema.physical
      )
        throw new CommandError(
          "conflict",
          "The table definition has changed.",
          409,
        );
    }
    const seeds = expectedCatalog
      ? [table, expectedCatalog.source.table]
      : [table];
    const relevantNames = collectRelatedTableNames(schemaChain, seeds);
    const relevantRenames = schemaTableRenames.filter(
      (r) =>
        relevantNames.has(r.before.name) || relevantNames.has(r.after.name),
    );
    if (relevantRenames.length) {
      const stackedTableOids = new Set(
        changes.flatMap((c) =>
          c.rdbId === rdbId && isStackableChange(c)
            ? [c.before.relationOid]
            : [],
        ),
      );
      const checkedRenames = await runtime.pool.withProductViewer(
        {
          db: ctx.db,
          actor: ctx.actor,
          sessionId: currentRequest().sessionId,
        },
        ctx.pluginSqlView ?? "member",
        (conn) =>
          replaySchemaEdits(
            conn,
            resolvedSchema.physical,
            relevantRenames,
            undefined,
            resolvedSchema.status === "renamed"
              ? resolvedSchema.oid
              : undefined,
            {
              stackedTableOids,
            },
          ),
        { signal },
      );
      if (checkedRenames.schemaMismatch || checkedRenames.conflicts.length)
        throw new CommandError(
          "conflict",
          "The table definition has changed.",
          409,
        );
      const renamedDestinations = new Set(
        relevantRenames.map((r) => r.after.name),
      );
      if (
        schemaChain.some(
          (c) =>
            c.rdbId === rdbId &&
            isNewTable(c) &&
            renamedDestinations.has(c.tableName),
        )
      )
        throw new CommandError(
          "conflict",
          "The table definition has changed.",
          409,
        );
      const resolved = expectedCatalog
        ? expectedCatalog
        : await resolveBranchTarget(ctx, changes, rdbId, { schema, table });
      if (resolved.kind !== "r")
        throw new CommandError("invalid_input", "Choose an editable table.");
      if (resolved.source.schema !== resolvedSchema.physical)
        throw new CommandError(
          "conflict",
          "This branch renames or deletes the schema.",
          409,
        );
      const seenTables = new Set([resolved.source.table]);
      let currentTable = resolved.source.table;
      for (const r of relevantRenames) {
        if (r.before.relationOid !== resolved.oid) continue;
        if (r.before.name !== currentTable)
          throw new CommandError(
            "conflict",
            "The table definition has changed.",
            409,
          );
        currentTable = r.after.name;
        seenTables.add(r.after.name);
      }
      if (!seenTables.has(table))
        throw new CommandError(
          "conflict",
          "The table definition has changed.",
          409,
        );
      const renamedAwayOids = new Set(
        relevantRenames
          .filter((r) => r.before.name === table && r.after.name !== table)
          .map((r) => r.before.relationOid),
      );
      if (
        schemaChain.some((c) => {
          if (
            c.rdbId !== rdbId ||
            c.op !== "structure" ||
            !("schemaName" in c) ||
            !("tableName" in c) ||
            c.tableName !== table
          )
            return false;
          const oid = changeRelationOid(c);
          return (
            oid !== undefined &&
            oid !== resolved.oid &&
            !renamedAwayOids.has(oid)
          );
        })
      )
        throw new CommandError(
          "conflict",
          "The table definition has changed.",
          409,
        );
      source = resolved.source;
      targetOid = resolved.oid;
      related = schemaChain.filter(
        (c) =>
          c.rdbId === rdbId &&
          "schemaName" in c &&
          "tableName" in c &&
          !!c.tableName &&
          seenTables.has(c.tableName) &&
          changeRelationOid(c) === resolved.oid,
      );
      hasTableRename = related.some(isTableRename);
    } else {
      related = schemaChain.filter(
        (c) =>
          "tableName" in c &&
          (c.tableName === table ||
            (isTableRename(c) && c.after.name === table)),
      );
    }
  } else {
    related = schemaChain.filter(
      (c) =>
        "tableName" in c &&
        (c.tableName === table || (isTableRename(c) && c.after.name === table)),
    );
  }
  if (
    related.some(
      (c) => c.op === "structure" && !isStackableChange(c) && !isTableRename(c),
    )
  )
    throw new CommandError(
      "conflict",
      "The table definition has changed.",
      409,
    );
  const prior = related.filter(
    (c): c is StackableChange | TableRenameChange =>
      isStackableChange(c) || isTableRename(c),
  );
  const dropTableNames = new Map<ApprovedDrop | ApprovedNarrow, string>();
  for (const c of related) {
    if (isColumnDrop(c) || isColumnNarrow(c))
      dropTableNames.set(c, c.tableName);
  }
  if (expected && (isColumnDrop(expected) || isColumnNarrow(expected))) {
    dropTableNames.set(expected, expected.tableName);
  }
  const editOptions = {
    ...(occupiedRenameDestinations.size && {
      occupiedRelationNames: occupiedRenameDestinations,
    }),
    dropTableName: (step: ApprovedDrop | ApprovedNarrow) =>
      dropTableNames.get(step) ?? table,
    branchTable: table,
  };
  const priorStackable = related.filter(isStackableChange);
  const rowChanges = hasTableRename
    ? related
        .filter(isRowChange)
        .map((r) => underSource(r, source, (name) => name))
    : related.filter(isRowChange);
  if (
    rowChanges.length &&
    ("dropColumn" in input ||
      "narrowType" in input ||
      priorStackable.some(
        (c) => isColumnRename(c) || isColumnDrop(c) || isColumnNarrow(c),
      ))
  )
    throw new CommandError(
      "conflict",
      "The pending table changes must be reconciled first.",
      409,
    );
  const effectiveDropBudget =
    dropBudget ??
    ((retained: ApprovedDrop | ApprovedNarrow) => {
      const match = changes.find(
        (c) => (isColumnDrop(c) || isColumnNarrow(c)) && c === retained,
      );
      return (
        10000 -
        countDataRows(
          match ? changes.filter((c) => c.id !== match.id) : changes,
        )
      );
    });
  // Rows edited in a column added earlier on this branch are replayed after
  // that column is materialized on the private copy (see previewColumnEdit).
  const replayable = priorStackable
    .filter(isColumnAdd)
    .map(withoutReference)
    .filter((c) => replayableColumn(c, true));
  const { steps, conflicts, branchStates } = await branchRowReplay(
    ctx,
    targetOid !== undefined ? { ...source, relationOid: targetOid } : source,
    rowChanges,
    undefined,
    new Set(replayable.map((c) => c.after.column.name)),
    undefined,
    new Set(
      replayable
        .filter((c) => c.after.column.defaultValue)
        .map((c) => c.after.column.name),
    ),
  );
  if (conflicts.length)
    throw new CommandError("conflict", "The branch rows have changed.", 409);
  const priorAdds = priorStackable.filter(isColumnAdd);
  let liveRows: BackfillLiveRow[] | undefined;
  let keyColumnNumbers: number[] | undefined;
  if ("addColumn" in input && !expected && generatedDefault(input.addColumn)) {
    ({ liveRows, keyColumnNumbers } = await buildLiveBackfillRows(
      ctx,
      source,
      branchStates(),
    ));
  }
  const toVerify = [
    ...priorAdds,
    ...(expected && isColumnAdd(expected) ? [expected] : []),
  ];
  const verifiedBackfills = await verifyBranchAddBackfills(
    ctx,
    source,
    toVerify,
    branchStates,
    "check",
  );
  const backfillOptions =
    liveRows !== undefined || verifiedBackfills.size
      ? {
          liveRows,
          ...(keyColumnNumbers && { keyColumnNumbers }),
          verifiedBackfills,
        }
      : undefined;
  const extraReference =
    "addColumn" in input ? input.addColumn.references : undefined;
  const outgoingBranchRows =
    steps.length ||
    extraReference ||
    priorAdds.some((a) => a.after.column.references)
      ? await outgoingBranchState(
          ctx,
          targetOid !== undefined
            ? { ...source, relationOid: targetOid }
            : source,
          allChanges ?? changes,
          { runtime, overlay, extra: extraReference },
        )
      : undefined;
  const resolveRefSchema = (refSchema: string) => {
    const refResolved = resolveBranchSchema(changes, rdbId, refSchema);
    if (
      refResolved.status === "dropped" ||
      refResolved.status === "renamed_away"
    )
      throw new OriginalInsertError(
        "conflict",
        "This schema no longer exists.",
      );
    return refResolved.physical;
  };
  const previewOptions: PreviewColumnEditOptions = {
    ...editOptions,
    recordedSchema: schema,
    stepSchema: (step) =>
      prior.find((c) => c === step)?.schemaName ?? resolvedSchema.physical,
    resolveRefSchema,
    ...(resolvedSchema.status === "renamed" && {
      expectedSchemaOid: resolvedSchema.oid,
    }),
  };
  const refSchemaOids = new Map<string, number>();
  const refSchemas = [
    ...("addColumn" in input && input.addColumn.references
      ? [input.addColumn.references.schema]
      : []),
    ...prior.flatMap((c) =>
      isColumnAdd(c) && c.after.column.references
        ? [c.after.column.references.schema]
        : [],
    ),
  ];
  for (const refSchema of refSchemas) {
    if (refSchema === "work_system") continue;
    const refResolved = resolveBranchSchema(changes, rdbId, refSchema);
    if (
      refResolved.status === "dropped" ||
      refResolved.status === "renamed_away"
    )
      throw new CommandError("not_found", "This schema no longer exists.", 404);
    if (refResolved.status === "renamed")
      refSchemaOids.set(refResolved.physical, refResolved.oid);
  }
  return runtime.pool.withProductViewer(
    { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
    ctx.pluginSqlView ?? "member",
    async (conn) => {
      for (const [phys, expectedOid] of refSchemaOids) {
        const actualOid = await readSchemaOid(conn, phys);
        if (actualOid !== expectedOid)
          throw new OriginalInsertError(
            "conflict",
            "This schema no longer exists.",
          );
      }
      if ("addColumn" in input)
        return previewColumnEdit(
          conn,
          overlay,
          source,
          {
            kind: "add",
            column: input.addColumn,
            expected: expected && isColumnAdd(expected) ? expected : undefined,
          },
          prior,
          steps,
          verified,
          effectiveDropBudget,
          backfillOptions,
          outgoingBranchRows,
          previewOptions,
        );
      if ("index" in input)
        return "columns" in input
          ? previewColumnEdit(
              conn,
              overlay,
              source,
              {
                kind: "indexCreate",
                index: input.index,
                columns: input.columns,
                expected:
                  expected && isIndexCreate(expected) ? expected : undefined,
              },
              prior,
              steps,
              verified,
              effectiveDropBudget,
              backfillOptions,
              outgoingBranchRows,
              previewOptions,
            )
          : previewColumnEdit(
              conn,
              overlay,
              source,
              {
                kind: "indexDrop",
                index: input.index,
                expected:
                  expected && isIndexDrop(expected) ? expected : undefined,
              },
              prior,
              steps,
              verified,
              effectiveDropBudget,
              backfillOptions,
              outgoingBranchRows,
              previewOptions,
            );
      if ("renameTo" in input)
        return previewColumnEdit(
          conn,
          overlay,
          source,
          {
            kind: "tableRename",
            from: input.table,
            to: input.renameTo,
            expected:
              expected && isTableRename(expected) ? expected : undefined,
          },
          prior,
          steps,
          verified,
          effectiveDropBudget,
          backfillOptions,
          outgoingBranchRows,
          previewOptions,
        );
      if ("newName" in input)
        return previewColumnEdit(
          conn,
          overlay,
          source,
          {
            kind: "columnRename",
            column: input.column,
            newName: input.newName,
            expected:
              expected && isColumnRename(expected) ? expected : undefined,
          },
          prior,
          steps,
          verified,
          effectiveDropBudget,
          backfillOptions,
          outgoingBranchRows,
          previewOptions,
        );
      if ("dropColumn" in input)
        return previewColumnEdit(
          conn,
          overlay,
          source,
          {
            kind: "columnDrop",
            column: input.dropColumn,
            budget: input.budget,
            expected: expected && isColumnDrop(expected) ? expected : undefined,
          },
          prior,
          steps,
          verified,
          effectiveDropBudget,
          backfillOptions,
          outgoingBranchRows,
          previewOptions,
        );
      if ("description" in input)
        return previewColumnEdit(
          conn,
          overlay,
          source,
          {
            kind: "comment",
            ...(input.column !== undefined && { column: input.column }),
            description: input.description,
            expected:
              expected && isTableComment(expected) ? expected : undefined,
          },
          prior,
          steps,
          verified,
          effectiveDropBudget,
          backfillOptions,
          outgoingBranchRows,
          previewOptions,
        );
      if ("narrowType" in input)
        return previewColumnEdit(
          conn,
          overlay,
          source,
          {
            kind: "columnNarrow",
            column: input.column,
            type: input.narrowType,
            budget: input.budget,
            expected:
              expected && isColumnNarrow(expected) ? expected : undefined,
          },
          prior,
          steps,
          verified,
          effectiveDropBudget,
          backfillOptions,
          outgoingBranchRows,
          previewOptions,
        );
      return previewColumnEdit(
        conn,
        overlay,
        source,
        {
          kind: "alter",
          column: input.column,
          patch: input.alterColumn,
          expected:
            expected && isColumnAlteration(expected) ? expected : undefined,
        },
        prior,
        steps,
        verified,
        effectiveDropBudget,
        backfillOptions,
        outgoingBranchRows,
        previewOptions,
      );
    },
    { signal },
  );
}
export function columnError(error: unknown) {
  if (error instanceof CommandError) return error;
  if (error instanceof ColumnRenameError)
    return new CommandError(
      error.reason === "not_found" ? "not_found" : "conflict",
      error.message,
      error.reason === "not_found" ? 404 : 409,
    );
  if (error instanceof BackfillRowLimitError)
    return new CommandError("too_many_changes", error.message, 400);
  if (error instanceof OrdinaryDdlGuardError)
    return new CommandError(
      error.reason === "busy" ? "busy" : "rdb_unavailable",
      error.message,
      503,
    );
  if (error instanceof OriginalInsertError)
    return new CommandError(
      error.code,
      error.message,
      error.code === "conflict" ? 409 : error.code === "forbidden" ? 403 : 503,
    );
  if (error instanceof UnprovedRead)
    return new CommandError(
      "invalid_input",
      "The referenced row cannot be verified.",
    );
  if (error instanceof SqlPolicyError || error instanceof UnsupportedRowPreview)
    return new CommandError("invalid_input", error.message);
  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    if (error.code === "sql_setup_required")
      return new CommandError("sql_setup_required", error.message, 503);
    if (error.code === "55P03")
      return new CommandError("busy", "The table is busy.", 503);
    if (/^(22|23|42)/.test(error.code))
      return new CommandError(
        "invalid_input",
        "The column definition does not fit the current table or its rows.",
      );
  }
  return error;
}
export async function calculateColumnChange(
  ctx: CommandContext,
  input: Input,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  sqlAvailable: () => Promise<boolean>,
) {
  const changes = await branchChanges(input, ctx, runtime, "write", undefined, {
    allowSchemaRename: true,
  });
  try {
    checkSchema(input.schema, false);
    if (!(await sqlAvailable()))
      throw new CommandError(
        "sql_setup_required",
        "Database roles are required to change the schema.",
        503,
      );
    if (!runtime || !overlay)
      throw new CommandError(
        "rdb_unavailable",
        "The isolated writer is unavailable.",
        503,
      );
    const proposed = await runtime.run(randomUUID(), (signal) =>
      previewTableEdit(ctx, runtime, overlay, signal, input, changes),
    );
    const targetId = input.includeTargetId
      ? resolveTableTargetId(
          changes,
          ctx.actor.workspaceId,
          input.schema,
          input.table,
          proposed.before.relationOid,
        )
      : undefined;
    const change = (
      "addColumn" in input ? calculatedColumnAdd : calculatedColumnAlteration
    ).parse({
      op: "structure",
      targetKind: "table",
      rdbId: ctx.actor.workspaceId,
      branch: input.branch,
      schemaName: input.schema,
      tableName: input.table,
      name: input.table,
      ...proposed,
      ...(targetId && { targetId }),
    });
    if ("addColumn" in input) {
      checkColumnAddRowLimit(changes, calculatedColumnAdd.parse(change));
    }
    return {
      changes: [change],
      ...("addColumn" in input &&
        input.recordingRunId && {
          calculationProof: tablePreviewProof(
            ctx,
            input.recordingRunId,
            change,
            "table.alter",
          ),
        }),
    };
  } catch (error) {
    throw columnError(error);
  }
}

export async function calculateStackedColumnRename(
  ctx: CommandContext,
  input: RenameInput,
  runtime: QueryRuntime,
  overlay: RowOverlay | undefined,
  changes: Change[],
) {
  try {
    if (!overlay)
      throw new CommandError(
        "rdb_unavailable",
        "The isolated writer is unavailable.",
        503,
      );
    const proposed = await runtime.run(randomUUID(), (signal) =>
      previewTableEdit(
        ctx,
        runtime,
        overlay,
        signal,
        {
          schema: input.schema,
          table: input.table,
          column: input.column,
          newName: input.newName,
        },
        changes,
      ),
    );
    const targetId = input.includeTargetId
      ? resolveTableTargetId(
          changes,
          ctx.actor.workspaceId,
          input.schema,
          input.table,
          proposed.before.relationOid,
        )
      : undefined;
    return {
      changes: [
        calculatedRename.parse({
          op: "structure",
          targetKind: "table",
          rdbId: ctx.actor.workspaceId,
          branch: input.branch,
          schemaName: input.schema,
          tableName: input.table,
          name: input.table,
          ...proposed,
          ...(targetId && { targetId }),
        }),
      ],
    };
  } catch (error) {
    throw columnError(error);
  }
}

export async function calculateStackedComment(
  ctx: CommandContext,
  input: SetCommentInput,
  runtime: QueryRuntime,
  overlay: RowOverlay | undefined,
  changes: Change[],
) {
  try {
    if (!overlay)
      throw new CommandError(
        "rdb_unavailable",
        "The isolated writer is unavailable.",
        503,
      );
    const proposed = await runtime.run(randomUUID(), (signal) =>
      previewTableEdit(
        ctx,
        runtime,
        overlay,
        signal,
        {
          schema: input.schema,
          table: input.table,
          ...(input.column !== undefined && { column: input.column }),
          description: input.description,
        },
        changes,
      ),
    );
    return {
      changes: [
        calculatedTableComment.parse({
          op: "structure",
          targetKind: "table",
          rdbId: ctx.actor.workspaceId,
          branch: input.branch,
          schemaName: input.schema,
          tableName: input.table,
          name: input.table,
          ...proposed,
        }),
      ],
    };
  } catch (error) {
    throw columnError(error);
  }
}

export async function checkColumnChanges(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  signal: AbortSignal,
  changes: Change[],
  allChanges: readonly Change[] = changes,
) {
  const conflicts = new Set<string>();
  const targets = new Map<string, Change[]>();
  const seenRelations = new Map<string, string>();
  const ordered = columnDependencyOrder(
    [...changes].sort((a, b) => a.seq - b.seq),
  );
  const positionById = new Map<string, number>();
  const activeSchemas = new Map<string, { physical: string; oid: number }>();
  const renamedAway = new Set<string>();
  for (const [index, c] of ordered.entries()) {
    positionById.set(c.id, index);
    if (isSchemaRename(c)) {
      const fromKey = JSON.stringify([c.rdbId, c.schemaName]);
      const toKey = JSON.stringify([c.rdbId, c.after.name]);
      const existing = activeSchemas.get(fromKey);
      if (existing) {
        activeSchemas.delete(fromKey);
        activeSchemas.set(toKey, existing);
      } else {
        activeSchemas.set(toKey, {
          physical: c.schemaName,
          oid: c.before.oid,
        });
      }
      renamedAway.delete(toKey);
      renamedAway.add(fromKey);
      continue;
    }
    if (!("schemaName" in c) || !c.schemaName) continue;
    const schemaKey = JSON.stringify([c.rdbId, c.schemaName]);
    if (renamedAway.has(schemaKey)) {
      conflicts.add(c.id);
      continue;
    }
    const physicalSchema =
      activeSchemas.get(schemaKey)?.physical ?? c.schemaName;
    if (isNewTable(c)) {
      seenRelations.set(
        JSON.stringify([c.rdbId, physicalSchema, c.tableName]),
        "table",
      );
    } else if (isTableRename(c)) {
      const fromKey = JSON.stringify([c.rdbId, c.schemaName, c.before.name]);
      const toKey = JSON.stringify([c.rdbId, c.schemaName, c.after.name]);
      const owner = JSON.stringify([c.rdbId, "oid", c.before.relationOid]);
      if (seenRelations.has(toKey)) conflicts.add(c.id);
      else {
        if (seenRelations.get(fromKey) === owner) seenRelations.delete(fromKey);
        seenRelations.set(toKey, owner);
      }
    } else if (isIndexCreate(c)) {
      const relationKey = JSON.stringify([
        c.rdbId,
        physicalSchema,
        c.after.index.name,
      ]);
      const owner = JSON.stringify([c.rdbId, "oid", c.before.relationOid]);
      if (seenRelations.has(relationKey)) conflicts.add(c.id);
      else seenRelations.set(relationKey, owner);
    } else if (isIndexDrop(c)) {
      const relationKey = JSON.stringify([
        c.rdbId,
        physicalSchema,
        c.before.index.name,
      ]);
      const owner = JSON.stringify([c.rdbId, "oid", c.before.relationOid]);
      if (seenRelations.get(relationKey) === owner)
        seenRelations.delete(relationKey);
    }
    if (!("tableName" in c) || !c.tableName) continue;
    const oid = changeRelationOid(c);
    const key =
      oid !== undefined
        ? JSON.stringify([c.rdbId, "oid", oid])
        : JSON.stringify([c.rdbId, physicalSchema, c.tableName]);
    const steps = targets.get(key) ?? [];
    steps.push(c);
    targets.set(key, steps);
  }
  const dropBudget = (retained: ApprovedDrop | ApprovedNarrow) => {
    const match = changes.find(
      (c) => (isColumnDrop(c) || isColumnNarrow(c)) && c === retained,
    );
    return (
      10000 -
      countDataRows(
        match ? allChanges.filter((c) => c.id !== match.id) : allChanges,
      )
    );
  };
  for (const steps of targets.values()) {
    // Pure rename/comment tables stay in inspectTableComments (which supports
    // inherited tables and table renames). Only validate tables that contain
    // at least one column add, alteration, index edit, drop, or narrowing.
    if (
      !steps.some(
        (c) =>
          isColumnAdd(c) ||
          isColumnAlteration(c) ||
          isTableIndex(c) ||
          isColumnDrop(c) ||
          isColumnNarrow(c),
      )
    )
      continue;
    // Earlier row edits change the backfill sample. Consecutive stackable
    // edits share one overlay and one sample, retaining the last verified
    // prefix on error.
    let pending: (StackableChange | TableRenameChange)[] = [];
    async function check() {
      const last = pending.at(-1);
      if (!last) return;
      const lastPos = positionById.get(last.id) ?? 0;
      const verified = new Set<Approved>();
      try {
        await previewTableEdit(
          ctx,
          runtime,
          overlay,
          signal,
          isColumnNarrow(last)
            ? {
                schema: last.schemaName,
                table: last.tableName,
                column: last.before.column.name,
                narrowType: last.after.column.type,
                budget: dropBudget(last),
              }
            : isColumnDrop(last)
              ? {
                  schema: last.schemaName,
                  table: last.tableName,
                  dropColumn: last.before.column.name,
                  budget: dropBudget(last),
                }
              : isColumnAdd(last)
                ? {
                    schema: last.schemaName,
                    table: last.tableName,
                    addColumn: last.after.column,
                  }
                : isColumnAlteration(last)
                  ? {
                      schema: last.schemaName,
                      table: last.tableName,
                      alterColumn: {},
                      column: last.before.column.name,
                    }
                  : isIndexCreate(last)
                    ? {
                        schema: last.schemaName,
                        table: last.tableName,
                        index: last.after.index.name,
                        columns: last.after.index.columns,
                      }
                    : isIndexDrop(last)
                      ? {
                          schema: last.schemaName,
                          table: last.tableName,
                          index: last.before.index.name,
                        }
                      : isTableComment(last)
                        ? {
                            schema: last.schemaName,
                            table: last.tableName,
                            ...(last.before.column && {
                              column: last.before.column.name,
                            }),
                            description: last.after.description,
                          }
                        : isTableRename(last)
                          ? {
                              schema: last.schemaName,
                              table: last.tableName,
                              renameTo: last.after.name,
                            }
                          : {
                              schema: last.schemaName,
                              table: last.tableName,
                              column: last.before.name,
                              newName: last.after.name,
                            },
          ordered.slice(0, lastPos),
          last,
          (change) => verified.add(change),
          dropBudget,
          ordered,
        );
      } catch (error) {
        const failure = columnError(error);
        if (
          !(failure instanceof CommandError) ||
          !["invalid_input", "conflict", "not_found"].includes(failure.code)
        )
          throw failure;
        for (const change of pending)
          if (!verified.has(change)) conflicts.add(change.id);
      }
      pending = [];
    }
    for (const c of steps) {
      if (isStackableChange(c) || isTableRename(c)) pending.push(c);
      else await check();
    }
    await check();
  }
  return conflicts;
}
