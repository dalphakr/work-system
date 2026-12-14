import { isDeepStrictEqual } from "node:util";
import { lockOriginalUpdateSource } from "@work-system/db/original-row-edits";
import {
  findStagedReferences,
  quote,
  relation,
  UnsupportedRowPreview,
  withRowReplay,
} from "@work-system/db/row-preview";
import { sqlDdlPlan } from "@work-system/db/sql-ddl";
import {
  executeWriteSnapshot,
  writeTarget,
} from "@work-system/db/sql-update-preview";
import {
  type ApprovedColumnAdd,
  replayColumnAdds,
} from "@work-system/db/table-column-add";
import { executeData } from "@work-system/protocol/data-execute";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import type { calculatedChange } from "@work-system/protocol/row-edits";
import { editsSchema } from "@work-system/protocol/schema-edit";
import { recordedColumnAdd } from "@work-system/protocol/table-column-add";
import { recordedTableIndex } from "@work-system/protocol/table-index";
import type { z } from "zod";
import { CommandError, type Registry } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { isNewTable } from "../projects/data-pull-table-create.ts";
import { branchChanges } from "./branch-changes.ts";
import { branchRowReplay } from "./branch-row-replay.ts";
import {
  branchReplaySets,
  branchRowKeyToSource,
  hasStaleTableIndex,
  type OwnTableProjection,
  onBranchColumns,
  ownTable,
  prepareBranchReplay,
  resolveBranchTarget,
  sourceCellsToBranch,
} from "./branch-table-projection.ts";
import {
  buildReplayTimeline,
  verifyBranchAddBackfills,
} from "./column-backfill.ts";
import { readCreatedTables } from "./created-table-query.ts";
import {
  type CascadeRoot,
  executeDdl,
  insertIntoCreatedTable,
  recordWithCascades,
} from "./execute-ddl.ts";
import { executeExternalSql } from "./external-sql.ts";
import {
  incomingBranchState,
  outgoingBranchState,
} from "./incoming-branch-rows.ts";
import { type QueryRuntime, queryError, queryKey } from "./query.ts";
import { executeCalculationProof } from "./recording-moves.ts";
import { checkRowLimit } from "./row-change-limit.ts";
import type { RowOverlay } from "./row-edits.ts";
import { columnError } from "./table-column-add.ts";

