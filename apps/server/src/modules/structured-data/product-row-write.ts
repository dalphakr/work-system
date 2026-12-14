import { fixedRowSource, UnprovedRead } from "@work-system/db/fixed-row-source";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import type { ProductReferenceTable } from "@work-system/db/table-create-preview";
import { sql } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";

export type ProductReferenceValue = {
  changeId: string;
  anchor: ProductReferenceTable;
  id: string;
};

export function productReferenceValues(
  columns: readonly { column: string; anchor: ProductReferenceTable }[],
  changeId: string,
  value: (column: string) => unknown,
): ProductReferenceValue[] {
  return columns.flatMap(({ column, anchor }) => {
    const id = value(column);
    return typeof id === "string" ? [{ changeId, anchor, id }] : [];
  });
}

export async function unavailableProductReferences(
  ctx: CommandContext,
  refs: readonly ProductReferenceValue[],
) {
  const batches = new Map<ProductReferenceTable, Set<string>>();
  for (const { anchor, id } of refs) {
    const ids = batches.get(anchor) ?? new Set<string>();
    ids.add(id);
    batches.set(anchor, ids);
  }
  const visible = new Map<ProductReferenceTable, Set<string>>();
  for (const [table, ids] of batches) {
    try {
      const source = await fixedRowSource(
        ctx.db,
        ctx.actor,
        currentRequest().sessionId,
        { schema: "work_system", table },
      );
      const rows = await source.query<{ id: string }>(sql`
        select id from work_system.${sql.identifier(table)}
        where id in (select pg_catalog.jsonb_array_elements_text(${JSON.stringify([...ids])}::jsonb))
      `);
      visible.set(table, new Set(rows.map((row) => row.id)));
    } catch (error) {
      if (
        error instanceof UnprovedRead ||
        error instanceof OrdinaryDdlGuardError
      )
        throw new CommandError(
          "rdb_unavailable",
          "The product references cannot be verified now.",
          503,
        );
      throw error;
    }
  }
  return new Set(
    refs
      .filter(({ anchor, id }) => !visible.get(anchor)?.has(id))
      .map(({ changeId }) => changeId),
  );
}

export function invalidProductReference() {
  return new CommandError(
    "sql_error",
    "The referenced row does not exist.",
    400,
    {
      statement_index: 1,
      line: 1,
      sqlstate: "23503",
    },
  );
}
