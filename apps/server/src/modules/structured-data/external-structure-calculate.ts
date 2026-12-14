import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { quote } from "@work-system/db/row-preview";
import { checkSchema, SqlPolicyError } from "@work-system/db/sql-policy";
import { wideningType } from "@work-system/db/table-column-alter";
import { dataChange } from "@work-system/protocol/data-pulls";
import { countDataRows } from "@work-system/protocol/data-row-count";
import { calculatedSchemaCreate } from "@work-system/protocol/schema-create";
import {
  calculatedSchemaDrop,
  calculatedSchemaRename,
  dropSchema,
  dropsSchema,
  editsSchema,
  parsedSchemaRename,
  type renameSchema,
  resolveBranchSchema,
  traceSchemaRenames,
} from "@work-system/protocol/schema-edit";
import {
  type addColumnInput,
  calculatedColumnAdd,
} from "@work-system/protocol/table-column-add";
import {
  type alterColumnInput,
  calculatedColumnAlteration,
} from "@work-system/protocol/table-column-alter";
import {
  calculatedColumnDrop,
  calculatedColumnNarrow,
  calculatedColumnRestore,
  calculatedNarrowRestore,
  type dropColumnInput,
  type narrowColumnInput,
  narrowingType,
} from "@work-system/protocol/table-column-drop";
import {
  calculatedTableComment,
  type setTableComment,
} from "@work-system/protocol/table-comment";
import {
  calculatedTableCreate,
  type createTable,
} from "@work-system/protocol/table-create";
import {
  calculatedTableDrop,
  calculatedTableRestore,
  type dropTable,
} from "@work-system/protocol/table-drop";
import {
  calculatedTableIndex,
  type createIndex,
  type dropIndex,
} from "@work-system/protocol/table-index";
import {
  calculatedRename,
  type renameColumn,
  type renameTable,
} from "@work-system/protocol/table-rename";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import {
  type ColumnDrop,
  type ColumnNarrow,
  isColumnNarrow,
  isSchemaRenameStackable,
  schemaParentsInOrder,
  type TableDrop,
} from "../projects/data-pull-table-create.ts";
import { collectBranchChanges } from "./branch-changes.ts";
import {
  externalDetail,
  externalMembershipTarget,
  withExternalStructureTransaction,
} from "./external-rdb.ts";
import {
  applyExternalStructureChange,
  applyExternalStructureChanges,
  checkedExpression,
  checkedType,
  ExternalStructureConflict,
  type ExternalStructureState,
  type ExternalTableDefinition,
  externalTableArchive,
  keptTableRows,
  prepareStructureTransaction,
  readColumnValues,
  readExternalSchema,
  readExternalTable,
  readTableValues,
  relationName,
  retainedColumn,
  rowKeyColumns,
  runDDL,
  schemaForbidden,
  structureError,
  structureForbidden,
  tableBaseline,
} from "./external-structure.ts";
import { loadKeptValues } from "./external-structure-kept.ts";
import { resolveTableTargetId } from "./table-column-add.ts";

type Change = z.infer<typeof dataChange>;
type Tx = Parameters<typeof readExternalTable>[0];
type BranchInput = {
  rdb: string;
  branch: string;
  local_changes: unknown[];
  schema: string;
};
type TableInput = BranchInput & { table: string; includeTargetId?: true };
type SchemaOptions = { newSchema?: true; allowSchemaRename?: true };
type Calculation = {
  tx: Tx;
  state: ExternalStructureState;
  changes: Change[];
  rdbId: string;
};

export function isExternalRdb(ctx: CommandContext, rdb: string) {
  return rdb !== "workspace" && rdb !== ctx.actor.workspaceId;
}

