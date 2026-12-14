import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import * as React from "react";
import { expect, userEvent, within } from "storybook/test";
import { AgentsAppTabHeader } from "./agents-app-menu";
import { AgentsScreen, type AgentsScreenContent } from "./agents-screen";
import {
  AgentsAppWindow,
  agentsProjects,
  claudeCodeSignedOut,
  cloudAgentInstructions,
  cloudAgents,
  codexReady,
  localAgents,
  thisDevice,
} from "./ai-models.fixtures";
import {
  AddCloudAgentDialogContent,
  type CloudAgentConnectionCode,
  type CloudAgentReach,
  ConnectChatGPTAppDialogContent,
  ConnectCloudAgentDialogContent,
  DisconnectCloudAgentDialogContent,
  RenameCloudAgentDialogContent,
} from "./cloud-agent-dialogs";
import {
  type CloudAgentRole,
  type CloudAgentsContent,
  CloudAgentsSection,
} from "./cloud-agents";

// The Cloud agents section of the Agents screen and its Dialogs (P-249, 04 9-17).
// There is no Figma reference screen. It follows the Local agents rows and the Add agent Dialog.

const meta = {
  title: "Screens/AI Models & Agents/Cloud agents",
  component: CloudAgentsSection,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof CloudAgentsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

const noArgs = { content: { state: "loading" } } satisfies React.ComponentProps<
  typeof CloudAgentsSection
>;

const ready: AgentsScreenContent = {
  state: "ready",
  harnesses: [codexReady, claudeCodeSignedOut],
  agents: localAgents,
  projects: agentsProjects,
  device: thisDevice,
};

const readyCloudAgents: CloudAgentsContent = {
  state: "ready",
  agents: cloudAgents,
};

function AgentsTab({
  cloud,
  local = ready,
  size = "standard",
}: {
  cloud: CloudAgentsContent;
  local?: AgentsScreenContent;
  size?: ThreadSize;
}) {
  return (
    <AgentsScreen
      size={size}
      header={
        <AgentsAppTabHeader
          layout={size === "floating" ? "narrow" : "wide"}
          screen="agents"
          onAdd={() => {}}
        />
      }
      content={local}
      cloudAgents={
        <CloudAgentsSection
          content={cloud}
          onAdd={() => {}}
          onRetry={() => {}}
          onConnect={() => {}}
          onRename={() => {}}
          onDisconnect={() => {}}
          onConnectApp={() => {}}
        />
      }
    />
  );
}

/**
 * Two agents of Jinsu Choi with Rename, Reconnect, and Disconnect in More, and
 * two of other members that are read-only. Long names truncate.
 */
export const CloudAgents: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab cloud={readyCloudAgents} />
    </AgentsAppWindow>
  ),
};

/** No cloud agent in the workspace yet. */
export const CloudAgentsEmpty: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab cloud={{ state: "ready", agents: [] }} />
    </AgentsAppWindow>
  ),
};

export const CloudAgentsLoading: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab cloud={{ state: "loading" }} />
    </AgentsAppWindow>
  ),
};

export const CloudAgentsLoadError: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab cloud={{ state: "error" }} />
    </AgentsAppWindow>
  ),
};

/** Cloud agents don't need the local runtime. Without it, Local agents shows the runtime's state and Cloud agents stays usable. */
export const CloudAgentsWithoutRuntime: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab
        cloud={readyCloudAgents}
        local={{ state: "runtime-disconnected" }}
      />
    </AgentsAppWindow>
  ),
};

/** The local runtime is still loading. Cloud agents loads on its own. */
export const CloudAgentsWhileRuntimeLoads: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab cloud={readyCloudAgents} local={{ state: "loading" }} />
    </AgentsAppWindow>
  ),
};

const widths: ReadonlyArray<{ width: number; size: ThreadSize }> = [
  { width: 1424, size: "standard" },
  { width: 710, size: "compact" },
  { width: 480, size: "floating" },
];

/** The section in a main tab (1424), a split tab (710), and a floating or Drawer tab (480). */
export const CloudAgentsWidths: Story = {
  args: noArgs,
  render: () => (
    <div className="flex items-start gap-4 bg-muted p-4">
      {widths.map(({ width, size }) => (
        <div
          key={width}
          className="h-300 shrink-0 overflow-hidden bg-background"
          style={{ width }}
        >
          <AgentsTab cloud={readyCloudAgents} size={size} />
        </div>
      ))}
    </div>
  ),
};

