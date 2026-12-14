import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { CircleAlertIcon } from "lucide-react";

export type ConnectGitHubDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The user is approving in GitHub. */
  waiting?: boolean;
  /** For example `This GitHub account is connected to another member`. */
  error?: string;
  onConnect?: () => void;
  /** Closes the Dialog, and stops waiting for GitHub. */
  onCancel?: () => void;
};

/**
 * Opens before an action that needs GitHub when the member hasn't connected an
 * account (GH-07). After connecting it closes and the action continues.
 */
export function ConnectGitHubDialog({
  open,
  onOpenChange,
  waiting = false,
  error,
  onConnect,
  onCancel,
}: ConnectGitHubDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="connect-github-dialog" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Connect your GitHub account</DialogTitle>
          <DialogDescription>
            Pull requests, reviews, and comments are posted under your GitHub
            account.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <DialogBody>
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={waiting} onClick={onConnect}>
            {waiting ? (
              <>
                <Spinner />
                Waiting for GitHub
              </>
            ) : (
              "Connect GitHub"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
