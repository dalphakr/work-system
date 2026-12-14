import { Button } from "@work-system/ui/components/ui/button";
import { ChevronLeftIcon } from "lucide-react";
import type { ReactNode } from "react";
import { AuthCard, AuthField, AuthForm, AuthScreen } from "./auth-layout";

export type AddWorkspaceError = "unreachable" | "not_work_system";

const errorMessages: Record<AddWorkspaceError, string> = {
  unreachable: "Couldn't reach this server. Check the address and try again.",
  not_work_system: "This address isn't a Work System server.",
};

export interface AddWorkspaceScreenProps {
  /** Server address or invite link the user typed. */
  address: string;
  onAddressChange: (address: string) => void;
  /** Continue, or Enter in the input. */
  onSubmit: () => void;
  pending?: boolean;
  error?: AddWorkspaceError;
  /** Shows Back at the top left. Pass it when the app has another workspace. */
  onBack?: () => void;
  onOpenThisMac?: () => void;
  alerts?: ReactNode;
  productMark?: ReactNode;
}

/** Add a workspace (A-10). Desktop only. */
export function AddWorkspaceScreen({
  address,
  onAddressChange,
  onSubmit,
  pending,
  error,
  onBack,
  onOpenThisMac,
  alerts,
  productMark,
}: AddWorkspaceScreenProps) {
  return (
    <AuthScreen
      end={productMark}
      start={
        onBack && (
          <Button variant="ghost" disabled={pending} onClick={onBack}>
            <ChevronLeftIcon data-icon="inline-start" />
            Back
          </Button>
        )
      }
    >
      <AuthCard
        title="Add a workspace"
        description="Enter your server address or paste an invite link."
      >
        {alerts}
        <AuthForm submitLabel="Continue" pending={pending} onSubmit={onSubmit}>
          <AuthField
            label="Server address"
            placeholder="work.example.com"
            autoComplete="url"
            inputMode="url"
            required
            value={address}
            onChange={(event) => onAddressChange(event.target.value)}
            error={error && errorMessages[error]}
          />
        </AuthForm>
        {onOpenThisMac && (
          <Button
            variant="ghost"
            className="mt-2 w-full"
            disabled={pending}
            onClick={onOpenThisMac}
          >
            Open this Mac's workspace
          </Button>
        )}
      </AuthCard>
    </AuthScreen>
  );
}
