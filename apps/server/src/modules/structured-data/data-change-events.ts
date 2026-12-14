import type { dataChange } from "@work-system/protocol/data-pulls";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { context } from "../../context.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { readableBuiltin } from "./builtin-access.ts";
import { withExternalSchemaRead } from "./external-rdb.ts";

const address = z.tuple([
  z.uuid(),
  z.number().int().positive(),
  z.string(),
  z.string(),
]);
type RowChange = Extract<
  z.infer<typeof dataChange>,
  { op: "insert" | "update" | "delete" }
>;
type TableChange =
  | RowChange
  | {
      op: "structure";
      rdbId: string;
      schemaName: string;
      tableName: string;
      relationOid: number;
    };
export function registerDataChangeAudience(registry: Registry) {
  registry.onVisibility("rdbTable", async (db, actor, id) => {
    const [rdb, oid, schema, table] = address.parse(JSON.parse(id));
    if (rdb !== actor.workspaceId) {
      try {
        return await withExternalSchemaRead(
          context(db, actor),
          { rdb, schema },
          async ({ tx }) => {
            const rows =
              await tx`select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
            where c.oid=${oid}::oid and n.nspname=${schema} and c.relname=${table} and has_table_privilege(c.oid,'SELECT')`;
            return rows.length === 1;
          },
        );
      } catch (error) {
        if (error instanceof CommandError) return false;
        throw error;
      }
    }
    if (!(await readableBuiltin({ db, actor }, rdb, false))) return false;
    const rows = await db.execute(sql`select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_roles r on r.rolname='ws_sql_reader'
      where c.oid=${oid}::oid and n.nspname=${schema} and c.relname=${table}
      and pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE')
      and pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT')`);
    return rows.length === 1;
  });
}

export async function emitAppliedTables(
  ctx: CommandContext,
  changes: TableChange[],
) {
  const byTable = new Map<string, TableChange[]>();
  for (const change of changes) {
    const id = JSON.stringify([
      change.rdbId,
      change.relationOid,
      change.schemaName,
      change.tableName,
    ]);
    const batch = byTable.get(id);
    if (batch) batch.push(change);
    else byTable.set(id, [change]);
  }
  for (const [id, batch] of byTable) {
    const first = batch[0];
    if (!first) continue;
    const keysByRow = batch.map((change) => {
      if (change.op === "structure") return [];
      if (change.op === "insert")
        return change.primaryKey ? [change.primaryKey] : [];
      const key = change.rowKey;
      if (key?.kind !== "primary") return [];
      const asRecord = (values: typeof key.oldValues) =>
        Object.fromEntries(key.columns.map((c, i) => [c.name, values[i]]));
      const keys = [asRecord(key.oldValues)];
      if (
        change.op === "update" &&
        change.rowKey &&
        change.rowKey.newValues.some(
          (v, i) => v.text !== key.oldValues[i]?.text,
        )
      )
        keys.push(asRecord(change.rowKey.newValues));
      return keys;
    });
    await ctx.emit(
      "data.changed",
      {
        rdbId: first.rdbId,
        schema: first.schemaName,
        table: first.tableName,
        ...(keysByRow.every((keys) => keys.length)
          ? { primaryKeys: keysByRow.flat() }
          : {}),
      },
      { type: "rdbTable", id },
    );
  }
}
