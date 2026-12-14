import { queryMetric } from "@work-system/protocol/metrics";
import { z } from "zod";
import { LocalError } from "./http.ts";
import type { listRunChanges } from "./run-data-read.ts";

const metricInput = queryMetric.input
  .omit({ local_changes: true })
  .partial({ branch: true });

export const metricQueryTool = {
  name: "metric_query",
  description:
    "Reads Work System data. Nothing changes, and only you see the result. Returns saved Metrics and the executed SQL. Omit branch to use the current project Issue on this device, or Original if there is no current Issue. Only this registration's changes are included.",
  inputSchema: z.toJSONSchema(metricInput, { io: "input" }),
};

// Older callers can still supply the empty placeholder. Only the Runtime
// supplies rows to the server.
const wireInput = metricInput.extend({ local_changes: z.tuple([]).optional() });

export async function queryRunMetric(
  raw: unknown,
  read: (scope: {
    rdb: string;
    branch?: string;
  }) => ReturnType<typeof listRunChanges>,
  post: (name: string, input: unknown) => Promise<unknown>,
  signal: AbortSignal,
) {
  const parsed = wireInput.safeParse(raw);
  if (!parsed.success)
    throw new LocalError(
      "invalid_input",
      parsed.error.issues[0]?.message ?? "Invalid Metric query.",
    );
  const { rdb, branch } = parsed.data;
  const scope = { rdb, branch };
  const snapshot = await read(scope);
  const result = queryMetric.output.parse(
    await post(queryMetric.name, {
      ...parsed.data,
      branch: snapshot.branch,
      local_changes: snapshot.changes,
    }),
  );
  const current = await read(scope);
  signal.throwIfAborted();
  if (current.branch !== snapshot.branch || current.hash !== snapshot.hash)
    throw new LocalError(
      "conflict",
      "The data branch changed during this Metric query.",
      409,
    );
  // The work log can abbreviate large summaries. Keep the SQL ahead of the rows.
  const { sql, ...data } = result;
  return { sql, ...data };
}
