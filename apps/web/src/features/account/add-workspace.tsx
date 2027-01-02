import {
  type AddWorkspaceError,
  AddWorkspaceScreen,
  type AddWorkspaceScreenProps,
} from "@work-system/ui/screens/account/add-workspace-screen";
import { type ReactNode, useState } from "react";
import { useTabletAccessFocus } from "../../ipad/access-focus";

export function DesktopAddWorkspace({
  connect,
  initialAddress = "",
  initialError,
  busy,
  alerts,
  onAddressEdit,
  ...screen
}: Pick<AddWorkspaceScreenProps, "onBack" | "onOpenThisMac" | "productMark"> & {
  connect: (address: string) => Promise<void>;
  initialAddress?: string;
  /** An address the app received could not be opened. */
  initialError?: AddWorkspaceError;
  busy?: boolean;
  alerts?: (pending: boolean) => ReactNode;
  onAddressEdit?: () => void;
}) {
  const [address, setAddress] = useState(initialAddress);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(initialError);
  useTabletAccessFocus("add");
  async function submit() {
    if (pending || busy) return;
    setPending(true);
    setError(undefined);
    try {
      await connect(address.trim());
    } catch (cause) {
      setError(addWorkspaceError(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <AddWorkspaceScreen
      address={address}
      onAddressChange={(v) => {
        onAddressEdit?.();
        setAddress(v);
        setError(undefined);
      }}
      onSubmit={submit}
      pending={pending || busy}
      alerts={alerts?.(pending)}
      error={error}
      {...screen}
    />
  );
}

export function addWorkspaceError(cause: unknown): AddWorkspaceError {
  const code =
    typeof cause === "object" && cause && "code" in cause ? cause.code : cause;
  return code === "not_work_system" ? "not_work_system" : "unreachable";
}
