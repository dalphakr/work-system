import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  externalMemberSqlRelations,
  queryExternalMemberSql,
} from "@work-system/db/external-metric-read";
import type { ExternalSession } from "@work-system/db/external-rdb";
import {
  quote,
  ReferencedRowChange,
  type ReplaySnapshot,
  relation,
  replayCreatedRowsOnScratch,
  UnsupportedRowPreview,
  withCreatedRowReplay,
} from "@work-system/db/row-preview";
import { sqlDdlPlan } from "@work-system/db/sql-ddl";
import { parseSqlStatements, SqlPolicyError } from "@work-system/db/sql-policy";
import {
  executeWriteSnapshot,
  writeTarget,
} from "@work-system/db/sql-update-preview";
import type { executeData } from "@work-system/protocol/data-execute";
import type { dataCommands } from "@work-system/protocol/rdb";
import type { calculatedChange } from "@work-system/protocol/row-edits";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { collectBranchChanges, externalBranch } from "./branch-changes.ts";
import { displayChanges } from "./branch-table-rows.ts";
import type { CachedDocumentRead } from "./document-result-cache.ts";
import { executeDdl } from "./execute-ddl.ts";
import {
  externalDetail,
  externalMembershipTarget,
  withExternalCatalogRead,
  withExternalSchemaRead,
} from "./external-rdb.ts";
import { copyExternalReadTable } from "./external-read-table.ts";
import { externalRowIdentity } from "./external-row-edits.ts";
import {
  checkExternalReferences,
  type ExternalIntent,
  type ExternalTable,
  externalEnumDDL,
  externalReplaySteps,
  externalScratch,
  inspectExternalTable,
  readOnlyExternal,
  scratchTarget,
  unsupportedExternalTable,
} from "./external-table-replay.ts";
import {
  type QueryRequests,
  type QueryRuntime,
  queryError,
  queryKey,
} from "./query.ts";
import { checkRowLimit } from "./row-change-limit.ts";
import type { RowOverlay } from "./row-edits.ts";

type QueryInput = z.output<typeof dataCommands.query.input>;
type ExecuteInput = z.output<typeof executeData.input>;

/** 08 DX-05 and DX-07. The SQL editor reads a member-added PostgreSQL RDB
 * through its stored connection in a read-only transaction. Only the
 * registration's selected schemas resolve, and DQ-12 checks every statement. */
export async function queryExternalSql(
  ctx: CommandContext,
  input: QueryInput & {
    branch: string;
    local_changes: unknown[];
    publishedPull?: { id: string; version: number };
    document?: true;
    cached?: CachedDocumentRead;
  },
  requests: QueryRequests,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  const db = await externalMembershipTarget(ctx, input.rdb, false);
  if (input.local_changes.length && !db.role)
    throw new CommandError("forbidden", "Join the database to edit it.", 403);
  const branchChanges = () =>
    input.branch === "original" && !input.local_changes.length
      ? Promise.resolve([])
      : collectBranchChanges(input, ctx, "read", db.id);
  const changes = await branchChanges();
  // Tables whose rows this branch changed are read from a copy with those
  // changes. Other tables are read from the original.
  const changedTables = new Set(
    changes.flatMap((c) =>
      c.rdbId === db.id && "tableName" in c && c.tableName
        ? [tableKey({ schema: c.schemaName, table: c.tableName })]
        : [],
    ),
  );
  const read = await requests.run(queryKey(ctx, input.query_id), (signal) =>
    withExternalCatalogRead(
      ctx,
      db.id,
      async (session, schemas) => {
        try {
          const execute = async () => {
            const relations = changedTables.size
              ? await externalMemberSqlRelations(
                  session.tx,
                  schemas,
                  input.sql,
                  signal,
                )
              : { tables: [], views: [] };
            if (relations.tables.some((r) => changedTables.has(tableKey(r))))
              return await queryBranchCopy(
                ctx,
                runtime,
                overlay,
                { session, schemas, signal },
                { input, rdb: db.id, relations, changedTables, changes },
              );
            return await queryExternalMemberSql(
              session.tx,
              schemas,
              input.sql,
              input.limit,
              signal,
            );
          };
          if (input.cached && !input.local_changes.length) {
            return await input.cached.cache.readExternal(
              createHash("sha256")
                .update(JSON.stringify([input.cached.key, changes]))
                .digest("hex"),
              input.cached.fresh,
              session.tx,
              signal,
              execute,
            );
          }
          return await execute();
        } catch (error) {
          signal.throwIfAborted();
          throw sqlError(error);
        }
      },
      {
        queryTimeoutSeconds: 35,
        statementTimeoutMs: 30000,
        signal,
        repeatableRead: true,
        document: input.document,
      },
    ),
  );
  if (!isDeepStrictEqual(changes, await branchChanges()))
    throw new CommandError(
      "conflict",
      "The data branch changed. Run the query again.",
      409,
    );
  return read;
}