// 08 DX-05: a member who joined a writable registration edits like the built-in RDB.
// A schema this branch creates, or an included one under the name this branch
// gave it, takes edits too; the transaction replays the branch to reach it.
async function externalBranch(
  ctx: CommandContext,
  input: BranchInput,
  options: SchemaOptions,
) {
  const target = await externalMembershipTarget(ctx, input.rdb, false);
  const detail = await externalDetail(ctx, target.id);
  if (!detail.my_role)
    throw new CommandError("forbidden", "Join the database to edit it.", 403);
  if (!detail.can_write)
    throw new CommandError(
      "read_only",
      "This database connection is read-only.",
      403,
    );
  if (input.branch === "original" && detail.require_review)
    throw new CommandError(
      "review_required",
      "Use an Issue branch to make this change.",
      409,
    );
  const changes = await collectBranchChanges(input, ctx, "write", target.id);
  const resolved = resolveBranchSchema(changes, target.id, input.schema);
  const included = detail.included_schemas.includes(resolved.physical);
  if (
    !options.newSchema &&
    !(included && resolved.status !== "renamed_away") &&
    !traceSchemaRenames(changes, target.id).createdSchemas.has(input.schema)
  )
    throw new CommandError("not_found", "Schema not found.", 404);
  // The built-in RDB's rule: a renamed or deleted schema takes no other edits.
  if (
    options.allowSchemaRename
      ? dropsSchema(changes, target.id, input.schema)
      : editsSchema(changes, target.id, input.schema)
  )
    throw new CommandError(
      "conflict",
      "This branch renames or deletes the schema.",
      409,
    );
  return {
    rdbId: target.id,
    changes,
    physical: included ? [resolved.physical] : [],
  };
}

/**
 * Replays this branch's structure changes, then runs compute in the same
 * external transaction and rolls everything back (08 DV-08).
 */
async function calculate<T>(
  ctx: CommandContext,
  input: BranchInput,
  compute: (calculation: Calculation) => Promise<T>,
  options: SchemaOptions = {},
) {
  const { rdbId, changes, physical } = await externalBranch(
    ctx,
    input,
    options,
  );
  return withExternalStructureTransaction(
    ctx,
    rdbId,
    physical,
    "calculate",
    async ({ tx }, includedSchemas) => {
      try {
        await prepareStructureTransaction(tx);
        const state = {
          includedSchemas,
          baselines: new Map<number, string>(),
          kept: await loadKeptValues(ctx.db, changes),
        };
        await applyExternalStructureChanges(tx, state, changes);
        return await compute({ tx, state, changes, rdbId });
      } catch (error) {
        if (error instanceof ExternalStructureConflict)
          throw new CommandError(
            "conflict",
            "The table definition has changed.",
            409,
          );
        throw structureError(error);
      }
    },
  );
}

async function currentTable(tx: Tx, input: TableInput) {
  const table = await readExternalTable(tx, {
    schema: input.schema,
    table: input.table,
  });
  if (!table) throw new CommandError("not_found", "Table not found.", 404);
  if (!table.owned) throw structureForbidden();
  return table;
}

function tableRecord(
  { state, changes, rdbId }: Calculation,
  input: TableInput,
  table: ExternalTableDefinition,
) {
  const targetId = input.includeTargetId
    ? resolveTableTargetId(changes, rdbId, input.schema, input.table, table.oid)
    : undefined;
  return {
    op: "structure" as const,
    targetKind: "table" as const,
    rdbId,
    branch: input.branch,
    schemaName: input.schema,
    tableName: input.table,
    name: input.table,
    structureReadAt: new Date().toISOString(),
    ...(targetId && { targetId }),
    binding: {
      relationOid: table.oid,
      definitionHash: tableBaseline(state, table),
    },
  };
}

// A stand-in target for a change that the device hasn't stamped yet.
const unstampedTarget = "00000000-0000-7000-8000-000000000000";

/** Runs the calculated change the way a merge would, to let PostgreSQL check it. */
async function check(
  ctx: CommandContext,
  { tx, state }: Calculation,
  calculated: { branch: string; targetId?: string } & Record<string, unknown>,
) {
  const { branch: _branch, ...recorded } = calculated;
  const change = dataChange.parse({
    ...recorded,
    id: randomUUID(),
    version: 1,
    seq: 0,
    targetId: calculated.targetId ?? unstampedTarget,
    recordedBy: ctx.actor.memberId,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
  });
  await applyExternalStructureChange(tx, state, change);
}

