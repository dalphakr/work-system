import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { userEvent, within } from "storybook/test";
import {
  AccountGitHubSettings,
  type AccountGitHubSettingsProps,
} from "./account-github-settings";
import { ConnectGitHubDialog } from "./connect-github-dialog";
import {
  GitHubSettingsDialog,
  jinsuGitHub,
  memberConnections,
  organizationInstallation,
  personalInstallation,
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
  members: memberConnections,
};

/** Workspace settings › GitHub with the account type and Organization name wired to state. */
function Workspace({
  canManage = true,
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
        content={installed}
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

export const WorkspaceInstalling: Story = {
  render: () => <Workspace content={appCreated} waitingFor="install" />,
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
      }}
    />
  ),
};

export const WorkspaceAwaitingDelivery: Story = {
  globals: narrow,
  render: () => (
    <Workspace
      content={{
        ...installed,
        installations: [{ ...personalInstallation, repositories: 1 }],
        delivery: "polling",
        webhookUrl: "https://work.example.com/webhook",
        webhookSecretConfigured: true,
      }}
    />
  ),
};

/** A workspace Member sees the status without buttons. */
export const WorkspaceMemberView: Story = {
  render: () => <Workspace canManage={false} />,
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
