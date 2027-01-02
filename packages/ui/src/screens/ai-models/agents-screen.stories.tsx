import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import * as React from "react";
import { expect, fireEvent, fn, within } from "storybook/test";
import { AddAgentDialogContent } from "./add-agent-dialog";
import { AgentsAppTabHeader } from "./agents-app-menu";
import { AgentsScreen, type AgentsScreenContent } from "./agents-screen";
import {
  AgentsAppWindow,
  addAgentHarnesses,
  addAgentModelGroups,
  agentCacheChannels,
  agentsProjects,
  claudeCodeNotFound,
  claudeCodeReady,
  claudeCodeSignedOut,
  claudeCodeSignInFailed,
  claudeCodeSigningIn,
  codexError,
  codexReady,
  localAgents,
  projectSyncStates,
  thisDevice,
} from "./ai-models.fixtures";
import {
  type ChooseChannelsContent,
  ChooseChannelsDialogContent,
} from "./choose-channels-dialog";
import { CloudAgentsSection } from "./cloud-agents";
import {
  type WorkSystemActionSettings,
  WorkSystemActionsDialogContent,
} from "./work-system-actions-dialog";

// The Agents screen of the AI Models & Agents app (v0.1 04, 화면). There is no Figma
// reference screen; it combines the sidebar menu and Item patterns.

const meta = {
  title: "Screens/AI Models & Agents/Agents",
  component: AgentsScreen,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AgentsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const noArgs = { content: { state: "loading" } } satisfies React.ComponentProps<
  typeof AgentsScreen
>;

const ready: AgentsScreenContent = {
  state: "ready",
  harnesses: [codexReady, claudeCodeSignedOut],
  agents: localAgents,
  projects: agentsProjects,
  device: thisDevice,
};

const emptyCloudAgents = (
  <CloudAgentsSection content={{ state: "ready", agents: [] }} onAdd={fn()} />
);

function AgentsTab({
  content,
  size = "standard",
  deviceCommands = true,
}: {
  content: AgentsScreenContent;
  size?: ThreadSize;
  /** Passes the callbacks that draw `Choose executable`, `Change folder`, and `Choose channels`. */
  deviceCommands?: boolean;
}) {
  const noop = deviceCommands ? () => {} : undefined;
  return (
    <AgentsScreen
      size={size}
      header={
        <AgentsAppTabHeader
          layout={size === "floating" ? "narrow" : "wide"}
          screen="agents"
          onAdd={
            content.state === "runtime-disconnected" ? undefined : () => {}
          }
        />
      }
      content={content}
      cloudAgents={emptyCloudAgents}
      onChooseExecutable={noop}
      onChangeFolder={noop}
      onChooseChannels={noop}
    />
  );
}

/** Codex is ready with two agents. Claude Code is installed but signed out. */
export const Agents: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab content={ready} />
    </AgentsAppWindow>
  ),
};

/** No registered agent on this device yet. */
export const NoAgents: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab content={{ ...ready, agents: [] }} />
    </AgentsAppWindow>
  ),
};

/** Every connection state of rule 1-2: ready, signed out, not found, and error. */
export const HarnessStates: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab
        content={{
          ...ready,
          harnesses: [
            codexReady,
            claudeCodeSignedOut,
            claudeCodeNotFound,
            codexError,
          ],
        }}
      />
    </AgentsAppWindow>
  ),
};

export const Loading: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab content={{ state: "loading" }} />
    </AgentsAppWindow>
  ),
};

/**
 * The runtime has no command to choose an executable, read the workspace folder, or choose
 * channels: `Choose executable`, the Workspace folder row, and `Choose channels` are left out.
 */
export const WithoutDeviceCommands: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab
        deviceCommands={false}
        content={{
          ...ready,
          harnesses: [codexReady, claudeCodeNotFound],
          device: { ...thisDevice, workspaceFolder: undefined },
        }}
      />
    </AgentsAppWindow>
  ),
};

/**
 * `Sign in` runs the harness's own sign-in command (rule 1-3). Click it to wait for the
 * browser, then `Cancel` to go back. No terminal or `Rescan` is needed.
 */
export const SignIn: Story = {
  args: noArgs,
  render: function Render() {
    const [signingIn, setSigningIn] = React.useState(false);
    return (
      <AgentsAppWindow screen="agents">
        <AgentsScreen
          cloudAgents={emptyCloudAgents}
          header={<AgentsAppTabHeader layout="wide" screen="agents" />}
          content={{
            ...ready,
            harnesses: [
              codexReady,
              signingIn ? claudeCodeSigningIn : claudeCodeSignedOut,
            ],
          }}
          onSignIn={() => setSigningIn(true)}
          onCancelSignIn={() => setSigningIn(false)}
        />
      </AgentsAppWindow>
    );
  },
};

/** Waiting for the member to finish signing in to Claude Code in the browser. */
export const SigningIn: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab
        content={{ ...ready, harnesses: [codexReady, claudeCodeSigningIn] }}
      />
    </AgentsAppWindow>
  ),
};

