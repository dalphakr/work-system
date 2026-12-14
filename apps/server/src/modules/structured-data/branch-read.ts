import {
  consumeMemberQuery,
  consumeReplayMetric,
} from "@work-system/db/consume-member-query";
import {
  type ReadRelation,
  withCheckedOrdinaryDdlRead,
} from "@work-system/db/ordinary-ddl-read";
import { relation, withRowReplay } from "@work-system/db/row-preview";
import { replayColumnAdds } from "@work-system/db/table-column-add";
import type { dataChange } from "@work-system/protocol/data-pulls";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { recordedColumnAdd } from "@work-system/protocol/table-column-add";
import { recordedTableIndex } from "@work-system/protocol/table-index";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { branchRowReplay } from "./branch-row-replay.ts";
import {
  buildReplayTimeline,
  verifyBranchAddBackfills,
} from "./column-backfill.ts";
import type { CachedDocumentRead } from "./document-result-cache.ts";
import type { QueryRuntime } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";
import { columnError } from "./table-column-add.ts";

export async function executeBranchRead(
  ctx: CommandContext,
  runtime: QueryRuntime,
  overlay: RowOverlay | undefined,
  changes: z.infer<typeof dataChange>[],
  sql: string,
  limit: number,
  signal: AbortSignal,
  cached?: CachedDocumentRead,
  wholeValueColumn?: number,
) {
  const rows = changes.filter(isRowChange);
  const adds: (z.infer<typeof recordedColumnAdd> & { seq: number })[] = [];
  const indexOidsByTable = new Map<string, Set<number>>();
  for (const c of changes) {
    if (c.op !== "structure") continue;
    const parsed = recordedColumnAdd.safeParse(c);
    if (parsed.success) {
      const { references: _, ...column } = parsed.data.after.column;
      adds.push({
        ...parsed.data,
        after: { ...parsed.data.after, column },
        seq: c.seq,
      });
      continue;
    }
    const indexEdit = recordedTableIndex.safeParse(c);
    if (indexEdit.success) {
      if (c.rdbId === ctx.actor.workspaceId) {
        const key = JSON.stringify([c.schemaName, c.tableName]);
        const oids = indexOidsByTable.get(key) ?? new Set<number>();
        oids.add(indexEdit.data.before.relationOid);
        indexOidsByTable.set(key, oids);
      }
      continue;
    }
    throw new CommandError(
      "invalid_input",
      "Cannot reproduce a structure change in this query.",
    );
  }
  const assertIndexOids = (
    schema: string,
    table: string,
    actualOid: number,
  ) => {
    const oids = indexOidsByTable.get(JSON.stringify([schema, table]));
    if (oids && [...oids].some((oid) => oid !== actualOid))
      throw new CommandError("conflict", "The table has changed.", 409);
  };
  const first = adds[0];
  const stagedTable = first && {
    schema: first.schemaName,
    table: first.tableName,
    relationOid: first.before.relationOid,
  };
  if (
    stagedTable &&
    adds.some(
      (c) =>
        c.schemaName !== stagedTable.schema ||
        c.tableName !== stagedTable.table ||
        c.before.relationOid !== stagedTable.relationOid,
    )
  )
    throw new CommandError(
      "invalid_input",
      "Choose a query on one staged table.",
    );
  const viewer = {
    db: ctx.db,
    actor: ctx.actor,
    sessionId: currentRequest().sessionId,
  };
  return runtime.pool.withProductViewer(
    viewer,
    ctx.pluginSqlView ?? "member",
    async (conn) => {
      const readTable = async (target: {
        schema: string;
        table: string;
        relationOid: number;
      }) => {
        if (!overlay)
          throw new CommandError(
            "invalid_input",
            "Branch changes require the isolated reader.",
          );
        const { steps, conflicts, branchStates } = await branchRowReplay(
          ctx,
          target,
          rows,
          undefined,
          new Set(adds.map((c) => c.after.column.name)),
          undefined,
          new Set(
            adds
              .filter((c) => c.after.column.defaultValue)
              .map((c) => c.after.column.name),
          ),
        );
        if (conflicts.length)
          throw new CommandError(
            "conflict",
            "The branch row has changed.",
            409,
          );
        const verifiedBackfills = await verifyBranchAddBackfills(
          ctx,
          target,
          adds,
          branchStates,
          "preview",
        ).catch((error: unknown) => {
          throw columnError(error);
        });
        const replayAdds = (
          scratch: Parameters<typeof replayColumnAdds>[1],
          batch: readonly (typeof adds)[number][],
        ) =>
          replayColumnAdds(conn, scratch, target, batch, true, {
            backfills: verifiedBackfills,
          }).catch((error: unknown) => {
            throw columnError(error);
          });
        const timeline = buildReplayTimeline(adds, rows, steps, replayAdds);
        return withRowReplay(
          conn,
          overlay,
          target,
          {},
          steps,
          async (snapshot) => {
            if (snapshot.replayConflicts.length)
              throw new CommandError(
                "conflict",
                "The branch row has changed.",
                409,
              );
            assertIndexOids(target.schema, target.table, Number(snapshot.oid));
            return consumeReplayMetric(
              snapshot.scratch,
              sql,
              limit,
              signal,
              wholeValueColumn,
              (resolved) => {
                if (
                  resolved.kind !== "r" ||
                  resolved.schema !== target.schema ||
                  resolved.table !== target.table
                )
                  throw new CommandError(
                    "invalid_input",
                    "Choose a query on one staged table.",
                  );
              },
            );
          },
          undefined,
          stagedTable
            ? timeline
              ? { timeline }
              : { extendColumns: (scratch) => replayAdds(scratch, adds) }
            : undefined,
        );
      };
      const read = async () => {
        // A proposed column only resolves after replay. withRowReplay checks the
        // original table on the signed lease; consumeReplayMetric proves the
        // submitted SQL against the resulting table as the restricted reader.
        if (stagedTable) return readTable(stagedTable);
        if (!rows.length && !indexOidsByTable.size)
          return consumeMemberQuery(
            conn,
            sql,
            limit,
            signal,
            true,
            wholeValueColumn,
          );
        const relations = new Map<number, ReadRelation>();
        return withCheckedOrdinaryDdlRead(
          conn,
          sql,
          async (_conn, _sql, statements) => {
            const targets = [...relations.values()];
            for (const t of targets)
              assertIndexOids(t.schema, t.table, t.relationOid);
            if (!rows.length)
              return consumeMemberQuery(
                conn,
                sql,
                limit,
                signal,
                true,
                wholeValueColumn,
              );
            if (statements.length !== 1)
              throw new CommandError("invalid_input", "Choose one query.");
            if (
              !targets.some((t) =>
                rows.some(
                  (c) => c.schemaName === t.schema && c.tableName === t.table,
                ),
              )
            )
              return consumeMemberQuery(
                conn,
                sql,
                limit,
                signal,
                true,
                wholeValueColumn,
              );
            const [target] = targets;
            if (
              !target ||
              targets.length !== 1 ||
              target.kind !== "r" ||
              !overlay
            )
              throw new CommandError(
                "invalid_input",
                "Branch row changes require a single base table and the isolated reader.",
              );
            return readTable(target);
          },
          (relation) => relations.set(relation.relationOid, relation),
        );
      };
      if (cached)
        return cached.cache.read(
          cached.key,
          cached.fresh,
          conn,
          stagedTable ? "select * from " + relation(stagedTable) : sql,
          signal,
          read,
        );
      return { ...(await read()), resultAt: new Date().toISOString() };
    },
    { signal },
  );
}
