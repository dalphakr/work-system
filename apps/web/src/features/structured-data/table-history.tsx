import { useInfiniteQuery } from "@tanstack/react-query";
import { cloudAgentServiceNames } from "@work-system/protocol/cloud-agent-author";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import type { RdbSummary } from "@work-system/protocol/rdb";
import { externalTableRevertBlock } from "@work-system/protocol/table-drop";
import { parsedViewChange } from "@work-system/protocol/view-ddl";
import {
  formatExactDateTime,
  relativeTime,
} from "@work-system/ui/lib/date-time";
import { cn } from "@work-system/ui/lib/utils";
import { DataDiff } from "@work-system/ui/patterns/structured-data/data-diff";
import {
  disabledEditHint,
  resolveEditBlock,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import { NoAccessState } from "@work-system/ui/screens/structured-data/structured-data-states";
import {
  DataHistoryItem,
  TableHistory,
  TableHistoryTabHeader,
} from "@work-system/ui/screens/structured-data/table-history";
import { useState } from "react";
import type { z } from "zod";
import { CommandError, refusedInput } from "../../api";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { isIPad } from "../../ipad/platform";
import { recordingAgentNames } from "../projects/data-pull-diff";
import { useBranch, useDeviceBranches } from "./data-branch";
import {
  HistoryRevertDialog,
  hasUnkeptHistoryData,
  unkeptRevertHint,
} from "./history-revert-dialog";
import { RetainedValues } from "./retained-values";
import { tableHistoryDiffs } from "./table-history-diff";

type Cursor = z.output<typeof dataHistoryCommands.list.output>["nextCursor"];

const firstPage: Cursor = null;

export function OriginalTableHistory({
  p,
  database,
  schema,
  table,
  branchId,
  readOnly,
}: {
  p: ScreenProps;
  database: RdbSummary;
  schema: string;
  table: string;
  branchId: string;
  readOnly: boolean;
}) {
  const layout = frameLayouts(useFramePlacement());
  const { branch } = useBranch(p, branchId);
  const device = useDeviceBranches(p);
  const [reverting, setReverting] = useState<string>();
  const editContext = {
    client: device.isSuccess ? "desktop" : "runtime-disconnected",
    database: {
      joined: !!database.my_role,
      readOnly: !database.can_write,
      reviewRequired: database.require_review,
    },
    branch: branch ?? { kind: "original" },
    productData: schema === "work_system",
  } as const;
  const history = useInfiniteQuery({
    queryKey: [
      "table-history",
      p.session.workspace.id,
      p.session.member.id,
      database.id,
      schema,
      table,
    ],
    initialPageParam: firstPage,
    retry: false,
    gcTime: 0,
    queryFn: async ({
      signal,
      pageParam,
    }: {
      signal: AbortSignal;
      pageParam: Cursor;
    }) => {
      const input = {
        rdb: database.id,
        schema,
        table,
        ...(pageParam ? { cursor: pageParam } : {}),
      };
      try {
        const page = await p.command(
          dataHistoryCommands.list,
          { ...input, includeRevertStatus: true },
          signal,
        );
        return { ...page, supportsRevert: true };
      } catch (error) {
        if (
          !(
            error instanceof CommandError &&
            error.status === 400 &&
            error.code === "invalid_input" &&
            refusedInput(error) === 'Unrecognized key: "includeRevertStatus"'
          )
        )
          throw error;
        const page = await p.command(dataHistoryCommands.list, input, signal);
        return { ...page, supportsRevert: false };
      }
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  if (
    history.error instanceof CommandError &&
    [403, 404].includes(history.error.status)
  )
    return <NoAccessState />;
  const entries =
    history.data?.pages.flatMap((page) =>
      page.items.map((item) => ({ item, supportsRevert: page.supportsRevert })),
    ) ?? [];
  function disabledHint(item: (typeof entries)[number]["item"]) {
    const reason =
      item.revertBlockedReason ??
      (database.kind === "postgres"
        ? externalTableRevertBlock(item.changes)
        : undefined);
    if (reason) return reason;
    if (item.revertBlockedByUnkeptData || hasUnkeptHistoryData(item.changes))
      return unkeptRevertHint;
    const editBlock = resolveEditBlock({
      ...editContext,
      view:
        readOnly && !item.changes.some((change) => parsedViewChange(change)),
    });
    if (editBlock) return disabledEditHint(editBlock);
    if (!branch) return "This data branch is unavailable.";
    if (item.source === "pull_request" && !item.pullRequest)
      return "You don't have access to this pull request.";
  }
  const selected = entries.find(({ item }) => item.id === reverting);
  return (
    <>
      <FrameHeader>
        <TableHistoryTabHeader layout={layout.header} tableName={table} />
      </FrameHeader>
      <TableHistory
        className={cn(
          "@container/table-history",
          "@max-sm/table-history:[&_[data-slot=data-target]]:grid @max-sm/table-history:[&_[data-slot=data-target]]:grid-cols-[auto_minmax(0,1fr)] @max-sm/table-history:[&_[data-slot=data-target]]:gap-y-1",
          "@max-sm/table-history:[&_[data-slot=item-content]]:grid @max-sm/table-history:[&_[data-slot=item-content]]:gap-0",
          "@max-sm/table-history:[&_[data-slot=item-title]]:block @max-sm/table-history:[&_[data-slot=item-title]]:w-auto @max-sm/table-history:[&_[data-slot=item-title]]:wrap-anywhere",
          "@max-sm/table-history:[&_[data-slot=item-description]]:wrap-anywhere @max-sm/table-history:[&_[data-slot=item-actions]]:col-span-full @max-sm/table-history:[&_[data-slot=item-actions]]:flex-wrap",
        )}
        state={
          history.isError
            ? "error"
            : history.isPending ||
                (history.isFetching && !history.isFetchingNextPage)
              ? "loading"
              : entries.length
                ? "ready"
                : "empty"
        }
        hasMore={history.hasNextPage}
        loadingMore={history.isFetchingNextPage}
        onLoadMore={() => void history.fetchNextPage()}
        onRetry={() => void history.refetch()}
      >
        {entries.map(({ item, supportsRevert }) => {
          const diffs = tableHistoryDiffs(item.changes, database.display_name);
          const counts = { added: 0, modified: 0, deleted: 0 };
          for (const diff of diffs) {
            counts.added += diff.target.counts.added;
            counts.modified += diff.target.counts.modified;
            counts.deleted += diff.target.counts.deleted;
          }
          const pull = item.pullRequest;
          const agents = [
            ...new Set(
              Object.values(
                recordingAgentNames(item.changes, item.recordedAgentNames),
              ),
            ),
          ];
          return (
            <DataHistoryItem
              key={item.id}
              entry={{
                id: item.id,
                actor: item.actor.cloudAgent
                  ? {
                      name: item.actor.name,
                      cloudAgent: {
                        service:
                          cloudAgentServiceNames[item.actor.cloudAgent.service],
                        connectedBy: item.actor.cloudAgent.connectedBy,
                        disconnected: item.actor.cloudAgent.disconnected,
                      },
                    }
                  : item.actor,
                kind: item.source === "apply" ? "applied" : "merged",
                pullRequestTitle: pull?.title ?? "pull request",
                changeCount: item.changes.length,
                agentName: agents.length ? agents.join(", ") : undefined,
                allowedBy: item.actor.allowedBy?.name,
                timestamp: relativeTime(item.createdAt),
                exactTimestamp: formatExactDateTime(item.createdAt),
                counts,
              }}
              onOpenPullRequest={
                pull
                  ? () => p.navigate({ kind: "pull-request", id: pull.id })
                  : undefined
              }
              revertDisabledHint={
                supportsRevert ? disabledHint(item) : undefined
              }
              onRevert={
                supportsRevert ? () => setReverting(item.id) : undefined
              }
            >
              {diffs.map((group) => (
                <DataDiff
                  filterLoaded={isIPad()}
                  key={group.target.id}
                  {...group}
                  defaultOpen
                />
              ))}
              {item.changes.map((change) => (
                <RetainedValues key={change.id} change={change} />
              ))}
            </DataHistoryItem>
          );
        })}
      </TableHistory>
      {selected?.supportsRevert && branch && !disabledHint(selected.item) && (
        <HistoryRevertDialog
          key={selected.item.id}
          p={p}
          entryId={selected.item.id}
          branch={branchId}
          branchName={branch.kind === "original" ? "Original" : branch.issueKey}
          rdb={database.id}
          databaseName={database.display_name}
          close={() => setReverting(undefined)}
        />
      )}
    </>
  );
}
