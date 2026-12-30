import { useQueries, useQuery } from "@tanstack/react-query";
import {
  dataChannelAddress,
  dataChannelCommands,
  tableChannelAddress,
} from "@work-system/protocol/data-channels";
import { rdbCommands } from "@work-system/protocol/rdb";
import {
  schemaCommands,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import type { ScreenProps, SidebarProps } from "../../feature";
import { branchTableName } from "./branch-names";
import { readWorkspaceCatalog } from "./catalog-read";
import { findCreatedTable } from "./created-table";
import { listVisibleDatabases } from "./database-list";
import type { Change } from "./device-edits";

type QueryProps = Pick<SidebarProps | ScreenProps, "command" | "session">;
const catalogLifetime = 5 * 60 * 1000;

export function databaseListKey(session: QueryProps["session"]) {
  return ["rdb", session.workspace.id, session.member.id, "list"];
}

export function useDatabases(p: QueryProps) {
  return useQuery({
    queryKey: databaseListKey(p.session),
    queryFn: ({ signal }) =>
      listVisibleDatabases((input) =>
        readWorkspaceCatalog(signal, () =>
          p.command(rdbCommands.list, input, signal),
        ),
      ),
  });
}

export function useArchivedDatabases(p: QueryProps, enabled = true) {
  return useQuery({
    queryKey: [...databaseListKey(p.session), "archived"],
    queryFn: async ({ signal }) => {
      const { rdbs } = await listVisibleDatabases((input) =>
        p.command(rdbCommands.list, { ...input, archived: true }, signal),
      );
      return rdbs.filter(
        ({ kind, status }) => kind === "postgres" && status === "archived",
      );
    },
    enabled,
    retry: false,
    retryOnMount: false,
  });
}

export function useSchemas(p: QueryProps, rdb?: string) {
  return useQuery({
    queryKey: [
      "rdb",
      p.session.workspace.id,
      p.session.member.id,
      "schemas",
      rdb,
    ],
    queryFn: ({ signal }) => {
      if (!rdb) throw new Error("Missing database");
      return p.command(schemaCommands.list, { rdb }, signal);
    },
    enabled: !!rdb,
    staleTime: catalogLifetime,
    refetchInterval: catalogLifetime,
  });
}

/**
 * The tables (no views) of every schema outside `work_system`, for the Entity Dialogs.
 * Tables created on the current data branch come from its device changes (08 DV-01, DV-05).
 */
export function useBaseTables(
  p: QueryProps,
  rdb: string,
  changes: readonly Change[] = [],
) {
  const schemas = useSchemas(p, rdb);
  const schemaNames = (schemas.isSuccess ? schemas.data.schemas : [])
    .map(({ name }) => name)
    .filter((name) => name !== "work_system");
  const tableQueries = useQueries({
    queries: schemaNames.map((schema) => ({
      queryKey: [
        "rdb",
        p.session.workspace.id,
        p.session.member.id,
        "tables",
        rdb,
        schema,
      ],
      retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(tableCommands.list, { rdb, schema }, signal),
    })),
  });
  const originalTables = tableQueries.flatMap((query, index) => {
    const schema = schemaNames[index];
    return query.isSuccess && schema
      ? query.data.tables
          .filter(({ kind }) => kind === "table")
          .map(({ name }) => ({ schema, table: name }))
      : [];
  });
  // Entities address tables by their original names, so a table the branch
  // renames or deletes is no candidate there (08 DV-01).
  const keptTables = originalTables.filter((address) => {
    const named = branchTableName(changes, rdb, address);
    return named?.schema === address.schema && named.table === address.table;
  });
  const createdTables = changes.flatMap((change) =>
    change.op === "structure" &&
    change.targetKind === "table" &&
    change.before === null &&
    change.schemaName &&
    change.tableName &&
    findCreatedTable(changes, {
      rdb,
      schema: change.schemaName,
      table: change.tableName,
    }) &&
    !originalTables.some(
      ({ schema, table }) =>
        schema === change.schemaName && table === change.tableName,
    )
      ? [{ schema: change.schemaName, table: change.tableName }]
      : [],
  );
  const tables = [...keptTables, ...createdTables];
  return {
    tables,
    failed: schemas.isError
      ? schemas
      : tableQueries.find((query) => query.isError),
    loading:
      !schemas.isSuccess || tableQueries.some((query) => !query.isSuccess),
  };
}

export function tableListKey(
  session: QueryProps["session"],
  rdb?: string,
  schema?: string,
) {
  return [
    "rdb",
    session.workspace.id,
    session.member.id,
    "tables",
    rdb,
    schema,
  ];
}

export function useTables(p: QueryProps, rdb?: string, schema?: string) {
  return useQuery({
    queryKey: tableListKey(p.session, rdb, schema),
    queryFn: ({ signal }) => {
      if (!rdb || !schema) throw new Error("Missing schema");
      return p.command(tableCommands.list, { rdb, schema }, signal);
    },
    enabled: !!rdb && !!schema,
    staleTime: catalogLifetime,
    refetchInterval: catalogLifetime,
  });
}

export function tableDescriptionKey(
  session: QueryProps["session"],
  rdb?: string,
  schema?: string,
  table?: string,
) {
  return [
    "rdb",
    session.workspace.id,
    session.member.id,
    "describe",
    rdb,
    schema,
    table,
  ];
}

export function useTableDescription(
  p: QueryProps,
  rdb?: string,
  schema?: string,
  table?: string,
  enabled = true,
) {
  return useQuery({
    queryKey: tableDescriptionKey(p.session, rdb, schema, table),
    queryFn: ({ signal }) => {
      if (!rdb || !schema || !table) throw new Error("Missing table");
      const read = () =>
        p.command(tableCommands.describe, { rdb, schema, table }, signal);
      return rdb === p.session.workspace.id || rdb === "workspace"
        ? readWorkspaceCatalog(signal, read)
        : read();
    },
    enabled: enabled && !!rdb && !!schema && !!table,
    staleTime: catalogLifetime,
    refetchInterval: catalogLifetime,
  });
}

/** Columns of an original table, or of a table created by the branch's device changes. */
export function useBranchTableColumns(
  p: QueryProps,
  rdb: string,
  changes: readonly Change[],
  schema?: string,
  table?: string,
) {
  const created =
    schema && table
      ? findCreatedTable(changes, { rdb, schema, table })
      : undefined;
  const describe = useTableDescription(p, rdb, schema, table, !created);
  return {
    columns:
      created?.detail.columns ??
      (describe.isSuccess ? describe.data.columns : undefined),
    failed: !created && describe.isError ? describe : undefined,
  };
}

export function tableDataChannelKey(
  p: QueryProps,
  rdb?: string,
  schema?: string,
  table?: string,
) {
  return [
    "rdb",
    p.session.workspace.id,
    p.session.member.id,
    "data-channel",
    rdb,
    schema,
    table,
  ] as const;
}

export function schemaDataChannelKey(
  p: QueryProps,
  rdb?: string,
  schema?: string,
) {
  return [
    "rdb",
    p.session.workspace.id,
    p.session.member.id,
    "data-channel",
    rdb,
    schema,
    null,
  ] as const;
}

export function dataChannelKey(
  p: QueryProps,
  rdb?: string,
  schema?: string,
  table?: string,
  metricView?: string,
) {
  if (metricView !== undefined)
    return [
      ...schemaDataChannelKey(p, rdb),
      "metric-view",
      metricView,
    ] as const;
  return table !== undefined
    ? tableDataChannelKey(p, rdb, schema, table)
    : schemaDataChannelKey(p, rdb, schema);
}

export function useDataChannel(
  p: QueryProps,
  rdb?: string,
  schema?: string,
  table?: string,
  enabled = true,
  metricView?: string,
) {
  const target =
    enabled && rdb
      ? table !== undefined
        ? tableChannelAddress.safeParse({ rdb, schema, table })
        : dataChannelAddress.safeParse(
            metricView !== undefined
              ? { rdb, metric_view: metricView }
              : schema === undefined
                ? { rdb }
                : { rdb, schema },
          )
      : undefined;
  return useQuery({
    queryKey: dataChannelKey(p, rdb, schema, table, metricView),
    queryFn: ({ signal }) => {
      if (!target?.success) throw new Error("Missing data channel target");
      return p.command(dataChannelCommands.get, target.data, signal);
    },
    enabled: !!target?.success,
    retry: false,
  });
}

export function useTableDataChannel(
  p: QueryProps,
  rdb?: string,
  schema?: string,
  table?: string,
  enabled = true,
) {
  return useDataChannel(p, rdb, schema, table, enabled && table !== undefined);
}

export function useSchemaDataChannel(
  p: QueryProps,
  rdb?: string,
  schema?: string,
  enabled = true,
) {
  return useDataChannel(p, rdb, schema, undefined, enabled && !!schema);
}
