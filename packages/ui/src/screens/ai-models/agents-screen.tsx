import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import {
  BotIcon,
  ExternalLinkIcon,
  FolderIcon,
  HardDriveIcon,
  HashIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCwIcon,
  SquareTerminalIcon,
  Trash2Icon,
  UnplugIcon,
} from "lucide-react";
import * as React from "react";
import {
  InlineEdit,
  ItemSkeletons,
  RowList,
  ScreenBody,
  ScreenSection,
} from "./screen-parts";

/** The connection of a harness found on this device (v0.1 04, rules 1-2 and 1-3). */
export type HarnessConnection =
  | { state: "not_found"; installUrl?: string }
  | {
      state: "signed_out";
      signInLabel?: string;
      /** The harness's error sentence after a sign-in that failed or ended without an account. */
      signInError?: string;
    }
  /** `Sign in` started the harness's sign-in command, which waits for the browser. */
  | { state: "signing_in" }
  | { state: "ready"; email: string; version: string; path: string }
  | { state: "error"; message: string };

export interface AgentsHarness {
  id: string;
  /** `Codex` or `Claude Code`. */
  name: string;
  /** 1 to 20 characters. Agent names start with it (rule 1-4). */
  prefix: string;
  connection: HarnessConnection;
}

/** How an Agent asks before acting (rule 1-10). */
export type AgentPermission = "ask" | "full-access";

export interface LocalAgent {
  id: string;
  /** `{Prefix} {model alias}`, for example `Codex GPT-5.5`. */
  name: string;
  harness: string;
  modelId: string;
  permission: AgentPermission;
  /** For example `Nov 19`. */
  addedAt: string;
}

/** Sync of a project with one harness (rule 14-7). */
export type ProjectSyncState =
  | "synced"
  /** Claude Code hasn't opened a session in the folder yet. */
  | "created_on_first_run"
  /** A Codex version without the project API. */
  | "folder_only"
  | "no_local_folder"
  | "failed";

export interface AgentsProject {
  id: string;
  name: string;
  /** The linked local folder. Leave it out when there is none on this device. */
  localFolder?: string;
  syncs: ReadonlyArray<{
    harness: string;
    state: ProjectSyncState;
    /** Why the sync failed. Shown in a Tooltip on the Badge. */
    error?: string;
  }>;
}

export interface AgentsDevice {
  /** The workspace work folder of this device (rule 7-1). Leave it out to hide the row. */
  workspaceFolder?: string;
  /** Size of the session cache, for example `18.4 MB`. */
  cacheSize: string;
  /** Relative time of the last cache update, for example `2 minutes ago`. */
  cacheUpdatedAt: string;
  /** Channels the member added to the cache on this device (rule 13-11). */
  chosenChannelCount: number;
}

export type AgentsScreenContent =
  | { state: "loading" }
  | { state: "load-error"; notice: React.ReactNode }
  /** The web app, where local agents can't run. */
  | { state: "runtime-disconnected" }
  | {
      state: "ready";
      harnesses: ReadonlyArray<AgentsHarness>;
      agents: ReadonlyArray<LocalAgent>;
      projects: ReadonlyArray<AgentsProject>;
      device: AgentsDevice;
    };

export interface AgentsScreenProps {
  size?: ThreadSize;
  /** Usually AgentsAppTabHeader. */
  header?: React.ReactNode;
  content: AgentsScreenContent;
  onAddAgent?: () => void;
  onRescan?: () => void;
  onSignIn?: (harnessId: string) => void;
  /** Ends the running sign-in command (`harness.cancelSignIn`). */
  onCancelSignIn?: (harnessId: string) => void;
  /** Draws `Choose executable` on a harness card that is `not_found`. */
  onChooseExecutable?: (harnessId: string) => void;
  onPrefixChange?: (harnessId: string, prefix: string) => void;
  onPermissionChange?: (agentId: string, permission: AgentPermission) => void;
  /** Opens WorkSystemActionsDialogContent for the agent (rule 9-13). */
  onOpenWorkSystemActions?: (agentId: string) => void;
  onRemoveAgent?: (agentId: string) => void;
  onSyncNow?: (projectId: string) => void;
  /** Draws `Change folder` on the Workspace folder row. */
  onChangeFolder?: () => void;
  onClearCache?: () => void;
  /** Opens ChooseChannelsDialogContent. Draws `Choose channels`. */
  onChooseChannels?: () => void;
  /** Usually CloudAgentsSection. Leave it out to show `Cloud agents` as coming soon. */
  cloudAgents?: React.ReactNode;
  className?: string;
}

