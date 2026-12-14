import { Button } from "@work-system/ui/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldSet,
} from "@work-system/ui/components/ui/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RotateCwIcon } from "lucide-react";
import { useId } from "react";
import { AuthCard, AuthCardSkeleton, AuthScreen } from "./auth-layout";

/** One of the viewer's connected cloud agents (04 9-17). */
export interface OAuthConsentAgent {
  id: string;
  alias: string;
  /** The service name, for example `ChatGPT Dot`. */
  service: string;
}

/** The app asking for access, from the OAuth request. */
export interface OAuthConsentClient {
  /** For example `ChatGPT`. */
  name: string;
  /** For example `chatgpt.com`. */
  host: string;
}

/**
 * What the page shows. Before sign-in the app shows SignInScreen instead and
 * comes back here after the member signs in.
 */
export type OAuthConsentContent =
  | { state: "loading" }
  /** The request couldn't be read. Draws `Try again` with onRetry. */
  | { state: "load-error" }
  /**
   * No request, or it expired or was used. `message` is the server's reason, and
   * without it the page asks to start again from ChatGPT.
   */
  | { state: "invalid"; message?: string }
  | {
      state: "ready";
      client: OAuthConsentClient;
      workspaceName: string;
      /** Only the viewer's connected cloud agents. None draws how to add one. */
      agents: ReadonlyArray<OAuthConsentAgent>;
    }
  /** Allowed or canceled. The browser is on its way back to the client. */
  | { state: "returning"; client: OAuthConsentClient };

export interface OAuthConsentScreenProps {
  content: OAuthConsentContent;
  /** The chosen agent. The app chooses the only one in advance. */
  agentId?: string;
  onAgentChange?: (agentId: string) => void;
  onAllow?: () => void;
  onCancel?: () => void;
  onRetry?: () => void;
  /** `Allow` or `Cancel` is on its way. Both buttons wait and the pressed one spins. */
  pending?: "allow" | "cancel";
  /** The answer failed: the first sentence and the reason (P-257). */
  error?: string;
}

/**
 * The OAuth consent page for a cloud agent's read-only MCP (04 9-17, P-302).
 * A member signs in, picks one of their cloud agents, and allows the client to
 * read that agent's mentions.
 */
export function OAuthConsentScreen({
  content,
  agentId,
  onAgentChange,
  onAllow,
  onCancel,
  onRetry,
  pending,
  error,
}: OAuthConsentScreenProps) {
  const fieldId = useId();
  let card: React.ReactNode;
  if (content.state === "loading") {
    card = <AuthCardSkeleton fields={2} />;
  } else if (content.state === "load-error") {
    card = (
      <AuthCard title="Couldn't load this request">
        <Button variant="outline" className="w-full" onClick={onRetry}>
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </AuthCard>
    );
  } else if (content.state === "invalid") {
    card = (
      <AuthCard
        title="Can't connect"
        description={
          content.message ??
          "This page needs a connection request. Start connecting again from ChatGPT."
        }
      />
    );
  } else if (content.state === "returning") {
    card = <AuthCard title={`Returning to ${content.client.name}…`} />;
  } else {
    const { client, workspaceName, agents } = content;
    const cancel = (
      <Button
        variant="outline"
        disabled={pending !== undefined}
        onClick={onCancel}
      >
        {pending === "cancel" && <Spinner data-icon="inline-start" />}
        Cancel
      </Button>
    );
    const failure = error && <FieldError>{error}</FieldError>;
    card =
      agents.length === 0 ? (
        <AuthCard
          title="No cloud agent to connect"
          description={`Add and connect a cloud agent in the Work System app first. Open AI Models & Agents, then Cloud agents in Agents. Then start again from ${client.name}.`}
        >
          <div className="flex flex-col gap-4">
            {failure}
            {cancel}
          </div>
        </AuthCard>
      ) : (
        <AuthCard
          title={`Allow ${client.name} to read mentions?`}
          description={
            <>
              {client.name} (
              <span className="font-mono text-xs break-all">{client.host}</span>
              ) will read the mentions of the agent you choose in{" "}
              {workspaceName} and the discussions they're in. It can't post or
              change anything.
            </>
          }
        >
          <div className="flex flex-col gap-6">
            <FieldSet className="gap-3">
              <FieldLabel id={fieldId}>Agent</FieldLabel>
              <RadioGroup
                aria-labelledby={fieldId}
                value={agentId ?? null}
                onValueChange={(next) => {
                  if (typeof next === "string") onAgentChange?.(next);
                }}
              >
                {agents.map((agent) => (
                  <Field key={agent.id} orientation="horizontal">
                    <RadioGroupItem
                      id={`${fieldId}-${agent.id}`}
                      value={agent.id}
                    />
                    <FieldContent className="min-w-0">
                      <FieldLabel
                        htmlFor={`${fieldId}-${agent.id}`}
                        className="break-all"
                      >
                        @{agent.alias}
                      </FieldLabel>
                      <FieldDescription>{agent.service}</FieldDescription>
                    </FieldContent>
                  </Field>
                ))}
              </RadioGroup>
              <FieldDescription>
                Disconnecting the agent in Work System ends this access.
              </FieldDescription>
            </FieldSet>
            {failure}
            <div className="grid grid-cols-2 gap-2">
              {cancel}
              <Button
                disabled={!agentId || pending !== undefined}
                onClick={onAllow}
              >
                {pending === "allow" && <Spinner data-icon="inline-start" />}
                Allow
              </Button>
            </div>
          </div>
        </AuthCard>
      );
  }
  return <AuthScreen>{card}</AuthScreen>;
}
