import type {
  CreateScratchTable,
  ReplayRow,
} from "@work-system/db/row-preview";
import {
  type BranchTableRows,
  quote,
  withCreatedRowReplay,
} from "@work-system/db/row-preview";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import {
  type NewTable,
  type OverlaySchemaResolution,
  productReferenceColumns,
  replayCreatedTables,
} from "@work-system/db/table-create-preview";
import type {
  createdTableRef,
  dataChange,
} from "@work-system/protocol/data-pulls";
import { lifetime } from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-key";
import {
  resolveBranchSchema,
  schemaAtRenameEnd,
} from "@work-system/protocol/schema-edit";
import { recordedColumnAdd } from "@work-system/protocol/table-column-add";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import {
  isNewTable,
  isSchemaRename,
  matchesCreatedTable,
  parseNewTable,
  schemaParentsInOrder,
} from "../projects/data-pull-table-create.ts";
import { branchRowReplay } from "./branch-row-replay.ts";
import {
  branchReplaySets,
  projectSourceTable,
} from "./branch-table-projection.ts";
import type { QueryRuntime } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";

type Change = z.infer<typeof dataChange>;
type Created = z.infer<typeof createdTableRef>;
type Insert = Extract<Change, { op: "insert" }>;
const cells = z.record(z.string(), sqlCell);

export function stagedTableRows(
  input: {
    schema: string;
    table: string;
    branch?: string;
    createdTable?: Created;
  },
  changes: readonly Change[],
  ctx: CommandContext,
) {
  const rdb = ctx.actor.workspaceId;
  if (!input.createdTable) return undefined;
  const expected = input.createdTable;
  const resolved = resolveBranchSchema(changes, rdb, input.schema);
  if (resolved.status === "dropped" || resolved.status === "renamed_away")
    throw new CommandError("not_found", "Table not found.", 404);
  const sameTable = (c: Change) =>
    c.rdbId === rdb &&
    "schemaName" in c &&
    (c.schemaName === input.schema ||
      schemaAtRenameEnd(changes, rdb, c.schemaName) === input.schema) &&
    "tableName" in c &&
    c.tableName === input.table;
  const proposals = changes.filter(isNewTable);
  const create = proposals.find((c) => c.id === expected.id && sameTable(c));
  if (
    !create ||
    create.version !== expected.version ||
    create.targetId !== expected.targetId ||
    proposals.filter(sameTable).length !== 1
  )
    throw new CommandError("conflict", "The Issue table has changed.", 409);
  const split = changes.indexOf(create);
  schemaParentsInOrder(changes.slice(0, split + 1));
  const before: NewTable[] = [];
  const parentRows = new Map<NewTable, ReplayRow[]>();
  const activeSchemas = new Map<string, { physical: string; oid: number }>();
  const renamedAway = new Set<string>();
  for (const c of changes.slice(0, split + 1)) {
    if (c.rdbId !== rdb) continue;
    if (isSchemaRename(c)) {
      const existing = activeSchemas.get(c.schemaName);
      if (existing) {
        activeSchemas.delete(c.schemaName);
        activeSchemas.set(c.after.name, existing);
      } else {
        activeSchemas.set(c.after.name, {
          physical: c.schemaName,
          oid: c.before.oid,
        });
      }
      renamedAway.delete(c.after.name);
      renamedAway.add(c.schemaName);
      continue;
    }
    if (!isNewTable(c)) continue;
    const activeCopy = new Map(activeSchemas);
    const awayCopy = new Set(renamedAway);
    const overlayResolve = (schema: string): OverlaySchemaResolution => {
      if (awayCopy.has(schema))
        throw new SqlPolicyError("This schema no longer exists.");
      const active = activeCopy.get(schema);
      return active
        ? { physical: active.physical, expectedOid: active.oid }
        : { physical: schema };
    };
    const table = { ...parseNewTable(c), overlayResolve };
    before.push(table);
    if (c !== create)
      parentRows.set(
        table,
        changes.flatMap((row) =>
          row.op === "insert" &&
          row.rdbId === rdb &&
          matchesCreatedTable(row, c)
            ? [stagedReplayStep(row)]
            : [],
        ),
      );
  }
  const steps: ReplayRow[] = [];
  for (const [index, change] of changes.entries()) {
    if (change === create || !sameTable(change)) continue;
    if (
      change.op !== "insert" ||
      !matchesCreatedTable(change, create) ||
      index <= split
    )
      throw new CommandError(
        "conflict",
        "The Issue table change no longer matches its rows.",
        409,
      );
    steps.push(stagedReplayStep(change));
  }
  const setup: CreateScratchTable = async (source, scratch, values, replay) => {
    try {
      await replayCreatedTables(
        source,
        scratch,
        before,
        values,
        replay,
        parentRows,
        async (schema, table, relationOid, schemaOid) => {
          if (
            !changes.some(
              (c) =>
                "relationOid" in c &&
                c.relationOid === relationOid &&
                c.rdbId === rdb,
            )
          )
            return;
          const { own } = projectSourceTable(
            changes,
            rdb,
            { schema, table },
            relationOid,
            schemaOid,
          );
          const sets = branchReplaySets(own);
          const parent = await branchRowReplay(
            ctx,
            { schema, table, relationOid },
            own.rows,
            undefined,
            sets.added,
            sets.dropped,
            sets.defaulted,
          );
          if (parent.conflicts.length)
            throw new CommandError(
              "conflict",
              "The referenced row has changed.",
              409,
            );
          return parent.branchRows();
        },
      );
    } catch (error) {
      if (
        error instanceof Error &&
        (("code" in error && error.code === "42P07") ||
          error.message === "A relation with this name already exists.")
      )
        throw new CommandError(
          "conflict",
          "A table with this name already exists.",
          409,
        );
      throw error;
    }
  };
  return {
    ref: expected,
    physicalSchema: resolved.physical,
    schemaRenamed: resolved.status === "renamed",
    referenceColumns: productReferenceColumns(parseNewTable(create).definition),
    steps,
    setup,
  };
}

