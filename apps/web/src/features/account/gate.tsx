import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { settingsCommands } from "@work-system/protocol/account-settings";
import {
  AuthCard,
  AuthCardSkeleton,
  AuthScreen,
} from "@work-system/ui/screens/account/auth-layout";
import { ResetPasswordScreen } from "@work-system/ui/screens/account/reset-password-screen";
import type { SignInNotice } from "@work-system/ui/screens/account/sign-in-screen";
import { useContext, useState } from "react";
import type { AuthScreenProps } from "../../feature";
import { useTabletAccessFocus } from "../../ipad/access-focus";
import { TabletRecovery } from "../../ipad/recovery-context";
import { workspaceOrigin } from "../../registered-workspaces";
import { JoinWorkspace, messageError, OwnerSetup, SignIn } from "./access-form";
import { commands, isErrorCode } from "./api";
import { ReadFailure, retryingRead } from "./fields";
import { FirstModel } from "./models";

export function AccountGate(props: AuthScreenProps) {
  const { route } = props;
  if (route.kind === "workspace-model")
    return <FirstModel {...props} session={route.session} />;
  if (route.kind === "reset") return <Reset {...props} token={route.token} />;
  if (route.kind === "invite")
    return <JoinWorkspace key={route.token} {...props} token={route.token} />;
  return (
    <PublicGate
      {...props}
      notice={
        props.message === "Your session has ended. Sign in again."
          ? "session_ended"
          : undefined
      }
    />
  );
}
function PublicGate(props: AuthScreenProps & { notice?: SignInNotice }) {
  useTabletAccessFocus("account");
  const recovery = useContext(TabletRecovery);
  const address = workspaceOrigin();
  const info = useQuery({
    queryKey: ["account", "server-info", address],
    ...(recovery && { networkMode: "always" as const }),
    queryFn: ({ signal }) => props.command(commands.getInfo, {}, signal),
  });
  if (!info.data)
    return (
      <AuthScreen onBack={recovery?.chooseServer}>
        {info.error || retryingRead(info) ? (
          <AuthCard title="Workspace">
            <ReadFailure query={info} />
          </AuthCard>
        ) : (
          <AuthCardSkeleton fields={2} />
        )}
      </AuthScreen>
    );
  if (info.data.setupRequired)
    return (
      <OwnerSetup
        {...props}
        address={address}
        needsCode={info.data.setupCodeRequired}
        onSignIn={() => {
          void info.refetch();
          props.onSignIn();
        }}
      />
    );
  return (
    <SignIn
      {...props}
      address={address}
      workspaceName={info.data.workspace?.name ?? "your workspace"}
      emailEnabled={info.data.emailEnabled}
      onSetupRequired={() => void info.refetch()}
    />
  );
}
function Reset(props: AuthScreenProps & { token: string }) {
  const [password, setPassword] = useState("");
  const [updated, setUpdated] = useState(false);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["account", "reset", props.token],
    enabled: !updated,
    queryFn: ({ signal }) =>
      props.command(settingsCommands.getReset, { token: props.token }, signal),
  });
  const submit = useMutation({
    mutationFn: () =>
      props.command(settingsCommands.reset, {
        token: props.token,
        newPassword: password,
      }),
    onSuccess: () => {
      setPassword("");
      setUpdated(true);
      window.history.replaceState(null, "", "/");
      client.removeQueries({ queryKey: ["account", "server-info"] });
    },
  });
  if (updated) return <PublicGate {...props} notice="password_updated" />;
  const invalid = [query.error, submit.error].some(
    (error) =>
      isErrorCode(error, "invalid_reset") ||
      isErrorCode(error, "reset_link_invalid"),
  );
  return (
    <ResetPasswordScreen
      link={
        invalid
          ? { state: "invalid" }
          : query.isError || retryingRead(query)
            ? { state: "failed" }
            : query.data
              ? { state: "ready", email: query.data.email }
              : { state: "loading" }
      }
      password={password}
      onPasswordChange={setPassword}
      onSubmit={() => {
        if (query.data && !invalid && !submit.isPending) submit.mutate();
      }}
      pending={submit.isPending}
      error={messageError(submit.error)}
      retrying={query.isFetching}
      onRetry={() => void query.refetch()}
      onGoToSignIn={props.onSignIn}
    />
  );
}
