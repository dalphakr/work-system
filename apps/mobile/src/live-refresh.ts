import type { Query, QueryClient } from "@tanstack/react-query";

/** A push can arrive after the server has produced a result but before
 * the phone receives it. Invalidation alone then joins the old fetch.
 * Recheck once after it settles, without cancelling pagination or media. */
export function liveRefresh(client: QueryClient, awake: () => boolean) {
  const cache = client.getQueryCache();
  const pending = new WeakSet<Query>();
  let stopped = false;
  const unsubscribe = cache.subscribe((event) => {
    if (event.type !== "updated" || !pending.has(event.query)) return;
    const { query } = event;
    if (event.action.type === "fetch") {
      // A newer request already covers the event.
      pending.delete(query);
      return;
    }
    if (query.state.fetchStatus !== "idle") return;
    pending.delete(query);
    queueMicrotask(() => {
      if (
        stopped ||
        cache.get(query.queryHash) !== query ||
        query.state.fetchStatus !== "idle"
      )
        return;
      if (!awake() || !query.isActive()) {
        query.invalidate();
        return;
      }
      void client.invalidateQueries(
        { queryKey: query.queryKey, exact: true },
        { cancelRefetch: false },
      );
    });
  });
  return {
    invalidate(groups?: ReadonlySet<string>) {
      if (stopped) return;
      const predicate = (q: Query) =>
        !groups || groups.has(String(q.queryKey[0]));
      for (const q of cache.findAll({ predicate, fetchStatus: "fetching" })) {
        pending.add(q);
      }
      void client.invalidateQueries({ predicate }, { cancelRefetch: false });
    },
    dispose() {
      stopped = true;
      unsubscribe();
    },
  };
}
