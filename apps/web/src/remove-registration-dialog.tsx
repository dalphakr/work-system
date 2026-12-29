import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { RemoveWorkspaceDialogContent } from "@work-system/ui/patterns/account/workspace-menu";
import { useEffect, useState } from "react";
import { type RemovalState, registrationRemoval } from "./registration-removal";
import type { Registration } from "./unread";

export function RemoveRegistrationDialog({
  registration,
  close,
  showEditor,
}: {
  registration: Registration;
  close: () => void;
  showEditor?: () => void;
}) {
  const [state, update] = useState<RemovalState>({ state: "counting" });
  const [removal] = useState(() =>
    registrationRemoval(
      window.workSystemWorkspaces,
      registration,
      update,
      showEditor,
    ),
  );
  useEffect(() => {
    void removal.count();
    return () => removal.cancel();
  }, [removal]);
  const pending = state.state === "counted" && !!state.pending;
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <RemoveWorkspaceDialogContent
        workspaceName={registration.workspaceName ?? registration.origin}
        email={registration.memberEmail}
        serverAddress={registration.origin}
        localWork={state}
        pending={pending}
        onRetryCount={() => void removal.count()}
        onRemove={() => {
          void removal.confirm().then((removed) => {
            if (removed) close();
          });
        }}
      />
    </AlertDialog>
  );
}
