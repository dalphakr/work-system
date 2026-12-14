import type postgres from "postgres";
import { consumeStatements } from "./consume-statements.ts";
import { withCheckedOrdinaryDdlRead } from "./ordinary-ddl-read.ts";
import { readSignals } from "./read-signal.ts";
import { SqlPolicyError } from "./sql-policy.ts";
import { checkedReadStatements, type ReadRelation } from "./structured-read.ts";

export async function consumeMemberQuery(
  conn: postgres.ISql,
  input: string,
  limit: number,
  signal: AbortSignal,
  single = false,
  wholeValueColumn?: number,
) {
  const start = performance.now();
  signal.throwIfAborted();
  return withCheckedOrdinaryDdlRead(
    conn,
    input,
    async (lease, original, statements) => {
      if (single && statements.length !== 1)
        throw new SqlPolicyError("Choose one Metric query.");
      return consumeStatements(
        lease,
        original,
        statements,
        limit,
        signal,
        start,
        wholeValueColumn,
      );
    },
  );
}

// This lease belongs exclusively to withRowReplay and is unconditionally rolled back.
// Switch away from the materializing writer before either proving or executing the Metric.
export async function consumeReplayMetric(
  lease: postgres.ISql,
  sql: string,
  limit: number,
  signal: AbortSignal,
  wholeValueColumn?: number,
  onRelation?: (relation: ReadRelation) => void,
) {
  return withReplayMetricReader(lease, signal, onRelation, (reader) =>
    reader.query(sql, limit, wholeValueColumn),
  );
}

export type ReplayMetricReader = {
  describe(sql: string): Promise<void>;
  query(
    sql: string,
    limit: number,
    wholeValueColumn?: number,
  ): ReturnType<typeof consumeStatements>;
};

export async function withReplayMetricReader<T>(
  lease: postgres.ISql,
  signal: AbortSignal,
  onRelation: ((relation: ReadRelation) => void) | undefined,
  work: (reader: ReplayMetricReader) => Promise<T>,
) {
  const start = performance.now();
  await lease`set transaction read only`.signal(signal);
  await lease`set local role ws_sql_reader`.signal(signal);
  await lease`set local search_path=public,work_system`.signal(signal);
  readSignals.set(lease, signal);
  try {
    const check = async (sql: string) => {
      const statements = await checkedReadStatements(lease, sql, onRelation);
      if (statements.length !== 1)
        throw new SqlPolicyError("Choose one Metric query.");
      return statements;
    };
    return await work({
      async describe(sql) {
        await check(sql);
        await lease.unsafe(sql).signal(signal).describe();
      },
      async query(sql, limit, wholeValueColumn) {
        return consumeStatements(
          lease,
          sql,
          await check(sql),
          limit,
          signal,
          start,
          wholeValueColumn,
        );
      },
    });
  } finally {
    readSignals.delete(lease);
  }
}
