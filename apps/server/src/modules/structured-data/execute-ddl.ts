// 08 DE-09. A SQL editor batch with DDL runs each statement through the
// command the Structure view uses, in order, on the branch the earlier
// statements leave behind. Nothing is recorded unless every statement succeeds:
// the caller records all returned changes at once (DQ-04).
import { randomUUID } from "node:crypto";
import {
  insertSource,
  literalInsertRows,
  type SqlDdlStep,
} from "@work-system/db/sql-ddl";
import type { executeData } from "@work-system/protocol/data-execute";
import { dataChange } from "@work-system/protocol/data-pulls";
import {
  foldRowChange,
  isRowChange,
  lifetime,
  RowChainConflict,
} from "@work-system/protocol/fold-row-change";
import { calculatedInsert } from "@work-system/protocol/row-edits";
import { newTableDefinition } from "@work-system/protocol/table-create";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  isNewSchema,
  isNewTable,
  type Proposal,
  parseNewTable,
} from "../projects/data-pull-table-create.ts";
import { type CreatedEdit, planCreatedEdit } from "./created-ddl.ts";

type Input = z.output<typeof executeData.input>;
type Output = z.input<typeof executeData.output>;
type Recorded = z.infer<typeof dataChange>;
type Calculated = Output["changes"][number];
type Result = {
  columns: Output["columns"];
  rows: Output["rows"];
  truncated: boolean;
};

// These commands return the target the branch already uses for the table.
const reportsTarget = new Set([
  "table.rename",
  "table.alter",
  "table.drop",
  "index.create",
  "index.drop",
  "schema.rename",
  "schema.drop",
]);
const placedCodes = new Set(["invalid_input", "sql_error", "read_only"]);
// PostgreSQL accepts a narrowing type change when the values fit. The
// Structure view asks for the retained values separately (DE-08).
const narrowing =
  "This conversion requires a separate review of retained values.";
// Setting a default or NULL setting the column already has changes nothing.
const unchanged = "Choose a different column default or NULL setting.";

function tableKey(schema: string, table: string) {
  return JSON.stringify([schema, table]);
}

function runner(registry: Registry, ctx: CommandContext) {
  return (name: string, raw: Record<string, unknown>) => {
    const command = registry.commands.get(name);
    if (!command) throw new Error(`Unregistered command ${name}`);
    return command.run(raw, ctx) as Promise<Record<string, unknown>>;
  };
}

/**
 * Keeps the branch the later statements see. Each calculated change is added
 * as this member's recorded change so the next command builds on it. The
 * device assigns its own ids and targets when it records the batch, so the
 * returned changes name only targets the branch had before the batch, and an
 * edit of a row the batch added is folded into that addition.
 */
