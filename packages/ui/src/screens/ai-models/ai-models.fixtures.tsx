// Example values from the vault's docs/디자인/예시 데이터.md for the AI Models & Agents stories.
import { AppShell } from "@work-system/ui/shell/app-shell";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { ActivityIcon, BotIcon, BoxIcon } from "lucide-react";
import type * as React from "react";
import type { AddAgentHarness, AddAgentModelGroup } from "./add-agent-dialog";
import { AgentsAppMenu, type AgentsAppScreen } from "./agents-app-menu";
import type {
  AgentsDevice,
  AgentsHarness,
  AgentsProject,
  LocalAgent,
} from "./agents-screen";
import type { AgentCacheChannel } from "./choose-channels-dialog";
import type { CloudAgent } from "./cloud-agents";

export const codexReady: AgentsHarness = {
  id: "codex",
  name: "Codex",
  prefix: "Codex",
  connection: {
    state: "ready",
    email: "jinsu@teamname.com",
    version: "0.171.0",
    path: "/Applications/ChatGPT.app/Contents/Resources/codex",
  },
};

export const claudeCodeSignedOut: AgentsHarness = {
  id: "claude-code",
  name: "Claude Code",
  prefix: "Claude Code",
  connection: { state: "signed_out" },
};

/** `Sign in` ran `claude auth login`, which waits for the browser (rule 1-3). */
export const claudeCodeSigningIn: AgentsHarness = {
  ...claudeCodeSignedOut,
  connection: { state: "signing_in" },
};

/** The sign-in was denied in the browser. The harness's sentence comes under ours. */
export const claudeCodeSignInFailed: AgentsHarness = {
  ...claudeCodeSignedOut,
  connection: {
    state: "signed_out",
    signInError: "OAuth error: access_denied. The sign-in was cancelled.",
  },
};

export const claudeCodeNotFound: AgentsHarness = {
  ...claudeCodeSignedOut,
  connection: {
    state: "not_found",
    installUrl: "https://docs.anthropic.com/en/docs/claude-code",
  },
};

export const codexError: AgentsHarness = {
  ...codexReady,
  connection: {
    state: "error",
    message: "codex app-server exited before it answered.",
  },
};

export const localAgents: ReadonlyArray<LocalAgent> = [
  {
    id: "codex-gpt-5.5",
    name: "Codex GPT-5.5",
    harness: "Codex",
    modelId: "gpt-5.5",
    permission: "ask",
    addedAt: "Nov 19",
  },
  {
    id: "codex-fast",
    name: "Codex Fast",
    harness: "Codex",
    modelId: "gpt-5.4-mini",
    permission: "full-access",
    addedAt: "Nov 19",
  },
];

export const agentsProjects: ReadonlyArray<AgentsProject> = [
  {
    id: "project-a",
    name: "Project A",
    localFolder: "~/Projects/project-a",
    syncs: [{ harness: "Codex", state: "synced" }],
  },
  {
    id: "project-b",
    name: "Project B",
    syncs: [{ harness: "Codex", state: "no_local_folder" }],
  },
];

/** Claude Code is ready too: every sync state of rule 14-7. */
export const claudeCodeReady: AgentsHarness = {
  ...claudeCodeSignedOut,
  connection: {
    state: "ready",
    email: "jinsu@teamname.com",
    version: "2.1.4",
    path: "~/.local/bin/claude",
  },
};

export const projectSyncStates: ReadonlyArray<AgentsProject> = [
  {
    id: "project-a",
    name: "Project A",
    localFolder: "~/Projects/project-a",
    syncs: [
      { harness: "Codex", state: "synced" },
      { harness: "Claude Code", state: "created_on_first_run" },
    ],
  },
  {
    id: "project-b",
    name: "Project B",
    localFolder: "~/Projects/project-b",
    syncs: [
      {
        harness: "Codex",
        state: "failed",
        error: "Codex couldn't register the project.",
      },
      { harness: "Claude Code", state: "synced" },
    ],
  },
  {
    id: "workspace",
    name: "TeamName",
    localFolder: "~/Work System/TeamName",
    syncs: [
      { harness: "Codex", state: "folder_only" },
      { harness: "Claude Code", state: "synced" },
    ],
  },
];

/** Channels the member can see, for Choose channels. */
export const agentCacheChannels: ReadonlyArray<AgentCacheChannel> = [
  {
    id: "all-hands",
    name: "전체 공지",
    group: "Workspace",
    cachedAutomatically: true,
  },
  {
    id: "project-a-discussion",
    name: "논의",
    group: "Project A",
    cachedAutomatically: true,
  },
  {
    id: "project-a-notice",
    name: "공지",
    group: "Project A",
    cachedAutomatically: true,
  },
  { id: "project-a-chat", name: "잡담", group: "Project A" },
  { id: "project-a-docs", name: "디자인", group: "Project A" },
  { id: "project-b-notifications", name: "알림", group: "Project B" },
  { id: "project-b-release", name: "릴리스", group: "Project B" },
];

