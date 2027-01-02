import { Dialog } from "@work-system/ui/components/ui/dialog";
import { UpdateServerAddressDialogContent } from "@work-system/ui/patterns/account/workspace-menu";
import { useState } from "react";
import { useTabletAccessFocus } from "../../ipad/access-focus";
import type { UpdateServerAddressResult } from "../../registered-workspaces";

export interface UpdateServerAddressTarget {
  origin: string;
  workspaceId: string;
  memberId: string;
  workspaceName: string;
  memberEmail: string;
}

export interface UpdateServerAddressDialogProps {
  open: boolean;
  target: UpdateServerAddressTarget;
  onOpenChange: (open: boolean) => void;
  onVerify: (newAddress: string) => Promise<UpdateServerAddressResult>;
  onAddWorkspace?: (address: string) => void;
  onSuccess?: (result: { origin: string; sessionValid: boolean }) => void;
}

/**
 * Dialog for moving a single saved registration to a new server address of the
 * same Work System server (02 A-63, Q-69, P-223).
 */
export function UpdateServerAddressDialog({
  open,
  target,
  onOpenChange,
  onVerify,
  onAddWorkspace,
  onSuccess,
}: UpdateServerAddressDialogProps) {
  const [newAddress, setNewAddress] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [failure, setFailure] = useState<{ code: string; reason: string }>();
  useTabletAccessFocus(open ? "update" : null);

  async function submit() {
    const trimmed = newAddress.trim();
    if (!trimmed || verifying) return;
    setVerifying(true);
    try {
      const result = await onVerify(trimmed);
      if (result.ok) {
        setFailure(undefined);
        onSuccess?.({
          origin: result.origin,
          sessionValid: result.sessionValid,
        });
        onOpenChange(false);
        return;
      }
      setFailure({
        code: result.code,
        reason:
          result.reason ||
          "The server at this address could not be verified as the same workspace.",
      });
    } catch (error) {
      setFailure({
        code: "verify_failed",
        reason:
          error instanceof Error && error.message
            ? error.message
            : "Could not verify the new server address.",
      });
    } finally {
      setVerifying(false);
    }
  }

  const trimmed = newAddress.trim();

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && verifying) return;
        onOpenChange(next);
      }}
    >
      <UpdateServerAddressDialogContent
        workspaceName={target.workspaceName}
        email={target.memberEmail}
        currentAddress={target.origin}
        address={newAddress}
        onAddressChange={(value) => {
          setNewAddress(value);
          if (failure) setFailure(undefined);
        }}
        verifying={verifying}
        failure={failure}
        onVerify={() => void submit()}
        onAddWorkspace={
          onAddWorkspace
            ? () => {
                onOpenChange(false);
                onAddWorkspace(trimmed);
              }
            : undefined
        }
      />
    </Dialog>
  );
}
