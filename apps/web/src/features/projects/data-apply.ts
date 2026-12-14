import {
  dataPullCommands,
  type dataPullSummary,
} from "@work-system/protocol/data-pulls";
import type { z } from "zod";
import { CommandError } from "../../api.ts";
import {
  readStorage,
  removeStorage,
  type StorageTarget,
  writeStorage,
} from "../../storage.ts";
import { createUuid } from "../../uuid.ts";
import type { Connection } from "./data";

/**
 * The data line of a pull request's status (08 DR-12, 03 PT-02): conflicts
 * with the original data, then a missing approval from a member of a database
 * that requires review. Every viewer gets the same answer, so a viewer who
 * can't merge sees the status unchanged and only the merge button is off.
 */
export function dataStatusBlock(
  summary: z.output<typeof dataPullSummary> | undefined,
  version?: number,
) {
  if (!version || summary?.dataVersion !== version) return undefined;
  const code = summary.mergeBlock?.code;
  if (code === "conflicts") return code;
  const review = summary.reviewState;
  if (review?.state === "open" && review.awaitingApproval)
    return review.approval === "stale" ? "stale_approval" : "review_required";
  return code === "review_required" || code === "stale_approval"
    ? code
    : undefined;
}

export function dataMergeBlock(
  summary: z.output<typeof dataPullSummary> | undefined,
  version?: number,
) {
  if (!version) return undefined;
  if (summary?.dataVersion !== version || summary.mergeBlock === undefined)
    return "Data checks are unavailable";
  switch (dataStatusBlock(summary, version)) {
    case "conflicts":
      return "Conflicts with original data";
    case "review_required":
      return "Review required";
    case "stale_approval":
      return "Data changed after the last approval";
  }
  const block = summary.mergeBlock;
  if (block?.code !== "membership_required") return undefined;
  const database = summary.databases.find(
    (db) => db.access === "visible" && db.rdbId === block.rdbId,
  );
  return database?.access === "visible"
    ? `Only members of ${database.displayName} can merge its data changes`
    : "Only members of the database can merge its data changes";
}

// UUIDv7 keeps the random tail and variant of the LAN-compatible UUIDv4 source.
export function dataRequestId() {
  const time = Date.now().toString(16).padStart(12, "0");
  const random = createUuid();
  return `${time.slice(0, 8)}-${time.slice(8)}-7${random.slice(15)}`;
}

export async function applyDataVersion(
  { command, session }: Connection,
  pullId: string,
  version: number,
  storage: StorageTarget = "session",
  headSha?: string,
) {
  const key = JSON.stringify([
    "apply-data",
    session.workspace.id,
    session.member.id,
    pullId,
    version,
    ...(headSha ? [headSha] : []),
  ]);
  const requestId = readStorage(key, storage) ?? dataRequestId();
  writeStorage(key, requestId, storage);
  try {
    const result = await command(dataPullCommands.apply, {
      ...(headSha && { headSha }),
      pullRequestId: pullId,
      expectedDataVersion: version,
      requestId,
    });
    removeStorage(key, storage);
    return result;
  } catch (error) {
    // Keep an uncertain request replayable if the server committed before the reply was lost.
    if (
      error instanceof CommandError &&
      error.status >= 400 &&
      error.status < 500
    )
      removeStorage(key, storage);
    throw error;
  }
}
