import type { dataPullSummary } from "@work-system/protocol/data-pulls";
import type { DataChangesProps } from "@work-system/ui/patterns/pr/data-changes";
import type { z } from "zod";

export function dataChangeRows(
  summary: z.output<typeof dataPullSummary>,
  {
    checkedDatabase,
    showUnconfirmed = false,
  }: { checkedDatabase?: string; showUnconfirmed?: boolean } = {},
) {
  const targets: DataChangesProps["targets"] = [];
  const status: NonNullable<DataChangesProps["status"]> = [];
  let hiddenChanges = false;
  let conflicts = 0;
  const visibleName = (rdbId: string) => {
    const database = summary.databases.find(
      (entry) => entry.access === "visible" && entry.rdbId === rdbId,
    );
    return database?.access === "visible" ? database.displayName : undefined;
  };
  for (const database of summary.databases) {
    if (database.access === "restricted") {
      hiddenChanges = true;
      continue;
    }
    for (const target of database.targets) {
      conflicts += target.conflictCount;
      targets.push({
        id: target.targetId,
        kind:
          target.targetKind === "metric_view"
            ? "metric-view"
            : target.targetKind,
        name: target.name,
        schemaName: target.schemaName,
        databaseName: database.displayName,
        counts: target.rowCounts,
        schemaChanged: target.structureChanged,
        conflict: target.conflictCount > 0,
      });
    }
    if (
      database.state === "pending" &&
      database.targets.length > 0 &&
      database.targets.every((target) => target.conflictCount === 0)
    ) {
      if (checkedDatabase === database.rdbId)
        status.push({ kind: "can-apply", databaseName: database.displayName });
      else if (showUnconfirmed)
        status.push({
          kind: "unconfirmed",
          databaseName: database.displayName,
        });
    }
    if (database.state === "applied")
      status.push({ kind: "applied", databaseName: database.displayName });
    if (database.state === "failed")
      status.push({ kind: "not-applied", databaseName: database.displayName });
  }
  if (conflicts) status.push({ kind: "conflicts", count: conflicts });
  const review = summary.reviewState;
  const stale =
    review?.approval === "stale" ||
    summary.mergeBlock?.code === "stale_approval";
  // Each RDB that still lacks an approval, also for a viewer who can't merge (08 DR-12).
  if (review?.awaitingApproval && review.state === "open" && !stale) {
    for (const rdbId of review.awaitingApproval.rdbIds)
      status.push({ kind: "needs-approval", databaseName: visibleName(rdbId) });
    if (review.awaitingApproval.restricted)
      status.push({ kind: "needs-approval" });
  } else if (summary.mergeBlock?.code === "review_required") {
    const [database] = summary.databases;
    status.push({
      kind: "needs-approval",
      databaseName:
        summary.databases.length === 1 && database?.access === "visible"
          ? database.displayName
          : undefined,
    });
  }
  // The viewer's own approval that doesn't count for an RDB (08 DR-12, P-308).
  if (review?.uncountedApproval && review.state === "open") {
    for (const rdbId of review.uncountedApproval.rdbIds)
      status.push({
        kind: "approval-not-counted",
        databaseName: visibleName(rdbId),
      });
    if (review.uncountedApproval.restricted)
      status.push({ kind: "approval-not-counted" });
  }
  if (stale) status.push({ kind: "changed-after-approval" });
  return { targets, hiddenChanges, status };
}
