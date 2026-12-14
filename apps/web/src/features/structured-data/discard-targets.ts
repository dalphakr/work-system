import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { pullCommands } from "@work-system/protocol/projects";
import {
  schemaCommands,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import { parsedRename } from "@work-system/protocol/table-rename";
import type { DataDiffProps } from "@work-system/ui/patterns/structured-data/data-diff";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { originalSchemaName, originalTableName } from "./branch-names";
import { findCreatedTable } from "./created-table";
import type { Change } from "./device-edits";
import { readEntitySnapshot } from "./entity-snapshot.ts";

/**
 * A branch-created table has no physical description until the merge.
 */
async function inOpenPull(
  command: ScreenProps["command"],
  issueId: string,
  rdb: string,
  key: { schema: string; table: string },
  signal: AbortSignal,
) {
  const { dataPull } = await command(
    pullCommands.list,
    { issueId, includeDataPull: true },
    signal,
  );
  if (!dataPull) return false;
  let cursor = 0;
  for (;;) {
    const page = await command(
      dataPullCommands.diff,
      {
        pullRequestId: dataPull.threadId,
        rdb,
        ...key,
        cursor,
        includeTableCreates: true as const,
      },
      signal,
    );
    if (findCreatedTable(page.changes, { rdb, ...key })) return true;
    if (page.nextCursor === null) return false;
    cursor = page.nextCursor;
  }
}

// Called after the RDB, source thread and current device registration are checked.
// `issueId` is the Issue whose branch holds the changes, when it isn't the original.
export async function canReadDiscardTargets(
  command: ScreenProps["command"],
  rdb: string,
  changes: readonly Change[],
  targets: readonly Pick<DataDiffProps, "target">[],
  signal: AbortSignal,
  issueId?: string,
) {
  const firstByTarget = new Map<string, Change>();
  for (const change of changes) {
    const first = firstByTarget.get(change.targetId);
    if (!first || change.seq < first.seq)
      firstByTarget.set(change.targetId, change);
  }
  for (const { target } of targets) {
    const first = firstByTarget.get(target.id);
    if (target.kind === "metric-view") {
      if (
        first?.op !== "metric_view" ||
        first.rdbId !== rdb ||
        first.name !== target.name
      )
        return false;
      continue;
    }
    if (target.kind === "entity") {
      const keys = new Map<string, { schema: string; table: string }>();
      for (const change of changes) {
        if (change.targetId !== target.id || change.op !== "entity") continue;
        for (const value of [change.before, change.after]) {
          if (value === null) continue;
          const { definition } = readEntitySnapshot(change.name, value);
          const { key_schema: schema, key_table: table } = definition;
          keys.set(JSON.stringify([schema, table]), { schema, table });
        }
      }
      if (keys.size === 0) return false;
      // A key table created on this branch is read through the change that creates it.
      for (const key of keys.values()) {
        if (findCreatedTable(changes, { rdb, ...key })) continue;
        try {
          await command(tableCommands.describe, { rdb, ...key }, signal);
        } catch (error) {
          const created =
            error instanceof CommandError &&
            error.status === 404 &&
            !!issueId &&
            (await inOpenPull(command, issueId, rdb, key, signal));
          if (!created) throw error;
        }
      }
      continue;
    }
    if (
      first?.op === "structure" &&
      first.before === null &&
      first.after !== null
    )
      continue;
    if (target.kind === "schema") {
      const { schemas } = await command(
        schemaCommands.list,
        { rdb: rdb },
        signal,
      );
      const originalSchema = originalSchemaName(changes, rdb, target.name);
      if (!schemas.some((s) => s.name === originalSchema)) return false;
      continue;
    }
    const original = originalTableName(changes, rdb, {
      schema: target.schemaName ?? "",
      table: target.name,
    });
    const schema = originalSchemaName(changes, rdb, target.schemaName ?? "");
    const rename = first && parsedRename(first);
    let table = original.table;
    if (rename) {
      const { tables } = await command(
        tableCommands.list,
        { rdb, schema },
        signal,
      );
      const physical = tables.find(
        (entry) => entry.oid === rename.before.relationOid,
      );
      if (!physical) return false;
      table = physical.name;
    }
    await command(
      tableCommands.describe,
      {
        rdb: rdb,
        schema,
        table,
      },
      signal,
    );
  }
  return true;
}
