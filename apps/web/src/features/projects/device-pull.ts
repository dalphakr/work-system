import { useQuery } from "@tanstack/react-query";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import {
  type dataPullUpload,
  deviceTargetSelectionGraph,
} from "@work-system/protocol/device-data";
import { rdbCommands } from "@work-system/protocol/rdb";
import type { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { hasProjectRuntime, localCommand } from "../local/client";
import { schemaDependencies } from "../structured-data/created-schema";
import { listVisibleDatabases } from "../structured-data/database-list";
import {
  type Change,
  deviceScope,
  deviceSnapshot,
} from "../structured-data/device-edits";
import { canReadDiscardTargets } from "../structured-data/discard-targets";
import { projectKey } from "./data";
import { dataPullDiffs } from "./data-pull-diff";

export async function loadDevicePullTargets(
  command: ScreenProps["command"],
  rdb: string,
  databaseName: string,
  changes: readonly Change[],
  signal: AbortSignal,
  issueId?: string,
) {
  const groups = dataPullDiffs([...changes], databaseName);
  if (
    !(await canReadDiscardTargets(
      command,
      rdb,
      changes,
      groups,
      signal,
      issueId,
    ))
  )
    return null;
  return groups.map((g) => g.target);
}

async function readDevicePullSource(
  p: ScreenProps,
  issueId: string,
  rdb: string,
  signal: AbortSignal,
) {
  try {
    const database = await p.command(rdbCommands.get, { rdbId: rdb }, signal);
    if (!database.my_role || database.status !== "available") return null;
    const scope = deviceScope(p.session, rdb, issueId);
    const { changes, hash } = await deviceSnapshot(scope);
    signal.throwIfAborted();
    const targets = await loadDevicePullTargets(
      p.command,
      rdb,
      database.display_name,
      changes,
      signal,
      issueId,
    );
    if (!targets) return null;
    return {
      scope,
      hash,
      changes,
      targets,
      visibility: database.visibility,
      dependencies: schemaDependencies(changes, rdb),
      selectionGraph: deviceTargetSelectionGraph(changes),
    };
  } catch (error) {
    if (
      error instanceof CommandError &&
      ([403, 404].includes(error.status) || error.code === "rdb_unavailable")
    )
      return null;
    throw error;
  }
}

export function useDevicePullTargets(
  p: ScreenProps,
  issueId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...projectKey(p), "device-pull-targets", issueId],
    enabled: enabled && hasProjectRuntime(),
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      const { rdbs } = await listVisibleDatabases((input) =>
        p.command(rdbCommands.list, input, signal),
      );
      const sources = await Promise.all(
        rdbs
          .filter(({ status, my_role }) => status === "available" && my_role)
          .map(({ id }) => readDevicePullSource(p, issueId, id, signal)),
      );
      return sources.filter((source) => source !== null);
    },
  });
}
type UploadIntent = z.output<typeof dataPullUpload>;
export async function submitDevicePull(input: UploadIntent) {
  const receipt = dataUploadReceipt.parse(
    await localCommand("local.data.upload", input),
  );
  return {
    kind: "pull-request",
    id:
      input.destination === "create_pull_request"
        ? receipt.requestId
        : input.pullRequestId,
  };
}