function single<T>(change: T): { changes: [T] } {
  return { changes: [change] };
}

function findColumn(table: ExternalTableDefinition, name: string) {
  const column = table.columns.find((c) => c.name === name);
  if (!column)
    throw new CommandError(
      "not_found",
      "Editable table or column not found.",
      404,
    );
  return column;
}

function nameTaken() {
  return new CommandError(
    "conflict",
    "The destination name is already in use.",
    409,
  );
}

type AlterInput =
  | z.infer<typeof renameColumn.input>
  | z.infer<typeof addColumnInput>
  | z.infer<typeof alterColumnInput>
  | z.infer<typeof dropColumnInput>
  | z.infer<typeof narrowColumnInput>;

export function calculateExternalAlter(ctx: CommandContext, input: AlterInput) {
  return calculate(ctx, input, async (calculation) => {
    const { tx, changes } = calculation;
    const table = await currentTable(tx, input);
    const { binding, ...base } = tableRecord(calculation, input, table);
    if ("retainValues" in input) {
      // 08 DE-07: a shorter character varying keeps the original values for
      // Revert. PostgreSQL rebuilds the column's indexes in this transaction.
      const column = findColumn(table, input.column);
      const type = narrowingType(column.type, input.alterColumn.type);
      if (!type)
        throw new CommandError(
          "invalid_input",
          "Choose a shorter character varying length.",
        );
      const keys = rowKeyColumns(table);
      if (!keys?.length)
        throw new CommandError(
          "invalid_input",
          "This table needs a primary key or a unique key on required columns to keep the original values.",
        );
      const values = await readColumnValues(tx, table, column.name, keys);
      const kept = values.rows.length <= 10000 - countDataRows(changes);
      const proposed = calculatedColumnNarrow.parse({
        ...base,
        before: {
          ...binding,
          column: retainedColumn(column),
          keys,
          dataHash: values.dataHash,
          versions: kept ? values.rows.map((row) => row.version) : [],
        },
        after: { ...binding, column: { ...retainedColumn(column), type } },
        keptValues: !kept
          ? { kind: "not_kept", rowCount: values.rows.length }
          : {
              kind: "rows",
              rows: values.rows.map(({ k, v }) => ({
                schemaName: input.schema,
                tableName: input.table,
                primaryKey: Object.fromEntries(
                  keys.map((key, i) => [key.name, k[i] ?? null]),
                ),
                values: { [column.name]: v },
              })),
            },
      });
      try {
        await tx.savepoint(() => check(ctx, calculation, proposed));
      } catch (error) {
        throw await narrowFailure(tx, table, column.name, type, error);
      }
      return single(proposed);
    }
    if ("addColumn" in input) {
      const proposed = calculatedColumnAdd.parse({
        ...base,
        before: { ...binding, column: null },
        after: {
          ...binding,
          column: {
            ...input.addColumn,
            defaultValue: input.addColumn.defaultValue.trim(),
          },
        },
      });
      await check(ctx, calculation, proposed);
      const added = findColumn(
        (await readExternalTable(tx, { oid: table.oid })) ?? table,
        input.addColumn.name,
      );
      return single(
        calculatedColumnAdd.parse({
          ...proposed,
          after: {
            ...proposed.after,
            column: {
              ...proposed.after.column,
              type: added.type,
              defaultValue:
                added.identity === "d"
                  ? proposed.after.column.defaultValue
                  : (added.defaultValue ?? ""),
            },
          },
        }),
      );
    }
    if ("dropColumn" in input) {
      const column = findColumn(table, input.dropColumn);
      const keys = rowKeyColumns(table);
      if (!keys?.length)
        throw new CommandError(
          "invalid_input",
          "This table needs a primary key or a unique key on required columns to keep the deleted values.",
        );
      const values = await readColumnValues(tx, table, column.name, keys);
      const budget = 10000 - countDataRows(changes);
      const kept = values.rows.length <= budget;
      const proposed = calculatedColumnDrop.parse({
        ...base,
        before: {
          ...binding,
          column: retainedColumn(column),
          keys,
          dataHash: values.dataHash,
          versions: kept ? values.rows.map((row) => row.version) : [],
        },
        after: { ...binding, column: null },
        keptValues: !kept
          ? { kind: "not_kept", rowCount: values.rows.length }
          : {
              kind: "rows",
              rows: values.rows.map(({ k, v }) => ({
                schemaName: input.schema,
                tableName: input.table,
                primaryKey: Object.fromEntries(
                  keys.map((key, i) => [key.name, k[i] ?? null]),
                ),
                values: { [column.name]: v },
              })),
            },
      });
      await check(ctx, calculation, proposed);
      return single(proposed);
    }
    const column = findColumn(table, input.column);
    if ("newName" in input) {
      if (table.columns.some((c) => c.name === input.newName))
        throw nameTaken();
      const before = {
        ...binding,
        description: column.description,
        name: column.name,
        columnNumber: column.number,
      };
      const proposed = calculatedRename.parse({
        ...base,
        before,
        after: { ...before, name: input.newName },
      });
      await check(ctx, calculation, proposed);
      return single(proposed);
    }
    const before = {
      name: column.name,
      number: column.number,
      type: column.type,
      defaultValue: column.defaultValue,
      nullable: column.nullable,
    };
    const after = { ...before };
    const patch = input.alterColumn;
    if ("type" in patch) {
      const widened = wideningType(column.type, patch.type);
      if (!widened)
        throw new CommandError(
          "invalid_input",
          "This conversion requires a separate review of retained values.",
        );
      after.type = widened;
    } else {
      if (patch.defaultValue !== undefined)
        after.defaultValue = patch.defaultValue.trim()
          ? checkedExpression(patch.defaultValue)
          : null;
      if (patch.nullable !== undefined) after.nullable = patch.nullable;
    }
    const proposed = calculatedColumnAlteration.parse({
      ...base,
      before: { ...binding, column: before },
      after: { ...binding, column: after },
    });
    await check(ctx, calculation, proposed);
    // Record the default as PostgreSQL stores it.
    const changed = findColumn(
      (await readExternalTable(tx, { oid: table.oid })) ?? table,
      column.name,
    );
    return single(
      calculatedColumnAlteration.parse({
        ...proposed,
        after: {
          ...binding,
          column: { ...after, defaultValue: changed.defaultValue },
        },
      }),
    );
  });
}

