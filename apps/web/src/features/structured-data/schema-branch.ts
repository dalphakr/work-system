import { useQuery } from "@tanstack/react-query";
import type { RdbSummary } from "@work-system/protocol/rdb";
import { searchCommands } from "@work-system/protocol/search";
import { type Connection, projectKey } from "../projects/data";
import { useBranch, useBranchId, useDeviceBranches } from "./data-branch";
import { deviceScope, deviceSnapshot } from "./device-edits";
import { issueAtAddress } from "./issue-address";

export function useSchemaBranch(
  p: Connection,
  database: RdbSummary | undefined,
  issueKey?: string | null,
) {
  const selected = useBranchId(p.session);
  const address = useQuery({
    queryKey: [...projectKey(p), "schema-issue-address", issueKey],
    enabled: !!issueKey,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) =>
      issueKey
        ? ((await issueAtAddress(issueKey, (input) =>
            p.command(searchCommands.threads, input, signal),
          )) ?? null)
        : null,
  });
  // A branchless detail address fixes Original. Lists omit the argument.
  const id =
    issueKey === null ? "original" : issueKey ? address.data : selected;
  const { branch, issue } = useBranch(p, id ?? "original");
  const device = useDeviceBranches(p);
  const current = id && (!issueKey || !address.isFetching) ? branch : undefined;
  const enabled = !!(database?.my_role && current && device.isSuccess);
  const snapshot = useQuery({
    queryKey: [...projectKey(p), "schema-device-changes", database?.id, id],
    enabled,
    retry: false,
    gcTime: 0,
    refetchInterval: 15000,
    queryFn: () => {
      if (!database || !id) throw new Error("Missing data branch");
      return deviceSnapshot(deviceScope(p.session, database.id, id));
    },
  });
  return {
    id,
    branch: current,
    device,
    issue,
    address,
    snapshot,
    // The snapshot is keyed by this branch id, so a refetch of the Issue does not drop its changes.
    changes:
      database?.my_role && id && device.isSuccess && snapshot.isSuccess
        ? snapshot.data.changes
        : [],
  };
}
