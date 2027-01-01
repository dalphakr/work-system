import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ApplyDataChangesButton,
  DataChanges,
  HiddenDataChanges,
} from "@work-system/ui/patterns/pr/data-changes";
import { MergeFailure } from "@work-system/ui/patterns/pr/merge-button";
import { RotateCwIcon } from "lucide-react";
import type { ReactNode } from "react";
import { CommandError, refusedInput } from "../../api";
import { type Connection, projectKey, retryBusyDataCommand } from "./data";
import { applyDataVersion, dataMergeBlock } from "./data-apply";
import { dataChangeRows } from "./data-change-rows";
import { dataPullDiffAddress } from "./data-pull-diff";
import type { CommentAnchor } from "./data-review-comments";
import { RecordedDiff } from "./device-pull-detail";
import { useProjectEvents } from "./live";
import type { DataDiffJump } from "./use-data-diff-jump";

export function usePullData(
  connection: Connection,
  pullId: string,
  version?: number,
  checkConflicts = false,
) {
  useProjectEvents(connection.session);
  const options = pullDataQuery(connection, pullId, version, checkConflicts);
  const summary = useQuery(options);
  return { ...summary, queryKey: options.queryKey, checkConflicts };
}

export function pullDataQuery(
  connection: Connection,
  pullId: string,
  version?: number,
  checkConflicts = false,
) {
  return queryOptions({
    queryKey: [
      ...projectKey(connection),
      dataPullCommands.get.name,
      pullId,
      version,
      checkConflicts,
    ],
    queryFn: async ({ signal }) => {
      try {
        return await connection.command(
          dataPullCommands.get,
          {
            pullRequestId: pullId,
            includeReviewState: true,
            ...(checkConflicts && { includeConflicts: true }),
          },
          signal,
        );
      } catch (error) {
        if (
          !(error instanceof CommandError) ||
          error.status !== 400 ||
          error.code !== "invalid_input" ||
          !/^Unrecognized key(?:s)?: "includeReviewState"$/.test(
            refusedInput(error),
          )
        )
          throw error;
        return connection.command(
          dataPullCommands.get,
          { pullRequestId: pullId },
          signal,
        );
      }
    },
    enabled: !!version,
    // Two readers can ask the shared overlay to check the same pull at once.
    retry: (failureCount, error) =>
      checkConflicts && retryBusyDataCommand(failureCount, error),
    gcTime: 0,
    refetchOnMount: "always",
  });
}

