import { failureReason } from "../../action-failure.ts";
import { serverUnreachable } from "../../api.ts";

export class RowChangedError extends Error {}

const CASCADE_DELETE_REASON =
  "Deleting it would also change rows in other tables, which isn't supported yet.";

/**
 * 08 DV-08: the server calculates every recorded edit, so nothing is recorded
 * when it can't be reached.
 */
export function recordFailureReason(error: unknown): string | undefined {
  return serverUnreachable(error)
    ? "Can't reach the server. Your edit wasn't recorded."
    : failureReason(error);
}

/** 08 DE-02, P-257: first sentence of row delete failure toasts. */
export function deleteRowsFailureTitle(count: number): string {
  return count > 1
    ? `Couldn't delete ${count} rows.`
    : "Couldn't delete the row.";
}

/** 08 DE-02, P-257: second sentence of row delete/edit failure toasts. */
export function rowActionFailureDescription(
  error: unknown,
  pluralDelete = false,
): string | undefined {
  const reason =
    recordFailureReason(error) ??
    (error instanceof RowChangedError ? error.message : undefined);
  if (!reason) return undefined;
  return pluralDelete && reason === CASCADE_DELETE_REASON
    ? "Deleting them would also change rows in other tables, which isn't supported yet."
    : reason;
}
