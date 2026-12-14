import { Button } from "@work-system/ui/components/ui/button";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import {
  AuthCard,
  AuthCardSkeleton,
  AuthField,
  AuthForm,
  type AuthMessageError,
  AuthScreen,
} from "./auth-layout";

/** The invite behind the link, as the server reads it. */
export type JoinInvite =
  | { state: "loading" }
  | {
      state: "pending";
      workspaceName: string;
      inviterName: string;
      email: string;
    }
  | { state: "expired" | "revoked" | "accepted" }
  /** The server doesn't know the token (A-36). */
  | { state: "invalid" }
  /** Reading the invite failed on the way, such as a lost connection (A-36). */
  | { state: "failed" };

export interface JoinValues {
  name: string;
  password: string;
}

export interface JoinScreenProps {
  invite: JoinInvite;
  values: JoinValues;
  onValuesChange: (values: JoinValues) => void;
  /** Join workspace, or Enter in any input. */
  onSubmit: () => void;
  pending?: boolean;
  error?: AuthMessageError;
  /** Go to sign in, for an invite that was already used or a link that is invalid. */
  onGoToSignIn: () => void;
  /** Read the same link again after it failed to load (A-36). */
  onRetry?: () => void;
  retrying?: boolean;
}

const unavailableTitles = {
  expired: "This invite has expired.",
  revoked: "This invite was revoked.",
  accepted: "This invite was already used.",
  invalid: "This invite link is invalid.",
};

/** Join: sign up from an invite link (A-32, A-36). */
export function JoinScreen({
  invite,
  values,
  onValuesChange,
  onSubmit,
  pending,
  error,
  onGoToSignIn,
  onRetry,
  retrying,
}: JoinScreenProps) {
  if (invite.state === "loading") {
    return (
      <AuthScreen>
        <AuthCardSkeleton fields={3} />
      </AuthScreen>
    );
  }
  if (invite.state === "failed") {
    return (
      <AuthScreen>
        <AuthCard title="Couldn't load the invite.">
          <RetryButton
            className="w-full"
            pending={retrying}
            onClick={onRetry}
          />
        </AuthCard>
      </AuthScreen>
    );
  }
  if (invite.state !== "pending") {
    return (
      <AuthScreen>
        <AuthCard
          title={unavailableTitles[invite.state]}
          description="Ask a workspace admin for a new invite."
        >
          {(invite.state === "accepted" || invite.state === "invalid") && (
            <Button className="w-full" onClick={onGoToSignIn}>
              Go to sign in
            </Button>
          )}
        </AuthCard>
      </AuthScreen>
    );
  }
  return (
    <AuthScreen>
      <AuthCard
        title={`Join ${invite.workspaceName}`}
        description={`${invite.inviterName} invited you.`}
      >
        <AuthForm
          submitLabel="Join workspace"
          pending={pending}
          onSubmit={onSubmit}
          error={error?.message}
        >
          <AuthField label="Email" type="email" readOnly value={invite.email} />
          <AuthField
            label="Your name"
            autoComplete="name"
            blankError="Enter your name."
            required
            maxLength={50}
            value={values.name}
            onChange={(event) =>
              onValuesChange({ ...values, name: event.target.value })
            }
          />
          <AuthField
            label="Password"
            type="password"
            autoComplete="new-password"
            description="At least 8 characters."
            required
            minLength={8}
            maxLength={128}
            value={values.password}
            onChange={(event) =>
              onValuesChange({ ...values, password: event.target.value })
            }
          />
        </AuthForm>
      </AuthCard>
    </AuthScreen>
  );
}
