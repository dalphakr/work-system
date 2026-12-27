import { useQueryClient } from "@tanstack/react-query";
import { githubCommands as c } from "@work-system/protocol/projects";
import { AccountGitHubSettings } from "@work-system/ui/patterns/github/account-github-settings";
import { GitHubAppAddresses } from "@work-system/ui/patterns/github/github-app-addresses";
import {
  type GitHubAppAccountType,
  type GitHubSetupStep,
  WorkspaceGitHubSettings,
} from "@work-system/ui/patterns/github/workspace-github-settings";
import { useEffect, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { useAddressCopy } from "../account/copy-address";
import {
  openServerSettings,
  usePublicAddressViewer,
} from "../account/public-address-viewer";
import { WorkspaceWebhookSettings } from "../account/workspace-webhook";
import { isRereading, projectKey, useAction, useData } from "./data";
import { connectAccount, setUpGitHubApp, useGitHubPopup } from "./github-flow";

export function GitHubSettings(p: ScreenProps) {
  return <GitHubSettingsView key={JSON.stringify(projectKey(p))} {...p} />;
}

function GitHubSettingsView(p: ScreenProps) {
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
  // A symbol identifies the callback until its first lookup finishes. Keep
  // that result's timestamp so only a later lookup can confirm an empty list.
  const [request, setRequest] = useState<symbol | number>();
  const statusError =
    status.error && !(request !== undefined && status.isRefetchError);
  const [checking, setChecking] = useState(false);
  const { refetch } = status;
  useEffect(() => {
    if (!showAddresses) return;
    const check = () => void refetch({ cancelRefetch: false });
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [showAddresses, refetch]);
  useEffect(() => {
    if (
      typeof request === "number" &&
      status.isSuccess &&
      status.dataUpdatedAt > request &&
      management?.installationRequests
    )
      setRequest(undefined);
  }, [
    request,
    status.isSuccess,
    status.dataUpdatedAt,
    management?.installationRequests,
  ]);
  async function checkRequests() {
    setChecking(true);
    try {
      await refetch({ cancelRefetch: false });
    } finally {
      setChecking(false);
    }
  }
  const addresses =
    showAddresses && !statusError ? status.data?.addressStatus : undefined;
  const noPublicAddress = Boolean(
    addresses && !addresses.callback.url && !addresses.webhook.url,
  );
  const addressViewer = usePublicAddressViewer(p, noPublicAddress);
  const copy = useAddressCopy();
  const retry = () => void status.refetch();
  async function setup(next: GitHubSetupStep) {
    setStep(next);
    let requested: symbol | undefined;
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
          () => {
            requested = Symbol("installation request");
            setRequest(requested);
          },
        ),
      next,
    );
    if (!ok) return;
    if (requested) {
      const result = await refetch();
      // A second account may have requested approval during this lookup.
      const nextRequest =
        result.isSuccess && result.data.management?.installationRequests?.length
          ? undefined
          : result.dataUpdatedAt;
      setRequest((current) => (current === requested ? nextRequest : current));
    } else await refresh();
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
              : statusError || !management || management.error
                ? { state: "error", onRetry: retry }
                : {
                    state: "ready",
                    app: management.app,
                    installations: management.installations,
                    installationRequests:
                      request !== undefined
                        ? undefined
                        : management.installationRequests,
                    installationRequested: request !== undefined,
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
              <GitHubAppAddresses
                appCreated={!!management?.app}
                {...addresses}
                {...copy}
                viewer={addressViewer}
                onSetPublicAddress={openServerSettings}
              />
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
          checkingRequests={checking}
          onCheckRequests={() => void checkRequests()}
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