const tableKey = (r: { schema: string; table: string }) =>
  JSON.stringify([r.schema, r.table]);

// DV-09. A table the branch didn't change is copied for a read up to the row
// limit of a branch.
const copiedRowLimit = 10000;

/**
 * A read of a table this branch changed runs on one isolated copy of every
 * table the SQL reads, all taken from the read's one snapshot of the
 * original. A table the branch changed holds the original rows with the
 * branch's row changes replayed. The views the SQL reads are recreated from
 * their definitions over the copies, and the SQL passes the same checks there
 * as on the original.
 */
async function queryBranchCopy(
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  {
    session,
    schemas,
    signal,
  }: { session: ExternalSession; schemas: string[]; signal: AbortSignal },
  {
    input,
    rdb,
    relations,
    changedTables,
    changes,
  }: {
    input: QueryInput;
    rdb: string;
    relations: Awaited<ReturnType<typeof externalMemberSqlRelations>>;
    changedTables: ReadonlySet<string>;
    changes: Awaited<ReturnType<typeof collectBranchChanges>>;
  },
) {
  if (!runtime || runtime.workspaceId !== ctx.actor.workspaceId || !overlay)
    throw new CommandError(
      "rdb_unavailable",
      "The isolated row writer is unavailable.",
      503,
    );
  if (relations.tables.some((r) => r.materialized))
    throw new CommandError(
      "invalid_input",
      "On an external database, SQL that reads a table this branch changed can't read materialized views.",
    );
  const copies: {
    target: { schema: string; table: string };
    table: ExternalTable;
    steps: ReturnType<typeof externalReplaySteps>;
  }[] = [];
  for (const { schema, table: name } of relations.tables) {
    const target = { schema, table: name };
    if (!changedTables.has(tableKey(target))) continue;
    const table = await inspectExternalTable(session, target, signal, "read");
    copies.push({
      target,
      table,
      steps: externalReplaySteps(changes, rdb, target, table),
    });
  }
  const views: {
    schema: string;
    table: string;
    relationOid: number;
    definition: string;
  }[] = [];
  // Deparse qualified names independently of the last inspected table.
  await session.tx`set local search_path = pg_catalog`.signal(signal);
  for (const view of relations.views) {
    const [row] = await session.tx<{ definition: string | null }[]>`
      select pg_catalog.pg_get_viewdef(${view.relationOid}::oid) as definition`.signal(
      signal,
    );
    if (!row?.definition) throw unsupportedExternalTable();
    views.push({ ...view, definition: row.definition });
  }
  const [first, ...others] = copies;
  if (!first) throw unsupportedExternalTable();
  return runtime.pool.withProductViewer(
    { db: ctx.db, actor: ctx.actor, sessionId: currentRequest().sessionId },
    ctx.pluginSqlView ?? "member",
    (source) =>
      withCreatedRowReplay(
        source,
        overlay,
        first.target,
        {},
        first.steps,
        async (source, scratch, values, replay) => {
          const schemasCreated = new Set([scratchTarget.schema]);
          const enumsCreated = new Set<string>();
          const createSchema = async (schema: string) => {
            if (schemasCreated.has(schema)) return;
            await scratch
              .unsafe(`create schema if not exists ${quote(schema)}`)
              .signal(signal);
            schemasCreated.add(schema);
          };
          for (const { target, table } of copies) {
            await createSchema(target.schema);
            // Tables of one schema may share an enum type, created once.
            const enums = table.enums.filter(
              (e) => !enumsCreated.has(tableKey({ ...target, table: e.name })),
            );
            for (const e of enums)
              enumsCreated.add(tableKey({ ...target, table: e.name }));
            await externalScratch(
              session,
              { ...table, enums },
              target,
              signal,
              target,
            )(source, scratch, values, replay);
          }
          for (const target of relations.tables) {
            if (changedTables.has(tableKey(target))) continue;
            await createSchema(target.schema);
            await copyExternalReadTable(
              session,
              scratch,
              target,
              signal,
              copiedRowLimit,
              async (schema, name, labels) => {
                const key = tableKey({ schema, table: name });
                if (enumsCreated.has(key)) return;
                await createSchema(schema);
                await scratch
                  .unsafe(externalEnumDDL({ name, labels }, schema))
                  .signal(signal);
                enumsCreated.add(key);
              },
            );
          }
          for (const { target, steps } of others)
            if (steps.length)
              await replayCreatedRowsOnScratch(
                scratch,
                target,
                {},
                steps,
                async () => undefined,
                signal,
                undefined,
                true,
              );
          for (const view of views) {
            await createSchema(view.schema);
            await scratch
              .unsafe(`create view ${relation(view)} as ${view.definition}`)
              .signal(signal)
              .catch(() => {
                signal.throwIfAborted();
                throw unsupportedExternalTable();
              });
          }
          return { copiedOriginal: true };
        },
        async ({ scratch }) => {
          // The SQL runs only as the isolated PG's sandbox writer.
          const [role] =
            await scratch`select session_user as login,current_user as role`.signal(
              signal,
            );
          if (role?.login !== "ws_sql_sandbox" || role.role !== "ws_sql_writer")
            throw new UnsupportedRowPreview();
          return queryExternalMemberSql(
            scratch,
            schemas,
            input.sql,
            input.limit,
            signal,
          );
        },
      ),
    { signal },
  );
}

