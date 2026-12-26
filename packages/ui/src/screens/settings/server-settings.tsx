import { Button } from "@work-system/ui/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Switch } from "@work-system/ui/components/ui/switch";
import { CircleAlertIcon, CircleCheckIcon, RotateCwIcon } from "lucide-react";
import { useId } from "react";
import {
  type AddressCopyProps,
  addressCopyProps,
  SettingsCopyField,
} from "./settings-parts";

export type ServerStatus = "starting" | "running" | "stopped" | "error";

const statusLabel: Record<ServerStatus, string> = {
  starting: "Starting…",
  running: "Running",
  stopped: "Stopped",
  error: "Error",
};

export interface ServerSettingsProps extends AddressCopyProps {
  status: ServerStatus;
  /** Restart server while running. Leave it out where the app can't restart the server. */
  onRestart?: () => void;
  restarting?: boolean;
  /**
   * A failed start or restart (P-257): `Couldn't restart the server.` and the cause, with
   * Try again and View server log.
   */
  failure?: {
    message: string;
    onTryAgain?: () => void;
    onViewLog?: () => void;
  };
  localNetwork: {
    /** Allow local network access (A-61), on by default. */
    allowed: boolean;
    /** Leave it out where the app can't change it. The switch then only shows the value. */
    onAllowedChange?: (allowed: boolean) => void;
    /** The `.local` name first, then IP addresses. Empty while allowed: No local network address. */
    addresses: readonly string[];
    onRetry?: () => void;
    retrying?: boolean;
    /** A failed switch (P-257): `Couldn't turn off local network access.` and the cause. */
    error?: string;
  };
  publicAddress: {
    /** The saved address, or null. */
    saved: string | null;
    draft: string;
    onDraftChange?: (draft: string) => void;
    /** The draft isn't an HTTPS origin, or the server refused it. */
    error?: string;
    /**
     * Test connection reached this server with the draft. Save turns on, and the
     * address new links will use and the GitHub App URLs to update appear (02 A-62).
     */
    tested?: boolean;
    testing?: boolean;
    saving?: boolean;
    onTest?: () => void;
    onSave?: () => void;
    /** Clear the saved address. Shown while one is saved. */
    onClear?: () => void;
  };
  /** What teammates get in invites and Copy link (A-61). null while there is none. */
  shareAddress: string | null;
}

/**
 * Settings › Workspace › Server on the Mac that runs the integrated server (02 A-60~A-62).
 * Owner only. Status, local network and the public address, then the address to share.
 */
