import type { QueryClient } from "@tanstack/react-query";
import type { RdbSummary } from "@work-system/protocol/rdb";
import { z } from "zod";
import { historyAccessChanged } from "../../history-access.ts";

const rdbEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("rdb.created"),
    payload: z.object({ rdbId: z.uuid() }),
  }),
  z.object({
    type: z.literal("rdb.accessRevoked"),
    payload: z.object({ rdbId: z.uuid() }),
  }),
  z.object({
    type: z.literal("rdb.memberChanged"),
    payload: z.object({
      rdbId: z.uuid(),
      memberId: z.string(),
      role: z.enum(["owner", "admin", "member"]).nullable(),
    }),
  }),
  z.object({
    type: z.literal("rdb.schemaChanged"),
    payload: z.object({ rdbId: z.uuid() }),
  }),
  z.object({
    type: z.literal("rdb.updated"),
    payload: z.object({
      rdbId: z.uuid(),
      require_review: z.boolean().optional(),
      sql_setup_required: z.boolean().optional(),
      status: z.enum(["available", "unavailable", "archived"]).optional(),
      can_write: z.boolean().optional(),
      visibility: z.enum(["public", "private"]).optional(),
    }),
  }),
]);

export function applyStructureEvent(
  event: { type: string; payload?: unknown },
  client: QueryClient,
  workspaceId: string,
  memberId: string,
  target: EventTarget,
) {
  const parsed = rdbEvent.safeParse(event);
  if (!parsed.success) return;
  const { type, payload } = parsed.data;
  const scope = ["rdb", workspaceId, memberId];
  const listKey = [...scope, "list"];
  function refreshAccess() {
    // A denied tab can remount as soon as History permits it. Refresh
    // the list it consumes first so it cannot deny itself from an old list.
    void client
      .invalidateQueries(
        { queryKey: listKey, exact: true, refetchType: "all" },
        { cancelRefetch: false },
      )
      .then(() => target.dispatchEvent(new Event(historyAccessChanged)));
  }
  if (type === "rdb.created") {
    void client.invalidateQueries({ queryKey: listKey });
    return;
  }
  if (type === "rdb.memberChanged") {
    if (payload.memberId === memberId) {
      if (payload.role !== null) refreshAccess();
      else void client.invalidateQueries({ queryKey: listKey });
      void client.invalidateQueries({
        queryKey: [...scope, "data-channel", payload.rdbId],
      });
    }
    return;
  }
  if (type === "rdb.accessRevoked") {
    void client.cancelQueries({ queryKey: listKey, exact: true });
    const revokedDatabase = client
      .getQueryData<{ rdbs: RdbSummary[] }>(listKey)
      ?.rdbs.find(({ id }) => id === payload.rdbId)?.name;
    client.setQueryData<{ rdbs: RdbSummary[] }>(
      listKey,
      (current) =>
        current && {
          rdbs: current.rdbs.filter(({ id }) => id !== payload.rdbId),
        },
    );
    client.removeQueries({ queryKey: [...scope, "members", payload.rdbId] });
    target.dispatchEvent(
      revokedDatabase
        ? new CustomEvent(historyAccessChanged, {
            detail: { revokedDatabase },
          })
        : new Event(historyAccessChanged),
    );
    void client.invalidateQueries({ queryKey: listKey });
    return;
  }
  if (type === "rdb.updated") {
    if (payload.require_review !== undefined) {
      void refreshReviewPolicy(client, workspaceId, memberId, payload.rdbId);
    }
    if (payload.sql_setup_required !== undefined) {
      void client.invalidateQueries({
        queryKey: [...scope, "get", payload.rdbId],
      });
    }
    if (payload.visibility === "public") refreshAccess();
    if (
      payload.status !== undefined ||
      payload.can_write !== undefined ||
      (payload.sql_setup_required === undefined &&
        payload.require_review === undefined)
    ) {
      const key = [...scope, "list"];
      client.setQueryData<{ rdbs: RdbSummary[] }>(
        key,
        (current) =>
          current && {
            rdbs: current.rdbs.flatMap((database) =>
              database.id !== payload.rdbId
                ? [database]
                : payload.status === "archived"
                  ? []
                  : [
                      {
                        ...database,
                        status: payload.status ?? database.status,
                        can_write: payload.can_write ?? database.can_write,
                      },
                    ],
            ),
          },
      );
      void client.invalidateQueries({ queryKey: key });
      if (payload.status === "archived") {
        target.dispatchEvent(new Event(historyAccessChanged));
      }
      for (const kind of [
        "get",
        "schemas",
        "tables",
        "describe",
        "data-channel",
      ]) {
        void client.invalidateQueries({
          queryKey: [...scope, kind, payload.rdbId],
        });
      }
      void client.invalidateQueries({
        queryKey: ["table-rows", workspaceId, memberId],
        predicate: ({ queryKey }) =>
          z.object({ rdb: z.string() }).safeParse(queryKey[3]).data?.rdb ===
          payload.rdbId,
      });
    }
    return;
  }
  target.dispatchEvent(new Event(historyAccessChanged));
  for (const kind of ["schemas", "tables", "describe", "data-channel"])
    void client.invalidateQueries({
      queryKey: [...scope, kind, payload.rdbId],
    });
}

export function refreshReviewPolicy(
  client: QueryClient,
  workspaceId: string,
  memberId: string,
  rdbId: string,
) {
  const scope = ["rdb", workspaceId, memberId];
  const project = ["projects", workspaceId, memberId];
  return Promise.all([
    client.invalidateQueries({ queryKey: [...scope, "list"] }),
    client.invalidateQueries({ queryKey: [...scope, "get", rdbId] }),
    client.invalidateQueries({ queryKey: [...project, "device-changes"] }),
    client.invalidateQueries({
      queryKey: [...project, "original-apply-selection", rdbId],
    }),
  ]);
}
