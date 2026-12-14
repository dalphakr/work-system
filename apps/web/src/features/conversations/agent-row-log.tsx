import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { WorkLogItem } from "@work-system/ui/patterns/agent/work-log";
import { useLayoutEffect, useMemo, useRef } from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { historyIssueChanged } from "../../history-access";
import { workspaceOrigin } from "../../registered-workspaces";
import { localCommand } from "../local/client";
import {
  changesLocation,
  retainedChangesLocation,
} from "../structured-data/location";
import { agentActive, type RunSnapshot } from "./agent-run-data";

const result = z.object({
  entries: z.array(
    z.object({
      id: z.uuid(),
      database: z.string(),
      branch: z.union([z.literal("original"), z.uuid()]),
      schema: z.string(),
      table: z.string(),
      count: z.int().positive(),
      issueKey: z.string().optional(),
      retained: z.literal(true).optional(),
    }),
  ),
});

export function useRunRowLog(
  p: Pick<ScreenProps, "session" | "navigate">,
  run: RunSnapshot,
  onDevice: boolean,
): WorkLogItem[] {
  const { workspace, member } = p.session;
  const scope = {
    expectedWorkspaceId: workspace.id,
    expectedMemberId: member.id,
    threadId: run.threadId,
    runId: run.runId,
    answerId: run.answerId,
  };
  const enabled = onDevice && run.logsVisible;
  // Membership, table changes and reconnect reset this existing reader-scoped query prefix.
  const client = useQueryClient();
  const origin = typeof window === "undefined" ? undefined : workspaceOrigin();
  const queryKey = useMemo(
    () => [
      "table-rows",
      workspace.id,
      member.id,
      "run-row-log",
      origin,
      run.threadId,
      run.runId,
      run.answerId,
      run.state,
    ],
    [
      workspace.id,
      member.id,
      origin,
      run.threadId,
      run.runId,
      run.answerId,
      run.state,
    ],
  );
  const query = useQuery({
    queryKey,
    enabled,
    retry: false,
    gcTime: 0,
    queryFn: async () =>
      result.parse(await localCommand("local.data.getRunRowLog", scope))
        .entries,
    refetchInterval: agentActive(run.state) ? 1500 : false,
  });
  const { refetch } = query;
  const lifetime = useRef<AbortController | null>(null);
  // Only a settled success in this mounted registration can survive a background poll.
  const confirmed = useRef<typeof queryKey | null>(null);
  useLayoutEffect(() => {
    if (!enabled || !query.isSuccess || query.isPaused)
      confirmed.current = null;
    else if (!query.isFetching) confirmed.current = queryKey;
  }, [enabled, queryKey, query.isSuccess, query.isFetching, query.isPaused]);

  useLayoutEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    lifetime.current = controller;
    window.addEventListener(
      historyIssueChanged,
      () => void client.resetQueries({ queryKey, exact: true }),
      {
        signal: controller.signal,
      },
    );
    return () => controller.abort();
  }, [enabled, client, queryKey]);
  if (
    !enabled ||
    !query.isSuccess ||
    query.isPaused ||
    (query.isFetching && confirmed.current !== queryKey)
  )
    return [];
  return query.data.map((row) =>
    rowChangeLogItem(
      row,
      async () => {
        const active = lifetime.current;
        if (!active || active.signal.aborted) return;
        try {
          const current = await refetch({ throwOnError: true });
          if (
            !active.signal.aborted &&
            current.isSuccess &&
            current.fetchStatus === "idle"
          )
            return current.data.find((entry) => entry.id === row.id);
        } catch {
          // A denied or cancelled read cannot authorize opening the local Diff.
          return;
        }
      },
      p.navigate,
    ),
  );
}

type Row = z.output<typeof result>["entries"][number];

export function rowChangeLogItem(
  row: Row,
  refresh: () => Promise<Row | undefined>,
  navigate: ScreenProps["navigate"],
): WorkLogItem {
  return {
    id: row.id,
    type: "message",
    content: (
      <button
        type="button"
        className="text-left text-sm hover:underline focus-visible:underline"
        onClick={async () => {
          const verified = await refresh();
          if (!verified || verified.id !== row.id) return;
          if (verified.retained)
            navigate(
              retainedChangesLocation(verified.database, verified.branch),
              { element: "link" },
            );
          else if (verified.branch === "original" || verified.issueKey)
            navigate(
              changesLocation(
                verified.database,
                verified.issueKey ?? "original",
              ),
              { element: "link" },
            );
        }}
      >{`Changed ${row.count} rows in ${row.schema}.${row.table}`}</button>
    ),
  };
}