/** The sign-in failed: our sentence, the harness's sentence, and `Try again`. */
export const SignInFailed: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab
        content={{ ...ready, harnesses: [codexReady, claudeCodeSignInFailed] }}
      />
    </AgentsAppWindow>
  ),
};

/** The web app can't run local agents. */
export const RuntimeDisconnected: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab content={{ state: "runtime-disconnected" }} />
    </AgentsAppWindow>
  ),
};

const widths: ReadonlyArray<{ width: number; size: ThreadSize }> = [
  { width: 1424, size: "standard" },
  { width: 710, size: "compact" },
  { width: 480, size: "floating" },
];

/** The screen in a main tab (1424), a split tab (710), and a floating tab (480). */
export const Widths: Story = {
  args: noArgs,
  render: () => (
    <div className="flex items-start gap-4 bg-muted p-4">
      {widths.map(({ width, size }) => (
        <div
          key={width}
          className="h-240 shrink-0 overflow-hidden bg-background"
          style={{ width }}
        >
          <AgentsTab content={ready} size={size} />
        </div>
      ))}
    </div>
  ),
};

function ControlledAddAgent({
  harnessId: initialHarness = "codex",
  harnesses = addAgentHarnesses,
  modelGroups = addAgentModelGroups,
  adding,
}: {
  harnessId?: string;
  harnesses?: typeof addAgentHarnesses;
  modelGroups?: typeof addAgentModelGroups;
  adding?: boolean;
}) {
  const [harnessId, setHarnessId] = React.useState(initialHarness);
  const harnessName =
    harnesses.find((harness) => harness.id === harnessId)?.name ?? "";
  const [prefix, setPrefix] = React.useState(harnessName);
  const [groups, setGroups] = React.useState(modelGroups);
  const updateModel = (
    modelId: string,
    change: Partial<(typeof groups)[number]["models"][number]>,
  ) =>
    setGroups((current) =>
      current.map((group) => ({
        ...group,
        models: group.models.map((model) =>
          model.id === modelId ? { ...model, ...change } : model,
        ),
      })),
    );
  return (
    <Dialog open>
      <AddAgentDialogContent
        harnesses={harnesses}
        harnessId={harnessId}
        onHarnessChange={setHarnessId}
        prefix={prefix}
        onPrefixChange={setPrefix}
        modelGroups={groups}
        onModelCheckedChange={(modelId, checked) =>
          updateModel(modelId, { checked })
        }
        adding={adding}
      />
    </Dialog>
  );
}

/**
 * Models grouped by AI Model. A registered model stays checked and off, and an unusable one shows why.
 * Effort is chosen in the composer. The submit button counts the new agents.
 */
export const AddAgent: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab content={ready} />
      <ControlledAddAgent />
    </AgentsAppWindow>
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog", {
        name: "Add agent",
      }),
    );
    const added = dialog.getByRole("checkbox", { name: /^GPT-5\.5/ });
    await expect(added).toBeChecked();
    await expect(added).toHaveAttribute("data-disabled");
    await expect(
      dialog.getByText("Already added to this harness."),
    ).toBeVisible();
    await expect(dialog.getByText("Codex can't run this model.")).toBeVisible();
    await expect(dialog.getAllByRole("combobox")).toHaveLength(1);
    await expect(dialog.queryByText(/Effort|Change aliases|@/)).toBeNull();
    await fireEvent.click(dialog.getByRole("checkbox", { name: "Fast" }));
    await expect(
      dialog.getByRole("button", { name: "Add 2 agents" }),
    ).toBeEnabled();
  },
};

/**
 * The Agent is named `{Prefix} {model alias}` with the alias set in Models (rules 1-6, 12-9):
 * `gpt-5.4-mini` has the alias `Fast`, so it becomes `Codex Fast`.
 */
export const AddAgentModelAlias: Story = {
  args: noArgs,
  render: () => (
    <ControlledAddAgent
      modelGroups={addAgentModelGroups.map((group) => ({
        ...group,
        models: group.models.map((model) =>
          model.id === "gpt-5.4-mini" ? { ...model, checked: true } : model,
        ),
      }))}
    />
  ),
};

/** The chosen harness is signed out: its notice and `Sign in` take the place of the models. */
export const AddAgentSignedOut: Story = {
  args: noArgs,
  render: () => <ControlledAddAgent harnessId="claude-code" />,
};

/** The same sign-in as the harness card, waiting for the browser. */
export const AddAgentSigningIn: Story = {
  args: noArgs,
  render: () => (
    <ControlledAddAgent
      harnessId="claude-code"
      harnesses={[codexReady, claudeCodeSigningIn]}
    />
  ),
};

export const AddAgentSignInFailed: Story = {
  args: noArgs,
  render: () => (
    <ControlledAddAgent
      harnessId="claude-code"
      harnesses={[codexReady, claudeCodeSignInFailed]}
    />
  ),
};

/** No model can be used yet. */
export const AddAgentNoModels: Story = {
  args: noArgs,
  render: () => <ControlledAddAgent modelGroups={[]} />,
};

/** Every model is one the harness can't run: the rows keep their reasons and Add model shows under them (rules 1-5, 1-11). */
export const AddAgentNoUsableModels: Story = {
  args: noArgs,
  render: () => (
    <ControlledAddAgent
      modelGroups={addAgentModelGroups.filter((group) => group.id === "claude")}
    />
  ),
};

