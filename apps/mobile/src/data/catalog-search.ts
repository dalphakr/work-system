import { queryOptions, type UseQueryResult } from "@tanstack/react-query";
import type { listMetrics } from "@work-system/protocol/metrics";
import {
  type OriginalTable,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import { type CommandOutput, unavailable, type Workspace } from "../api";
import type { Route } from "../navigation";
import { readSlots } from "../read-slots";

export type DatabaseRoute = Extract<Route, { kind: "database" }>;
type Schema = { name: string };
type TableList = CommandOutput<typeof tableCommands.list>;
type Metric = CommandOutput<typeof listMetrics>["metrics"][number];

// Keep two native workers available for navigation and chat. Each list has
// its own query signal, including while waiting for a workspace slot.
const readList = readSlots(3);
export function tableQueries(
  api: Workspace,
  { rdbId, branch }: DatabaseRoute,
  schemas: readonly Schema[],
) {
  return schemas.map(({ name: schema }) => {
    const input = { rdb: rdbId, schema, branch };
    return queryOptions({
      queryKey: ["data", tableCommands.list.name, input] as const,
      queryFn: ({ signal }) =>
        readList(api, signal, () =>
          api.call(tableCommands.list, input, signal),
        ),
      gcTime: 0,
      retry: false,
    });
  });
}

export function tableResults(
  schemas: readonly Schema[],
  lists: readonly UseQueryResult<TableList>[],
  term: string,
) {
  const rows: { schema: string; table: OriginalTable }[] = [];
  const failures: { schema: string; retry: () => void }[] = [];
  let pending = false;
  let deniedAt = 0;
  for (const [i, { name: schema }] of schemas.entries()) {
    const list = lists[i];
    if (!list || list.isPending) {
      pending = true;
    } else if (list.isError) {
      // A failed refresh may still carry the last successful response.
      failures.push({
        schema,
        retry: () => void list.refetch({ cancelRefetch: false }),
      });
      if (unavailable(list.error)) {
        deniedAt = Math.max(deniedAt, list.errorUpdatedAt);
      }
    } else {
      for (const table of list.data.tables) {
        if (table.name.toLowerCase().includes(term))
          rows.push({ schema, table });
      }
    }
  }
  return { rows, failures, pending, deniedAt };
}

export function metricResults(metrics: readonly Metric[], term: string) {
  const views = new Map<
    string,
    { name: string; labels: string[]; match: boolean }
  >();
  for (const metric of metrics) {
    const name = metric.viewName;
    const view = views.get(name) ?? {
      name,
      labels: [],
      match: name.toLowerCase().includes(term),
    };
    view.labels.push(metric.label || metric.name);
    view.match ||=
      metric.name.toLowerCase().includes(term) ||
      metric.label.toLowerCase().includes(term);
    views.set(name, view);
  }
  return Array.from(views.values()).filter((view) => view.match);
}