export function PullDataChanges({
  connection,
  pullId,
  version,
  summary,
  onTargetSelect,
}: {
  connection: Connection;
  pullId: string;
  version: number;
  summary: ReturnType<typeof usePullData>;
  onTargetSelect?: (targetId: string) => void;
}) {
  const client = useQueryClient();
  const queryKey = summary.queryKey;
  const check = useMutation({
    mutationFn: async () => {
      const previous = client.getQueryState(queryKey);
      const checked = await connection.command(dataPullCommands.check, {
        pullRequestId: pullId,
      });
      if (
        client.getQueryState(queryKey) === previous &&
        previous?.data?.dataVersion === checked.dataVersion
      ) {
        client.setQueryData(queryKey, {
          ...previous.data,
          ...checked,
          mergeBlock: checked.mergeBlock,
        });
      } else {
        await client.invalidateQueries({ queryKey });
      }
    },
    onError: () => summary.refetch(),
  });
  if (summary.isPending || summary.isFetching)
    return <p role="status">Loading data changes…</p>;
  if (summary.error || !summary.data || summary.data.dataVersion !== version)
    return (
      <div role="alert">
        Couldn't load data changes.{" "}
        <Button variant="outline" onClick={() => void summary.refetch()}>
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </div>
    );
  if (!summary.data.databases.length) return null;
  // The server checks built-in changes but external checks don't cover every
  // target kind. Pending and zero reported conflicts aren't proof on their own.
  const checkedDatabase =
    summary.checkConflicts &&
    summary.data.reviewState?.mergeAllowed &&
    summary.data.mergeBlock === null
      ? connection.session.workspace.id
      : undefined;
  return (
    <>
      <DataChanges
        onTargetSelect={onTargetSelect}
        {...dataChangeRows(summary.data, {
          checkedDatabase,
          showUnconfirmed: summary.checkConflicts,
        })}
        onCheckAgain={() => check.mutate()}
        checking={check.isPending}
      />
      {check.error && <p role="alert">Couldn't check data changes</p>}
    </>
  );
}

export function MixedPullDataDiff({
  connection,
  pullId,
  version,
  jump,
  summary,
  setFailure,
  head,
  reviewNotes,
  onDataComment,
}: {
  connection: Connection;
  pullId: string;
  version: number;
  jump?: DataDiffJump;
  summary: ReturnType<typeof usePullData>;
  setFailure: (message: string) => void;
  head: string;
  reviewNotes: ReadonlyMap<string, ReactNode[]>;
  onDataComment?: (
    rdb: string,
    anchor: CommentAnchor,
    body: string,
    location: string,
  ) => void;
}) {
  const cache = useQueryClient();
  if (summary.isError)
    return (
      <p role="alert">
        Couldn't load data changes.{" "}
        <Button variant="outline" onClick={() => void summary.refetch()}>
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </p>
    );
  if (
    !summary.isSuccess ||
    summary.isFetching ||
    summary.data.dataVersion !== version
  )
    return <p role="status">Loading data changes…</p>;
  const { databases } = summary.data;
  return (
    <div className="space-y-2 px-4">
      {databases.some((db) => db.access === "restricted") && (
        <HiddenDataChanges />
      )}
      {databases.map(
        (db) =>
          db.access === "visible" &&
          db.targets.map((target) => {
            const address = dataPullDiffAddress(target);
            return (
              address && (
                <div key={target.targetId}>
                  <RecordedDiff
                    key={JSON.stringify([
                      pullId,
                      version,
                      head,
                      db.rdbId,
                      target.targetId,
                    ])}
                    p={connection}
                    pullId={pullId}
                    version={version}
                    rdb={db.rdbId}
                    databaseName={db.displayName}
                    address={address}
                    targetId={target.targetId}
                    hasConflict={target.conflictCount > 0}
                    actions={null}
                    reviewNotes={reviewNotes}
                    jump={jump}
                    onDataComment={
                      onDataComment &&
                      ((anchor, body, location) =>
                        onDataComment(db.rdbId, anchor, body, location))
                    }
                    includeConflicts={target.conflictCount > 0}
                    refresh={() =>
                      cache.invalidateQueries({
                        queryKey: projectKey(connection),
                      })
                    }
                    setFailure={setFailure}
                  />
                </div>
              )
            );
          }),
      )}
    </div>
  );
}

export function ApplyPullData({
  connection,
  pullId,
  version,
  summary,
  writable,
  headSha,
}: {
  connection: Connection;
  pullId: string;
  version?: number;
  summary: ReturnType<typeof usePullData>;
  writable: boolean;
  headSha: string;
}) {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: async () => {
      if (!version) throw new Error("Data checks are unavailable");
      await applyDataVersion(connection, pullId, version, "session", headSha);
    },
    onSettled: () =>
      client.invalidateQueries({ queryKey: projectKey(connection) }),
  });
  const disabledReason = !writable
    ? "You don't have permission to merge"
    : !version || summary.isFetching || summary.error
      ? "Data checks are unavailable"
      : dataMergeBlock(summary.data, version);
  const failedDatabases =
    !summary.isFetching &&
    !summary.error &&
    summary.data?.dataVersion === version
      ? (summary.data?.databases.flatMap((db) =>
          db.access === "visible" && db.state === "failed"
            ? [db.displayName]
            : [],
        ) ?? [])
      : [];
  const failure = failedDatabases.length
    ? `Couldn't apply data to ${failedDatabases.join(", ")}.`
    : "Couldn't apply the data changes. Refresh the checks and try again.";
  return (
    <div className="grid min-w-0 justify-items-start gap-2 @max-[480px]/pr-post:justify-items-stretch">
      {mutation.error && <MergeFailure reason={failure} />}
      <ApplyDataChangesButton
        disabledReason={disabledReason}
        pending={mutation.isPending}
        onApply={() => {
          if (!disabledReason && !mutation.isPending) mutation.mutate();
        }}
      />
    </div>
  );
}
