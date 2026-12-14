import { useQueries } from "@tanstack/react-query";
import type { conversationCommands } from "@work-system/protocol/conversations";
import type { DataChannelAddress } from "@work-system/protocol/data-channels";
import { listMetrics } from "@work-system/protocol/metrics";
import {
  schemaCommands,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import type { ShareTarget } from "@work-system/ui/patterns/thread/share-dialog";
import type { ScreenProps } from "../../feature";
import { key } from "./data";

type Database = ReturnType<
  typeof conversationCommands.shareTargets.output.parse
>["rdbs"][number];

export function useShareDataTargets(
  p: ScreenProps,
  databases: readonly Database[],
  search: string,
) {
  const searching = search.trim().length > 0;
  const schemas = useQueries({
    queries: (searching ? databases : []).map(({ id: rdb }) => ({
      queryKey: [...key(p), "share-schemas", rdb],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(schemaCommands.list, { rdb }, signal),
    })),
  });
  const metricViews = useQueries({
    queries: (searching ? databases : []).map(({ id: rdb }) => ({
      queryKey: [...key(p), "share-metric-views", rdb],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(listMetrics, { rdb }, signal),
    })),
  });
  const schemaTargets = databases.flatMap((database, i) =>
    (schemas[i]?.isSuccess ? (schemas[i].data?.schemas ?? []) : []).map(
      ({ name, table_count }) => ({ database, schema: name, table_count }),
    ),
  );
  const nonempty = schemaTargets.filter((entry) => entry.table_count > 0);
  const tables = useQueries({
    queries: nonempty.map(({ database: { id: rdb }, schema }) => ({
      queryKey: [...key(p), "share-tables", rdb, schema],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(tableCommands.list, { rdb, schema }, signal),
    })),
  });

  const options: ShareTarget[] = [];
  const addresses = new Map<string, DataChannelAddress>();
  function add(
    database: Database,
    target: Omit<DataChannelAddress, "rdb"> = {},
  ) {
    const { schema, table, metric_view } = target;
    const address = { rdb: database.id, ...target };
    const id = `data:${JSON.stringify(address)}`;
    addresses.set(id, address);
    options.push({
      id,
      name: [database.display_name, schema, table, metric_view]
        .filter(Boolean)
        .join(" > "),
      kind:
        metric_view !== undefined
          ? "metric-view"
          : table
            ? "table"
            : schema
              ? "schema"
              : "rdb",
      hasViewersWithoutAccess: database.has_viewers_without_access,
    });
  }
  for (const database of databases) add(database);
  for (const { database, schema } of schemaTargets) add(database, { schema });
  nonempty.forEach(({ database, schema }, i) => {
    const list = tables[i];
    if (list?.isSuccess)
      for (const table of list.data.tables)
        add(database, { schema, table: table.name });
  });
  databases.forEach((database, i) => {
    const list = metricViews[i];
    if (!list?.isSuccess) return;
    const names = new Set(list.data.metrics.map((metric) => metric.viewName));
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      add(database, { metric_view: name });
    }
  });
  const queries = [...schemas, ...tables, ...metricViews];
  const failed = queries.filter((q) => q.isError);
  const notice = failed.length
    ? {
        message: "Some data destinations couldn't be loaded.",
        action: {
          label: "Try again",
          onClick: () => {
            for (const query of failed) void query.refetch();
          },
        },
      }
    : queries.some((q) => q.isPending)
      ? { message: "Loading data destinations…" }
      : undefined;
  return { options, addresses, notice };
}
