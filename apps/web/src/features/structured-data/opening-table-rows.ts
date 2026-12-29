import { infiniteQueryOptions, type QueryKey } from "@tanstack/react-query";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { CommandError, serverUnreachable } from "../../api";
import type { ScreenProps, Session } from "../../feature";
import { isIPad } from "../../ipad/platform";

export function tablePreferencesKey(
  session: Session,
  rdb: string,
  schema: string,
  table: string,
) {
  return JSON.stringify([
    "table-preferences",
    session.workspace.id,
    session.member.id,
    rdb,
    schema,
    table,
  ]);
}

export function retryTableRead(
  failures: number,
  error: unknown,
  external = false,
) {
  // A shared link can start reading a new workspace view while WebKit
  // retires the previous connection. Only replay a lost local table read.
  if (
    isIPad() &&
    !external &&
    failures === 0 &&
    navigator.onLine &&
    error instanceof CommandError &&
    serverUnreachable(error) &&
    (error.status === 0 || error.status === 503)
  )
    return true;
  return (
    failures < 2 &&
    error instanceof CommandError &&
    error.status === 409 &&
    error.code === "conflict" &&
    error.message === "Database is busy. Try again."
  );
}

// The first unfiltered page of a browser Original table does not depend on
// column metadata. The loading frame and grid observe the same authorized read.
export function openingTableRows(
  p: ScreenProps,
  schema: string,
  table: string,
  deviceHash?: string,
) {
  const rdb = p.session.workspace.id;
  const input = { rdb, schema, table, filters: [], limit: 100 };
  const queryKey: QueryKey = [
    "table-rows",
    rdb,
    p.session.member.id,
    input,
    p.location.id,
    "original-page",
    deviceHash ?? null,
  ];
  const requestKey = JSON.stringify(queryKey);
  return infiniteQueryOptions({
    queryKey,
    meta: { originalWorkspaceRows: !deviceHash },
    queryFn: async ({ signal, pageParam }) => {
      const page = await p.command(
        tableCommands.rows,
        {
          ...input,
          ...(deviceHash && {
            branch: "original",
            local_changes: [],
            includeEditSource: true as const,
          }),
          cursor: pageParam?.cursor,
        },
        signal,
      );
      return { ...page, requestKey, legacy: false };
    },
    initialPageParam: undefined as
      | { cursor: string; legacy: boolean }
      | undefined,
    getNextPageParam: (last) =>
      last.next_cursor
        ? { cursor: last.next_cursor, legacy: false }
        : undefined,
    gcTime: 0,
    retry: retryTableRead,
  });
}
