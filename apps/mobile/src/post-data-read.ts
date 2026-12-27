import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import {
  type CommandOutput,
  RequestError,
  unavailable,
  type Workspace,
} from "./api";

export type Summary = CommandOutput<typeof dataPullCommands.get>;
export type Database = Extract<
  Summary["databases"][number],
  { access: "visible" }
>;
export type Target = Database["targets"][number];

type Read = Summary | { denied: RequestError } | { checking: true } | null;

export function summaryQuery(
  api: Workspace,
  threadId: string,
  version: number,
) {
  const input = { pullRequestId: threadId, includeReviewState: true } as const;
  return queryOptions({
    queryKey: ["data", dataPullCommands.get.name, input, version] as const,
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
    queryFn: async ({ signal, client, queryKey }): Promise<Read> => {
      try {
        const result = await api
          .call(dataPullCommands.get, input, signal)
          .catch((error: unknown) => {
            if (
              !(error instanceof RequestError) ||
              error.code !== "review_summary_unsupported"
            )
              throw error;
            signal.throwIfAborted();
            return api.call(
              dataPullCommands.get,
              { pullRequestId: threadId },
              signal,
            );
          });
        signal.throwIfAborted();
        const last = client.getQueryData<Read>(queryKey);
        const current = last && "dataVersion" in last ? last.dataVersion : 0;
        if (result.dataVersion < Math.max(current, version)) {
          throw new RequestError(
            "pull_request_changed",
            "The pull request has changed.",
            409,
          );
        }
        return result;
      } catch (error) {
        // A transient refresh error keeps readable rows. Replace the query's
        // value on denial so that a subsequent network failure cannot revive it.
        if (error instanceof RequestError && unavailable(error)) {
          if (
            error.code === "not_found" &&
            error.message === "Command not found."
          )
            return null;
          return { denied: error };
        }
        throw error;
      }
    },
  });
}

type Key = ReturnType<typeof summaryQuery>["queryKey"];

export function summaryPush(cache: QueryClient, queryKey: Key, event: unknown) {
  if (!event || typeof event !== "object" || !("type" in event)) return;
  const payload = "payload" in event ? event.payload : null;
  const scope = { queryKey, exact: true };
  if (event.type === "projects.pull.updated") {
    if (
      payload &&
      typeof payload === "object" &&
      "threadId" in payload &&
      payload.threadId === queryKey[2].pullRequestId
    ) {
      // The shared listener refreshes chat and files only for project events.
      void cache.cancelQueries(scope);
      void cache.invalidateQueries(scope);
    }
    return;
  }
  if (
    event.type === "projects.membershipChanged" ||
    event.type === "projects.visibilityChanged" ||
    event.type === "projects.deleted" ||
    event.type === "projects.repositoryAccessChanged"
  ) {
    void cache.resetQueries(scope);
    return;
  }
  // An external schema selection can narrow without revoking the whole
  // database. The server sends rdb.updated without listing removed schemas.
  const changedAccess =
    event.type === "rdb.updated" &&
    payload &&
    typeof payload === "object" &&
    ("visibility" in payload ||
      ("status" in payload && payload.status === "archived") ||
      Object.keys(payload).length === 1);
  if (event.type !== "rdb.accessRevoked" && !changedAccess) return;
  // useLive schedules the new data read. Discard an older response before
  // that debounce, and immediately drop just this database and its receipts.
  void cache.cancelQueries(scope);
  const id =
    payload && typeof payload === "object" && "rdbId" in payload
      ? payload.rdbId
      : undefined;
  cache.setQueryData(queryKey, (previous) => {
    if (!previous || !("databases" in previous)) return previous;
    if (typeof id !== "string" || !id) return { checking: true as const };
    const visible = previous.databases.filter((db) => db.access === "visible");
    if (!visible.some((db) => db.rdbId === id)) return previous;
    if (changedAccess) return { checking: true as const };
    return {
      dataVersion: previous.dataVersion,
      databases: [
        ...visible.filter((db) => db.rdbId !== id),
        { access: "restricted" as const },
      ],
    };
  });
}

export function summaryRows(summary: Summary) {
  const targets: { db: Database; target: Target }[] = [];
  const states: Database[] = [];
  let restricted = false;
  let conflicts = 0;
  for (const db of summary.databases) {
    if (db.access === "restricted") {
      restricted = true;
      continue;
    }
    if (db.state !== "pending" && db.state !== "conflicts") states.push(db);
    for (const target of db.targets) {
      targets.push({ db, target });
      conflicts += target.conflictCount;
    }
  }
  return { targets, states, restricted, conflicts };
}

const number = new Intl.NumberFormat("en-US");
export const formatCount = number.format;
export const step = 50;
export function moreLabel(remaining: number) {
  return remaining > step
    ? `Show ${step} more of ${formatCount(remaining)}`
    : `Show ${formatCount(remaining)} more`;
}

export function rowDetails(db: Database, target: Target) {
  const { targetKind, rowCounts, conflictCount } = target;
  const schema =
    targetKind === "table" || targetKind === "entity"
      ? target.schemaName
      : undefined;
  const kind = {
    table: "",
    schema: "schema",
    entity: "entity",
    metric_view: "metric view",
  }[targetKind];
  const counts = [
    { sign: "+", value: rowCounts.added, label: "added" },
    { sign: "~", value: rowCounts.modified, label: "changed" },
    { sign: "−", value: rowCounts.deleted, label: "removed" },
  ].filter((count) => count.value > 0);
  const spoken = [
    target.name,
    kind,
    db.displayName,
    schema,
    ...counts.map((c) => `${formatCount(c.value)} ${c.label}`),
    target.structureChanged && "structure changed",
    conflictCount > 0 &&
      `${formatCount(conflictCount)} ${conflictCount === 1 ? "conflict" : "conflicts"}`,
  ]
    .filter(Boolean)
    .join(", ");
  return { schema, counts, spoken };
}
