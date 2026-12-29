import { useQuery } from "@tanstack/react-query";
import { pullCommands } from "@work-system/protocol/projects";
import { hasProjectRuntime } from "../local/client";
import { type Connection, projectKey, useData } from "../projects/data";
import { deviceScope, deviceSnapshot } from "./device-edits";

export function useIssueTableSource(
  p: Connection,
  rdb: string,
  issueId: string | undefined,
  member: boolean,
  deviceReady: boolean,
  readOriginal = false,
) {
  const pulls = useData(
    p,
    pullCommands.list,
    { issueId, includeDataPull: true },
    !!issueId,
  );
  const deviceBranch = issueId ?? (readOriginal ? "original" : undefined);
  const readDevice =
    !!deviceBranch && member && hasProjectRuntime() && deviceReady;
  const device = useQuery({
    queryKey: [...projectKey(p), "issue-table-changes", rdb, deviceBranch],
    enabled: readDevice,
    retry: false,
    gcTime: 0,
    refetchInterval: 15000,
    queryFn: () => {
      if (!deviceBranch) throw new Error("Missing data branch");
      return deviceSnapshot(deviceScope(p.session, rdb, deviceBranch));
    },
  });
  const publishedReady = !issueId || (pulls.isSuccess && !pulls.isFetching);
  const published =
    issueId && publishedReady ? pulls.data?.dataPull : undefined;
  return {
    published,
    publishedReady,
    publishedError: issueId && !pulls.isFetching ? pulls.error : null,
    retryPublished: pulls.refetch,
    checkingDevice: readDevice && device.isFetching,
    snapshot: readDevice && !device.isError ? device.data : undefined,
    loading: readDevice && device.isPending,
    error: readDevice ? device.error : null,
    retry: device.refetch,
  };
}
