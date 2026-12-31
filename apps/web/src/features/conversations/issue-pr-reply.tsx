import { useQueries } from "@tanstack/react-query";
import type { ConversationThread } from "@work-system/protocol/conversations";
import {
  type PullReplySummary,
  pullCommands,
} from "@work-system/protocol/projects";
import { ReviewSummary } from "@work-system/ui/patterns/pr/review-summary";
import { NestedReply } from "@work-system/ui/patterns/thread/nested-reply";
import {
  ThreadRow,
  type ThreadRowProps,
} from "@work-system/ui/patterns/thread/thread-row";
import { type Connection, projectKey } from "../projects/data";
import { dataStatusBlock } from "../projects/data-apply";
import { dataOnlyStatusQuery } from "../projects/device-pull-detail";
import { useProjectEvents } from "../projects/live";
import { pullDataQuery } from "../projects/pull-data";

// pullState reads the data lines of 08 DR-12 right after file conflicts, so
// they replace every open status that follows (03 PT-02).
export const statesAfterDataLines = new Set<PullReplySummary["state"]>([
  "changes-requested",
  "checks-failing",
  "checks-running",
  "review-required",
  "blocked",
  "ready-to-merge",
  "ready-for-review",
]);

/**
 * The status and reviewers of PR rows under the given Issues (03 PT-08). The
 * Issue's replies rely on the root Issue card to load its list, while other
 * lists load the list of each PR row's Issue.
 */
export function usePRReplySummaries(
  p: Connection,
  issueIds: readonly string[],
  load: boolean,
) {
  useProjectEvents(p.session);
  const lists = useQueries({
    queries: issueIds.map((issueId) => ({
      queryKey: [...projectKey(p), pullCommands.list.name, { issueId }],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(pullCommands.list, { issueId }, signal),
      enabled: load,
      retry: false,
    })),
  });
  const summaries = lists.flatMap((list) => list.data?.replySummaries ?? []);
  const withData = summaries.filter(
    (summary) => summary.dataVersion && statesAfterDataLines.has(summary.state),
  );
  // The same data check as the PR header (08 DR-12, #2252), sharing its cache.
  // Data-only pull requests have no head commit and use their header's query.
  const dataChecks = useQueries({
    queries: withData.map((summary) =>
      summary.headSha === null
        ? dataOnlyStatusQuery(p, summary.threadId)
        : pullDataQuery(p, summary.threadId, summary.dataVersion, true),
    ),
  });
  const byThread = new Map<string, PullReplySummary>();
  for (const summary of summaries) {
    const check = dataChecks[withData.indexOf(summary)];
    if (!check) {
      byThread.set(summary.threadId, summary);
      continue;
    }
    // Without the data lines the status could claim a merge-ready PR.
    if (check.isPending) continue;
    const block = check.isError
      ? undefined
      : dataStatusBlock(check.data, summary.dataVersion);
    byThread.set(summary.threadId, {
      ...summary,
      state: !block
        ? summary.state
        : block === "conflicts"
          ? "data-conflicts"
          : "review-required",
    });
  }

  return (
    row: Pick<
      ConversationThread,
      "id" | "type" | "deletedAt" | "parentThreadId" | "isPrivate"
    >,
  ) => {
    if (row.type !== "pr" || row.deletedAt || !row.parentThreadId) return;
    const summary = byThread.get(row.id);
    if (
      !summary ||
      summary.issueId !== row.parentThreadId ||
      summary.isPrivate !== row.isPrivate
    )
      return;
    return summary;
  };
}

export function ThreadRowWithPRSummary({
  summary,
  nested,
  last,
  headerAction,
  ...row
}: ThreadRowProps & {
  summary?: PullReplySummary;
  nested?: boolean;
  last?: boolean;
}) {
  if (nested)
    return <NestedReply {...row} headerAction={headerAction} last={last} />;
  if (!summary) return <ThreadRow {...row} headerAction={headerAction} />;
  const review = (
    <ReviewSummary
      size="sm"
      state={summary.state}
      baseBranch={summary.baseBranch}
      reviewers={summary.reviewers}
    />
  );
  return (
    <ThreadRow
      {...row}
      className="[&>[data-slot=thread-row-content]]:max-w-none [&_[data-slot=thread-body]]:max-w-300"
      headerAction={
        headerAction ? (
          <div className="flex items-center gap-2">
            {review}
            {headerAction}
          </div>
        ) : (
          review
        )
      }
    />
  );
}
