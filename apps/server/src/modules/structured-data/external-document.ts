import { externalDocumentPlan } from "@work-system/db/external-document-read";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import { type CommandContext, CommandError } from "../../registry.ts";
import type { CachedDocumentRead } from "./document-result-cache.ts";
import { withExternalSchemaRead } from "./external-rdb.ts";
import { queryError } from "./query.ts";

export async function executeExternalDocumentRead(
  ctx: CommandContext,
  rdb: string,
  input: string,
  limit: number,
  signal: AbortSignal,
  cached?: CachedDocumentRead,
) {
  try {
    const plan = await externalDocumentPlan(input);
    return await withExternalSchemaRead(
      ctx,
      { rdb, schema: plan.schema, document: true },
      async ({ tx }) => {
        try {
          const read = () => plan.read(tx, limit, signal);
          return cached
            ? await cached.cache.readExternal(
                cached.key,
                cached.fresh,
                tx,
                signal,
                read,
              )
            : await read();
        } catch (e) {
          signal.throwIfAborted();
          if (e instanceof SqlPolicyError && e.code === "read_only")
            throw new CommandError(
              "read_only",
              "Queries in documents are read-only.",
              400,
              { line: e.line, statement_index: e.statement_index },
            );
          if (e instanceof SqlPolicyError && e.code === "sql_error")
            throw new CommandError(
              "sql_error",
              "The external query failed.",
              400,
              {
                sqlstate: e.sqlstate,
                line: e.line,
                statement_index: e.statement_index,
              },
            );
          if (e instanceof Error && "code" in e && e.code === "57014")
            throw new CommandError(
              "query_timeout",
              "Query timed out after 30 seconds.",
              408,
            );
          throw queryError(e);
        }
      },
    );
  } catch (e) {
    throw queryError(e);
  }
}