const connectionBadges: Record<
  HarnessConnection["state"],
  { label: string; variant: "green" | "amber" | "secondary" | "destructive" }
> = {
  ready: { label: "Ready", variant: "green" },
  signed_out: { label: "Signed out", variant: "amber" },
  signing_in: { label: "Signing in", variant: "secondary" },
  not_found: { label: "Not found", variant: "secondary" },
  error: { label: "Error", variant: "destructive" },
};

const permissionItems: ReadonlyArray<{
  value: AgentPermission;
  label: string;
}> = [
  { value: "ask", label: "Ask when needed" },
  { value: "full-access", label: "Full access" },
];

const syncBadges: Record<
  ProjectSyncState,
  { label: string; variant: "green" | "secondary" | "outline" | "destructive" }
> = {
  synced: { label: "Synced", variant: "green" },
  created_on_first_run: { label: "Created on first run", variant: "secondary" },
  folder_only: { label: "Folder only", variant: "secondary" },
  no_local_folder: { label: "No local folder", variant: "outline" },
  failed: { label: "Failed", variant: "destructive" },
};

/** The cache holds joined channels and channels used with agents on its own (rule 13-11). */
function chosenChannelsText(count: number) {
  if (count === 0) return "Joined channels are cached automatically";
  return count === 1 ? "1 more channel added" : `${count} more channels added`;
}

/**
 * The Agents screen of the AI Models & Agents app: harness connections, local agents,
 * projects synced with the harnesses, and this device's folders (v0.1 04, 화면).
 * Figma has no design for it yet.
 */