export function calculateExternalTableRename(
  ctx: CommandContext,
  input: z.infer<typeof renameTable.input>,
) {
  return calculate(ctx, input, async (calculation) => {
    const table = await currentTable(calculation.tx, input);
    if (
      await readExternalTable(calculation.tx, {
        schema: input.schema,
        table: input.newName,
      })
    )
      throw nameTaken();
    const { binding, ...base } = tableRecord(calculation, input, table);
    const before = {
      ...binding,
      description: table.description,
      name: table.name,
    };
    const proposed = calculatedRename.parse({
      ...base,
      before,
      after: { ...before, name: input.newName },
    });
    await check(ctx, calculation, proposed);
    return single(proposed);
  });
}

export function calculateExternalComment(
  ctx: CommandContext,
  input: z.infer<typeof setTableComment.input>,
) {
  return calculate(ctx, input, async (calculation) => {
    const table = await currentTable(calculation.tx, input);
    const { binding, ...base } = tableRecord(calculation, input, table);
    const description = input.description || null;
    const column = input.column ? findColumn(table, input.column) : undefined;
    const before = column
      ? {
          ...binding,
          column: {
            name: column.name,
            number: column.number,
            tableDescription: table.description,
          },
          description: column.description,
        }
      : { ...binding, description: table.description };
    const proposed = calculatedTableComment.parse({
      ...base,
      before,
      after: { ...before, description },
    });
    await check(ctx, calculation, proposed);
    return single(proposed);
  });
}

