import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import {
  AccountGitHubSettings,
  type AccountGitHubSettingsProps,
} from "./account-github-settings";
import { ConnectGitHubDialog } from "./connect-github-dialog";
import {
  AppAddressesExample,
  GitHubSettingsDialog,
  jinsuGitHub,
  longWorkspaceAddress,
  memberConnections,
  organizationInstallation,
  personalInstallation,
  WebhookExample,
  webhookUrl,
} from "./github.fixtures";
import type { GitHubAccount } from "./github-parts";
import {
  type GitHubAppAccountType,
  WorkspaceGitHubSettings,
  type WorkspaceGitHubSettingsContent,
  type WorkspaceGitHubSettingsProps,
} from "./workspace-github-settings";

const meta = {
  title: "Patterns/GitHub",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const narrow = { viewport: { value: "narrow", isRotated: false } };
const app = { name: "Work System TeamName" };

const noApp: WorkspaceGitHubSettingsContent = {
  state: "ready",
  app: null,
  installations: [],
  delivery: "polling",
  members: memberConnections,
};

const appCreated: WorkspaceGitHubSettingsContent = { ...noApp, app };

const installed: WorkspaceGitHubSettingsContent = {
  state: "ready",
  app,
  installations: [organizationInstallation],
  delivery: "webhooks",
  webhookUrl,
  webhookSecretConfigured: true,
  members: memberConnections,
};

/** Workspace settings › GitHub with the account type and Organization name wired to state. */
function Workspace({
  canManage = true,
  content = installed,
  initialAccountType = "personal",
  initialOrganization = "",
  ...props
}: Partial<WorkspaceGitHubSettingsProps> & {
  initialAccountType?: GitHubAppAccountType;
  initialOrganization?: string;
}) {
  const [accountType, setAccountType] = useState(initialAccountType);
  const [organization, setOrganization] = useState(initialOrganization);
  return (
    <GitHubSettingsDialog
      section="workspace-github"
      canManageWorkspace={canManage}
    >
      <WorkspaceGitHubSettings
        content={content}
        appAddresses={
          canManage &&
          content.state === "ready" && (
            <AppAddressesExample
              appCreated={!!content.app}
              verified={content.delivery === "webhooks"}
              origin={content.webhookUrl === null ? null : undefined}
            />
          )
        }
        webhookControls={<WebhookExample verified />}
        canManage={canManage}
        accountType={accountType}
        onAccountTypeChange={setAccountType}
        organization={organization}
        onOrganizationChange={setOrganization}
        {...props}
      />
    </GitHubSettingsDialog>
  );
}

/** Owner and Admin can manage the installed App and its installations. */
export const WorkspaceSetUp: Story = {
  render: () => <Workspace />,
};

export const WorkspaceSetUpNarrow: Story = {
  ...WorkspaceSetUp,
  globals: narrow,
};

/** No App: only the first step is active. */
export const WorkspaceNoApp: Story = {
  render: () => <Workspace content={{ ...noApp, webhookUrl: null }} />,
};

export const WorkspaceSetupUrls: Story = {
  render: () => <Workspace content={noApp} />,
};

export const WorkspaceNoAppNarrow: Story = {
  ...WorkspaceNoApp,
  globals: narrow,
};

/** Organization chosen without a name: Create GitHub App waits for one. */
export const WorkspaceNoAppOrganization: Story = {
  render: () => <Workspace content={noApp} initialAccountType="organization" />,
};

export const WorkspaceNoAppOrganizationNarrow: Story = {
  ...WorkspaceNoAppOrganization,
  globals: narrow,
};

/** Create GitHub App opened GitHub in the browser. */
export const WorkspaceCreatingApp: Story = {
  render: () => (
    <Workspace
      content={noApp}
      initialAccountType="organization"
      initialOrganization="teamname"
      waitingFor="create-app"
    />
  ),
};

export const WorkspaceCreateAppFailed: Story = {
  render: () => (
    <Workspace
      content={noApp}
      initialAccountType="organization"
      initialOrganization="teamname"
      error={{
        step: "create-app",
        message: "You need to be an owner of teamname to create a GitHub App.",
      }}
    />
  ),
};

/** The App exists and waits to be installed. */
export const WorkspaceAppCreated: Story = {
  render: () => <Workspace content={appCreated} />,
};

export const WorkspaceLongUrls: Story = {
  render: () => (
    <Workspace
      content={{ ...installed, delivery: "polling" }}
      appAddresses={<AppAddressesExample origin={longWorkspaceAddress} />}
      webhookControls={<WebhookExample />}
    />
  ),
};

export const WorkspaceInstalling: Story = {
  render: () => <Workspace content={appCreated} waitingFor="install" />,
};

const teamspace = { login: "teamspace" };
const pendingRequest = {
  ...appCreated,
  installationRequests: [teamspace],
};

export const WorkspaceInstallationRequested: Story = {
  render: () => (
    <Workspace content={{ ...appCreated, installationRequested: true }} />
  ),
};

async function checkApprovalPlacement(canvasElement: HTMLElement) {
  const page = within(canvasElement.ownerDocument.body);
  const step = await page.findByRole("region", { name: "Install on GitHub" });
  step.scrollIntoView({ block: "center" });
  const group = within(step).getByRole("group", {
    name: "Waiting for approval",
  });
  const list = within(group).getByRole("list");
  const check = within(step).getByRole("button", { name: "Check status" });
  const install = within(step).getByRole("button", {
    name: "Install on another account",
  });
  await expect(group).toContainElement(check);
  await expect(group).not.toContainElement(install);
  await expect(check).toHaveAttribute("aria-controls", list.id);

  const rows = list.getBoundingClientRect();
  const action = check.getBoundingClientRect();
  const root = canvasElement.ownerDocument.documentElement;
  const rem = Number.parseFloat(getComputedStyle(root).fontSize);
  if (group.clientWidth >= 32 * rem) {
    await expect(action.left).toBeGreaterThan(rows.right);
    await expect((action.top + action.bottom) / 2).toBeCloseTo(
      (rows.top + rows.bottom) / 2,
      0,
    );
  } else {
    await expect(action.top).toBeGreaterThan(rows.bottom);
    if (within(list).getAllByRole("listitem").length > 1) {
      await expect(action.width).toBeCloseTo(rows.width, 0);
    } else {
      const login = within(list).getByText(teamspace.login);
      await expect(action.left).toBeCloseTo(
        login.getBoundingClientRect().left,
        0,
      );
    }
  }
  return check;
}

export const WorkspaceWaitingForApproval: Story = {
  render: () => <Workspace content={pendingRequest} />,
  play: async ({ canvasElement }) => {
    await expect(await checkApprovalPlacement(canvasElement)).toBeEnabled();
  },
};

export const WorkspaceWaitingForApprovalNarrow: Story = {
  ...WorkspaceWaitingForApproval,
  globals: narrow,
};

export const WorkspaceCheckingApproval: Story = {
  render: () => <Workspace content={pendingRequest} checkingRequests />,
  play: async ({ canvasElement }) => {
    const check = await checkApprovalPlacement(canvasElement);
    await expect(check).toBeDisabled();
    await expect(check).toHaveAttribute("aria-busy", "true");
  },
};

export const WorkspaceInstallFailed: Story = {
  render: () => (
    <Workspace
      content={appCreated}
      error={{
        step: "install",
        message: "The installation wasn't finished on GitHub.",
      }}
    />
  ),
};

/** Installed on two accounts, without a Public URL, so the server checks GitHub. */
export const WorkspacePolling: Story = {
  render: () => (
    <Workspace
      content={{
        ...installed,
        installations: [organizationInstallation, personalInstallation],
        delivery: "polling",
        webhookUrl: null,
        webhookSecretConfigured: false,
      }}
      webhookControls={<WebhookExample url={null} secretConfigured={false} />}
    />
  ),
};

const awaitingDelivery: WorkspaceGitHubSettingsContent = {
  ...installed,
  installations: [{ ...personalInstallation, repositories: 1 }],
  delivery: "polling",
};

const projectFlow = {
  ...awaitingDelivery,
  installations: [
    { id: "project-flow", account: { login: "project-flow" }, repositories: 1 },
  ],
};

export const WorkspaceAnotherRequest: Story = {
  render: () => (
    <Workspace
      content={{ ...projectFlow, installationRequested: true }}
      webhookControls={<WebhookExample />}
    />
  ),
};

export const WorkspaceMultipleRequests: Story = {
  globals: narrow,
  render: () => (
    <Workspace
      content={{
        ...projectFlow,
        installationRequests: [
          { login: "work-system-engineering-north-america-design-team" },
          teamspace,
        ],
      }}
      webhookControls={<WebhookExample />}
    />
  ),
  play: async ({ canvasElement }) => {
    await checkApprovalPlacement(canvasElement);
  },
};

export const WorkspaceMixedApprovals: Story = {
  render: () => (
    <Workspace
      content={{
        ...projectFlow,
        installationRequests: [{ login: "dalphakr" }, teamspace],
      }}
      webhookControls={<WebhookExample />}
    />
  ),
  play: async ({ canvasElement }) => {
    const delivery = await receiveChanges(canvasElement);
    await expect(
      delivery.getByRole("button", { name: "Check status" }),
    ).toBeEnabled();
    await checkApprovalPlacement(canvasElement);
  },
};

export const WorkspaceRequestApproved: Story = {
  render: () => (
    <Workspace
      content={{
        ...projectFlow,
        installationRequests: [],
        installations: [
          ...projectFlow.installations,
          { id: "teamspace", account: teamspace, repositories: 2 },
        ],
      }}
      webhookControls={<WebhookExample />}
    />
  ),
};

async function receiveChanges(canvasElement: HTMLElement) {
  const page = within(canvasElement.ownerDocument.body);
  const section = await page.findByRole("region", { name: "Receive changes" });
  section.scrollIntoView({ block: "center" });
  return within(section);
}

export const WorkspaceAwaitingDelivery: Story = {
  globals: narrow,
  render: () => (
    <Workspace
      content={awaitingDelivery}
      webhookControls={<WebhookExample />}
    />
  ),
  play: async ({ canvasElement }) => {
    const delivery = await receiveChanges(canvasElement);
    const secret = delivery.getByLabelText("New signing secret");
    await expect(secret).toHaveAccessibleDescription(
      "Use the same secret in the GitHub App's webhook settings.",
    );
    await expect(delivery.getByRole("status")).toHaveTextContent(
      "Waiting for first delivery",
    );
    await expect(delivery.queryByText(/at this URL/i)).not.toBeInTheDocument();
    await expect(
      delivery.getByRole("button", { name: "Check status" }),
    ).toBeEnabled();
    await expect(
      delivery.getByRole("button", { name: /Disable webhook/ }),
    ).toHaveAttribute("data-variant", "ghost-destructive");
    await expect(
      delivery.getByRole("button", { name: "Replace secret" }),
    ).toBeEnabled();
  },
};

export const WorkspaceSigningSecret: Story = {
  render: () => (
    <Workspace
      content={{ ...awaitingDelivery, webhookSecretConfigured: false }}
      appAddresses={null}
      webhookControls={<WebhookExample showAddress secretConfigured={false} />}
    />
  ),
  play: async ({ canvasElement }) => {
    const delivery = await receiveChanges(canvasElement);
    await expect(delivery.getByLabelText("Webhook URL")).toHaveValue(
      webhookUrl,
    );
    await expect(delivery.getByLabelText("Signing secret")).toBeRequired();
    await expect(delivery.getByRole("status")).toHaveTextContent("Polling");
    await expect(
      delivery.queryByRole("button", { name: /Disable webhook/ }),
    ).not.toBeInTheDocument();
  },
};

export const WorkspaceCheckingDelivery: Story = {
  render: () => (
    <Workspace
      content={awaitingDelivery}
      webhookControls={<WebhookExample active="check" />}
    />
  ),
  play: async ({ canvasElement }) => {
    const delivery = await receiveChanges(canvasElement);
    await expect(
      delivery.getByRole("button", { name: "Check status" }),
    ).toHaveAttribute("aria-busy", "true");
    await expect(delivery.getByLabelText("New signing secret")).toBeDisabled();
    for (const button of delivery.getAllByRole("button")) {
      await expect(button).toBeDisabled();
    }
  },
};

export const WorkspaceReplaceSecretFailed: Story = {
  globals: narrow,
  render: () => (
    <Workspace
      content={awaitingDelivery}
      webhookControls={
        <WebhookExample error="Couldn't save the signing secret. Enter it again to retry." />
      }
    />
  ),
  play: async ({ canvasElement }) => {
    const delivery = await receiveChanges(canvasElement);
    await expect(delivery.getByRole("alert")).toHaveTextContent(
      "Couldn't save the signing secret.",
    );
    await expect(delivery.getByLabelText("New signing secret")).toHaveValue("");
  },
};

/** A workspace Member sees the status without buttons. */
export const WorkspaceMemberView: Story = {
  render: () => <Workspace canManage={false} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const delivery = within(
      await page.findByRole("region", { name: "Receive changes" }),
    );
    await expect(delivery.getByRole("status")).toHaveTextContent(
      "Webhooks are active",
    );
    await expect(delivery.queryByRole("button")).not.toBeInTheDocument();
    await expect(
      delivery.queryByLabelText(/signing secret/i),
    ).not.toBeInTheDocument();
  },
};

