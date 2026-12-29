import { useMutation, useQuery } from "@tanstack/react-query";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { ForgotPasswordScreen } from "@work-system/ui/screens/account/forgot-password-screen";
import {
  type JoinInvite,
  JoinScreen,
} from "@work-system/ui/screens/account/join-screen";
import {
  SetupWorkspaceScreen,
  type SetupWorkspaceValues,
} from "@work-system/ui/screens/account/setup-workspace-screen";
import {
  type SignInError,
  type SignInNotice,
  SignInScreen,
} from "@work-system/ui/screens/account/sign-in-screen";
import { useContext, useState } from "react";
import { failureText } from "../../action-failure";
import { CommandError, serverUnreachable } from "../../api";
import type { AuthScreenProps } from "../../feature";
import { TabletRecovery } from "../../ipad/recovery-context";
import { commands, type Invitation, isErrorCode } from "./api";
import { retryingRead } from "./fields";

type AuthProps = Pick<
  AuthScreenProps,
  "command" | "onAuthenticated" | "onSignIn"
>;
export function messageError(error: unknown) {
  return error
    ? {
        message: error instanceof Error ? error.message : "The request failed.",
      }
    : undefined;
}

export function OwnerSetup({
  command,
  onAuthenticated,
  onSignIn,
  needsCode,
  address,
}: AuthProps & { needsCode: boolean; address: string }) {
  const recovery = useContext(TabletRecovery);
  const [form, setForm] = useState<SetupWorkspaceValues>({
    workspaceName: "",
    name: "",
    email: "",
    password: "",
    setupCode: "",
  });
  const submit = useMutation({
    ...(recovery && { networkMode: "always" as const, retry: false }),
    mutationFn: () =>
      command(commands.createOwner, {
        ...form,
        setupCode: form.setupCode.trim() || undefined,
      }),
    onSuccess: onAuthenticated,
  });
  const code =
    submit.error instanceof CommandError ? submit.error.code : undefined;
  return (
    <SetupWorkspaceScreen
      serverAddress={address}
      needsSetupCode={needsCode || code === "invalid_setup_code"}
      values={form}
      onValuesChange={setForm}
      onSubmit={() => {
        if (!submit.isPending) submit.mutate();
      }}
      pending={submit.isPending}
      error={
        code === "invalid_setup_code" || code === "setup_already_completed"
          ? code
          : messageError(submit.error)
      }
      onGoToSignIn={onSignIn}
      onBack={recovery?.chooseServer}
    />
  );
}

export function SignIn({
  command,
  onAuthenticated,
  workspaceName,
  address,
  emailEnabled,
  notice,
  onSetupRequired,
}: AuthProps & {
  workspaceName: string;
  address: string;
  emailEnabled: boolean;
  notice?: SignInNotice;
  onSetupRequired: () => void;
}) {
  const recovery = useContext(TabletRecovery);
  const [form, setForm] = useState({
    email: recovery?.email ?? "",
    password: "",
  });
  const [forgot, setForgot] = useState(false);
  const registrations = window.workSystemWorkspaces;
  const chooseServer = useMutation({
    mutationFn: async () => registrations?.manage(),
  });
  const submit = useMutation({
    ...(recovery && { networkMode: "always" as const, retry: false }),
    mutationFn: () =>
      command(commands.signIn, { ...form, email: form.email.trim() }),
    onSuccess: onAuthenticated,
    onError: (error) => {
      if (isErrorCode(error, "setup_required")) onSetupRequired();
    },
  });
  const code =
    submit.error instanceof CommandError ? submit.error.code : undefined;
  let error: SignInError | undefined = messageError(
    submit.error ?? chooseServer.error,
  );
  if (code === "invalid_credentials" || code === "rate_limited") error = code;
  if (code === "member_deactivated" || code === "account_deactivated")
    error = "account_deactivated";
  if (forgot && emailEnabled)
    return (
      <ForgotPassword
        command={command}
        initialEmail={form.email}
        onBack={() => setForgot(false)}
      />
    );
  return (
    <SignInScreen
      workspaceName={workspaceName}
      serverAddress={address}
      values={form}
      onValuesChange={setForm}
      onSubmit={() => {
        if (!submit.isPending) {
          chooseServer.reset();
          submit.mutate();
        }
      }}
      pending={submit.isPending}
      error={error}
      notice={notice}
      passwordReset={emailEnabled ? "email" : "admin"}
      onForgotPassword={() => setForgot(true)}
      onUseDifferentServer={
        registrations &&
        (() => {
          if (submit.isPending || chooseServer.isPending) return;
          submit.reset();
          // iPad navigation is local even while the workspace is offline.
          if (recovery) recovery.chooseServer();
          else chooseServer.mutate();
        })
      }
    />
  );
}