export function calculateExternalIndex(
  ctx: CommandContext,
  input: z.infer<typeof createIndex.input> | z.infer<typeof dropIndex.input>,
) {
  return calculate(ctx, input, async (calculation) => {
    const table = await currentTable(calculation.tx, input);
    const { binding, ...base } = tableRecord(calculation, input, table);
    let index: { before: unknown; after: unknown };
    if ("columns" in input) {
      index = {
        before: null,
        after: { name: input.index, columns: input.columns },
      };
    } else {
      const found = table.indexes.find((i) => i.name === input.index);
      if (
        !found ||
        found.unique ||
        found.constraint ||
        found.columns.some((c) => c === null)
      )
        throw new CommandError("not_found", "Index not found.", 404);
      index = {
        before: {
          name: found.name,
          columns: found.columns,
          indexOid: found.oid,
        },
        after: null,
      };
    }
    const proposed = calculatedTableIndex.parse({
      ...base,
      before: { ...binding, index: index.before },
      after: { ...binding, index: index.after },
    });
    await check(ctx, calculation, proposed);
    return single(proposed);
  });
}

export function calculateExternalTableCreate(
  ctx: CommandContext,
  input: z.infer<typeof createTable.input>,
) {
  return calculate(ctx, input, async (calculation) => {
    if (
      await readExternalTable(calculation.tx, {
        schema: input.schema,
        table: input.table,
      })
    )
      throw nameTaken();
    // A table in a schema this branch creates names that creation (DE-07).
    const parent = schemaParentsInOrder(calculation.changes).get(input.schema);
    const proposed = calculatedTableCreate.parse({
      op: "structure",
      targetKind: "table",
      rdbId: calculation.rdbId,
      branch: input.branch,
      schemaName: input.schema,
      tableName: input.table,
      name: input.table,
      structureReadAt: new Date().toISOString(),
      before: null,
      after: {
        name: input.table,
        description: input.description,
        columns: input.columns.map((c) => ({
          ...c,
          defaultValue: c.defaultValue.trim(),
        })),
        ...(parent && {
          createdSchema: {
            id: parent.id,
            version: parent.version,
            targetId: parent.targetId,
          },
        }),
      },
    });
    await check(ctx, calculation, proposed);
    return single(proposed);
  });
}

// The removal of one table with its definition and rows for Revert (DH-03).
async function tableDrop(
  calculation: Calculation,
  input: TableInput & { includeTableIndexes?: boolean },
  budget: number,
) {
  const table = await currentTable(calculation.tx, input);
  const { binding, ...base } = tableRecord(calculation, input, table);
  const archive = await externalTableArchive(
    calculation.tx,
    table,
    !!input.includeTableIndexes,
    calculation.state.includedSchemas,
  );
  const values = await readTableValues(calculation.tx, table);
  return calculatedTableDrop.parse({
    ...base,
    before: {
      ...binding,
      ...archive,
      dataHash: values.dataHash,
    },
    after: null,
    keptValues:
      values.rows.length > budget
        ? { kind: "not_kept", rowCount: values.rows.length }
        : {
            kind: "rows",
            rows: keptTableRows(
              { schemaName: input.schema, tableName: input.table },
              table,
              values.rows,
            ),
          },
  });
}

export function calculateExternalTableDrop(
  ctx: CommandContext,
  input: z.infer<typeof dropTable.input> & { includeTargetId?: true },
) {
  return calculate(ctx, input, async (calculation) => {
    const proposed = await tableDrop(
      calculation,
      input,
      10000 - countDataRows(calculation.changes),
    );
    await check(ctx, calculation, proposed);
    return single(proposed);
  });
}

function schemaConflict() {
  return new CommandError(
    "conflict",
    "This branch already changes the schema.",
    409,
  );
}

function reservedSchema(name: string, existing: boolean) {
  try {
    checkSchema(name, existing);
  } catch (error) {
    if (error instanceof SqlPolicyError)
      throw new CommandError("invalid_input", error.message);
    throw error;
  }
}