function stagedReplayStep(change: Insert): ReplayRow {
  return {
    id: change.id,
    lifetime: lifetime(change) ?? change.id,
    op: "insert",
    values: cells.parse(change.after),
    match: {},
  };
}

type Reference = { schema: string; table: string; column: string };

/** Read just the referenced keys from the same checked scratch replay as table.rows.
 * Finish each parent replay before opening the child's overlay transaction. */
export async function stagedReferenceParents(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay,
  changes: readonly Change[],
  target: { schema: string; table: string; relationOid?: number },
  extra?: Reference,
): Promise<BranchTableRows[]> {
  const creates = changes.filter(isNewTable);
  if (!creates.length) return [];
  const refs: Reference[] = extra ? [extra] : [];
  for (const change of changes) {
    if (change.op !== "structure" || change.targetKind !== "table") continue;
    const add = recordedColumnAdd.safeParse(change).data;
    if (
      add?.after.column.references &&
      (target.relationOid !== undefined
        ? add.after.relationOid === target.relationOid
        : change.schemaName === target.schema &&
          change.tableName === target.table)
    )
      refs.push(add.after.column.references);
  }
  if (!refs.length) return [];
  const result: BranchTableRows[] = [];
  for (const create of creates) {
    const schema = schemaAtRenameEnd(
      changes,
      ctx.actor.workspaceId,
      create.schemaName,
    );
    const table = create.tableName;
    const fields = new Set(
      refs
        .filter((r) => r.schema === schema && r.table === table)
        .map((r) => r.column),
    );
    if (!fields.size) continue;
    const { id, version, targetId } = create;
    const plan = stagedTableRows(
      { schema, table, createdTable: { id, version, targetId } },
      changes,
      ctx,
    );
    if (!plan)
      throw new CommandError("conflict", "The Issue table has changed.", 409);
    const target = { schema: plan.physicalSchema, table };
    result.push(
      await runtime.pool.withProductViewer(
        { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
        ctx.pluginSqlView ?? "member",
        (conn) =>
          withCreatedRowReplay(
            conn,
            overlay,
            target,
            {},
            plan.steps,
            plan.setup,
            async (snapshot) => {
              if (snapshot.replayConflicts.length)
                throw new CommandError(
                  "conflict",
                  "The referenced row has changed.",
                  409,
                );
              const declared = parseNewTable(create).definition.columns;
              const singlePrimary =
                declared.filter((c) => c.primaryKey).length === 1;
              const stagedKeyTypes = new Map<string, string>();
              for (const name of fields) {
                const field = declared.find((c) => c.name === name);
                const actual = snapshot.columns.find((c) => c.name === name);
                if (
                  !actual ||
                  !field ||
                  !(field.unique || (field.primaryKey && singlePrimary))
                )
                  throw new CommandError(
                    "invalid_input",
                    "Choose an accessible unique reference column.",
                  );
                stagedKeyTypes.set(name, actual.sqlType);
              }
              const projection = [...fields]
                .map(
                  (name) => quote(name) + "::pg_catalog.text as " + quote(name),
                )
                .join(",");
              const rows = await snapshot.scratch.unsafe<
                Record<string, string | null>[]
              >(
                "select " +
                  projection +
                  " from " +
                  quote(target.schema) +
                  "." +
                  quote(table),
              );
              return {
                ...target,
                stagedKeyTypes,
                removed: [],
                rows: rows.map((values) => ({ values })),
              };
            },
          ),
      ),
    );
  }
  return result;
}
