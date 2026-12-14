import type postgres from "postgres";
import { SqlPolicyError } from "./sql-policy.ts";

function cell(value: Buffer | null) {
  if (value === null) return { text: null, truncated: false };
  const chars = Array.from(value.subarray(0, 4004).toString("utf8"));
  return {
    text: chars.slice(0, 1000).join(""),
    truncated: chars.length > 1000,
  };
}

export async function consumeStatements(
  lease: postgres.ISql,
  original: string,
  statements: readonly string[],
  limit: number,
  signal: AbortSignal,
  start: number,
  wholeValueColumn?: number,
) {
  const rows: (string | null)[][] = [];
  let columns: { name: string; type: string }[] = [];
  let truncated = false;
  let end = 0;
  for (const [index, statement] of statements.entries()) {
    const offset = original.indexOf(statement, end);
    end = offset + statement.length;
    signal.throwIfAborted();
    const last = index === statements.length - 1;
    const query = lease
      .unsafe(statement, [], { simple: false })
      .raw()
      .signal(signal);
    const result = await query
      .forEach((row) => {
        if (!last) return;
        if (rows.length === limit) {
          truncated = true;
          return;
        }
        rows.push(
          row.map((value, column) => {
            const { text, truncated: cut } = cell(value);
            if (cut) truncated = true;
            // A shortened selection value would select a different SQL key.
            return cut && column === wholeValueColumn ? null : text;
          }),
        );
      })
      .catch((error: unknown) => {
        signal.throwIfAborted();
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            typeof error.code === "string" &&
            /^[0-9A-Z]{5}$/.test(error.code)
          ) ||
          error.code === "57014" ||
          error.code === "25P04"
        )
          throw error;
        const pos = "position" in error ? Number(error.position) : 0;
        const prefix = original.slice(0, offset);
        const line = (
          prefix +
          Array.from(statement)
            .slice(0, Math.max(0, pos - 1))
            .join("")
        ).split("\n").length;
        throw new SqlPolicyError(
          error.message,
          "sql_error",
          index + 1,
          line,
          pos > 0 ? Array.from(prefix).length + pos : undefined,
          error.code,
        );
      });
    if (last) {
      const oids = result.columns.map((c) => c.type);
      await lease`set local search_path=pg_catalog,pg_temp`.signal(signal);
      const types = await lease<
        { name: string }[]
      >`select format_type(x,NULL) as name from unnest(${oids}::oid[]) with ordinality as t(x,n) order by n`.signal(
        signal,
      );
      columns = result.columns.map((col, i) => {
        const type = types[i]?.name;
        if (!type) throw new Error("Missing database result type.");
        return { name: col.name, type };
      });
    }
  }
  return {
    rows,
    columns,
    truncated,
    elapsed_ms: Math.round(performance.now() - start),
  };
}
