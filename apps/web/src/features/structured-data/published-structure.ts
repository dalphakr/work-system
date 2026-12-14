import { useQuery } from "@tanstack/react-query";
import { pullCommands } from "@work-system/protocol/projects";
import { type Connection, projectKey, useData } from "../projects/data";
import type { Change } from "./device-edits";
import { readPublishedStructure } from "./read-published-structure";

/**
 * The device's changes with the table creations, drops, and renames and the
 * schema creations, renames, and drops of the Issue's open data pull request
 * in front of them. After an
 * upload the device no longer holds those, but the branch still shows them
 * until the merge (08 DV-01, DV-05, DV-06). A change the device still holds
 * keeps the device's copy.
 */
export function useWithPublishedStructure(
  p: Connection,
  rdb: string | undefined,
  branchId: string | null | undefined,
  own: readonly Change[],
): { changes: readonly Change[]; loading: boolean } {
  const issueId = branchId && branchId !== "original" ? branchId : undefined;
  const pulls = useData(
    p,
    pullCommands.list,
    { issueId, includeDataPull: true },
    !!issueId,
  );
  const pull = issueId ? pulls.data?.dataPull : undefined;
  const creates = useQuery({
    queryKey: [
      ...projectKey(p),
      "published-structure",
      rdb,
      pull?.threadId,
      pull?.dataVersion,
    ],
    enabled: !!rdb && !!pull,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!rdb || !pull) throw new Error("Missing pull request");
      return readPublishedStructure(p.command, rdb, pull.threadId, signal);
    },
  });
  const published = creates.data ?? [];
  return {
    changes: published.length
      ? [
          ...published.filter(
            (change) => !own.some((mine) => mine.id === change.id),
          ),
          ...own,
        ]
      : own,
    loading: !!issueId && (pulls.isPending || (!!pull && creates.isPending)),
  };
}