function batchRecorder(ctx: CommandContext, input: Input) {
  const working: Recorded[] = [...(input.local_changes ?? [])];
  const inputVersions = new Map(working.map((c) => [c.id, c.version]));
  const knownTargets = new Set(working.map((c) => c.targetId));
  const calculated: Calculated[] = [];
  // The calculated changes behind each working change, so a replaced
  // creation takes them out of the batch.
  const pushed = new Map<string, Calculated[]>();
  // P-318. Recorded changes the batch replaces.
  const discards: { id: string; version: number }[] = [];
  // Rows the batch added: the recorded id and its place in `calculated`.
  const batchInserts = new Map<string, Calculated>();
  const targets = new Map<string, string>();
  const recordedAt = new Date().toISOString();
  let seq = Math.max(0, ...working.map((c) => c.seq));
  const newTarget = async () => {
    const [row] = await ctx.db.execute<{ id: string }>(
      sql`select uuidv7()::text as id`,
    );
    if (!row) throw new Error("uuidv7() returned no row");
    return row.id;
  };
  const targetOf = async (c: Calculated) => {
    const key =
      "tableName" in c
        ? tableKey(c.schemaName, c.tableName)
        : JSON.stringify([c.schemaName]);
    const earlier =
      "tableName" in c
        ? working.findLast(
            (w) =>
              "tableName" in w &&
              w.schemaName === c.schemaName &&
              w.tableName === c.tableName,
          )?.targetId
        : undefined;
    const targetId =
      ("targetId" in c && c.targetId) ||
      ("createdTable" in c && c.createdTable?.targetId) ||
      targets.get(key) ||
      earlier ||
      (await newTarget());
    targets.set(key, targetId);
    // A renamed table or schema keeps its target under its new name.
    const after = c.op === "structure" ? c.after : undefined;
    const renamed =
      after && "name" in after && typeof after.name === "string"
        ? after.name
        : undefined;
    if (c.op === "structure" && c.before !== null && renamed) {
      if (c.targetKind === "table" && renamed !== c.tableName)
        targets.set(tableKey(c.schemaName, renamed), targetId);
      if (c.targetKind === "schema" && renamed !== c.schemaName)
        for (const [k, id] of [...targets]) {
          const [schema, table] = JSON.parse(k) as string[];
          if (schema === c.schemaName && table)
            targets.set(tableKey(renamed, table), id);
        }
    }
    return targetId;
  };
  const record = async (changes: readonly Calculated[]) => {
    for (const c of changes) {
      const targetId = await targetOf(c);
      const edit = c.op === "update" || c.op === "delete" ? c : undefined;
      const row = c.op === "insert" || edit !== undefined;
      const keyColumns =
        c.op === "insert"
          ? c.primaryKey
          : edit?.rowKey.kind === "primary"
            ? edit.rowKey.columns.map((k) => k.name)
            : [];
      const values = c.op === "insert" ? c.after : edit?.before;
      const fields = Object.fromEntries(
        Object.entries(c).filter(([k]) => k !== "branch" && k !== "primaryKey"),
      );
      const recorded = dataChange.parse({
        ...fields,
        ...(row && { targetKind: "table" }),
        ...(values &&
          keyColumns.length && {
            primaryKey: Object.fromEntries(
              keyColumns.map((n) => [n, values[n]]),
            ),
          }),
        id: randomUUID(),
        version: 1,
        seq: ++seq,
        targetId,
        recordedBy: ctx.actor.memberId,
        recordedAgent: null,
        recordedAt,
      });
      const id = isRowChange(recorded) ? lifetime(recorded) : undefined;
      const at = id
        ? working.findIndex((w) => isRowChange(w) && lifetime(w) === id)
        : -1;
      const first = working[at];
      if (first && isRowChange(first) && isRowChange(recorded)) {
        let folded: ReturnType<typeof foldRowChange>;
        try {
          folded = foldRowChange(first, recorded);
        } catch (error) {
          if (error instanceof RowChainConflict)
            throw new CommandError("conflict", "The row has changed.", 409);
          throw error;
        }
        if (folded) working[at] = folded;
        else working.splice(at, 1);
        const added = batchInserts.get(first.id);
        if (added) {
          // The device folds into its own addition, which only it can name.
          const index = calculated.indexOf(added);
          if (c.op === "update" && added.op === "insert") {
            const merged = { ...added, after: { ...added.after, ...c.after } };
            if (added.rowKey)
              merged.rowKey = {
                ...added.rowKey,
                newValues: c.rowKey.newValues,
              };
            calculated[index] = merged;
            batchInserts.set(first.id, merged);
            pushed.set(first.id, [merged]);
          } else {
            calculated.splice(index, 1);
            batchInserts.delete(first.id);
            pushed.delete(first.id);
          }
          continue;
        }
        calculated.push(c);
        pushed.set(first.id, [...(pushed.get(first.id) ?? []), c]);
        continue;
      }
      working.push(recorded);
      const out = { ...c };
      if ("targetId" in out && out.targetId && !knownTargets.has(out.targetId))
        delete out.targetId;
      calculated.push(out);
      pushed.set(recorded.id, [out]);
      if (recorded.op === "insert") batchInserts.set(recorded.id, out);
    }
  };
  // Takes working changes out of the batch, with what the batch calculated
  // for them. A change the device already recorded is discarded with the
  // batch.
  const take = (ids: ReadonlySet<string>) => {
    const taken = working.filter((c) => ids.has(c.id));
    for (const c of taken) {
      working.splice(working.indexOf(c), 1);
      for (const out of pushed.get(c.id) ?? [])
        calculated.splice(calculated.indexOf(out), 1);
      pushed.delete(c.id);
      batchInserts.delete(c.id);
      const version = inputVersions.get(c.id);
      if (version !== undefined) discards.push({ id: c.id, version });
      for (const [key, id] of [...targets])
        if (id === c.targetId) targets.delete(key);
    }
  };
  return { working, calculated, record, take, discards };
}

