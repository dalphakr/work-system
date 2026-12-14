// External PostgreSQL Metric View and SQL editor validation and read-only
// execution. Reuses DQ-12 ReadProof/ReadCatalog while restricting every
// relation and view dependency to this registration's selected schemas.
import type postgres from "postgres";
import { consumeStatements } from "./consume-statements.ts";
import { ReadCatalog, UnprovedRead } from "./read-catalog.ts";
import { quote } from "./row-preview.ts";
import { prepareStructuredSql, SqlPolicyError } from "./sql-policy.ts";
import { ReadProof } from "./structured-read.ts";

async function proveExternalSql(
  tx: postgres.ISql,
  includedSchemas: readonly string[],
  input: string,
  signal: AbortSignal | undefined,
  single: boolean,
) {
  signal?.throwIfAborted();
  const allowed = new Set(includedSchemas);
  const searchSchemas = allowed.has("public")
    ? ["pg_catalog", "public"]
    : ["pg_catalog"];
  const relations = new Map<
    string,
    { schema: string; table: string; materialized: boolean }
  >();
  // Views in the order the proof finished them, each after the views and
  // tables it reads.
  const views = new Map<
    string,
    { schema: string; table: string; relationOid: number }
  >();
  const proof = new ReadProof(
    new ReadCatalog(tx, searchSchemas, signal),
    (relation) => {
      if (!allowed.has(relation.schema))
        throw new SqlPolicyError(
          "This statement isn't allowed in Work System.",
        );
      if (relation.kind === "r" || relation.kind === "m")
        relations.set(`${relation.schema}\0${relation.table}`, {
          schema: relation.schema,
          table: relation.table,
          materialized: relation.kind === "m",
        });
      if (relation.kind === "v")
        views.set(`${relation.schema}\0${relation.table}`, {
          schema: relation.schema,
          table: relation.table,
          relationOid: relation.relationOid,
        });
    },
  );
  const checked = await prepareStructuredSql(input, "read", async (batch) => {
    const decisions = batch.map(() => false);
    for (const [i, item] of batch.entries()) {
      try {
        await proof.statement(item.ast, new Map());
        decisions[i] = true;
      } catch (e) {
        if (e instanceof SqlPolicyError) throw e;
        if (!(e instanceof UnprovedRead)) throw e;
        const missing = await proof.missingProjectedColumn(item.ast);
        if (missing)
          throw new SqlPolicyError(
            `column "${missing}" does not exist`,
            "sql_error",
            item.statement_index,
            item.line,
            undefined,
            "42703",
          );
        break;
      }
    }
    return decisions;
  });
  if (single && checked.length !== 1)
    throw new SqlPolicyError("Choose one SQL expression.");
  for (const { schema, table } of [...relations.values()].sort(
    (a, b) =>
      a.schema.localeCompare(b.schema) || a.table.localeCompare(b.table),
  )) {
    const query = tx.unsafe(
      `lock table only ${quote(schema)}.${quote(table)} in access share mode`,
    );
    await (signal ? query.signal(signal) : query);
  }
  return {
    searchSchemas,
    statements: checked,
    relations: [...relations.values()],
    views: [...views.values()],
  };
}

async function withSearchPath<T>(
  tx: postgres.ISql,
  searchSchemas: readonly string[],
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  if (!searchSchemas.includes("public")) return work();
  const setPath = tx`set local search_path = pg_catalog, public`;
  await (signal ? setPath.signal(signal) : setPath);
  let failed = false;
  try {
    return await work();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!failed && !signal?.aborted) {
      const reset = tx`set local search_path = pg_catalog`;
      await (signal ? reset.signal(signal) : reset).catch(() => {});
    }
  }
}

export async function describeExternalMetricSql(
  tx: postgres.TransactionSql,
  includedSchemas: readonly string[],
  input: string,
  signal?: AbortSignal,
) {
  const { searchSchemas } = await proveExternalSql(
    tx,
    includedSchemas,
    input,
    signal,
    true,
  );
  await withSearchPath(tx, searchSchemas, signal, async () => {
    const query = tx.unsafe(input);
    await (signal ? query.signal(signal) : query).describe();
  });
}

export async function queryExternalMetricSql(
  tx: postgres.TransactionSql,
  includedSchemas: readonly string[],
  input: string,
  limit: number,
  signal: AbortSignal,
) {
  const start = performance.now();
  await tx`set local statement_timeout='30s'`.signal(signal);
  const { searchSchemas } = await proveExternalSql(
    tx,
    includedSchemas,
    input,
    signal,
    true,
  );
  const result = await withSearchPath(tx, searchSchemas, signal, () =>
    consumeStatements(tx, input, [input], limit, signal, start),
  );
  return { ...result, resultAt: new Date().toISOString() };
}

// 08 DQ-04 and DX-07. The SQL editor reads the external original as it is now.
// Every statement passes DQ-12 before the first one runs, all of them in this
// read-only transaction. A branch read runs it on the isolated copy instead.
export async function queryExternalMemberSql(
  tx: postgres.ISql,
  includedSchemas: readonly string[],
  input: string,
  limit: number,
  signal: AbortSignal,
) {
  const start = performance.now();
  await tx`set local statement_timeout='30s'`.signal(signal);
  const { searchSchemas, statements } = await proveExternalSql(
    tx,
    includedSchemas,
    input,
    signal,
    false,
  );
  return withSearchPath(tx, searchSchemas, signal, () =>
    consumeStatements(tx, input, statements, limit, signal, start),
  );
}

// The tables, materialized views and views a read batch on the external
// original resolves to, after the same checks as queryExternalMemberSql.
export async function externalMemberSqlRelations(
  tx: postgres.TransactionSql,
  includedSchemas: readonly string[],
  input: string,
  signal: AbortSignal,
) {
  const { relations, views } = await proveExternalSql(
    tx,
    includedSchemas,
    input,
    signal,
    false,
  );
  return { tables: relations, views };
}