export function AgentsScreen({
  size = "standard",
  header,
  content,
  onAddAgent,
  onRescan,
  onSignIn,
  onCancelSignIn,
  onChooseExecutable,
  onPrefixChange,
  onPermissionChange,
  onOpenWorkSystemActions,
  onRemoveAgent,
  onSyncNow,
  onChangeFolder,
  onClearCache,
  onChooseChannels,
  cloudAgents,
  className,
}: AgentsScreenProps) {
  let body: React.ReactNode;
  if (content.state !== "ready" && cloudAgents) {
    // Cloud agents don't depend on the local runtime, so they stay available below its state.
    // The same key keeps them mounted, with an open Dialog, when that state changes.
    body = (
      <ScreenBody size={size}>
        <ScreenSection title="Local agents">
          {content.state === "loading" && <ItemSkeletons />}
          {content.state === "load-error" && content.notice}
          {content.state === "runtime-disconnected" && (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <UnplugIcon />
                </EmptyMedia>
                <EmptyDescription>
                  Restart Work System and try again.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </ScreenSection>
        <React.Fragment key="cloud-agents">{cloudAgents}</React.Fragment>
      </ScreenBody>
    );
  } else if (content.state === "loading") {
    body = (
      <ScreenBody size={size}>
        <ItemSkeletons />
      </ScreenBody>
    );
  } else if (content.state === "load-error") {
    body = <ScreenBody size={size}>{content.notice}</ScreenBody>;
  } else if (content.state === "runtime-disconnected") {
    body = (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <UnplugIcon />
          </EmptyMedia>
          <EmptyDescription>
            Restart Work System and try again.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else {
    body = (
      <ScreenBody size={size}>
        <ScreenSection
          title="Harnesses"
          actions={
            <Button variant="ghost" size="sm" onClick={onRescan}>
              <RefreshCwIcon data-icon="inline-start" />
              Rescan
            </Button>
          }
        >
          <div className="flex flex-col gap-3">
            {content.harnesses.map((harness) => (
              <HarnessCard
                key={harness.id}
                harness={harness}
                onSignIn={() => onSignIn?.(harness.id)}
                onCancelSignIn={() => onCancelSignIn?.(harness.id)}
                onChooseExecutable={
                  onChooseExecutable && (() => onChooseExecutable(harness.id))
                }
                onRescan={onRescan}
                onPrefixChange={(prefix) =>
                  onPrefixChange?.(harness.id, prefix)
                }
              />
            ))}
          </div>
        </ScreenSection>
        <ScreenSection title="Local agents">
          {content.agents.length > 0 ? (
            <RowList>
              {content.agents.map((agent) => (
                <LocalAgentRow
                  key={agent.id}
                  agent={agent}
                  onPermissionChange={(permission) =>
                    onPermissionChange?.(agent.id, permission)
                  }
                  onOpenWorkSystemActions={() =>
                    onOpenWorkSystemActions?.(agent.id)
                  }
                  onRemove={() => onRemoveAgent?.(agent.id)}
                />
              ))}
            </RowList>
          ) : (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BotIcon />
                </EmptyMedia>
                <EmptyTitle>No agents on this device yet</EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={onAddAgent}>
                  <PlusIcon data-icon="inline-start" />
                  Add agent
                </Button>
              </EmptyContent>
            </Empty>
          )}
        </ScreenSection>
        {cloudAgents ? (
          <React.Fragment key="cloud-agents">{cloudAgents}</React.Fragment>
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={<div aria-disabled="true" className="w-fit" />}
            >
              <h2 className="flex h-8 items-center text-sm font-medium text-muted-foreground">
                Cloud agents
              </h2>
            </TooltipTrigger>
            <TooltipContent>Coming soon</TooltipContent>
          </Tooltip>
        )}
        <ScreenSection title="Projects">
          <RowList>
            {content.projects.map((project) => (
              <ProjectRow
                key={project.id}
                project={project}
                onSyncNow={() => onSyncNow?.(project.id)}
              />
            ))}
          </RowList>
        </ScreenSection>
        <ScreenSection title="This device">
          <RowList>
            {content.device.workspaceFolder !== undefined && (
              <Item>
                <ItemMedia variant="icon">
                  <FolderIcon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>Workspace folder</ItemTitle>
                  <ItemDescription className="font-mono text-xs">
                    {content.device.workspaceFolder}
                  </ItemDescription>
                </ItemContent>
                {onChangeFolder && (
                  <ItemActions>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={onChangeFolder}
                    >
                      Change folder
                    </Button>
                  </ItemActions>
                )}
              </Item>
            )}
            <Item>
              <ItemMedia variant="icon">
                <HardDriveIcon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Session cache</ItemTitle>
                <ItemDescription>
                  {content.device.cacheSize} · Updated{" "}
                  {content.device.cacheUpdatedAt}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button variant="outline" size="sm" onClick={onClearCache}>
                  Clear cache
                </Button>
              </ItemActions>
            </Item>
            <Item>
              <ItemMedia variant="icon">
                <HashIcon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Channels for agents</ItemTitle>
                <ItemDescription>
                  {chosenChannelsText(content.device.chosenChannelCount)}
                </ItemDescription>
              </ItemContent>
              {onChooseChannels && (
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onChooseChannels}
                  >
                    Choose channels
                  </Button>
                </ItemActions>
              )}
            </Item>
          </RowList>
        </ScreenSection>
      </ScreenBody>
    );
  }

  return (
    <div
      data-slot="agents-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      {body}
    </div>
  );
}

// A connection card (rule 1-2): the harness, its state, and what it read or why it can't.
function HarnessCard({
  harness,
  onSignIn,
  onCancelSignIn,
  onChooseExecutable,
  onRescan,
  onPrefixChange,
}: {
  harness: AgentsHarness;
  onSignIn: () => void;
  onCancelSignIn: () => void;
  onChooseExecutable?: () => void;
  onRescan?: () => void;
  onPrefixChange: (prefix: string) => void;
}) {
  const { connection } = harness;
  const badge = connectionBadges[connection.state];

  let details: React.ReactNode;
  let action: React.ReactNode;
  switch (connection.state) {
    case "ready":
      details = (
        <>
          <ItemDescription>
            {connection.email} · {connection.version}
          </ItemDescription>
          <ItemDescription className="line-clamp-none font-mono text-xs break-all">
            {connection.path}
          </ItemDescription>
        </>
      );
      break;
    case "signed_out":
      details = connection.signInError ? (
        <>
          <ItemDescription className="text-destructive">
            Couldn't sign in to {harness.name}.
          </ItemDescription>
          <ItemDescription>{connection.signInError}</ItemDescription>
        </>
      ) : (
        <ItemDescription>Sign in to {harness.name}</ItemDescription>
      );
      action = (
        <Button variant="outline" size="sm" onClick={onSignIn}>
          {connection.signInError ? (
            <>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </>
          ) : (
            (connection.signInLabel ?? "Sign in")
          )}
        </Button>
      );
      break;
    case "signing_in":
      details = (
        <ItemDescription className="flex items-center gap-2">
          <Spinner />
          Waiting for sign-in in your browser...
        </ItemDescription>
      );
      action = (
        <Button variant="outline" size="sm" onClick={onCancelSignIn}>
          Cancel
        </Button>
      );
      break;
    case "not_found":
      details = (
        <ItemDescription>
          {harness.name} not found.{" "}
          {connection.installUrl && (
            <a href={connection.installUrl} target="_blank" rel="noreferrer">
              Installation guide
              <ExternalLinkIcon className="ml-1 inline size-3" />
            </a>
          )}
        </ItemDescription>
      );
      action = onChooseExecutable && (
        <Button variant="outline" size="sm" onClick={onChooseExecutable}>
          Choose executable
        </Button>
      );
      break;
    case "error":
      details = (
        <ItemDescription className="text-destructive">
          {connection.message}
        </ItemDescription>
      );
      action = (
        <Button variant="outline" size="sm" onClick={onRescan}>
          Rescan
        </Button>
      );
      break;
  }

  return (
    <Item
      data-slot="harness-card"
      data-state={connection.state}
      variant="outline"
      className="items-start"
    >
      <ItemMedia variant="icon">
        <SquareTerminalIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {harness.name}
          <Badge variant={badge.variant}>{badge.label}</Badge>
        </ItemTitle>
        {details}
      </ItemContent>
      <ItemActions>
        <span className="text-xs text-muted-foreground">Prefix</span>
        <InlineEdit
          label="Prefix"
          value={harness.prefix}
          maxLength={20}
          onValueChange={onPrefixChange}
        />
        {action}
      </ItemActions>
    </Item>
  );
}

function LocalAgentRow({
  agent,
  onPermissionChange,
  onOpenWorkSystemActions,
  onRemove,
}: {
  agent: LocalAgent;
  onPermissionChange: (permission: AgentPermission) => void;
  onOpenWorkSystemActions: () => void;
  onRemove: () => void;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<Item data-slot="local-agent" />}>
        <ItemMedia variant="icon">
          <BotIcon />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="max-w-full line-clamp-none wrap-anywhere">
            {agent.name}
          </ItemTitle>
          <ItemDescription className="line-clamp-none">
            {agent.harness} ·{" "}
            <span className="font-mono text-xs break-all">{agent.modelId}</span>{" "}
            · Added {agent.addedAt}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Select
            items={permissionItems}
            value={agent.permission}
            onValueChange={(value) => {
              const item = permissionItems.find(
                (candidate) => candidate.value === value,
              );
              if (item) onPermissionChange(item.value);
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label={`Permission of ${agent.name}`}
              className="w-40"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {permissionItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={onOpenWorkSystemActions}>
            Work System actions
          </Button>
        </ItemActions>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-50">
        <ContextMenuItem variant="destructive" onClick={onRemove}>
          <Trash2Icon aria-hidden />
          Remove agent
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ProjectRow({
  project,
  onSyncNow,
}: {
  project: AgentsProject;
  onSyncNow: () => void;
}) {
  return (
    <Item data-slot="agents-project">
      <ItemMedia variant="icon">
        <FolderIcon />
      </ItemMedia>
      {/* The 12rem basis moves the badges to the next line before the name gets squeezed. */}
      <ItemContent className="basis-48">
        <ItemTitle>{project.name}</ItemTitle>
        <ItemDescription
          className={cn(project.localFolder && "font-mono text-xs")}
        >
          {project.localFolder ?? "No local folder"}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="flex-wrap">
        {project.syncs.map((sync) => {
          const badge = syncBadges[sync.state];
          const label = (
            <Badge variant={badge.variant}>
              {sync.harness} · {badge.label}
            </Badge>
          );
          const tooltip =
            sync.state === "created_on_first_run"
              ? "Claude Code creates this project the first time an agent runs in this folder."
              : sync.error;
          return tooltip ? (
            <Tooltip key={sync.harness}>
              <TooltipTrigger render={label} />
              <TooltipContent>{tooltip}</TooltipContent>
            </Tooltip>
          ) : (
            <span key={sync.harness}>{label}</span>
          );
        })}
        {project.localFolder && (
          <Button variant="ghost" size="sm" onClick={onSyncNow}>
            Sync now
          </Button>
        )}
      </ItemActions>
    </Item>
  );
}