const notCreated = () =>
  new CommandError(
    "invalid_input",
    "Add rows to a table this branch creates with INSERT … VALUES of constants.",
    400,
    { statement_index: 1, line: 1 },
  );

type RowEdit = Extract<Calculated, { op: "delete" }>;
/** A row a SQL batch deleted, or whose key it changed, that rows of other
 * tables refer to. */
export type CascadeRoot = {
  table: { schema: string; table: string; relationOid: number };
  before: RowEdit["before"];
  identity: { originalRowId?: string; insertChangeId?: string };
  rowKey: RowEdit["rowKey"];
  // The new text of each changed column. A deleted row has none.
  values?: Record<string, string | null>;
};

/** P-284, 08 DE-09. A SQL DELETE, or an UPDATE of a referenced key, follows
 * foreign keys as the table view does: the row is calculated by the same row
 * command, which adds the rows of other tables that CASCADE, SET NULL or SET
 * DEFAULT change and refuses NO ACTION and RESTRICT references. */
export async function recordWithCascades(
  registry: Registry,
  ctx: CommandContext,
  input: Input,
  edits: readonly Calculated[],
  roots: readonly CascadeRoot[],
): Promise<Calculated[]> {
  const run = runner(registry, ctx);
  const batch = batchRecorder(ctx, input);
  await batch.record(edits);
  for (const root of roots) {
    // A cascade of an earlier row may already have deleted this one.
    const deleted = batch.calculated.some(
      (c) =>
        c.op === "delete" &&
        c.schemaName === root.table.schema &&
        c.tableName === root.table.table &&
        c.originalRowId === root.identity.originalRowId &&
        c.insertChangeId === root.identity.insertChangeId,
    );
    if (deleted) continue;
    const result = await run(root.values ? "row.update" : "row.delete", {
      rdb: input.rdb,
      branch: input.branch,
      schema: root.table.schema,
      table: root.table.table,
      local_changes: batch.working,
      relationOid: root.table.relationOid,
      row_key: root.rowKey,
      ...root.identity,
      before: root.before,
      ...(root.values && { values: root.values }),
    });
    if (Array.isArray(result.conflicts) && result.conflicts.length)
      throw new CommandError("conflict", "The branch rows have changed.", 409);
    await batch.record(result.changes as Calculated[]);
  }
  return batch.calculated;
}

/** 08 DE-09, DV-04. Rows added to a table this branch creates are calculated
 * the way `Insert row` calculates them. */
export async function insertIntoCreatedTable(
  registry: Registry,
  ctx: CommandContext,
  input: Input,
  changes: readonly Recorded[],
  target: { schema: string; table: string },
  read: (sql: string) => Promise<Result>,
): Promise<Output | undefined> {
  const rdb = ctx.actor.workspaceId;
  const create = changes
    .filter(isNewTable)
    .findLast(
      (c) =>
        c.rdbId === rdb &&
        c.schemaName === target.schema &&
        c.tableName === target.table,
    );
  if (!create) return;
  const started = Date.now();
  let insert = await literalInsertRows(input.sql);
  if (!insert) {
    const source = await insertSource(input.sql);
    if (source) {
      const result = await read(source.query);
      insert = {
        ...source,
        rows: result.rows,
        columns:
          source.columns ??
          parseNewTable(create)
            .definition.columns.slice(0, result.columns.length)
            .map((c) => c.name),
      };
    }
  }
  if (
    !insert ||
    insert.schema !== target.schema ||
    insert.table !== target.table
  )
    throw notCreated();
  const columns =
    insert.columns ??
    parseNewTable(create).definition.columns.map((c) => c.name);
  const run = runner(registry, ctx);
  const batch = batchRecorder(ctx, input);
  for (const row of insert.rows) {
    if (row.length > columns.length)
      throw new CommandError(
        "sql_error",
        "INSERT has more expressions than target columns",
        400,
        { statement_index: 1, line: 1 },
      );
    if (row.length < columns.length)
      throw new CommandError(
        "sql_error",
        "INSERT has more target columns than expressions",
        400,
        { statement_index: 1, line: 1 },
      );
    const values: Record<string, string | null> = {};
    for (const [i, name] of columns.entries()) {
      const value = row[i];
      if (value !== undefined) values[name] = value;
    }
    const result = await run("row.insert", {
      rdb: input.rdb,
      branch: input.branch,
      schema: target.schema,
      table: target.table,
      local_changes: batch.working,
      createdTable: {
        id: create.id,
        version: create.version,
        targetId: create.targetId,
      },
      values,
    });
    await batch.record(result.changes as Calculated[]);
  }
  return {
    columns: [],
    rows: [],
    truncated: false,
    elapsed_ms: Date.now() - started,
    changes: batch.calculated,
  };
}

