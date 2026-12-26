import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RefreshCwIcon } from "lucide-react";
import { useId, useRef } from "react";

export function GitHubDeliveryStatus({
  verified,
  waiting,
}: {
  verified: boolean;
  waiting: boolean;
}) {
  return (
    <span role="status">
      {verified ? (
        "Webhooks are active"
      ) : (
        <Badge variant="secondary">
          {waiting ? "Waiting for first delivery" : "Polling"}
        </Badge>
      )}
    </span>
  );
}

export type GitHubWebhookControlsProps = {
  webhook: {
    url: string | null;
    secretConfigured: boolean;
    verified: boolean;
  };
  /** Hide the duplicate URL when the App addresses are available in step one. */
  showAddress?: boolean;
  active?: "save" | "disable" | "check";
  error?: string;
  onSave: (secret: string) => void;
  onCheck: () => void;
  onDisable: () => void;
};

/** Manager controls inside the Receive changes step. */
export function GitHubWebhookControls({
  webhook,
  showAddress = true,
  active,
  error,
  onSave,
  onCheck,
  onDisable,
}: GitHubWebhookControlsProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const pending = active !== undefined;

  return (
    <div
      data-slot="github-webhook-controls"
      className="flex min-w-0 flex-col gap-4"
    >
      {showAddress && webhook.url && (
        <Field>
          <FieldLabel htmlFor={`${id}-url`}>Webhook URL</FieldLabel>
          <Input id={`${id}-url`} value={webhook.url} readOnly />
        </Field>
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <GitHubDeliveryStatus
          verified={webhook.verified}
          waiting={!!webhook.url && webhook.secretConfigured}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-busy={active === "check"}
          disabled={pending}
          onClick={onCheck}
        >
          {active === "check" ? (
            <Spinner data-icon="inline-start" aria-hidden />
          ) : (
            <RefreshCwIcon data-icon="inline-start" aria-hidden />
          )}
          Check status
        </Button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (pending || !input.current?.value) return;
          const secret = input.current.value;
          input.current.value = "";
          onSave(secret);
        }}
      >
        <Field>
          <FieldLabel htmlFor={`${id}-secret`}>
            {webhook.secretConfigured ? "New signing secret" : "Signing secret"}
          </FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={input}
              className="grow basis-40"
              id={`${id}-secret`}
              type="password"
              autoComplete="new-password"
              required
              maxLength={65536}
              disabled={pending}
              aria-describedby={`${id}-help`}
            />
            <Button
              type="submit"
              variant="outline"
              aria-busy={active === "save"}
              disabled={pending}
            >
              {active === "save" && (
                <Spinner data-icon="inline-start" aria-hidden />
              )}
              {webhook.secretConfigured ? "Replace secret" : "Set secret"}
            </Button>
          </div>
          <FieldDescription
            id={`${id}-help`}
            className="text-caption/5 tracking-normal"
          >
            Use the same secret in the GitHub App's webhook settings.
          </FieldDescription>
        </Field>
      </form>
      {error && (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      {webhook.secretConfigured && (
        <div className="border-t pt-3">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="min-h-min max-w-full text-left whitespace-normal"
            aria-busy={active === "disable"}
            disabled={pending}
            onClick={() => {
              if (input.current) input.current.value = "";
              onDisable();
            }}
          >
            {active === "disable" && (
              <Spinner data-icon="inline-start" aria-hidden />
            )}
            Disable webhook reception on this server
          </Button>
        </div>
      )}
    </div>
  );
}