export const WorkspaceMemberViewNarrow: Story = {
  ...WorkspaceMemberView,
  globals: narrow,
};

export const WorkspaceMemberViewNoApp: Story = {
  render: () => <Workspace canManage={false} content={noApp} />,
};

export const WorkspaceLoading: Story = {
  render: () => <Workspace content={{ state: "loading" }} />,
};

export const WorkspaceLoadFailed: Story = {
  render: () => <Workspace content={{ state: "error" }} />,
};

function Account({
  canManageWorkspace = false,
  ...props
}: Partial<AccountGitHubSettingsProps>) {
  return (
    <GitHubSettingsDialog
      section="github"
      canManageWorkspace={canManageWorkspace}
    >
      <AccountGitHubSettings
        content={{ state: "ready", appInstalled: true, account: null }}
        canManageWorkspace={canManageWorkspace}
        {...props}
      />
    </GitHubSettingsDialog>
  );
}

const connected = {
  state: "ready",
  appInstalled: true,
  account: jinsuGitHub,
} satisfies AccountGitHubSettingsProps["content"];

export const AccountNotConnected: Story = {
  render: () => <Account />,
};

export const AccountNotConnectedNarrow: Story = {
  ...AccountNotConnected,
  globals: narrow,
};

export const AccountConnecting: Story = {
  render: () => <Account waiting />,
};