// The calculated schema exists under this name after the branch's replay.
async function currentSchema(tx: Tx, name: string) {
  const schema = await readExternalSchema(tx, name);
  if (!schema)
    throw new CommandError("not_found", "This schema no longer exists.", 404);
  if (!schema.owned) throw schemaForbidden();
  return schema;
}

function schemaRecord(
  { rdbId }: Calculation,
  input: BranchInput,
  schema: { oid: number },
) {
  return {
    op: "structure" as const,
    targetKind: "schema" as const,
    rdbId,
    branch: input.branch,
    schemaName: input.schema,
    name: input.schema,
    structureReadAt: new Date().toISOString(),
    before: { name: input.schema, oid: schema.oid },
  };
}

// 08 DE-07 schema edits with the built-in RDB's branch rules (schema-create.ts).
export function calculateExternalSchemaCreate(
  ctx: CommandContext,
  input: BranchInput,
) {
  return calculate(
    ctx,
    input,
    async (calculation) => {
      reservedSchema(input.schema, false);
      if (
        calculation.changes.some(
          (c) =>
            c.op === "structure" &&
            c.targetKind === "schema" &&
            c.schemaName === input.schema,
        )
      )
        throw schemaConflict();
      if (await readExternalSchema(calculation.tx, input.schema))
        throw new CommandError(
          "conflict",
          "A schema with this name already exists.",
          409,
        );
      const proposed = calculatedSchemaCreate.parse({
        op: "structure",
        targetKind: "schema",
        rdbId: calculation.rdbId,
        branch: input.branch,
        schemaName: input.schema,
        name: input.schema,
        structureReadAt: new Date().toISOString(),
        before: null,
        after: { name: input.schema },
      });
      await check(ctx, calculation, proposed);
      return single(proposed);
    },
    { newSchema: true },
  );
}

// Rename and drop take an included schema or one this branch renamed; the
// conflicts are the built-in RDB's (schema-edit.ts).
function schemaEditTarget(
  { changes, rdbId }: Calculation,
  input: BranchInput,
  newName?: string,
) {
  reservedSchema(input.schema, true);
  if (newName !== undefined) reservedSchema(newName, false);
  const trace = traceSchemaRenames(changes, rdbId);
  const resolved = resolveBranchSchema(changes, rdbId, input.schema);
  if (
    trace.renameConflict ||
    resolved.status === "dropped" ||
    trace.createdSchemas.has(input.schema)
  )
    throw schemaConflict();
  if (resolved.status === "renamed_away")
    throw new CommandError("not_found", "This schema no longer exists.", 404);
  const ownChain = changes.filter(
    (c) =>
      c.rdbId === rdbId &&
      c.op === "structure" &&
      resolved.chainNames.has(c.schemaName),
  );
  if (
    ownChain.some(
      (c) =>
        !parsedSchemaRename(c) &&
        (newName === undefined || !isSchemaRenameStackable(c)),
    )
  )
    throw schemaConflict();
  if (
    newName !== undefined &&
    (trace.createdSchemas.has(newName) ||
      trace.droppedSchemas.has(newName) ||
      (trace.renamedAway.has(newName) && !resolved.chainNames.has(newName)))
  )
    throw schemaConflict();
  return resolved;
}

export function calculateExternalSchemaRename(
  ctx: CommandContext,
  input: z.infer<typeof renameSchema.input>,
) {
  return calculate(
    ctx,
    input,
    async (calculation) => {
      const resolved = schemaEditTarget(calculation, input, input.newName);
      if (input.newName === input.schema) throw nameTaken();
      const schema = await currentSchema(calculation.tx, input.schema);
      if (!schema.creatable) throw schemaForbidden();
      if (await readExternalSchema(calculation.tx, input.newName))
        throw new CommandError(
          "conflict",
          "A schema with this name already exists.",
          409,
        );
      const record = schemaRecord(calculation, input, schema);
      const proposed = calculatedSchemaRename.parse({
        ...record,
        after: { name: input.newName, oid: schema.oid },
        ...(input.includeTargetId &&
          resolved.status === "renamed" && { targetId: resolved.targetId }),
      });
      await check(ctx, calculation, proposed);
      return single(proposed);
    },
    { allowSchemaRename: true },
  );
}

