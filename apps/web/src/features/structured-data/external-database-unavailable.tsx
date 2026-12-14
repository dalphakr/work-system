import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { TriangleAlertIcon } from "lucide-react";

export function ExternalDatabaseUnavailable({
  displayName,
}: {
  displayName: string;
}) {
  return (
    <div className="shrink-0 px-4 pt-3">
      <Alert>
        <TriangleAlertIcon />
        <AlertTitle>
          Can't reach {displayName}. Retrying every minute.
        </AlertTitle>
      </Alert>
    </div>
  );
}
