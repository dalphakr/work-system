import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { CircleAlertIcon } from "lucide-react";
import { useState } from "react";
import type { useConfirmedPublication } from "./confirmed-publication";

// Do not leave the old account's private preview or its submit handler mounted.
export function PublicationReopen({
  publication,
  title,
  action,
  close,
  refresh,
}: {
  publication: ReturnType<typeof useConfirmedPublication>;
  title: string;
  action: string;
  close: () => void;
  refresh: (signal: AbortSignal) => Promise<unknown>;
}) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  async function reopen() {
    if (checking) return;
    setChecking(true);
    try {
      await publication.reopen(refresh);
    } catch {
      setError(
        "Check your connection and switch back to the original account before reopening.",
      );
    } finally {
      setChecking(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !checking) {
          publication.forget();
          close();
        }
      }}
    >
      <DialogContent data-slot="make-public-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertTitle>The signed-in account changed.</AlertTitle>
            <AlertDescription>
              {publication.offline
                ? "Reconnect to reopen this preview."
                : (error ??
                  "Reopen the preview with the original account before publishing.")}
            </AlertDescription>
          </Alert>
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={checking || publication.offline}
            onClick={reopen}
          >
            Reopen
          </Button>
          <Button disabled>{action}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
