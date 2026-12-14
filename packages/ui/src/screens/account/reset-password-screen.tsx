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

/** The reset link, as the server reads it. */
export type ResetLink =
  | { state: "loading" }
  | { state: "ready"; email: string }
  /** Unknown, expired, or already used (A-52). */
  | { state: "invalid" }
  /** Reading the link failed on the way, such as a lost connection. */
  | { state: "failed" };

export interface ResetPasswordScreenProps {
  link: ResetLink;
  password: string;
  onPasswordChange: (password: string) => void;
  /** Reset password, or Enter in the input. */
  onSubmit: () => void;
  pending?: boolean;
  error?: AuthMessageError;
  onGoToSignIn: () => void;
  /** Read the same link again after it failed to load. */
  onRetry?: () => void;
  retrying?: boolean;
}

/** Reset password from a reset link (A-52). On success, show SignInScreen with the password_updated notice. */
export function ResetPasswordScreen({
  link,
  password,
  onPasswordChange,
  onSubmit,
  pending,
  error,
  onGoToSignIn,
  onRetry,
  retrying,
}: ResetPasswordScreenProps) {
  if (link.state === "loading") {
    return (
      <AuthScreen>
        <AuthCardSkeleton fields={2} />
      </AuthScreen>
    );
  }
  if (link.state === "invalid") {
    return (
      <AuthScreen>
        <AuthCard title="This reset link is invalid or has expired.">
          <Button className="w-full" onClick={onGoToSignIn}>
            Go to sign in
          </Button>
        </AuthCard>
      </AuthScreen>
    );
  }
  if (link.state === "failed") {
    return (
      <AuthScreen>
        <AuthCard title="Couldn't load the reset link.">
          <RetryButton
            className="w-full"
            pending={retrying}
            onClick={onRetry}
          />
        </AuthCard>
      </AuthScreen>
    );
  }
  return (
    <AuthScreen>
      <AuthCard title="Reset password">
        <AuthForm
          submitLabel="Reset password"
          pending={pending}
          onSubmit={onSubmit}
          error={error?.message}
        >
          <AuthField
            label="Email"
            type="email"
            autoComplete="username"
            readOnly
            value={link.email}
          />
          <AuthField
            label="New password"
            type="password"
            autoComplete="new-password"
            description="At least 8 characters."
            required
            minLength={8}
            maxLength={128}
            value={password}
            onChange={(event) => onPasswordChange(event.target.value)}
          />
        </AuthForm>
      </AuthCard>
    </AuthScreen>
  );
}