export function registerDataExecute(
  registry: Registry,
  current: () => QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  sqlAvailable: () => Promise<boolean>,
) {
  registry.register(executeData, async (input, ctx) => {
    if (ctx.pluginSqlView)
      throw new CommandError(
        "forbidden",
        "Plugins cannot execute database changes.",
        403,
      );
    const runtime = current();
    const proved = <T extends { changes: readonly Record<string, unknown>[] }>(
      result: T,
    ) => {
      const runId = input.recordingRunId;
      if (!runId || !result.changes.some((change) => change.op === "structure"))
        return result;
      return {
        ...result,
        calculationProofs: result.changes.map((change) =>
          change.op === "structure"
            ? executeCalculationProof(ctx, runId, input.branch, change)
            : null,
        ),
      };
    };
    if (input.rdb !== "workspace" && input.rdb !== ctx.actor.workspaceId)
      return proved(
        await executeExternalSql(registry, ctx, input, runtime, overlay),
      );
    const resolve = () =>
      branchChanges(
        { ...input, local_changes: input.local_changes ?? [] },
        ctx,
        runtime,
        "write",
      );
    const changes = await resolve();
    // 08 DE-09. DDL runs through the Structure view's commands, statement by
    // statement, and those commands report their own setup and access errors.
    const ddl = await sqlDdlPlan(input.sql).catch((e) => {
      throw queryError(e);
    });
    if (ddl) {
      const result = await executeDdl(registry, ctx, input, ddl);
      if (!isDeepStrictEqual(changes, await resolve()))
        throw new CommandError(
          "conflict",
          "The data branch changed. Run the query again.",
          409,
        );
      return proved(result);
    }
    // Rows added to a table this branch creates have no original to copy.
    if (changes.some(isNewTable)) {
      const write = await writeTarget(input.sql).catch(() => undefined);
      const read = async (sql: string, forInsert: boolean) => {
        if (!runtime || !overlay)
          throw new CommandError(
            "rdb_unavailable",
            "The isolated reader is unavailable.",
            503,
          );
        return readCreatedTables(
          ctx,
          runtime,
          overlay,
          changes,
          input.branch,
          input.query_id,
          sql,
          input.limit,
          forInsert,
        );
      };
      if (!write) return { ...(await read(input.sql, false)), changes: [] };
      const created =
        write &&
        (await insertIntoCreatedTable(
          registry,
          ctx,
          input,
          changes,
          write.target,
          (sql) => read(sql, true),
        ));
      if (created) return created;
    }
    if (!runtime || !overlay) {
      if (!(await sqlAvailable()))
        throw new CommandError(
          "sql_setup_required",
          "Database roles are required to run SQL or change the schema.",
          503,
        );
      throw new CommandError(
        "rdb_unavailable",
        "The isolated row writer is unavailable.",
        503,
      );
    }
    try {
      const { output, roots, wholeTable } = await runtime.run(
        queryKey(ctx, input.query_id),
        async (signal) => {
          const write = await writeTarget(input.sql);
          if (!write)
            throw new CommandError(
              "invalid_input",
              "This statement isn't allowed in Work System.",
              400,
              { statement_index: 1, line: 1 },
            );
          const { target, literals } = write;
          const rdb = ctx.actor.workspaceId;
          // Align with branchChanges("write"): a branch with a pending schema
          // rename or drop rejects SQL writes targeting either the old or new
          // schema name so calculation and device recording never diverge.
          if (editsSchema(changes, rdb, target.schema))
            throw new CommandError(
              "conflict",
              "This branch renames or deletes the schema.",
              409,
            );
          let own: OwnTableProjection | undefined;
          let targetOid: number | undefined;
          if (changes.some((c) => c.op === "structure" && c.rdbId === rdb)) {
            const rel = await resolveBranchTarget(ctx, changes, rdb, target);
            if (rel.kind !== "r") throw new UnsupportedRowPreview();
            const projected = ownTable(changes, rdb, target, rel);
            if (projected.retyped)
              throw new CommandError(
                "conflict",
                "Existing rows can be edited or deleted after these table changes are applied.",
                409,
              );
            if (projected.moved || projected.reshaped) {
              if (hasStaleTableIndex(changes, rdb, target, rel.oid))
                throw new CommandError(
                  "conflict",
                  "The table has changed.",
                  409,
                );
              own = projected;
              targetOid = rel.oid;
            }
          }
          const sourceTarget = own ? own.source : target;
          const adds: (ApprovedColumnAdd & { seq: number })[] = [];
          const indexOids = new Set<number>();
          const related = own
            ? []
            : changes.filter(
                (c) =>
                  "schemaName" in c &&
                  c.schemaName === target.schema &&
                  c.tableName === target.table,
              );
          if (!own) {
            for (const c of related) {
              if (c.op !== "structure") continue;
              const parsed = recordedColumnAdd.safeParse(c);
              if (parsed.success) {
                adds.push({ ...parsed.data, seq: c.seq });
                continue;
              }
              const indexEdit = recordedTableIndex.safeParse(c);
              if (indexEdit.success) {
                indexOids.add(indexEdit.data.before.relationOid);
                continue;
              }
              throw new UnsupportedRowPreview();
            }
          }
          const rowChanges = own ? own.rows : related.filter(isRowChange);
          const sets = own ? branchReplaySets(own) : undefined;
          const added =
            sets?.added ?? new Set(adds.map((c) => c.after.column.name));
          // A column added with a default starts at a value only the private
          // copy evaluates, so the copy's value stands in for the original's.
          const defaulted =
            sets?.defaulted ??
            new Set(
              adds
                .filter((c) => c.after.column.defaultValue)
                .map((c) => c.after.column.name),
            );
          const replay = await branchRowReplay(
            ctx,
            targetOid !== undefined
              ? { ...sourceTarget, relationOid: targetOid }
              : sourceTarget,
            rowChanges,
            undefined,
            added,
            sets?.dropped,
            defaulted,
          );
          if (replay.conflicts.length)
            throw new CommandError(
              "conflict",
              "The branch rows have changed.",
              409,
            );
          const steps = own
            ? onBranchColumns(replay.steps, own.dropped, own.finals)
            : replay.steps;
          const literalColumns = own
            ? [...literals.keys()].map((n) => own.originals.get(n) ?? n)
            : [...literals.keys()];
          const verifiedBackfills = own
            ? own.rawAdds.length
              ? await verifyBranchAddBackfills(
                  ctx,
                  own.source,
                  own.rawAdds,
                  replay.branchStates,
                  "preview",
                )
              : undefined
            : await verifyBranchAddBackfills(
                ctx,
                target,
                adds,
                replay.branchStates,
                "preview",
              );
          const outgoingBranchRows = await outgoingBranchState(
            ctx,
            targetOid !== undefined
              ? { ...sourceTarget, relationOid: targetOid }
              : sourceTarget,
            changes,
            { runtime, overlay },
          );
          // P-284 2a. A deleted row may be referenced by rows of other tables
          // on this branch, including tables the branch created.
          const incomingState = await incomingBranchState(
            ctx,
            targetOid !== undefined
              ? { ...sourceTarget, relationOid: targetOid }
              : sourceTarget,
            changes,
          );
          const viewer = {
            db: ctx.db,
            actor: ctx.actor,
            sessionId: currentRequest().sessionId,
          };
          const result = await runtime.pool.withProductViewer(
            viewer,
            "member",
            (conn) => {
              const replayAdds = (
                scratch: Parameters<typeof replayColumnAdds>[1],
                batch: readonly (typeof adds)[number][],
              ) =>
                replayColumnAdds(conn, scratch, target, batch, true, {
                  enforceReferences: true,
                  replay: replay.steps,
                  literals,
                  backfills: verifiedBackfills,
                  outgoingBranchRows,
                });
              const timeline = buildReplayTimeline(
                adds,
                rowChanges,
                replay.steps,
                replayAdds,
              );
              return withRowReplay(
                conn,
                overlay,
                sourceTarget,
                {},
                steps,
                async (snapshot) => {
                  if (snapshot.replayConflicts.length)
                    throw new CommandError(
                      "conflict",
                      "The branch rows have changed.",
                      409,
                    );
                  if (
                    [...indexOids].some((oid) => oid !== Number(snapshot.oid))
                  )
                    throw new CommandError(
                      "conflict",
                      "The table has changed.",
                      409,
                    );
                  if (own && own.source.table !== target.table)
                    await snapshot.scratch
                      .unsafe(
                        `alter table ${relation(own.source)} rename to ${quote(target.table)}`,
                      )
                      .signal(signal);
                  // withRowReplay proves every physical FK and installs its viewer check
                  // on the copy. Only literal assignments supplied to that check are writable.
                  const columnRules = await conn<
                    { name: string; update: boolean; insert: boolean }[]
                  >`select a.attname as name,
                    (not pg_catalog.has_column_privilege('ws_sql_writer',a.attrelid,a.attnum,'UPDATE')
                      or (a.attname::text <> all(${literalColumns}::text[]) and exists(
                        select from pg_catalog.pg_constraint k where k.conrelid=a.attrelid and k.contype='f' and a.attnum=any(k.conkey)))) as update,
                    (not pg_catalog.has_column_privilege('ws_sql_writer',a.attrelid,a.attnum,'INSERT')
                      or (a.attname::text <> all(${literalColumns}::text[]) and exists(
                        select from pg_catalog.pg_constraint k where k.conrelid=a.attrelid and k.contype='f' and a.attnum=any(k.conkey)))) as insert
                  from pg_catalog.pg_attribute a where a.attrelid=${snapshot.oid}::oid and a.attnum>0 and not a.attisdropped`.signal(
                    signal,
                  );
                  const branchName = (n: string) =>
                    own ? (own.finals.get(n) ?? n) : n;
                  const blocked = {
                    update: new Set(
                      columnRules
                        .filter((c) => c.update)
                        .map((c) => branchName(c.name)),
                    ),
                    insert: new Set(
                      columnRules
                        .filter((c) => c.insert)
                        .map((c) => branchName(c.name)),
                    ),
                  };
                  for (const add of own ? own.rawAdds : adds) {
                    if (
                      add.after.column.references &&
                      !literals.has(add.after.column.name)
                    ) {
                      blocked.update.add(add.after.column.name);
                      blocked.insert.add(add.after.column.name);
                    }
                  }
                  const { result, changed, columns, key, primaryKey } =
                    await executeWriteSnapshot(
                      snapshot,
                      target,
                      input.sql,
                      signal,
                      input.limit,
                      blocked,
                      { moveKeys: true },
                    );
                  if (changed.length > 10000)
                    throw new CommandError(
                      "too_many_changes",
                      "Data changes are limited to 10,000 rows per branch.",
                    );
                  const cells = (row: Record<string, string | null>) =>
                    Object.fromEntries(
                      columns.map((c) => [
                        c.name,
                        { type: c.type, text: row[c.name] ?? null },
                      ]),
                    );
                  const table = {
                    rdbId: ctx.actor.workspaceId,
                    branch: input.branch,
                    schemaName: target.schema,
                    tableName: target.table,
                    relationOid: Number(snapshot.oid),
                    structureReadAt: snapshot.observed.toISOString(),
                  };
                  // DV-08/DV-21: an updated or deleted row is recorded with
                  // the key and values the branch held before the SQL ran.
                  const witnessed = async (
                    before: ReturnType<typeof cells>,
                  ) => {
                    const oldValues = key.columns.map((c) => ({
                      type: c.type,
                      text: before[c.name]?.text ?? null,
                    }));
                    const rowKey = { ...key, oldValues };
                    const witnessKey = { ...rowKey, newValues: oldValues };
                    const sourceKey = own
                      ? branchRowKeyToSource(witnessKey, own.originals)
                      : witnessKey;
                    const witness = await replay.observe(
                      sourceKey,
                      Number(snapshot.oid),
                    );
                    const witnessBefore = own
                      ? sourceCellsToBranch(
                          witness.before,
                          own.dropped,
                          own.finals,
                        )
                      : witness.before;
                    if (
                      !snapshot.columns.every((c) =>
                        isDeepStrictEqual(
                          witnessBefore[c.name] ??
                            (defaulted.has(c.name)
                              ? before[c.name]
                              : added.has(c.name)
                                ? { type: c.type, text: null }
                                : undefined),
                          before[c.name],
                        ),
                      )
                    )
                      throw new CommandError(
                        "conflict",
                        "The original row changed during SQL preview.",
                        409,
                      );
                    return {
                      oldValues,
                      originalRowId: witness.originalRowId,
                      insertChangeId: witness.insertChangeId,
                    };
                  };
                  const deletes: z.infer<typeof calculatedChange>[] = [];
                  const updates: z.infer<typeof calculatedChange>[] = [];
                  const inserts: z.infer<typeof calculatedChange>[] = [];
                  const roots: CascadeRoot[] = [];
                  const rootTable = {
                    ...target,
                    relationOid: Number(snapshot.oid),
                  };
                  for (const row of changed) {
                    signal.throwIfAborted();
                    const before = cells(row.before);
                    const after = cells(row.after);
                    if (row.inserted) {
                      const newValues = key.columns.map(
                        (c) => after[c.name] ?? { type: c.type, text: null },
                      );
                      inserts.push({
                        op: "insert",
                        ...table,
                        after,
                        primaryKey,
                        // A unique key with a NULL doesn't identify the row.
                        ...(newValues.every((v) => v.text !== null) && {
                          rowKey: { ...key, newValues },
                        }),
                      });
                      continue;
                    }
                    // P-284. Rows of other tables that refer to a deleted
                    // row, or to a key the batch changed, are calculated by
                    // the row command after the batch.
                    const old = new Map(Object.entries(row.before));
                    const keyChanged = (keyColumns: readonly string[]) =>
                      row.deleted ||
                      keyColumns.some((n) => row.before[n] !== row.after[n]);
                    const referenced = [
                      ...(await snapshot.referencesTo(
                        snapshot.incoming.filter((fk) =>
                          keyChanged(fk.keyColumns),
                        ),
                        old,
                      )),
                      ...(await findStagedReferences(
                        snapshot.scratch,
                        snapshot.columns,
                        incomingState.stagedIncoming,
                        old,
                        keyChanged,
                        signal,
                      )),
                    ];
                    const { oldValues, ...identity } = await witnessed(before);
                    if (row.deleted) {
                      const rowKey = { ...key, oldValues };
                      if (referenced.length)
                        roots.push({
                          table: rootTable,
                          before,
                          identity,
                          rowKey,
                        });
                      else
                        deletes.push({
                          op: "delete",
                          ...table,
                          ...identity,
                          before,
                          rowKey,
                        });
                      continue;
                    }
                    const updated = Object.fromEntries(
                      Object.entries(after).filter(
                        ([n, cell]) => before[n]?.text !== cell.text,
                      ),
                    );
                    if (referenced.length) {
                      roots.push({
                        table: rootTable,
                        before,
                        identity,
                        rowKey: { ...key, oldValues },
                        values: Object.fromEntries(
                          Object.entries(updated).map(([n, cell]) => [
                            n,
                            cell.text,
                          ]),
                        ),
                      });
                      continue;
                    }
                    // An UPDATE of the key moves the row to its new key.
                    const newValues = key.columns.map(
                      (c) => after[c.name] ?? { type: c.type, text: null },
                    );
                    updates.push({
                      op: "update",
                      ...table,
                      ...identity,
                      before,
                      after: updated,
                      rowKey: { ...key, oldValues, newValues },
                    });
                  }
                  const edits = [...deletes, ...updates, ...inserts];
                  checkRowLimit(changes, edits);
                  return {
                    output: { ...result, changes: edits },
                    roots,
                    wholeTable: { target, kinds: write.wholeTable },
                  };
                },
                undefined,
                own
                  ? {
                      ...prepareBranchReplay(conn, own, steps, signal, {
                        extraReferenceLiterals: literals,
                        enforceReferences: true,
                        backfills: verifiedBackfills,
                        rowChanges: own.rows,
                        outgoingBranchRows,
                        beforeCopy: (relationOid) =>
                          lockOriginalUpdateSource(
                            ctx.db,
                            {
                              workspaceId: ctx.actor.workspaceId,
                              rdbId: ctx.actor.workspaceId,
                              memberId: ctx.actor.memberId,
                            },
                            { ...sourceTarget, relationOid },
                          ),
                      }),
                      branchRows: incomingState.branchRows,
                    }
                  : {
                      referenceLiterals: literals,
                      beforeCopy: (relationOid) =>
                        lockOriginalUpdateSource(
                          ctx.db,
                          {
                            workspaceId: ctx.actor.workspaceId,
                            rdbId: ctx.actor.workspaceId,
                            memberId: ctx.actor.memberId,
                          },
                          { ...target, relationOid },
                        ),
                      ...(timeline
                        ? { timeline }
                        : adds.length
                          ? {
                              extendColumns: (scratch) =>
                                replayAdds(scratch, adds),
                            }
                          : {}),
                      ...(outgoingBranchRows.length
                        ? { outgoingBranchRows }
                        : {}),
                      branchRows: incomingState.branchRows,
                    },
              );
            },
            { signal },
          );
          signal.throwIfAborted();
          if (!isDeepStrictEqual(changes, await resolve()))
            throw new CommandError(
              "conflict",
              "The data branch changed. Run the query again.",
              409,
            );
          return result;
        },
      );
      const recorded = roots.length
        ? await recordWithCascades(registry, ctx, input, output.changes, roots)
        : output.changes;
      // 08 DE-09. A statement without WHERE, or TRUNCATE, changes every row
      // of its table. The Apply changes Dialog lists those rows on their own.
      return {
        ...output,
        changes: recorded.map((change) =>
          (change.op === "update" || change.op === "delete") &&
          wholeTable.kinds.has(change.op) &&
          change.schemaName === wholeTable.target.schema &&
          change.tableName === wholeTable.target.table
            ? { ...change, wholeTable: [change.op] }
            : change,
        ),
      };
    } catch (e) {
      const error = queryError(e);
      throw error instanceof CommandError ? error : columnError(error);
    }
  });
}
