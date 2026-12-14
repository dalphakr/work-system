import {
  notifyManager,
  type QueryClient,
  useQueryClient,
} from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import type { Session } from "../../feature";
import { pluginAccessChanged } from "../plugins/view-access.ts";

export type SearchScope = readonly ["workspace-search", string, string];
export const searchAccessChanged = "work-system:search-access-changed";

const accessEvents = [
  pluginAccessChanged, // The workspace stream emits this for project membership changes.
  searchAccessChanged,
  "work-system:reconnected",
  "offline",
  "online",
];
const subscriptions = new WeakMap<QueryClient, Set<string>>();

export function watchSearchAccess(
  client: QueryClient,
  scope: SearchScope,
  events: EventTarget,
) {
  const id = JSON.stringify(scope);
  const scopes = subscriptions.get(client) ?? new Set<string>();
  if (scopes.has(id)) return;
  scopes.add(id);
  subscriptions.set(client, scopes);
  const cache = client.getQueryCache();
  const clear = () => {
    const filter = { queryKey: scope };
    notifyManager.batch(() => {
      void client.cancelQueries(filter, { revert: false, silent: true });
      // Keep update counters so mounted observers recognize their next successful response.
      for (const query of cache.findAll(filter))
        query.setState({
          data: undefined,
          dataUpdatedAt: 0,
          error: null,
          errorUpdatedAt: 0,
          fetchFailureCount: 0,
          fetchFailureReason: null,
          fetchStatus: "idle",
          status: "pending",
        });
    });
    void client.refetchQueries({ ...filter, type: "active" });
  };
  for (const event of accessEvents) events.addEventListener(event, clear);
  // A closed search screen can leave pages in history until Query evicts them.
  const unsubscribe = cache.subscribe(({ type }) => {
    if (type !== "removed" || cache.find({ queryKey: scope, exact: false }))
      return;
    for (const event of accessEvents) events.removeEventListener(event, clear);
    scopes.delete(id);
    unsubscribe();
  });
}

export function useSearchAccess(session: Session) {
  const client = useQueryClient();
  const { id: workspace } = session.workspace;
  const { id: member } = session.member;
  useLayoutEffect(() => {
    watchSearchAccess(client, ["workspace-search", workspace, member], window);
  }, [client, workspace, member]);
}

type SearchRead<T> = {
  data: T | undefined;
  isFetchedAfterMount: boolean;
  isRefetchError: boolean;
  fetchStatus: "fetching" | "paused" | "idle";
};

export function checkedSearchData<T>(query: SearchRead<T>) {
  // A history entry can restore its pages, but only after a successful read on this mount.
  return query.isFetchedAfterMount &&
    !query.isRefetchError &&
    query.fetchStatus !== "paused"
    ? query.data
    : undefined;
}

export function searchReadPending(
  query: SearchRead<unknown> & { isPending: boolean },
) {
  return (
    query.isPending ||
    query.fetchStatus === "paused" ||
    (query.fetchStatus === "fetching" && checkedSearchData(query) === undefined)
  );
}