export function ServerSettings({
  status,
  onRestart,
  restarting = false,
  failure,
  localNetwork,
  publicAddress,
  shareAddress,
  ...copy
}: ServerSettingsProps) {
  const switchId = useId();
  const addressId = useId();
  const restartHintId = useId();
  const showRestart = status === "running" && !!onRestart;
  const restartHint =
    showRestart && failure?.onTryAgain ? restartHintId : undefined;
  const draft = publicAddress.draft.trim();
  const unchanged = draft === (publicAddress.saved ?? "");
  const busy = publicAddress.testing || publicAddress.saving;
  const githubUrls =
    publicAddress.tested && !unchanged && !publicAddress.error
      ? gitHubAppUrls(draft)
      : null;
  const checkedAddress = githubUrls && draft;
  return (
    <div
      data-slot="server-settings"
      // token-check-ignore-next-line: Match the 1px top inset of the GitHub settings cards.
      className="flex min-w-0 flex-col gap-5 pt-px"
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="text-base font-medium">Server status</h3>
            <span className="text-sm text-muted-foreground">
              {statusLabel[status]}
            </span>
          </div>
          {showRestart && (
            <Button
              variant={failure?.onTryAgain ? "ghost" : "outline"}
              size="sm"
              disabled={restarting}
              aria-haspopup="dialog"
              aria-describedby={restartHint}
              onClick={onRestart}
            >
              {restarting && <Spinner data-icon="inline-start" />}
              {restarting ? "Restarting server…" : "Restart server"}
            </Button>
          )}
        </div>
        {failure && (
          <div role="alert" className="flex items-start gap-2 text-sm">
            <CircleAlertIcon
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-destructive"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <p className="text-destructive wrap-anywhere">
                {failure.message}
              </p>
              {restartHint && (
                <p id={restartHint} className="text-muted-foreground">
                  Restart server asks for confirmation. Try again restarts
                  immediately and disconnects anyone still connected.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {failure.onTryAgain && (
                  <Button
                    variant={restartHint ? "destructive" : "outline"}
                    size="sm"
                    aria-describedby={restartHint}
                    disabled={restarting}
                    onClick={failure.onTryAgain}
                  >
                    <RotateCwIcon data-icon="inline-start" />
                    Try again
                  </Button>
                )}
                {failure.onViewLog && (
                  <Button variant="ghost" size="sm" onClick={failure.onViewLog}>
                    View server log
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <Separator />
      <FieldSet className="min-w-0">
        <FieldLegend className="mb-4">Local network</FieldLegend>
        <FieldGroup className="gap-4">
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor={switchId} className="leading-5">
                Allow local network access
              </FieldLabel>
              {!localNetwork.allowed && (
                <FieldDescription className="text-caption/5 tracking-normal">
                  Teammates on your local network can't connect.
                </FieldDescription>
              )}
              {localNetwork.error && (
                <FieldError className="wrap-anywhere">
                  {localNetwork.error}
                </FieldError>
              )}
            </FieldContent>
            <Switch
              id={switchId}
              checked={localNetwork.allowed}
              disabled={!localNetwork.onAllowedChange}
              onCheckedChange={localNetwork.onAllowedChange}
            />
          </Field>
          {localNetwork.allowed &&
            (localNetwork.addresses.length > 0 ? (
              <Field>
                <FieldTitle>Local network address</FieldTitle>
                {localNetwork.addresses.map((address) => (
                  <SettingsCopyField
                    key={address}
                    label="Local network address"
                    {...addressCopyProps(address, copy)}
                  />
                ))}
                <FieldDescription className="text-caption/5 tracking-normal">
                  If a teammate can't connect, check that their Mac is on the
                  same network and that macOS Local Network and firewall
                  settings allow Work System.
                </FieldDescription>
              </Field>
            ) : (
              // A one-line notice inside the section (P-243).
              <div
                role="status"
                className="flex items-center gap-2 text-sm text-muted-foreground"
              >
                <span className="min-w-0 flex-1">No local network address</span>
                {localNetwork.onRetry && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={localNetwork.retrying}
                    onClick={localNetwork.onRetry}
                  >
                    <RotateCwIcon data-icon="inline-start" />
                    Try again
                  </Button>
                )}
              </div>
            ))}
        </FieldGroup>
      </FieldSet>

      <Separator />
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (publicAddress.tested && !unchanged && !busy)
            publicAddress.onSave?.();
        }}
      >
        <Field>
          <h3>
            <FieldLabel htmlFor={addressId} className="text-base leading-6">
              Public address
            </FieldLabel>
          </h3>
          {!publicAddress.error && !checkedAddress && (
            <FieldDescription
              id={`${addressId}-help`}
              className="text-caption/5 tracking-normal nth-last-2:mt-0"
            >
              An HTTPS address from your own domain or tunnel, for teammates
              outside your network.
            </FieldDescription>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id={addressId}
              className="grow basis-48 font-sans text-sm leading-5 font-normal text-foreground"
              type="url"
              placeholder="https://work.example.com"
              aria-invalid={publicAddress.error ? true : undefined}
              aria-describedby={`${addressId}-help`}
              disabled={busy}
              value={publicAddress.draft}
              onChange={(event) =>
                publicAddress.onDraftChange?.(event.target.value)
              }
            />
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={unchanged || draft === "" || busy}
                onClick={publicAddress.onTest}
              >
                {publicAddress.testing && <Spinner data-icon="inline-start" />}
                Test connection
              </Button>
              <Button
                type="submit"
                disabled={!publicAddress.tested || unchanged || busy}
              >
                {publicAddress.saving && <Spinner data-icon="inline-start" />}
                Save
              </Button>
              {publicAddress.saved && publicAddress.onClear && (
                <Button
                  type="button"
                  variant="ghost-destructive"
                  size="sm"
                  disabled={busy}
                  onClick={publicAddress.onClear}
                >
                  Clear
                </Button>
              )}
            </div>
          </div>
          {publicAddress.error ? (
            <FieldError id={`${addressId}-help`} className="wrap-anywhere">
              {publicAddress.error}
            </FieldError>
          ) : (
            checkedAddress && (
              <FieldDescription
                id={`${addressId}-help`}
                role="status"
                className="flex items-center gap-1.5 text-caption/5 tracking-normal"
              >
                <CircleCheckIcon className="size-3.5 shrink-0" />
                Address checked.
              </FieldDescription>
            )
          )}
        </Field>
        {checkedAddress && (
          <div className="flex min-w-0 flex-col gap-5">
            <p className="text-caption/5 tracking-normal text-muted-foreground wrap-anywhere">
              After you save, new invites, password resets and Copy link use{" "}
              {checkedAddress}. Links you already shared keep their address, so
              share new links if it stops working.
            </p>
            {/* Its own group under the address, with the names GitHub's settings use, since a
                narrow dialog cuts the URLs before /callback and /webhook. */}
            <FieldSet className="min-w-0 gap-3">
              <FieldLegend className="mb-2">GitHub App URLs</FieldLegend>
              <p className="text-caption/5 tracking-normal text-muted-foreground">
                If you use a GitHub App, update these URLs in its GitHub
                settings.
              </p>
              <SettingsCopyField
                label="Callback URL"
                showLabel
                {...addressCopyProps(githubUrls.callback, copy)}
              />
              <SettingsCopyField
                label="Webhook URL"
                showLabel
                {...addressCopyProps(githubUrls.webhook, copy)}
              />
            </FieldSet>
          </div>
        )}
      </form>

      <Separator />
      {shareAddress ? (
        <Field>
          <h3 className="text-base font-medium">Workspace address</h3>
          <FieldDescription className="text-caption/5 tracking-normal nth-last-2:mt-0">
            Invites and Copy link use this address.
          </FieldDescription>
          <SettingsCopyField
            label="Workspace address"
            {...addressCopyProps(shareAddress, copy)}
          />
        </Field>
      ) : (
        <p className="text-sm text-muted-foreground">
          Connect to a local network or set a public address to share this
          workspace.
        </p>
      )}
    </div>
  );
}

/** The GitHub App URLs on a checked address, or null when the draft isn't an address. */
function gitHubAppUrls(address: string) {
  try {
    return {
      callback: new URL("/github/callback", address).href,
      webhook: new URL("/github/webhook", address).href,
    };
  } catch {
    return null;
  }
}
