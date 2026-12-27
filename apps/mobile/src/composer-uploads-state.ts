import { withFailureTitle } from "./failure-text";
import type { Upload } from "./transfer";

type Transfer = Pick<Upload, "id" | "error"> & { file: Pick<File, "name"> };

export function uploadPercent(offset: number, size: number) {
  return Math.round((offset / Math.max(1, size)) * 100);
}

export function uploadBlocker(jobs: readonly Transfer[]) {
  if (!jobs.length) return;
  const failed = jobs.filter((job) => job.error);
  const first = failed[0];
  return {
    ids: (first ? failed : jobs).map((job) => job.id),
    message: first
      ? `Retry or remove ${first.file.name} to send.`
      : "Wait for uploads to finish",
  };
}

export function failureReason(reason: string) {
  if (
    reason ===
    "Couldn't reach this workspace. Check your connection and try again."
  )
    return "Can't reach the server.";
  return reason;
}

export function uploadFailure(reason: string) {
  return withFailureTitle("Couldn't upload.", failureReason(reason));
}