export const thisDevice: AgentsDevice = {
  workspaceFolder: "~/Work System/TeamName",
  cacheSize: "18.4 MB",
  cacheUpdatedAt: "2 minutes ago",
  chosenChannelCount: 2,
};

export const addAgentHarnesses: ReadonlyArray<AddAgentHarness> = [
  { id: "codex", name: "Codex", connection: codexReady.connection },
  {
    id: "claude-code",
    name: "Claude Code",
    connection: claudeCodeSignedOut.connection,
  },
];

export const addAgentModelGroups: ReadonlyArray<AddAgentModelGroup> = [
  {
    id: "chatgpt",
    label: "ChatGPT · jinsu@teamname.com",
    models: [
      {
        id: "gpt-5.5",
        alias: "GPT-5.5",
        modelId: "gpt-5.5",
        checked: true,
        registered: true,
      },
      {
        id: "gpt-5.4",
        alias: "GPT-5.4",
        modelId: "gpt-5.4",
        checked: true,
        efforts: ["Low", "Medium", "High", "Extra high"],
        effort: "Medium",
      },
      {
        id: "gpt-5.4-mini",
        alias: "Fast",
        modelId: "gpt-5.4-mini",
        checked: false,
        efforts: ["Low", "Medium"],
      },
    ],
  },
  {
    id: "claude",
    label: "Claude · jinsu@teamname.com",
    models: [
      {
        id: "claude-opus-4.5",
        alias: "Claude Opus 4.5",
        modelId: "claude-opus-4-5",
        checked: false,
        unavailableReason: "Codex can't run this model.",
      },
    ],
  },
];

export const agentsAppTabs: Record<AgentsAppScreen, ShellTab> = {
  agents: { id: "agents", title: "Agents", icon: <BotIcon /> },
  models: { id: "models", title: "Models", icon: <BoxIcon /> },
  activity: { id: "activity", title: "Activity", icon: <ActivityIcon /> },
};

/** The app window with the AI Models & Agents menu and one screen in the main tab. */
export function AgentsAppWindow({
  screen,
  waitingRunCount = 1,
  children,
}: {
  screen: AgentsAppScreen;
  waitingRunCount?: number;
  children: React.ReactNode;
}) {
  return (
    <StoryWindow>
      <AppShell
        sidebar={
          <Sidebar
            selectedAppId="agents"
            pinnedApps={pinnedApps}
            account={account}
            workspace={workspace}
          >
            <AgentsAppMenu
              selected={screen}
              waitingRunCount={waitingRunCount}
              needsAttentionCount={1}
            />
          </Sidebar>
        }
        tabs={[agentsAppTabs[screen], channelTab]}
        activeTabId={agentsAppTabs[screen].id}
        floatingTabs={exampleFloatingTabs}
      >
        <TabFrame>{children}</TabFrame>
      </AppShell>
    </StoryWindow>
  );
}

/** Cloud agents of the workspace as Jinsu Choi sees them (P-249). */
export const cloudAgents: ReadonlyArray<CloudAgent> = [
  {
    id: "dot",
    alias: "Dot",
    service: "ChatGPT Dot",
    role: "member",
    connectedBy: "Jinsu Choi",
    mine: true,
    status: {
      state: "connected",
      lastActiveAt: "Just now",
      wakesOnMention: true,
    },
  },
  {
    id: "anna-dot",
    alias: "Anna's Dot",
    service: "ChatGPT Dot",
    role: "admin",
    connectedBy: "Anna",
    mine: false,
    status: { state: "connected" },
  },
  {
    id: "release-dot",
    alias: "Customer feedback summarizer for PRA",
    service: "ChatGPT Dot",
    role: "member",
    connectedBy: "Jinsu Choi",
    mine: true,
    status: { state: "not-connected" },
  },
  {
    id: "james-dot",
    alias: "James Dot",
    service: "ChatGPT Dot",
    role: "member",
    connectedBy: "James",
    mine: false,
    status: { state: "not-connected" },
  },
];

/** A draft of what the server gives to paste into Dot. The server owns the wording. */
export const cloudAgentInstructions = `Connect to the Work System workspace TeamName as the agent "Dot".

1. Install the Work System CLI:
   curl -fsSL https://work.teamname.com/cli/install.sh | sh
2. Connect with this one-time code:
   worksystem connect https://work.teamname.com --code 7KQ2-M9XD
3. Every hour, run "worksystem mentions" and answer each mention in its thread with "worksystem reply".

Only reply in threads where someone mentioned @Dot.`;
