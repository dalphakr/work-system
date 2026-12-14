import { useQueryClient } from "@tanstack/react-query";
import { githubCommands as c } from "@work-system/protocol/projects";
import { AccountGitHubSettings } from "@work-system/ui/patterns/github/account-github-settings";
import {
  type GitHubAppAccountType,
  type GitHubSetupStep,
  WorkspaceGitHubSettings,
} from "@work-system/ui/patterns/github/workspace-github-settings";
import { PublicAddressGuide } from "@work-system/ui/screens/settings/public-address-guide";
import { useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { CopyAddress } from "../account/copy-address";
import {
  openServerSettings,
  usePublicAddressViewer,
} from "../account/public-address-viewer";
import { WorkspaceWebhookSettings } from "../account/workspace-webhook";
import { isRereading, projectKey, useAction, useData } from "./data";
import { connectAccount, setUpGitHubApp, useGitHubPopup } from "./github-flow";

export function GitHubSettings(p: ScreenProps) {
  const canManage = p.session.member.role !== "member";
  const showAddresses = canManage && p.location.kind === "github-workspace";
  const extended = useData(
    p,
    c.status,
    { includeAddressStatus: true },
    showAddresses,
  );
  const legacy =
    extended.error instanceof CommandError &&
    extended.error.code === "invalid_input";
  const basic = useData(p, c.status, {}, !showAddresses || legacy);
  const status = showAddresses && !legacy ? extended : basic,
    client = useQueryClient(),
    popup = useGitHubPopup(),
    disconnect = useAction(p);
  const loading = status.isPending || isRereading(status);
  const [accountType, setAccountType] =
      useState<GitHubAppAccountType>("personal"),
    [organization, setOrganization] = useState(""),
    [step, setStep] = useState<GitHubSetupStep>("create-app");
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: projectKey(p) });
    await client.invalidateQueries({
      queryKey: ["account", p.session.workspace.id, p.session.member.id],
    });
  };
  const organizationRefused =
    popup.failure instanceof CommandError &&
    popup.failure.inputIssues?.some((issue) => issue.path === "organization");
  const management = status.data?.management;
  const addresses =
    showAddresses && !status.error ? status.data?.addressStatus : undefined;
  const noPublicAddress = Boolean(
    addresses && !addresses.callback.url && !addresses.webhook.url,
  );
  const addressViewer = usePublicAddressViewer(p, noPublicAddress);
  const retry = () => void status.refetch();
  async function setup(next: GitHubSetupStep) {
    setStep(next);
    const ok = await popup.launch(
      (target) =>
        setUpGitHubApp(
          p.command,
          next,
          {
            organization:
              accountType === "organization" ? organization.trim() : "",
            workspaceName: p.session.workspace.name,
          },
          target,
        ),
      next,
    );
    if (ok) await refresh();
  }
  if (p.location.kind === "github-workspace") {
    return (
      <section className={p.placement ? "overflow-auto p-6" : undefined}>
        <WorkspaceGitHubSettings
          canManage={canManage}
          accountType={accountType}
          onAccountTypeChange={setAccountType}
          organization={organization}
          onOrganizationChange={(value) => {
            setOrganization(value);
            if (organizationRefused) popup.cancel();
          }}
          organizationError={
            organizationRefused
              ? "Enter the organization's GitHub name. It can use letters, numbers, and hyphens."
              : undefined
          }
          content={
            loading
              ? { state: "loading" }
              : status.error || !management || management.error
                ? { state: "error", onRetry: retry }
                : {
                    state: "ready",
                    app: management.app,
                    installations: management.installations,
                    delivery: management.delivery,
                    webhookUrl: management.webhook?.url,
                    webhookSecretConfigured:
                      management.webhook?.secretConfigured,
                    members: management.members,
                  }
          }
          webhookControls={
            management?.webhook && (
              <WorkspaceWebhookSettings
                key={JSON.stringify(projectKey(p))}
                webhook={management.webhook}
                showAddress={!addresses}
                command={p.command}
                refresh={() => status.refetch()}
              />
            )
          }
          appAddresses={
            addresses && (
              <section
                aria-label="GitHub App addresses"
                className="grid gap-3 text-sm text-muted-foreground"
              >
                {!noPublicAddress ? (
                  <>
                    <p>Update these URLs in your GitHub App settings.</p>
                    {(
                      [
                        ["Callback URL", addresses.callback],
                        ["Webhook URL", addresses.webhook],
                      ] as const
                    ).map(([label, item]) => (
                      <div key={label} className="grid gap-1">
                        {item.url && (
                          <CopyAddress label={label} address={item.url} />
                        )}
                        <p>
                          {label}:{" "}
                          {item.url
                            ? item.verified
                              ? "Verified"
                              : "Waiting for verification"
                            : "Unavailable"}
                        </p>
                      </div>
                    ))}
                  </>
                ) : (
                  <div className="grid gap-1">
                    <p>Your GitHub App URLs need a public HTTPS address.</p>
                    <PublicAddressGuide
                      viewer={addressViewer}
                      onSetPublicAddress={openServerSettings}
                    />
                  </div>
                )}
              </section>
            )
          }
          waitingFor={popup.waiting ? step : undefined}
          error={
            popup.error && !organizationRefused
              ? { step, message: popup.error }
              : undefined
          }
          onCancel={popup.cancel}
          onCreateApp={() => void setup("create-app")}
          onInstall={() => void setup("install")}
          onEditApp={() => {
            const url = management?.app?.editUrl;
            if (url) window.open(url, "_blank", "noopener,noreferrer");
          }}
          onConfigureInstallation={(id) => {
            const url = management?.installations.find(
              (i) => i.id === id,
            )?.configureUrl;
            if (url) window.open(url, "_blank", "noopener,noreferrer");
          }}
        />
      </section>
    );
  }
  return (
    <section className="overflow-auto p-6">
      <AccountGitHubSettings
        canManageWorkspace={canManage}
        content={
          loading
            ? { state: "loading" }
            : status.error || !status.data
              ? { state: "error", onRetry: retry }
              : {
                  state: "ready",
                  appInstalled: status.data.configured,
                  account: status.data.account,
                  needsReconnect: status.data.needsReconnect,
                }
        }
        waiting={popup.waiting}
        error={popup.error}
        disconnectError={disconnect.error?.message}
        disconnectPending={disconnect.isPending}
        onDisconnectOpenChange={(open) => {
          if (!open) disconnect.reset();
        }}
        onCancel={popup.cancel}
        onConnect={() => {
          void popup
            .launch((w, signal) => connectAccount(p.command, w, signal))
            .then((ok) => {
              if (ok) void refresh();
            });
        }}
        onDisconnect={() =>
          disconnect.mutate(async () => {
            await p.command(c.disconnect, {});
            await refresh();
          })
        }
        onOpenWorkspaceSettings={() =>
          window.dispatchEvent(
            new CustomEvent("work-system:open-settings", {
              detail: { section: "workspace-github" },
            }),
          )
        }
      />
    </section>
  );
}