export async function executeDdl(
  registry: Registry,
  ctx: CommandContext,
  input: Input,
  steps: readonly SqlDdlStep[],
  // The table of an index the original has. A member-added RDB reads its own
  // catalog. The built-in RDB is read by default.
  originalIndexTable: (
    schema: string,
    index: string,
  ) => Promise<string | undefined> = async (schema, index) => {
    const [row] = await ctx.db.execute<{ table: string }>(sql`
      select t.relname as table
        from pg_catalog.pg_index x
        join pg_catalog.pg_class i on i.oid = x.indexrelid
        join pg_catalog.pg_class t on t.oid = x.indrelid
        join pg_catalog.pg_namespace n on n.oid = i.relnamespace
       where n.nspname = ${schema} and i.relname = ${index}`);
    return row?.table;
  },
): Promise<Output> {
  const started = Date.now();
  const run = runner(registry, ctx);
  const batch = batchRecorder(ctx, input);
  const { working } = batch;
  // DROP INDEX names no table. The branch's own index comes first.
  const indexTable = async (schema: string, index: string) => {
    for (const c of [...working].reverse()) {
      if (c.op !== "structure" || c.schemaName !== schema) continue;
      if (
        isNewTable(c) &&
        parseNewTable(c).definition.indexes?.some((i) => i.name === index)
      )
        return c.tableName;
      const after = c.after;
      if (
        after &&
        "index" in after &&
        after.index &&
        typeof after.index === "object" &&
        "name" in after.index &&
        after.index.name === index &&
        c.tableName
      )
        return c.tableName;
    }
    const table = await originalIndexTable(schema, index);
    if (!table)
      throw new CommandError(
        "sql_error",
        `index "${index}" does not exist`,
        400,
      );
    return table;
  };
  const base = { rdb: input.rdb, branch: input.branch };
  async function replaceCreations(edit: CreatedEdit) {
    const creates = working.filter(isNewTable);
    // The device binds each inserted row to a versioned table creation.
    // Rebuild in the branch's original dependency order.
    // Replaying a dependent creation before its replacement parent would
    // lose the foreign key. Include all local dependents in creation order.
    const affected = new Set(
      [...edit.tables.keys()].map((c) => tableKey(c.schemaName, c.tableName)),
    );
    for (const create of creates) {
      if (edit.tables.has(create)) continue;
      const definition = newTableDefinition
        .strip()
        .parse(parseNewTable(create).definition);
      if (
        !definition.columns.some(
          (c) =>
            c.references &&
            affected.has(tableKey(c.references.schema, c.references.table)),
        )
      )
        continue;
      edit.tables.set(create, { schema: create.schemaName, definition });
      affected.add(tableKey(create.schemaName, create.tableName));
    }
    const selected = creates.filter((c) => edit.tables.has(c));
    const targets = new Map(selected.map((c) => [c.id, c]));
    const rows = working.flatMap((row) => {
      if (row.op !== "insert" || !row.createdTable) return [];
      const table = targets.get(row.createdTable.id);
      return table ? [{ row, table }] : [];
    });
    const remove = new Set([
      ...targets.keys(),
      ...rows.map(({ row }) => row.id),
    ]);
    if (edit.schema) remove.add(edit.schema.change.id);
    batch.take(remove);
    const add = async (command: string, args: Record<string, unknown>) => {
      const result = await run(command, {
        ...base,
        local_changes: working,
        ...args,
      });
      await batch.record(result.changes as Calculated[]);
    };
    if (edit.schema?.name)
      await add("schema.create", { schema: edit.schema.name });
    const replacements = new Map<Proposal, Proposal>();
    for (const old of selected) {
      const next = edit.tables.get(old);
      if (!next) continue;
      const { name, description, columns, indexes } = next.definition;
      await add("table.create", {
        schema: next.schema,
        table: name,
        description,
        columns,
        ...(indexes && { indexes }),
      });
      const newTable = working.findLast(isNewTable);
      if (!newTable) throw new Error("Missing replacement table.");
      replacements.set(old, newTable);
    }
    for (const { row, table } of rows) {
      const next = replacements.get(table);
      if (!next) continue;
      const names = edit.columns.get(table);
      const cells = calculatedInsert.shape.after.parse(row.after);
      const values = Object.fromEntries(
        Object.entries(cells).flatMap(([name, value]) => {
          const current = names?.has(name) ? names.get(name) : name;
          return current ? [[current, value.text]] : [];
        }),
      );
      const { id, version, targetId } = next;
      await add("row.insert", {
        schema: next.schemaName,
        table: next.tableName,
        createdTable: { id, version, targetId },
        values,
      });
    }
  }
  let last: Result = { columns: [], rows: [], truncated: false };
  for (const step of steps) {
    try {
      if (step.kind === "read" || step.kind === "rows") {
        const result = await run(
          step.kind === "read" && !working.some(isNewTable)
            ? "data.query"
            : "data.execute",
          {
            ...base,
            query_id: input.query_id,
            sql: step.sql,
            local_changes: working,
            limit: input.limit,
          },
        );
        last = result as Result;
        if (step.kind === "rows")
          await batch.record(result.changes as Calculated[]);
        continue;
      }
      const commandInput: Record<string, unknown> = {
        ...base,
        local_changes: working,
        ...step.input,
        ...(reportsTarget.has(step.name) && { includeTargetId: true }),
        ...(step.name === "table.drop" && { includeTableIndexes: true }),
      };
      if (step.name === "index.drop")
        commandInput.table = await indexTable(
          String(step.input.schema),
          String(step.input.index),
        );
      const created = planCreatedEdit(
        step.name,
        commandInput,
        !!step.restrict,
        working.filter(isNewTable),
        working.filter(isNewSchema),
      );
      if (created) {
        await replaceCreations(created);
        last = { columns: [], rows: [], truncated: false };
        continue;
      }
      let result: Record<string, unknown>;
      try {
        result = await run(step.name, commandInput);
      } catch (error) {
        if (!(error instanceof CommandError) || step.name !== "table.alter")
          throw error;
        if (error.message === unchanged) continue;
        if (error.message !== narrowing) throw error;
        result = await run(step.name, { ...commandInput, retainValues: true });
      }
      const changes = result.changes as Calculated[];
      if (step.restrict && changes.some((c) => "tableName" in c))
        throw new CommandError(
          "sql_error",
          `cannot drop schema ${String(step.input.schema)} because other objects depend on it`,
          400,
          { sqlstate: "2BP01" },
        );
      await batch.record(changes);
      last = { columns: [], rows: [], truncated: false };
    } catch (error) {
      if (
        error instanceof CommandError &&
        placedCodes.has(error.code) &&
        !error.httpDetails?.statement_index
      )
        throw new CommandError(error.code, error.message, error.status, {
          ...error.httpDetails,
          statement_index: step.statement_index,
          line: step.line,
        });
      throw error;
    }
  }
  return {
    ...last,
    elapsed_ms: Date.now() - started,
    changes: batch.calculated,
    ...(batch.discards.length && { discards: batch.discards }),
  };
}
