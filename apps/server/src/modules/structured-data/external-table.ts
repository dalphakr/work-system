import { createHash } from "node:crypto";
import { fixedQuery } from "@work-system/db/fixed-row-source";
import { quote } from "@work-system/db/row-preview";
import type {
  OriginalRowsInput,
  OriginalTableDescription,
} from "@work-system/protocol/rdb-structure";
import { sql } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { withExternalSchemaRead } from "./external-rdb.ts";
import { inspectExternalTable } from "./external-table-replay.ts";
import { attachCommentCounts } from "./table-comments.ts";
import { describeStatement } from "./table-describe.ts";
import { type EntityRowMatch, page } from "./table-rows.ts";

const missing = () => new CommandError("not_found", "Table not found.", 404);
const relation = sql`c.relkind in ('r','p','v','m') and pg_catalog.has_table_privilege(c.oid,'SELECT')`;
function schemaScope(schema: string) {
  return sql`n.nspname::text=${schema}
    and pg_catalog.has_schema_privilege(n.oid,'USAGE')`;
}

export function describeExternalTable(
  input: { rdb: string; schema: string; table: string },
  ctx: CommandContext,
) {
  return withExternalSchemaRead(ctx, input, async (session) => {
    const { tx } = session;
    const query = fixedQuery(tx);
    const [description] = await query<OriginalTableDescription>(
      describeStatement(
        input,
        schemaScope(input.schema),
        relation,
        sql`true`,
        false,
      ),
    );
    if (!description) throw missing();
    if (description.kind !== "table") return description;
    // 08 DE-13 5-1 through DX-05: the same definition rules as the built-in RDB.
    try {
      await inspectExternalTable(session, input, AbortSignal.timeout(30000));
    } catch (error) {
      if (error instanceof CommandError && error.code === "invalid_input")
        return { ...description, row_editing: "unsupported" as const };
      throw error;
    }
    return { ...description, row_editing: "supported" as const };
  });
}

export async function readExternalRows(
  input: OriginalRowsInput & { entityMatch?: EntityRowMatch },
  ctx: CommandContext,
  branch?: string,
) {
  const result = await withExternalSchemaRead(ctx, input, async ({ tx }) => {
    const query = fixedQuery(tx);
    const lookup = sql`select c.oid::int8::float8 as oid from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where ${relation} and ${schemaScope(input.schema)} and n.nspname=${input.schema} and c.relname=${input.table}`;
    const [target] = await query<{ oid: number }>(lookup);
    if (!target) throw missing();
    // Acquire AccessShare on the qualified name, then check for concurrent replacement before reading.
    await query(
      sql`select 1 from ${sql.raw(`${quote(input.schema)}.${quote(input.table)}`)} limit 0`,
    );
    const [locked] = await query<{ oid: number }>(lookup);
    if (locked?.oid !== target.oid) throw missing();
    const scope = createHash("sha256")
      .update(
        JSON.stringify([
          ctx.actor.workspaceId,
          ctx.actor.memberId,
          input.rdb,
          target.oid,
          ...(branch ? [branch] : []),
          input.sort,
          input.filters ?? [],
          ...(input.entityMatch ? [input.entityMatch] : []),
        ]),
      )
      .digest("base64url");
    // The relation the rows came from, so an Issue row edit names the same table (08 DX-05).
    return {
      ...(await page(input, query, target.oid, scope, sql`true`)),
      relationOid: target.oid,
    };
  });
  return attachCommentCounts(ctx, input, result);
}