const reachable: CloudAgentReach = { state: "reachable" };
const chatGPTDot = [{ id: "chatgpt-dot", name: "ChatGPT Dot" }];

function ControlledAddCloudAgent({
  alias: initialAlias = "",
  aliasError,
  canChooseAdmin = true,
  reach = reachable,
  adding,
}: {
  alias?: string;
  aliasError?: string;
  canChooseAdmin?: boolean;
  reach?: CloudAgentReach;
  adding?: boolean;
}) {
  const [alias, setAlias] = React.useState(initialAlias);
  const [role, setRole] = React.useState<CloudAgentRole>("member");
  return (
    <Dialog open>
      <AddCloudAgentDialogContent
        services={chatGPTDot}
        serviceId="chatgpt-dot"
        alias={alias}
        onAliasChange={setAlias}
        aliasError={aliasError}
        role={role}
        onRoleChange={setRole}
        canChooseAdmin={canChooseAdmin}
        reach={reach}
        onSetPublicAddress={() => {}}
        adding={adding}
      />
    </Dialog>
  );
}

function OnAgents({ children }: { children: React.ReactNode }) {
  return (
    <AgentsAppWindow screen="agents">
      <AgentsTab cloud={readyCloudAgents} />
      {children}
    </AgentsAppWindow>
  );
}

/** An owner or admin adds an agent. The role is Member until they choose Admin. */
export const AddCloudAgent: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledAddCloudAgent />
    </OnAgents>
  ),
};

/** A member can't give an agent the admin role. */
export const AddCloudAgentAsMember: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledAddCloudAgent alias="Research Dot" canChooseAdmin={false} />
    </OnAgents>
  ),
};

/** The name is unique in the workspace. */
export const AddCloudAgentNameTaken: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledAddCloudAgent
        alias="Anna's Dot"
        aliasError="This name is already used in this workspace."
      />
    </OnAgents>
  ),
};

export const AddCloudAgentAdding: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledAddCloudAgent alias="Research Dot" adding />
    </OnAgents>
  ),
};

/** The owner of a server without a public address goes to the Server settings (02 A-62). */
export const AddCloudAgentNoPublicAddress: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledAddCloudAgent
        alias="Research Dot"
        reach={{ state: "no-public-address", canSetAddress: true }}
      />
    </OnAgents>
  ),
};

/** Members who can't set the address ask the owner. */
export const AddCloudAgentNoPublicAddressAsMember: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledAddCloudAgent
        canChooseAdmin={false}
        reach={{ state: "no-public-address", canSetAddress: false }}
      />
    </OnAgents>
  ),
};

/** An owner of an integrated server on another device sets it on the Mac that runs the server (P-263). */
export const AddCloudAgentNoPublicAddressOwnerOnAnotherDevice: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledAddCloudAgent
        reach={{
          state: "no-public-address",
          canSetAddress: false,
          viewer: "owner-integrated",
        }}
      />
    </OnAgents>
  ),
};

/** An owner of a Docker or cloud server sets WORK_SYSTEM_PUBLIC_URL (P-263). */
export const AddCloudAgentNoPublicAddressStandaloneOwner: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledAddCloudAgent
        reach={{
          state: "no-public-address",
          canSetAddress: false,
          viewer: "owner-standalone",
        }}
      />
    </OnAgents>
  ),
};

/** The app couldn't learn the server kind, so both places are named (P-263). */
export const AddCloudAgentNoPublicAddressOwnerUnknownServer: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledAddCloudAgent
        reach={{
          state: "no-public-address",
          canSetAddress: false,
          viewer: "owner",
        }}
      />
    </OnAgents>
  ),
};

function Connect({
  alias = "Dot",
  code = { state: "valid", expiresIn: "9 minutes" },
  connected = false,
  copied = false,
  reach = reachable,
}: {
  alias?: string;
  code?: CloudAgentConnectionCode;
  connected?: boolean;
  copied?: boolean;
  reach?: CloudAgentReach;
}) {
  return (
    <OnAgents>
      <Dialog open>
        <ConnectCloudAgentDialogContent
          alias={alias}
          service="ChatGPT Dot"
          reach={reach}
          onSetPublicAddress={() => {}}
          instructions={cloudAgentInstructions}
          code={code}
          connected={connected}
          copied={copied}
        />
      </Dialog>
    </OnAgents>
  );
}

/** After Add, Connect, or Reconnect…: copy the instructions and wait for Dot. */
export const ConnectCloudAgent: Story = {
  args: noArgs,
  render: () => <Connect />,
};

