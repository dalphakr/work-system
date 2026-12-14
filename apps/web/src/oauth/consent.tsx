import { useMutation, useQuery } from "@tanstack/react-query";
import { cloudAgentAuthorizationCommands as c } from "@work-system/protocol/cloud-agent-oauth";
import {
  type OAuthConsentContent,
  OAuthConsentScreen,
} from "@work-system/ui/screens/account/oauth-consent-screen";
import {
  type SignInError,
  SignInScreen,
} from "@work-system/ui/screens/account/sign-in-screen";
import { useState } from "react";
import { CommandError, callCommand } from "../api";
import { commands } from "../features/account/api";

const serviceNames = { chatgpt_dot: "ChatGPT Dot" } as const;

// The OAuth consent page for a cloud Agent's read-only MCP (04 9-17, P-271).
// A member signs in, picks one of their connected cloud Agents and allows
// the request; the browser then returns to the client.
export function Consent({ request }: { request: string }) {
  const authorization = useQuery({
    queryKey: ["cloud-agent-authorization", request],
    queryFn: ({ signal }) => callCommand(c.get, { request }, signal),
    enabled: request.length > 0,
  });
  const [chosen, setChosen] = useState<string>();
  const answer = useMutation({
    mutationFn: (agentId: string | null) =>
      agentId
        ? callCommand(c.allow, { request, agentId })
        : callCommand(c.deny, { request }),
    onSuccess: ({ redirectTo }) => window.location.assign(redirectTo),
  });
  const error = authorization.error;
  if (
    request &&
    error instanceof CommandError &&
    error.code === "unauthenticated"
  )
    return <SignIn onSignedIn={() => void authorization.refetch()} />;

  const data = authorization.data;
  // The only agent is chosen in advance.
  const agentId =
    chosen ?? (data?.agents.length === 1 ? data.agents[0]?.id : undefined);
  let content: OAuthConsentContent;
  if (!request) content = { state: "invalid" };
  else if (error instanceof CommandError && error.code === "not_found")
    content = { state: "invalid", message: error.message };
  else if (error) content = { state: "load-error" };
  else if (!data) content = { state: "loading" };
  else if (answer.isSuccess)
    content = { state: "returning", client: data.client };
  else
    content = {
      state: "ready",
      client: data.client,
      workspaceName: data.workspaceName,
      agents: data.agents.map((agent) => ({
        id: agent.id,
        alias: agent.alias,
        service: serviceNames[agent.service],
      })),
    };
  return (
    <OAuthConsentScreen
      content={content}
      agentId={agentId}
      onAgentChange={setChosen}
      onAllow={() => {
        if (agentId && !answer.isPending) answer.mutate(agentId);
      }}
      onCancel={() => {
        if (!answer.isPending) answer.mutate(null);
      }}
      onRetry={() => void authorization.refetch()}
      pending={
        answer.isPending ? (answer.variables ? "allow" : "cancel") : undefined
      }
      error={
        answer.error
          ? `Couldn't send your answer. ${answer.error.message}`
          : undefined
      }
    />
  );
}

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [values, setValues] = useState({ email: "", password: "" });
  const info = useQuery({
    queryKey: ["server-info"],
    queryFn: ({ signal }) => callCommand(commands.getInfo, {}, signal),
  });
  const submit = useMutation({
    mutationFn: () =>
      callCommand(commands.signIn, {
        email: values.email.trim(),
        password: values.password,
        client: "web",
        deviceName: "Browser",
      }),
    onSuccess: onSignedIn,
  });
  const code =
    submit.error instanceof CommandError ? submit.error.code : undefined;
  let error: SignInError | undefined = submit.error
    ? { message: submit.error.message }
    : undefined;
  if (code === "invalid_credentials" || code === "rate_limited") error = code;
  if (code === "member_deactivated" || code === "account_deactivated")
    error = "account_deactivated";
  return (
    <SignInScreen
      workspaceName={info.data?.workspace?.name ?? "Work System"}
      serverAddress={window.location.host}
      values={values}
      onValuesChange={setValues}
      onSubmit={() => {
        if (!submit.isPending) submit.mutate();
      }}
      pending={submit.isPending}
      error={error}
      passwordReset="admin"
    />
  );
}