// The drop lists each table's removal first, keeping their rows within the
// branch's row budget, like the built-in RDB (DE-07, DH-03).
export function calculateExternalSchemaDrop(
  ctx: CommandContext,
  input: z.infer<typeof dropSchema.input>,
) {
  return calculate(
    ctx,
    input,
    async (calculation) => {
      const resolved = schemaEditTarget(calculation, input);
      const schema = await currentSchema(calculation.tx, input.schema);
      if (schema.other)
        throw new CommandError(
          "invalid_input",
          "Remove the views, functions and types in this schema first.",
        );
      let budget = 10000 - countDataRows(calculation.changes);
      const tables = [];
      for (const table of schema.tables) {
        const drop = await tableDrop(
          calculation,
          {
            rdb: input.rdb,
            branch: input.branch,
            local_changes: input.local_changes,
            schema: input.schema,
            table,
            includeTableIndexes: input.includeTableIndexes === true,
          },
          Math.max(budget, 0),
        );
        if (drop.keptValues.kind === "rows")
          budget -= drop.keptValues.rows.length;
        await check(ctx, calculation, drop);
        tables.push(drop);
      }
      const proposed = calculatedSchemaDrop.parse({
        ...schemaRecord(calculation, input, schema),
        after: null,
        ...(input.includeTargetId &&
          resolved.status === "renamed" && { targetId: resolved.targetId }),
      });
      await check(ctx, calculation, proposed);
      return dropSchema.output.parse({ changes: [...tables, proposed] });
    },
    { allowSchemaRename: true },
  );
}
const narrowProbe = new Error("narrow probe");

/**
 * The reason a narrowing fails, naming the index PostgreSQL couldn't rebuild
 * with the shorter values (08 DE-07, the built-in RDB's rule).
 */
async function narrowFailure(
  tx: Tx,
  table: ExternalTableDefinition,
  column: string,
  type: string,
  error: unknown,
) {
  if (error instanceof CommandError) return error;
  const code =
    error instanceof Error && "code" in error ? String(error.code) : "";
  if (
    code === "23505" &&
    error instanceof Error &&
    "constraint_name" in error &&
    typeof error.constraint_name === "string"
  )
    return new CommandError(
      "invalid_input",
      `Narrowing this column would create duplicate values for "${error.constraint_name}".`,
    );
  if (!/^(22|42)/.test(code)) return structureError(error);
  // Rebuild one expression or partial index at a time to find the one that fails.
  const indexes = await tx<{ name: string }[]>`
    select idx.relname::text as name from pg_catalog.pg_index i
    join pg_catalog.pg_class idx on idx.oid=i.indexrelid
    where i.indrelid=${table.oid}::oid and (i.indexprs is not null or i.indpred is not null)
      and not exists(select from pg_catalog.pg_constraint k where k.conindid=i.indexrelid)
    order by 1`;
  const relation = relationName(table.schema, table.name);
  for (const index of indexes) {
    const failed = await tx
      .savepoint(async (sp) => {
        for (const other of indexes)
          if (other !== index)
            await sp.unsafe(
              `drop index ${relationName(table.schema, other.name)}`,
            );
        await runDDL(
          sp,
          `alter table ${relation} alter column ${quote(column)} type ${type} using ${quote(column)}::${type}`,
        );
        throw narrowProbe;
      })
      .then(
        () => false,
        (probe: unknown) => probe !== narrowProbe,
      );
    if (failed)
      return new CommandError(
        "invalid_input",
        `Index "${index.name}" cannot be rebuilt with the narrowed column values.`,
      );
  }
  return structureError(error);
}

/**
 * Restores a deleted or narrowed column with the values the change kept, for
 * a Revert on an Issue branch (08 DH-03). Kept rows whose key is gone are
 * skipped.
 */
