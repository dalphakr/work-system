import { withFailureTitle } from "./failure-text";
import type { Upload } from "./transfer";

type Transfer = Pick<Upload, "id" | "error"> & { file: Pick<File, "name"> };

/** Keep the picker's order even when concurrent uploads finish out of order.
 * The preceding IDs belong to the in-flight job and never enter the message. */
export function inPickerOrder<T extends { id: string }>(
  list: readonly T[],
  file: T,
  preceding: ReadonlySet<string>,
): T[] {
  const at = list.findIndex((item) => !preceding.has(item.id));
  return at < 0
    ? [...list, file]
    : [...list.slice(0, at), file, ...list.slice(at)];
}

export function uploadPercent(offset: number, size: number) {
  return Math.round((offset / Math.max(1, size)) * 100);
}

export function uploadBlocker(jobs: readonly Transfer[]) {
  const current = jobs[0];
  if (!current) return;
  const failed = jobs.filter((job) => job.error);
  const first = failed[0];
  return {
    ids: (first ? failed : jobs).map((job) => job.id),
    message: first
      ? `Not sent. Try again or remove ${first.file.name}, then tap Send.`
      : `Not sent. Tap Send after ${current.file.name} finishes uploading.`,
    hint: first
      ? "Not sent. Try again or remove, then tap Send."
      : "Not sent. Tap Send after the upload.",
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
