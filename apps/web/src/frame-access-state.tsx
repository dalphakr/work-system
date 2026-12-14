import { LoadErrorEmpty } from "@work-system/ui/screens/structured-data/structured-data-states";
import type { HistoryAccessStatus } from "./history-access";

export const checkingAccessNotice = "Checking access…";
export const accessCheckFailure = "Couldn't verify access.";

export function FrameAccessState({
  status,
  onRetry,
}: {
  status: HistoryAccessStatus;
  onRetry: () => void;
}) {
  if (status === "failed")
    return (
      <LoadErrorEmpty
        className="m-auto"
        message={accessCheckFailure}
        onRetry={onRetry}
      />
    );
  return (
    <div
      role="status"
      className="m-auto p-4 text-center text-sm text-muted-foreground"
    >
      {status === "denied"
        ? "This page doesn't exist or you don't have access."
        : checkingAccessNotice}
    </div>
  );
}