function ForgotPassword({
  command,
  initialEmail,
  onBack,
}: Pick<AuthProps, "command"> & { initialEmail: string; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail);
  const [retrying, setRetrying] = useState(false);
  const submit = useMutation({
    mutationFn: () =>
      command(settingsCommands.requestReset, { email: email.trim() }),
  });
  const failed =
    submit.isError &&
    (!(submit.error instanceof CommandError) ||
      serverUnreachable(submit.error) ||
      submit.error.status >= 500 ||
      submit.error.status === 429) &&
    failureText("Couldn't request a reset link.", submit.error);
  return (
    <ForgotPasswordScreen
      email={email}
      onEmailChange={(value) => {
        setEmail(value);
        if (submit.isError) submit.reset();
      }}
      onSubmit={() => {
        if (!submit.isPending) {
          setRetrying(!!failed);
          submit.mutate();
        }
      }}
      retrying={retrying && submit.isPending}
      sent={submit.isSuccess}
      failed={failed}
      pending={submit.isPending}
      error={messageError(submit.error)}
      onBackToSignIn={onBack}
    />
  );
}

function inviteFailure(error: unknown): JoinInvite | undefined {
  if (isErrorCode(error, "not_found")) return { state: "invalid" };
  if (isErrorCode(error, "invitation_expired")) return { state: "expired" };
  if (isErrorCode(error, "invitation_revoked")) return { state: "revoked" };
  if (isErrorCode(error, "invitation_accepted")) return { state: "accepted" };
}

function readInvite(data: Invitation | undefined, error: unknown): JoinInvite {
  if (error) return inviteFailure(error) ?? { state: "failed" };
  if (!data) return { state: "loading" };
  return data.status === "pending"
    ? { ...data, state: "pending" }
    : { state: data.status };
}

export function JoinWorkspace({
  token,
  command,
  onAuthenticated,
  onSignIn,
}: AuthProps & { token: string }) {
  const [form, setForm] = useState({ name: "", password: "" });
  const submit = useMutation({
    mutationFn: () => command(commands.acceptInvite, { token, ...form }),
    onSuccess: onAuthenticated,
  });
  // Acceptance checks the locked invitation. A second read can fail and
  // obscure the reason the link became unusable while the form was open.
  const rejected = inviteFailure(submit.error);
  const query = useQuery({
    queryKey: ["account", "invite", token],
    queryFn: ({ signal }) => command(commands.getInvite, { token }, signal),
    enabled: !rejected,
    gcTime: 0,
  });
  const invite: JoinInvite =
    rejected ??
    (retryingRead(query)
      ? { state: "failed" }
      : readInvite(query.data, query.error));
  return (
    <JoinScreen
      invite={invite}
      retrying={query.isFetching}
      onRetry={() => void query.refetch()}
      values={form}
      onValuesChange={setForm}
      onSubmit={() => {
        if (invite.state === "pending" && !submit.isPending) submit.mutate();
      }}
      pending={submit.isPending}
      onGoToSignIn={onSignIn}
      error={messageError(submit.error)}
    />
  );
}