export function calculateExternalColumnRestore(
  ctx: CommandContext,
  input: { rdb: string; branch: string; local_changes: unknown[] },
  drop: ColumnDrop | ColumnNarrow,
  historyId: string,
) {
  if (drop.keptValues.kind !== "rows")
    throw new CommandError(
      "conflict",
      "This change can't be reverted because the deleted data wasn't kept.",
      409,
    );
  const kept = drop.keptValues.rows;
  return calculate(
    ctx,
    { ...input, schema: drop.schemaName },
    async (calculation) => {
      const { tx, state } = calculation;
      const table = await readExternalTable(tx, {
        oid: drop.before.relationOid,
      });
      const current = table?.columns.find(
        (c) => c.name === drop.before.column.name,
      );
      if (
        !table ||
        table.schema !== drop.schemaName ||
        (isColumnNarrow(drop)
          ? current?.type !== drop.after.column.type
          : current !== undefined) ||
        !isDeepStrictEqual(rowKeyColumns(table), drop.before.keys)
      )
        throw new CommandError(
          "conflict",
          "The table definition has changed.",
          409,
        );
      if (!table.owned) throw structureForbidden();
      const keys = drop.before.keys;
      const match = keys
        .map(
          (k, i) =>
            `t.${quote(k.name)}=(j.value->>${i})::${checkedType(k.type)}`,
        )
        .join(" and ");
      const missing = await tx.unsafe<{ i: number }[]>(
        `select (j.ordinality-1)::int as i
          from pg_catalog.json_array_elements($1::pg_catalog.text::pg_catalog.json) with ordinality j(value,ordinality)
          where not exists (select from only ${relationName(table.schema, table.name)} t where ${match})`,
        [
          JSON.stringify(
            kept.map((row) =>
              keys.map((k) => row.primaryKey?.[k.name] ?? null),
            ),
          ),
        ],
      );
      const { binding, ...base } = tableRecord(
        calculation,
        { ...input, schema: table.schema, table: table.name },
        table,
      );
      const restore = {
        historyId,
        changeId: drop.id,
        skipped: missing.map((m) => m.i),
      };
      const after = { ...binding, column: drop.before.column };
      const proposed =
        current && isColumnNarrow(drop)
          ? calculatedNarrowRestore.parse({
              ...base,
              before: {
                ...binding,
                ...restore,
                column: retainedColumn(current),
              },
              after: {
                ...after,
                column: { ...drop.before.column, number: current.number },
              },
            })
          : calculatedColumnRestore.parse({
              ...base,
              before: { ...binding, ...restore, column: null },
              after,
            });
      state.kept.set(drop.id, { rows: kept });
      await check(ctx, calculation, proposed);
      return proposed;
    },
  );
}

/**
 * Creates a deleted table again with the definition and rows its deletion
 * kept, for a Revert on an Issue branch or Original (08 DH-03). The table
 * returns in the schema it was deleted from, under the name that schema has
 * at the end of the same History entry.
 */
export function calculateExternalTableRestore(
  ctx: CommandContext,
  input: { rdb: string; branch: string; local_changes: unknown[] },
  drop: TableDrop,
  historyId: string,
  schema: string,
) {
  if (drop.keptValues.kind !== "rows")
    throw new CommandError(
      "conflict",
      "This change can't be reverted because the deleted data wasn't kept.",
      409,
    );
  const rows = drop.keptValues.rows;
  return calculate(ctx, { ...input, schema }, async (calculation) => {
    const proposed = calculatedTableRestore.parse({
      op: "structure",
      targetKind: "table",
      rdbId: calculation.rdbId,
      branch: input.branch,
      schemaName: schema,
      tableName: drop.tableName,
      name: drop.tableName,
      structureReadAt: new Date().toISOString(),
      before: {
        relationOid: drop.before.relationOid,
        definitionHash: drop.before.definitionHash,
        historyId,
        changeId: drop.id,
      },
      after: drop.before.definition,
    });
    calculation.state.kept.set(drop.id, { rows, table: drop.before });
    await check(ctx, calculation, proposed);
    return proposed;
  });
}
