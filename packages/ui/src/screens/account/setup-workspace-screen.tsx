import { Button } from "@work-system/ui/components/ui/button";
import {
  AuthCard,
  AuthField,
  AuthForm,
  type AuthMessageError,
  AuthScreen,
} from "./auth-layout";

export interface SetupWorkspaceValues {
  setupCode: string;
  workspaceName: string;
  name: string;
  email: string;
  password: string;
}

export type SetupWorkspaceError =
  | "invalid_setup_code"
  | "setup_already_completed"
  | AuthMessageError;

export interface SetupWorkspaceScreenProps {
  /** Shown under the title so the owner knows which server they set up. */
  serverAddress: string;
  /** The request comes from another computer, so the server asks for the setup code (A-03). */
  needsSetupCode: boolean;
  values: SetupWorkspaceValues;
  onValuesChange: (values: SetupWorkspaceValues) => void;
  /** Create workspace, or Enter in any input. */
  onSubmit: () => void;
  pending?: boolean;
  error?: SetupWorkspaceError;
  /** Go to sign in, after another request created the owner first (A-05). */
  onGoToSignIn: () => void;
  onBack?: () => void;
}

/** Set up your workspace: the first owner of a new server (A-02 to A-05). */
export function SetupWorkspaceScreen({
  serverAddress,
  needsSetupCode,
  values,
  onValuesChange,
  onSubmit,
  pending,
  error,
  onGoToSignIn,
  onBack,
}: SetupWorkspaceScreenProps) {
  if (error === "setup_already_completed") {
    return (
      <AuthScreen onBack={onBack}>
        <AuthCard title="This workspace is already set up.">
          <Button className="w-full" onClick={onGoToSignIn}>
            Go to sign in
          </Button>
        </AuthCard>
      </AuthScreen>
    );
  }
  const change = (field: keyof SetupWorkspaceValues, value: string) =>
    onValuesChange({ ...values, [field]: value });
  return (
    <AuthScreen onBack={pending ? undefined : onBack}>
      <AuthCard
        title="Set up your workspace"
        description={
          <span className="font-mono text-xs break-all">{serverAddress}</span>
        }
      >
        <AuthForm
          submitLabel="Create workspace"
          pending={pending}
          onSubmit={onSubmit}
          error={typeof error === "object" ? error.message : undefined}
        >
          {needsSetupCode && (
            <AuthField
              label="Setup code"
              description="Find this code in the server log."
              autoComplete="one-time-code"
              required
              value={values.setupCode}
              onChange={(event) => change("setupCode", event.target.value)}
              error={
                error === "invalid_setup_code"
                  ? "That setup code isn't correct."
                  : undefined
              }
            />
          )}
          <AuthField
            label="Workspace name"
            autoComplete="organization"
            blankError="Enter a workspace name."
            required
            maxLength={50}
            value={values.workspaceName}
            onChange={(event) => change("workspaceName", event.target.value)}
          />
          <AuthField
            label="Your name"
            autoComplete="name"
            blankError="Enter your name."
            required
            maxLength={50}
            value={values.name}
            onChange={(event) => change("name", event.target.value)}
          />
          <AuthField
            label="Email"
            type="email"
            autoComplete="email"
            required
            value={values.email}
            onChange={(event) => change("email", event.target.value)}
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
            onChange={(event) => change("password", event.target.value)}
          />
        </AuthForm>
      </AuthCard>
    </AuthScreen>
  );
}
