import {
  disableWebhook,
  setWebhookSecret,
} from "@work-system/protocol/github-webhooks";
import type { githubCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { useId, useRef, useState } from "react";
import type { ScreenProps } from "../../feature";

type Action = "save" | "disable" | "check";
type Management = NonNullable<
  ReturnType<typeof githubCommands.status.output.parse>["management"]
>;

export function WorkspaceWebhookSettings({
  webhook,
  showAddress = true,
  command,
  refresh,
}: {
  webhook: NonNullable<Management["webhook"]>;
  showAddress?: boolean;
  command: ScreenProps["command"];
  refresh: () => Promise<unknown>;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const [active, setActive] = useState<Action>();
  const pending = active !== undefined;
  const [error, setError] = useState("");

  async function update(
    kind: Action,
    action?: () => Promise<unknown>,
    failure?: string,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setActive(kind);
    setError("");
    try {
      if (action) {
        try {
          await action();
        } catch {
          setError(failure ?? "Couldn't update webhook settings.");
        }
      }
      await refresh();
    } catch {
      setError((previous) => previous || "Couldn't check webhook status.");
    } finally {
      inFlight.current = false;
      setActive(undefined);
    }
  }

  return (
    <div className="grid gap-3">
      {showAddress && webhook.url && (
        <Field>
          <FieldLabel htmlFor={`${id}-url`}>Webhook URL</FieldLabel>
          <Input id={`${id}-url`} value={webhook.url} readOnly />
        </Field>
      )}
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (inFlight.current || !input.current?.value) return;
          const secret = input.current.value;
          input.current.value = "";
          void update(
            "save",
            () => command(setWebhookSecret, { secret }),
            "Couldn't save the signing secret. Enter it again to retry.",
          );
        }}
      >
        <Field>
          <FieldLabel htmlFor={`${id}-secret`}>
            {webhook.secretConfigured ? "New signing secret" : "Signing secret"}
          </FieldLabel>
          <Input
            ref={input}
            id={`${id}-secret`}
            type="password"
            autoComplete="new-password"
            required
            maxLength={65536}
            disabled={pending}
            aria-describedby={`${id}-help`}
          />
          <FieldDescription id={`${id}-help`}>
            Use the same secret in the GitHub App's webhook settings.
          </FieldDescription>
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            aria-busy={active === "save"}
            variant="outline"
            size="sm"
            disabled={pending}
          >
            {active === "save" && (
              <Spinner data-icon="inline-start" aria-hidden />
            )}
            {webhook.secretConfigured ? "Replace secret" : "Set secret"}
          </Button>
          {webhook.secretConfigured && (
            <Button
              type="button"
              aria-busy={active === "disable"}
              className="max-w-full whitespace-normal"
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => {
                if (input.current) input.current.value = "";
                void update(
                  "disable",
                  () => command(disableWebhook, {}),
                  "Couldn't disable webhook reception.",
                );
              }}
            >
              {active === "disable" && (
                <Spinner data-icon="inline-start" aria-hidden />
              )}
              Disable webhook reception on this server
            </Button>
          )}
          <Button
            type="button"
            aria-busy={active === "check"}
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => void update("check")}
          >
            {active === "check" && (
              <Spinner data-icon="inline-start" aria-hidden />
            )}
            Check status
          </Button>
        </div>
      </form>
      {webhook.secretConfigured && (
        <p role="status" className="text-sm text-muted-foreground">
          {webhook.verified
            ? "A signed delivery was verified at this URL."
            : webhook.url
              ? "Waiting for a verified delivery at this URL."
              : "A signing secret is configured on this server."}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