/** The GitHub account the member approved is connected to someone else. */
export const AccountTakenByAnotherMember: Story = {
  render: () => (
    <Account error="This GitHub account is connected to another member" />
  ),
};

export const AccountConnected: Story = {
  render: () => <Account content={connected} />,
};

export const AccountConnectedNarrow: Story = {
  ...AccountConnected,
  globals: narrow,
};

export const AccountNeedsReconnect: Story = {
  render: () => <Account content={{ ...connected, needsReconnect: true }} />,
};

export const AccountReconnecting: Story = {
  render: () => (
    <Account content={{ ...connected, needsReconnect: true }} waiting />
  ),
};

function DisconnectAccount({ failFirst = false }: { failFirst?: boolean }) {
  const [account, setAccount] = useState<GitHubAccount | null>(jinsuGitHub);
  const [error, setError] = useState<string>();
  return (
    <Account
      content={{ ...connected, account }}
      disconnectError={error}
      onDisconnectOpenChange={(open) => {
        if (!open) setError(undefined);
      }}
      onDisconnect={() => {
        if (failFirst && !error) {
          setError(
            "GitHub couldn't revoke repository access for this account.",
          );
        } else {
          setAccount(null);
        }
      }}
    />
  );
}

async function openDisconnectDialog(canvasElement: HTMLElement) {
  const body = within(canvasElement.ownerDocument.body);
  const settings = within(
    await body.findByRole("dialog", { name: "Settings" }),
  );
  await userEvent.click(settings.getByRole("button", { name: "Disconnect" }));
  return within(await body.findByRole("alertdialog"));
}

