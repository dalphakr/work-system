import type postgres from "postgres";
import type { Transaction } from "./index.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
  withOriginalWriter,
} from "./original-writer.ts";
import { quote } from "./row-preview.ts";
import { checkSchema } from "./sql-policy.ts";

export async function observeSchemaCreate(c: postgres.ISql, name: string) {
  checkSchema(name, false);
  const [row] =
    await c`select exists(select from pg_namespace where nspname::text=${name}) as occupied,
 has_database_privilege('ws_sql_writer',current_database(),'CREATE') as writable,statement_timestamp() as at`;
  if (!row?.writable) throw new OriginalInsertError("sql_setup_required");
  if (row.occupied)
    throw new OriginalInsertError(
      "conflict",
      "A schema with this name already exists.",
    );
  return new Date(row.at).toISOString();
}
export async function applyOriginalSchemaCreate(
  tx: Transaction,
  scope: OriginalWriteScope,
  name: string,
) {
  try {
    await withOriginalWriter(tx, scope, [], async (c) => {
      await observeSchemaCreate(c, name);
      await c.unsafe(`create schema ${quote(name)}`);
    });
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      ["42P06", "23505"].includes(String(error.code))
    )
      throw new OriginalInsertError("conflict");
    throw error;
  }
}