export const ConnectCloudAgentCopied: Story = {
  args: noArgs,
  render: () => <Connect copied />,
};

/** The code expired before Dot used it. A new code replaces it in the instructions. */
export const ConnectCloudAgentCodeExpired: Story = {
  args: noArgs,
  render: () => <Connect code={{ state: "expired" }} />,
};

export const ConnectCloudAgentCreatingCode: Story = {
  args: noArgs,
  render: () => <Connect code={{ state: "creating" }} />,
};

/** Dot used the code. The waiting line turns into the result. */
export const ConnectCloudAgentConnected: Story = {
  args: noArgs,
  render: () => <Connect connected />,
};

export const ConnectCloudAgentLongName: Story = {
  args: noArgs,
  render: () => <Connect alias="Customer feedback summarizer for PRA" />,
};

/** The public address was cleared after the agent was added. */
export const ConnectCloudAgentNoPublicAddress: Story = {
  args: noArgs,
  render: () => (
    <Connect reach={{ state: "no-public-address", canSetAddress: true }} />
  ),
};

function ControlledRename({ aliasError }: { aliasError?: string }) {
  const [alias, setAlias] = React.useState(aliasError ? "Anna's Dot" : "Dot");
  return (
    <Dialog open>
      <RenameCloudAgentDialogContent
        alias={alias}
        onAliasChange={setAlias}
        aliasError={aliasError}
      />
    </Dialog>
  );
}

export const RenameCloudAgent: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledRename />
    </OnAgents>
  ),
};

export const RenameCloudAgentNameTaken: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <ControlledRename aliasError="This name is already used in this workspace." />
    </OnAgents>
  ),
};

/** Posts the agent wrote stay after it's disconnected. */
export const DisconnectCloudAgent: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <AlertDialog open>
        <DisconnectCloudAgentDialogContent alias="Dot" />
      </AlertDialog>
    </OnAgents>
  ),
};

export const DisconnectCloudAgentFailed: Story = {
  args: noArgs,
  render: () => (
    <OnAgents>
      <AlertDialog open>
        <DisconnectCloudAgentDialogContent
          alias="Customer feedback summarizer for PRA"
          error="Couldn't disconnect Dot. Can't reach the server."
        />
      </AlertDialog>
    </OnAgents>
  ),
};

/** Dot's More menu has Connect ChatGPT app… next to Reconnect… (04 9-17, P-302). Dot wakes on mentions. */
export const CloudAgentsConnectAppMenu: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab cloud={readyCloudAgents} />
    </AgentsAppWindow>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Wakes on mention")).toBeVisible();
    await userEvent.click(
      canvas.getByRole("button", { name: "More actions for Dot" }),
    );
    await expect(
      await within(document.body).findByRole("menuitem", {
        name: "Connect ChatGPT app…",
      }),
    ).toBeVisible();
  },
};

const mcpUrl = "https://work.example.com/api/cloud-agents/mcp";

function ConnectApp({
  alias = "Dot",
  subscribed = false,
  copied = false,
  reach = reachable,
}: {
  alias?: string;
  subscribed?: boolean;
  copied?: boolean;
  reach?: CloudAgentReach;
}) {
  return (
    <OnAgents>
      <Dialog open>
        <ConnectChatGPTAppDialogContent
          alias={alias}
          reach={reach}
          onSetPublicAddress={() => {}}
          mcpUrl={mcpUrl}
          copied={copied}
          subscribed={subscribed}
        />
      </Dialog>
    </OnAgents>
  );
}

/** Before Dot subscribes: it checks for mentions every 15 minutes. */
export const ConnectChatGPTApp: Story = {
  args: noArgs,
  render: () => <ConnectApp />,
};

export const ConnectChatGPTAppCopied: Story = {
  args: noArgs,
  render: () => <ConnectApp copied />,
};

/** Dot subscribed to its mention events through the MCP. */
export const ConnectChatGPTAppSubscribed: Story = {
  args: noArgs,
  render: () => <ConnectApp subscribed />,
};

export const ConnectChatGPTAppLongName: Story = {
  args: noArgs,
  render: () => <ConnectApp alias="Customer feedback summarizer for PRA" />,
};

export const ConnectChatGPTAppNoPublicAddress: Story = {
  args: noArgs,
  render: () => (
    <ConnectApp reach={{ state: "no-public-address", canSetAddress: true }} />
  ),
};