export const AccountDisconnect: Story = {
  render: () => <DisconnectAccount />,
  play: async ({ canvasElement }) => {
    await openDisconnectDialog(canvasElement);
  },
};

export const AccountDisconnecting: Story = {
  ...AccountDisconnect,
  render: () => <Account content={connected} disconnectPending />,
};

/** The failed confirmation stays open. Try again disconnects the account. */
export const AccountDisconnectFailed: Story = {
  render: () => <DisconnectAccount failFirst />,
  play: async ({ canvasElement }) => {
    const dialog = await openDisconnectDialog(canvasElement);
    await userEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
    await dialog.findByRole("button", { name: "Try again" });
  },
};

export const AccountDisconnectFailedNarrow: Story = {
  ...AccountDisconnectFailed,
  globals: narrow,
};

/** No App yet, seen by a workspace Owner or Admin. */
export const AccountNoAppAdmin: Story = {
  render: () => (
    <Account
      canManageWorkspace
      content={{ state: "ready", appInstalled: false, account: null }}
    />
  ),
};

export const AccountNoAppMember: Story = {
  render: () => (
    <Account content={{ state: "ready", appInstalled: false, account: null }} />
  ),
};

export const AccountLoading: Story = {
  render: () => <Account content={{ state: "loading" }} />,
};

export const AccountLoadFailed: Story = {
  render: () => <Account content={{ state: "error" }} />,
};

/** Opens before an action that needs GitHub (GH-07). */
export const ConnectDialog: Story = {
  render: () => <ConnectGitHubDialog open />,
};

export const ConnectDialogNarrow: Story = {
  ...ConnectDialog,
  globals: narrow,
};

export const ConnectDialogWaiting: Story = {
  render: () => <ConnectGitHubDialog open waiting />,
};

export const ConnectDialogAccountTaken: Story = {
  render: () => (
    <ConnectGitHubDialog
      open
      error="This GitHub account is connected to another member"
    />
  ),
};
