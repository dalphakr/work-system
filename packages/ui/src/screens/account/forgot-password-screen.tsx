import { Button } from "@work-system/ui/components/ui/button";
import {
  AuthCard,
  AuthField,
  AuthForm,
  type AuthMessageError,
  AuthScreen,
} from "./auth-layout";

export interface ForgotPasswordScreenProps {
  email: string;
  onEmailChange: (email: string) => void;
  /** Send reset link, or Enter in the input. */
  onSubmit: () => void;
  pending?: boolean;
  error?: AuthMessageError;
  /** The server accepted the request. It answers the same whether or not the account exists (A-52). */
  sent?: boolean;
  /**
   * The request failed on the way. The email stays and the button becomes Try again.
   * true shows the first sentence alone. A string replaces it with the first sentence and the reason (P-257).
   */
  failed?: boolean | string;
  retrying?: boolean;
  onBackToSignIn: () => void;
}

/** Request a reset link by email. Sign in opens it from Forgot password? when the server can send mail. */
export function ForgotPasswordScreen({
  email,
  onEmailChange,
  onSubmit,
  pending,
  error,
  sent,
  failed = false,
  retrying,
  onBackToSignIn,
}: ForgotPasswordScreenProps) {
  if (sent) {
    return (
      <AuthScreen>
        <AuthCard
          title="Check your email"
          description="If an account exists for that email, we sent a reset link."
        >
          <Button className="w-full" onClick={onBackToSignIn}>
            Go to sign in
          </Button>
        </AuthCard>
      </AuthScreen>
    );
  }
  return (
    <AuthScreen
      footer={
        <Button
          variant="ghost"
          className="text-muted-foreground"
          onClick={onBackToSignIn}
        >
          Back to sign in
        </Button>
      }
    >
      <AuthCard
        title="Reset password"
        description="Enter your email and we'll send you a reset link."
      >
        <AuthForm
          submitLabel="Send reset link"
          retry={!!failed || retrying}
          pending={pending}
          onSubmit={onSubmit}
          error={
            typeof failed === "string"
              ? failed
              : failed
                ? "Couldn't request a reset link."
                : error?.message
          }
        >
          <AuthField
            label="Email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => onEmailChange(event.target.value)}
          />
        </AuthForm>
      </AuthCard>
    </AuthScreen>
  );
}