/** 08 DE-09 on a member-added PostgreSQL RDB. The batch runs only on an
 * isolated copy of its table that holds every original row the connection can
 * read and this branch's row changes. The external original is only read.
 * DDL runs through the Structure view's commands, which calculate external
 * structure changes the same way. */
export async function executeExternalSql(
  registry: Registry,
  ctx: CommandContext,
  input: ExecuteInput,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  const resolve = () =>
    externalBranch(
      ctx,
      { ...input, local_changes: input.local_changes ?? [] },
      runtime,
      "write",
    );
  const { rdb, changes } = await resolve();
  const ddl = await sqlDdlPlan(input.sql).catch((error) => {
    throw queryError(error);
  });
  if (ddl) {
    const result = await executeDdl(
      registry,
      ctx,
      input,
      ddl,
      (schema, index) =>
        withExternalSchemaRead(ctx, { rdb, schema }, async ({ tx }) => {
          const [row] = await tx<{ table: string }[]>`
            select t.relname::text as table
              from pg_catalog.pg_index x
              join pg_catalog.pg_class i on i.oid = x.indexrelid
              join pg_catalog.pg_class t on t.oid = x.indrelid
              join pg_catalog.pg_namespace n on n.oid = i.relnamespace
             where n.nspname = ${schema} and i.relname = ${index}`;
          return row?.table;
        }),
    );
    if (!isDeepStrictEqual(changes, (await resolve()).changes))
      throw new CommandError(
        "conflict",
        "The data branch changed. Run the query again.",
        409,
      );
    return result;
  }
  const written = await writeTarget(input.sql);
  if (!written) throw notAllowed();
  const { target } = written;
  const { included_schemas } = await externalDetail(ctx, rdb);
  if (!included_schemas.includes(target.schema)) throw notAllowed();
  const privileges = await requiredPrivileges(input.sql);
  const { marks, applied } = displayChanges();
  const result = await withExternalSqlCopy(
    ctx,
    runtime,
    overlay,
    {
      queryId: input.query_id,
      rdb,
      target,
      changes,
      intent: privileges.intent,
      applied,
    },
    (snapshot, { session, table }, signal) =>
      calculate(
        snapshot,
        { session, table, marks },
        { input, rdb, target, privileges },
        signal,
      ),
  );
  if (!isDeepStrictEqual(changes, (await resolve()).changes))
    throw new CommandError(
      "conflict",
      "The data branch changed. Run the query again.",
      409,
    );
  checkRowLimit(changes, result.changes);
  return result;
}

/**
 * Runs work on an isolated copy of one external table: every original row the
 * connection can read, with this branch's row changes replayed. The copy takes
 * the table's own schema and name because the SQL names them. The work runs
 * under the query's ID so data.cancel stops it.
 */
