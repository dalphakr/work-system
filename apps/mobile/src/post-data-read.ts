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
  const input = {
    pullRequestId: threadId,
    includeReviewState: true,
    includeConflicts: true,
  } as const;
  return queryOptions({
    // The endpoint always returns its latest revision. A simultaneous
    // list refresh must join the same read, even if it raises the floor.
    queryKey: ["data", dataPullCommands.get.name, input] as const,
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
              (error.code !== "review_summary_unsupported" &&
                error.code !== "conflict_summary_unsupported")
            )
              throw error;
            signal.throwIfAborted();
            return api.call(
              dataPullCommands.get,
              error.code === "conflict_summary_unsupported"
                ? { pullRequestId: threadId, includeReviewState: true }
                : { pullRequestId: threadId },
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

export type DatabaseNotice =
  | "applied"
  | "applying"
  | "failed"
  | "conflicts"
  | "not-applied"
  | "approval"
  | "other-approval"
  | "uncounted";
export type ChangeGroup = { db: Database; notices: DatabaseNotice[] };

export function summaryRows(
  summary: Summary,
  fileState?: "draft" | "open" | "files_merged" | "merged" | "closed",
) {
  const review = summary.reviewState;
  const state = fileState ?? review?.state;
  const groups: ChangeGroup[] = [];
  const pending = new Set(review?.awaitingApproval?.rdbIds);
  const uncounted = new Set(review?.uncountedApproval?.rdbIds);
  let restricted = false;
  let conflicts = 0;
  let total = 0;

  for (const db of summary.databases) {
    if (db.access === "restricted") {
      restricted = true;
      continue;
    }
    const notices: DatabaseNotice[] = [];
    if (db.state !== "pending") notices.push(db.state);
    else if (pending.has(db.rdbId))
      notices.push(
        review?.canReview.includes("approve") && !uncounted.has(db.rdbId)
          ? "approval"
          : "other-approval",
      );
    else if (state === "closed" || state === "files_merged")
      notices.push("not-applied");
    if (uncounted.has(db.rdbId)) notices.push("uncounted");
    groups.push({ db, notices });
    total += db.targets.length;
    for (const target of db.targets) conflicts += target.conflictCount;
  }
  const hidden: DatabaseNotice[] = [];
  if (restricted) {
    // The protocol deliberately folds all inaccessible databases into one
    // anonymous row. Never infer names or a database count from this marker.
    if (review?.awaitingApproval?.restricted) hidden.push("other-approval");
    if (review?.uncountedApproval?.restricted) hidden.push("uncounted");
  }
  // Resolve progress from the same visible groups as the receipts. A
  // restricted marker cannot tell us whether an application failed.
  const applying = groups.some(({ db }) => db.state === "applying");
  const applied = groups.some(({ db }) => db.state === "applied");
  const failures = groups.filter(({ db }) => db.state === "failed").length;
  const failed = failures > 0;
  const receiptConflict = groups.some(({ db }) => db.state === "conflicts");
  const conflict = conflicts > 0 || receiptConflict;
  const awaiting =
    groups.some(
      ({ notices }) =>
        notices.includes("approval") || notices.includes("other-approval"),
    ) || hidden.includes("other-approval");
  const approved = review?.approval === "current";
  const stale = review?.approval === "stale";
  const reviewable =
    state === "open" &&
    review?.state === "open" &&
    !conflicts &&
    groups.some(({ db }) => db.state === "pending") &&
    groups.every(({ db }) => db.state === "pending" || db.state === "applied");
  const toApply = groups
    .filter(
      ({ db }) =>
        db.state === "failed" ||
        (state === "files_merged" && db.state === "pending"),
    )
    .map(({ db }) => db.displayName);
  // A folded row carries no receipt. Only refer to remaining changes when a
  // visible receipt and the pull's own state demonstrate partial application.
  const desktopApply =
    (toApply.length > 0 ||
      (applied &&
        restricted &&
        (state === "open" || state === "files_merged"))) &&
    state !== "merged" &&
    state !== "closed" &&
    state !== "draft" &&
    !applying &&
    !conflict &&
    !awaiting &&
    groups.length > 0;
  const conflictSummary = conflicts ? conflictLabel(groups, conflicts) : null;
  const hint =
    conflict && state && state !== "closed" && state !== "merged"
      ? `${conflictSummary ?? "Conflicts"} must be resolved on\u00a0desktop ${state === "files_merged" ? "before the data can be applied." : "before merging."}`
      : desktopApply
        ? applicationHint(toApply, state === "files_merged")
        : !reviewable
          ? null
          : review.mergeAllowed
            ? "You can merge this on desktop."
            : review.canReview.includes("approve") &&
                (review.mergeBlockReason === "review_required" ||
                  review.mergeBlockReason === "stale_approval")
              ? "You can approve this on desktop."
              : null;
  return {
    applying,
    applied,
    failed,
    failures,
    receiptConflict,
    conflictSummary,
    conflict,
    awaiting,
    approved,
    state,
    groups,
    total,
    hidden,
    restricted,
    conflicts,
    stale,
    hint,
  };
}

const conjunction = new Intl.ListFormat("en-US", { type: "conjunction" });
const nouns = {
  table: ["table", "tables"],
  schema: ["schema", "schemas"],
  entity: ["entity", "entities"],
  metric_view: ["metric view", "metric views"],
} as const;

function conflictLabel(groups: ChangeGroup[], conflicts: number) {
  const count = { table: 0, schema: 0, entity: 0, metric_view: 0 };
  for (const { db } of groups) {
    for (const t of db.targets) {
      if (t.conflictCount) count[t.targetKind]++;
    }
  }
  const kinds = (Object.keys(count) as (keyof typeof count)[])
    .filter((key) => count[key] > 0)
    .map(
      (key) =>
        `${formatCount(count[key])}\u00a0${nouns[key][count[key] === 1 ? 0 : 1]}`,
    );
  return `${formatCount(conflicts)}\u00a0${conflicts === 1 ? "conflict" : "conflicts"} in ${conjunction.format(kinds)}`;
}

function applicationHint(names: string[], filesMerged: boolean) {
  const subject = names.length
    ? conjunction.format(names)
    : "The remaining changes";
  const command = filesMerged
    ? "Apply\u00a0data\u00a0changes"
    : "Merge\u00a0pull\u00a0request";
  return `${subject} can be applied with ${command} on\u00a0desktop.`;
}

// Keep every conflict visible, without rearranging the server's array.
// An expansion should never leave a single object hidden.
export function disclosure(targets: Target[], requested = 5) {
  const conflicts: Target[] = [];
  const rest: Target[] = [];
  for (const target of targets) {
    (target.conflictCount > 0 ? conflicts : rest).push(target);
  }
  const through = (n: number) => (n + 1 >= targets.length ? targets.length : n);
  const initial = through(Math.max(5, conflicts.length));
  const limit = through(Math.max(initial, requested));
  return {
    initial,
    limit,
    remaining: targets.length - limit,
    visible: conflicts.concat(rest.slice(0, limit - conflicts.length)),
  };
}

export function changeBadge(target: Target) {
  if (!target.structureChanged) return null;
  return target.targetKind === "table" || target.targetKind === "schema"
    ? "Structure"
    : "Definition";
}

const number = new Intl.NumberFormat("en-US");
export const formatCount = number.format;
export const step = 50;
export function moreLabel(remaining: number) {
  return remaining > step + 1
    ? `Show ${step} more of ${formatCount(remaining)}`
    : `Show ${formatCount(remaining)} more`;
}

export function changeCounts({ rowCounts }: Target) {
  return [
    { sign: "+", value: rowCounts.added, label: "added" },
    { sign: "~", value: rowCounts.modified, label: "changed" },
    { sign: "−", value: rowCounts.deleted, label: "removed" },
  ].filter((count) => count.value > 0);
}

export function rowDetails(target: Target) {
  const { targetKind, conflictCount } = target;
  const schema = targetKind === "schema" ? undefined : target.schemaName;
  const kind = {
    table: "Table",
    schema: "Schema",
    entity: "Entity",
    metric_view: "Metric View",
  }[targetKind];
  const counts = changeCounts(target);
  const spoken = [
    target.name,
    kind.toLowerCase(),
    schema,
    ...counts.map(
      (c) =>
        `${formatCount(c.value)} ${c.value === 1 ? "row" : "rows"} ${c.label}`,
    ),
    target.structureChanged &&
      (changeBadge(target) === "Structure"
        ? "structure changed"
        : "definition changed"),
    conflictCount > 0 &&
      `${formatCount(conflictCount)} ${conflictCount === 1 ? "conflict" : "conflicts"}`,
  ]
    .filter(Boolean)
    .join(", ");
  return { schema, kind, counts, spoken };
}
