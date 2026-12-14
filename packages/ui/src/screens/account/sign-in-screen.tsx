import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import { CircleCheckIcon, InfoIcon } from "lucide-react";
import {
  AuthCard,
  AuthField,
  AuthForm,
  type AuthMessageError,
  AuthScreen,
} from "./auth-layout";

export interface SignInValues {
  email: string;
  password: string;
}

export type SignInError =
  | "invalid_credentials"
  | "account_deactivated"
  | "rate_limited"
  | AuthMessageError;

/** Why the user came back to sign in. */
export type SignInNotice = "session_ended" | "password_updated";

const errorMessages = {
  invalid_credentials: "Incorrect email or password.",
  account_deactivated: "This account has been deactivated.",
  rate_limited: "Too many attempts. Try again in a minute.",
} satisfies Record<Exclude<SignInError, AuthMessageError>, string>;

export interface SignInScreenProps {
  workspaceName: string;
  serverAddress: string;
  values: SignInValues;
  onValuesChange: (values: SignInValues) => void;
  /** Sign in, or Enter in any input. */
  onSubmit: () => void;
  pending?: boolean;
  error?: SignInError;
  notice?: SignInNotice;
  /**
   * How a member gets a new password. `email` shows Forgot password? because the server can send mail.
   * `admin` tells the member to ask an admin for a reset link.
   */
  passwordReset: "email" | "admin";
  onForgotPassword?: () => void;
  /** Shows Use a different server below the card. Desktop only. */
  onUseDifferentServer?: () => void;
}

/** Sign in (A-20 to A-24). */
export function SignInScreen({
  workspaceName,
  serverAddress,
  values,
  onValuesChange,
  onSubmit,
  pending,
  error,
  notice,
  passwordReset,
  onForgotPassword,
  onUseDifferentServer,
}: SignInScreenProps) {
  return (
    <AuthScreen
      notice={notice && <SignInNoticeAlert notice={notice} />}
      footer={
        onUseDifferentServer && (
          <Button
            variant="ghost"
            className="text-muted-foreground"
            onClick={onUseDifferentServer}
          >
            Use a different server
          </Button>
        )
      }
    >
      <AuthCard
        title={`Sign in to ${workspaceName}`}
        description={
          <span className="font-mono text-xs break-all">{serverAddress}</span>
        }
      >
        <div className="flex flex-col gap-4">
          <AuthForm
            submitLabel="Sign in"
            pending={pending}
            onSubmit={onSubmit}
            error={
              typeof error === "object"
                ? error.message
                : error && errorMessages[error]
            }
          >
            <AuthField
              label="Email"
              type="email"
              autoComplete="username"
              required
              value={values.email}
              onChange={(event) =>
                onValuesChange({ ...values, email: event.target.value })
              }
            />
            <AuthField
              label="Password"
              type="password"
              autoComplete="current-password"
              required
              maxLength={128}
              value={values.password}
              onChange={(event) =>
                onValuesChange({ ...values, password: event.target.value })
              }
            />
          </AuthForm>
          {passwordReset === "email" ? (
            <Button
              variant="link"
              className="self-center"
              onClick={onForgotPassword}
            >
              Forgot password?
            </Button>
          ) : (
            <p className="text-center text-sm text-muted-foreground">
              Forgot your password? Ask a workspace admin for a reset link.
            </p>
          )}
        </div>
      </AuthCard>
    </AuthScreen>
  );
}

function SignInNoticeAlert({ notice }: { notice: SignInNotice }) {
  return (
    <Alert className="max-w-100">
      {notice === "session_ended" ? <InfoIcon /> : <CircleCheckIcon />}
      <AlertTitle>
        {notice === "session_ended"
          ? "Your session has ended. Sign in again."
          : "Password updated. Sign in with your new password."}
      </AlertTitle>
    </Alert>
  );
}