function withExternalSqlCopy<T>(
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  {
    queryId,
    rdb,
    target,
    changes,
    intent,
    applied,
  }: {
    queryId: string;
    rdb: string;
    target: { schema: string; table: string };
    changes: Awaited<ReturnType<typeof collectBranchChanges>>;
    intent: ExternalIntent;
    applied?: ReturnType<typeof displayChanges>["applied"];
  },
  work: (
    snapshot: ReplaySnapshot,
    external: { session: ExternalSession; table: ExternalTable },
    signal: AbortSignal,
  ) => Promise<T>,
) {
  if (!runtime || runtime.workspaceId !== ctx.actor.workspaceId || !overlay)
    throw new CommandError(
      "rdb_unavailable",
      "The isolated row writer is unavailable.",
      503,
    );
  return runtime.run(queryKey(ctx, queryId), (signal) =>
    withExternalSchemaRead(ctx, { rdb, schema: target.schema }, (session) =>
      inspectExternalTable(session, target, signal, intent)
        .then((table) =>
          runtime.pool.withProductViewer(
            {
              db: ctx.db,
              actor: ctx.actor,
              sessionId: currentRequest().sessionId,
            },
            "member",
            (source) =>
              withCreatedRowReplay(
                source,
                overlay,
                target,
                {},
                externalReplaySteps(changes, rdb, target, table),
                async (source, scratch, values, replay) => {
                  // The SQL names the original table, so the copy takes its
                  // schema and name.
                  if (target.schema !== scratchTarget.schema)
                    await scratch
                      .unsafe(
                        `create schema if not exists ${quote(target.schema)}`,
                      )
                      .signal(signal);
                  return externalScratch(
                    session,
                    table,
                    target,
                    signal,
                    target,
                  )(source, scratch, values, replay);
                },
                (snapshot) => work(snapshot, { session, table }, signal),
                applied,
              ),
            { signal },
          ),
        )
        .catch((error: unknown) => {
          // Errors that leave this callback unmapped read as an unreachable RDB.
          signal.throwIfAborted();
          throw sqlError(error);
        }),
    ),
  );
}

const notAllowed = () =>
  new CommandError(
    "invalid_input",
    "This statement isn't allowed in Work System.",
    400,
    { statement_index: 1, line: 1 },
  );

function sqlError(error: unknown) {
  // The SQL editor shows a refused statement in its result. A 403 would read
  // as lost access to the database.
  if (error instanceof CommandError && error.code === "read_only")
    return new CommandError("read_only", error.message, 400);
  if (error instanceof CommandError) return error;
  if (error instanceof SqlPolicyError) return queryError(error);
  if (error instanceof ReferencedRowChange)
    return new CommandError("conflict", error.message, 409);
  if (error instanceof UnsupportedRowPreview) return unsupportedExternalTable();
  if (error instanceof Error && "code" in error && error.code === "57014")
    return new CommandError(
      "query_timeout",
      "Query timed out after 30 seconds.",
      408,
    );
  return error;
}

// The connection account must hold every privilege the batch uses (DX-05).
// TRUNCATE is recorded as deleted rows, so it needs DELETE to be applied.
async function requiredPrivileges(sql: string) {
  const needed = new Set<"insert" | "update" | "delete">();
  for (const { stmt } of await parseSqlStatements(sql)) {
    if (!stmt) continue;
    if ("InsertStmt" in stmt) needed.add("insert");
    if ("UpdateStmt" in stmt) needed.add("update");
    if ("DeleteStmt" in stmt || "TruncateStmt" in stmt) needed.add("delete");
  }
  const [intent = "update"] = needed;
  return { intent, needed };
}

