import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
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
  CloudIcon,
  EllipsisIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  RotateCwIcon,
  UnplugIcon,
} from "lucide-react";
import { ItemSkeletons, RowList, ScreenSection } from "./screen-parts";

/**
 * What a cloud agent can see and do (P-249). It never goes past a member of
 * the same role, and never reads private posts or private channels it hasn't joined.
 */
export type CloudAgentRole = "member" | "admin";

export const cloudAgentRoleLabels: Record<CloudAgentRole, string> = {
  member: "Member",
  admin: "Admin",
};

export type CloudAgentStatus =
  /** Added, and the service hasn't used a connection code yet. */
  | { state: "not-connected" }
  | {
      state: "connected";
      /**
       * Relative time of the last post or read from relativeTime, for example `Just now` or
       * `5 minutes ago`. It reads mid-sentence, so it's lowercased. Leave it out before the first one.
       */
      lastActiveAt?: string;
      /**
       * The service is subscribed to this agent's mention events through the
       * read-only MCP, so a mention wakes it right away (04 9-17, P-302).
       */
      wakesOnMention?: boolean;
    };

/** A cloud agent of the workspace, such as a member's ChatGPT Dot (04 9-17). */
export interface CloudAgent {
  id: string;
  /** Unique in the workspace. Members mention it with `@{alias}`. */
  alias: string;
  /** The service name, for example `ChatGPT Dot`. */
  service: string;
  role: CloudAgentRole;
  /** Name of the member who added and connected it. */
  connectedBy: string;
  /** The viewer connected it. Only then the row has Connect, Rename, Reconnect, and Disconnect. */
  mine: boolean;
  status: CloudAgentStatus;
}

export type CloudAgentsContent =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; agents: ReadonlyArray<CloudAgent> };

export interface CloudAgentsSectionProps {
  content: CloudAgentsContent;
  /** Opens AddCloudAgentDialogContent. Draws `Add cloud agent`. */
  onAdd?: () => void;
  onRetry?: () => void;
  /**
   * Opens ConnectCloudAgentDialogContent. `Connect` on an agent that isn't
   * connected, `Reconnect…` on a connected one.
   */
  onConnect?: (agentId: string) => void;
  /** Opens RenameCloudAgentDialogContent. */
  onRename?: (agentId: string) => void;
  /** Opens DisconnectCloudAgentDialogContent. */
  onDisconnect?: (agentId: string) => void;
  /**
   * Opens ConnectChatGPTAppDialogContent. Draws `Connect ChatGPT app…` in More
   * on the viewer's connected agents.
   */
  onConnectApp?: (agentId: string) => void;
}

/**
 * The `Cloud agents` section of the Agents screen. Every member sees every
 * cloud agent of the workspace, and only the member who connected one can change it.
 */
export function CloudAgentsSection({
  content,
  onAdd,
  onRetry,
  onConnect,
  onRename,
  onDisconnect,
  onConnectApp,
}: CloudAgentsSectionProps) {
  const hasAgents = content.state === "ready" && content.agents.length > 0;
  let body: React.ReactNode;
  if (content.state === "loading") {
    body = <ItemSkeletons count={2} />;
  } else if (content.state === "error") {
    // A one-line notice inside the section, like Couldn't load channels. on Home (P-243).
    body = (
      <div
        role="alert"
        data-slot="cloud-agents-error"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <span className="min-w-0 flex-1">Couldn't load cloud agents.</span>
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </div>
    );
  } else if (content.agents.length === 0) {
    body = (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CloudIcon />
          </EmptyMedia>
          <EmptyTitle>No cloud agents yet</EmptyTitle>
          <EmptyDescription>
            Connect ChatGPT Dot so anyone in the workspace can mention it.
          </EmptyDescription>
        </EmptyHeader>
        {onAdd && (
          <EmptyContent>
            <Button onClick={onAdd}>
              <PlusIcon data-icon="inline-start" />
              Add cloud agent
            </Button>
          </EmptyContent>
        )}
      </Empty>
    );
  } else {
    body = (
      <RowList>
        {content.agents.map((agent) => (
          <CloudAgentRow
            key={agent.id}
            agent={agent}
            onConnect={() => onConnect?.(agent.id)}
            onRename={() => onRename?.(agent.id)}
            onDisconnect={() => onDisconnect?.(agent.id)}
            onConnectApp={
              onConnectApp ? () => onConnectApp(agent.id) : undefined
            }
          />
        ))}
      </RowList>
    );
  }

  return (
    <ScreenSection
      title="Cloud agents"
      actions={
        hasAgents &&
        onAdd && (
          <Button variant="ghost" size="sm" onClick={onAdd}>
            <PlusIcon data-icon="inline-start" />
            Add cloud agent
          </Button>
        )
      }
    >
      {body}
    </ScreenSection>
  );
}

function CloudAgentRow({
  agent,
  onConnect,
  onRename,
  onDisconnect,
  onConnectApp,
}: {
  agent: CloudAgent;
  onConnect: () => void;
  onRename: () => void;
  onDisconnect: () => void;
  onConnectApp?: () => void;
}) {
  const connected = agent.status.state === "connected";
  const addedBy = agent.mine ? "you" : agent.connectedBy;
  let activity: string | undefined;
  if (agent.status.state === "connected") {
    activity = agent.status.lastActiveAt
      ? `Last active ${agent.status.lastActiveAt.toLowerCase()}`
      : "No activity yet";
  }
  return (
    <Item data-slot="cloud-agent" data-state={agent.status.state}>
      <ItemMedia variant="icon">
        <CloudIcon />
      </ItemMedia>
      <ItemContent className="basis-48">
        <ItemTitle className="w-full min-w-0">
          <span className="truncate">{agent.alias}</span>
          {connected ? (
            <Badge variant="green">Connected</Badge>
          ) : (
            <Badge variant="amber">Not connected</Badge>
          )}
          {agent.status.state === "connected" &&
            agent.status.wakesOnMention && (
              <Badge variant="secondary">Wakes on mention</Badge>
            )}
        </ItemTitle>
        <ItemDescription>
          {[
            agent.service,
            cloudAgentRoleLabels[agent.role],
            `Added by ${addedBy}`,
            activity,
          ]
            .filter(Boolean)
            .join(" · ")}
        </ItemDescription>
      </ItemContent>
      {agent.mine && (
        <ItemActions>
          {!connected && (
            <Button variant="outline" size="sm" onClick={onConnect}>
              Connect
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`More actions for ${agent.alias}`}
                />
              }
            >
              <EllipsisIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onClick={onRename}>
                <PencilIcon aria-hidden />
                Rename…
              </DropdownMenuItem>
              {connected && (
                <DropdownMenuItem onClick={onConnect}>
                  <RotateCwIcon aria-hidden />
                  Reconnect…
                </DropdownMenuItem>
              )}
              {connected && onConnectApp && (
                <DropdownMenuItem onClick={onConnectApp}>
                  <PlugIcon aria-hidden />
                  Connect ChatGPT app…
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={onDisconnect}>
                <UnplugIcon aria-hidden />
                Disconnect…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ItemActions>
      )}
    </Item>
  );
}