export const AddAgentAdding: Story = {
  args: noArgs,
  render: () => <ControlledAddAgent adding />,
};

/**
 * Every sync state of rule 14-7. Claude Code makes its project on the first run,
 * the workspace folder syncs as a project, and a failed sync shows why.
 */
export const ProjectSyncStates: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab
        content={{
          ...ready,
          harnesses: [codexReady, claudeCodeReady],
          projects: projectSyncStates,
        }}
      />
    </AgentsAppWindow>
  ),
};

function ControlledChooseChannels({
  content = { state: "ready", channels: agentCacheChannels },
  saving,
}: {
  content?: ChooseChannelsContent;
  saving?: boolean;
}) {
  const [chosenIds, setChosenIds] = React.useState<string[]>([
    "project-a-docs",
    "project-b-notifications",
  ]);
  return (
    <Dialog open>
      <ChooseChannelsDialogContent
        content={content}
        chosenIds={chosenIds}
        onChosenIdsChange={setChosenIds}
        saving={saving}
      />
    </Dialog>
  );
}

/**
 * More channels for the session cache (rule 13-11). Joined channels are cached
 * automatically: checked and off with a Tooltip.
 */
export const ChooseChannels: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab content={ready} />
      <ControlledChooseChannels />
    </AgentsAppWindow>
  ),
};

export const ChooseChannelsNoResults: Story = {
  args: noArgs,
  render: () => <ControlledChooseChannels />,
  play: async ({ canvasElement }) => {
    const input = canvasElement.ownerDocument.querySelector<HTMLInputElement>(
      "[data-slot=choose-channels-dialog] input",
    );
    if (input) {
      fireEvent.change(input, { target: { value: "roadmap" } });
    }
  },
};

export const ChooseChannelsLoading: Story = {
  args: noArgs,
  render: () => <ControlledChooseChannels content={{ state: "loading" }} />,
};

export const ChooseChannelsLoadError: Story = {
  args: noArgs,
  render: () => (
    <ControlledChooseChannels content={{ state: "error", onRetry: fn() }} />
  ),
};

export const ChooseChannelsSaving: Story = {
  args: noArgs,
  render: () => <ControlledChooseChannels saving />,
};

// Posts was changed to Always allow from an approval card (rule 9-5).
const actionSettings: WorkSystemActionSettings = {
  posts: "always_allow",
  issues_prs: "ask",
  channels: "ask",
  projects: "ask",
  local_git: "ask",
  workspace: "never",
  data: "ask",
  plugin_tools: "ask",
};

function ControlledWorkSystemActions({
  agentIndex = 0,
  saving,
  saveFailed,
}: {
  agentIndex?: number;
  saving?: boolean;
  saveFailed?: boolean;
}) {
  const agent = localAgents[agentIndex];
  const [settings, setSettings] = React.useState(actionSettings);
  if (!agent) return null;
  return (
    <Dialog open>
      <WorkSystemActionsDialogContent
        agentName={agent.name}
        permission={agent.permission}
        settings={settings}
        onSettingChange={(group, setting) =>
          setSettings((current) => ({ ...current, [group]: setting }))
        }
        saving={saving}
        saveFailed={saveFailed}
      />
    </Dialog>
  );
}

/**
 * Approval settings per action group for an agent that asks when needed (rules 9-7, 9-13).
 * The Dialog opens from `Work System actions` beside the permission Select.
 */
export const WorkSystemActions: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab content={ready} />
      <ControlledWorkSystemActions />
    </AgentsAppWindow>
  ),
};

/** An agent with Full access: actions set to Ask run without approval. */
export const WorkSystemActionsFullAccess: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab content={ready} />
      <ControlledWorkSystemActions agentIndex={1} />
    </AgentsAppWindow>
  ),
};

export const WorkSystemActionsSaving: Story = {
  args: noArgs,
  render: () => <ControlledWorkSystemActions saving />,
};

export const WorkSystemActionsSaveFailed: Story = {
  args: noArgs,
  render: () => <ControlledWorkSystemActions saveFailed />,
};

export const LongExecutable: Story = {
  args: noArgs,
  render: () => (
    <AgentsAppWindow screen="agents">
      <AgentsTab
        size="compact"
        content={{
          ...ready,
          harnesses: [
            {
              ...codexReady,
              connection: {
                state: "ready",
                email: "reviewer@example.test",
                version: "0.171",
                path: "/Applications/Development/Tools/Local/Versions/2026-12-13/Work System QA.app/Contents/Resources/bin/codex",
              },
            },
          ],
        }}
      />
    </AgentsAppWindow>
  ),
};
export const SimilarModelIds: Story = {
  args: noArgs,
  render: () => (
    <ControlledAddAgent
      modelGroups={addAgentModelGroups.map((group) => ({
        ...group,
        models: group.models.map((model, index) => ({
          ...model,
          alias: "Notes",
          modelId: `workspace/model/preview/extended-context/december-${index}`,
        })),
      }))}
    />
  ),
};