async function calculate(
  snapshot: ReplaySnapshot,
  {
    session,
    table,
    marks,
  }: {
    session: ExternalSession;
    table: ExternalTable;
    marks: ReturnType<typeof displayChanges>["marks"];
  },
  {
    input,
    rdb,
    target,
    privileges,
  }: {
    input: ExecuteInput;
    rdb: string;
    target: { schema: string; table: string };
    privileges: Awaited<ReturnType<typeof requiredPrivileges>>;
  },
  signal: AbortSignal,
) {
  if (snapshot.replayConflicts.length)
    throw new CommandError("conflict", "The branch rows have changed.", 409);
  for (const privilege of privileges.needed) {
    const [allowed] = await session.tx<{ ok: boolean }[]>`
      select pg_catalog.has_table_privilege(${table.oid}::oid,${privilege}) ok`.signal(
      signal,
    );
    if (!allowed?.ok) throw readOnlyExternal();
  }
  // Columns the connection can't write stay out of the batch's assignments.
  const columnPrivileges = await session.tx<
    { name: string; update: boolean; insert: boolean }[]
  >`select a.attname::text as name,
      pg_catalog.has_column_privilege(a.attrelid,a.attnum,'UPDATE') as update,
      pg_catalog.has_column_privilege(a.attrelid,a.attnum,'INSERT') as insert
    from pg_catalog.pg_attribute a where a.attrelid=${table.oid}::oid and a.attnum>0 and not a.attisdropped`.signal(
    signal,
  );
  const blocked = {
    update: new Set(
      columnPrivileges.filter((c) => !c.update).map((c) => c.name),
    ),
    insert: new Set(
      columnPrivileges.filter((c) => !c.insert).map((c) => c.name),
    ),
  };
  // Rows the replay left, read before the batch runs. UPDATE never assigns
  // the key, so a changed row's key finds the replayed row it started from.
  const replayed = [...marks.values()].filter((mark) => !mark.deleted);
  const replayedRows = replayed.length
    ? await snapshot.scratch
        .unsafe<{ tid: string; row: Record<string, string | null> }[]>(
          "select ctid::pg_catalog.text as tid,(select pg_catalog.row_to_json(x) from (select " +
            snapshot.columns
              .map(
                (c) => `${quote(c.name)}::pg_catalog.text as ${quote(c.name)}`,
              )
              .join(",") +
            ") x) as row from " +
            relation(target) +
            " where ctid::pg_catalog.text = any($1::pg_catalog.text[])",
          [replayed.map((mark) => mark.tid)],
        )
        .signal(signal)
    : [];
  const { result, changed, columns, key, primaryKey } =
    await executeWriteSnapshot(
      snapshot,
      target,
      input.sql,
      signal,
      input.limit,
      blocked,
    );
  if (changed.length > 10000)
    throw new CommandError(
      "too_many_changes",
      "Data changes are limited to 10,000 rows per branch.",
    );
  const keyText = (row: Record<string, string | null>) =>
    JSON.stringify(key.columns.map((c) => row[c.name] ?? null));
  const tidByKey = new Map(
    replayedRows.map(({ tid, row }) => [keyText(row), tid]),
  );
  const cells = (row: Record<string, string | null>) =>
    Object.fromEntries(
      columns.map((c) => [c.name, { type: c.type, text: row[c.name] ?? null }]),
    );
  const common = {
    rdbId: rdb,
    branch: input.branch,
    schemaName: target.schema,
    tableName: target.table,
    relationOid: Number(table.oid),
    structureReadAt: table.observed.toISOString(),
  };
  const identity = (row: Record<string, string | null>) => {
    const { lifetime, ...id } = externalRowIdentity(
      rdb,
      table.oid,
      snapshot,
      marks,
      tidByKey.get(keyText(row)) ?? "",
      cells(row),
    );
    if (snapshot.blocked.has(lifetime))
      throw new CommandError("conflict", "The branch rows have changed.", 409);
    return id;
  };
  const deletes: z.infer<typeof calculatedChange>[] = [];
  const updates: z.infer<typeof calculatedChange>[] = [];
  const inserts: z.infer<typeof calculatedChange>[] = [];
  for (const row of changed) {
    signal.throwIfAborted();
    const before = cells(row.before);
    const after = cells(row.after);
    await checkExternalReferences(
      session,
      table,
      row.inserted ? null : row.before,
      row.deleted ? null : row.after,
      signal,
    );
    if (row.inserted) {
      const newValues = key.columns.map(
        (c) => after[c.name] ?? { type: c.type, text: null },
      );
      inserts.push({
        op: "insert",
        ...common,
        after,
        primaryKey,
        // A unique key with a NULL doesn't identify the row.
        ...(newValues.every((v) => v.text !== null) && {
          rowKey: { ...key, newValues },
        }),
      });
      continue;
    }
    const oldValues = key.columns.map((c) => ({
      type: c.type,
      text: before[c.name]?.text ?? null,
    }));
    if (row.deleted) {
      deletes.push({
        op: "delete",
        ...common,
        ...identity(row.before),
        before,
        rowKey: { ...key, oldValues },
      });
      continue;
    }
    updates.push({
      op: "update",
      ...common,
      ...identity(row.before),
      before,
      after: Object.fromEntries(
        Object.entries(after).filter(
          ([n, cell]) => before[n]?.text !== cell.text,
        ),
      ),
      rowKey: { ...key, oldValues, newValues: oldValues },
    });
  }
  return { ...result, changes: [...deletes, ...updates, ...inserts] };
}
