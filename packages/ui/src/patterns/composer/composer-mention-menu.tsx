import { Avatar, AvatarFallback } from "@work-system/ui/components/ui/avatar";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import { CloudIcon, UsersIcon } from "lucide-react";

import { composerSlashOptionDomId } from "./composer-slash-menu";

/** An active member who can see the channel (01 I-08). */
export interface ComposerMentionPerson {
  id: string;
  name: string;
  email?: string;
  avatarSrc?: string;
}

/** A team of a connected GitHub organization, inserted as `@{organization}/{slug}` (01 M-06). */
export interface ComposerMentionTeam {
  organization: string;
  slug: string;
  name: string;
}

/**
 * Where the composer is. It decides who a team mention notifies (05 DM-11,
 * NT-18): team members who can see the channel, only the team members in a DM,
 * and nobody in the self chat.
 */
export type ComposerMentionPlace = "channel" | "dm" | "self";

const teamNotes: Record<ComposerMentionPlace, string | undefined> = {
  channel: undefined,
  dm: "Only team members in this conversation get notified.",
  self: "No one gets notified here.",
};

/** The option ID of a team, to tell it from member IDs in `activeId`. */
export function composerMentionTeamId(team: ComposerMentionTeam): string {
  return `team:${team.organization}/${team.slug}`;
}

/** A cloud agent of the workspace, inserted as `@{alias}` (P-249). */
export interface ComposerMentionAgent {
  id: string;
  alias: string;
  /** For example `ChatGPT Dot`. */
  service: string;
  /** Only a connected agent can be chosen. Leave disconnected agents out of the list. */
  status: "connected" | "pending";
  /** Access may differ between agents in the same project. */
  blocked?: ComposerMentionAgentsBlock;
}

/**
 * Where cloud agents can't be called in v0.1 (P-249). The self chat can call only the
 * viewer's own agents. "self-others" lists other members' agents there, faded.
 */
export type ComposerMentionAgentsBlock =
  | "dm"
  | "private-post"
  | "private-project"
  | "self-others";

const agentsBlockNotes: Record<ComposerMentionAgentsBlock, string> = {
  dm: "Cloud agents can't be called in direct messages.",
  "private-post": "Cloud agents can't read private posts.",
  "private-project": "This agent hasn't joined this project.",
  "self-others": "Only cloud agents you connected can be called here.",
};

/** The option ID of a cloud agent, to tell it from member IDs in `activeId`. */
export function composerMentionAgentId(agent: ComposerMentionAgent): string {
  return `agent:${agent.id}`;
}

export interface ComposerMentionMenuProps {
  /** The listbox ID. Option IDs come from composerSlashOptionDomId(id, optionId). */
  id: string;
  /** Members filtered by the text after `@`, channel participants first (01 I-08). */
  people: readonly ComposerMentionPerson[];
  /** Teams filtered by the organization login, slug, and name. They follow the members. */
  teams?: readonly ComposerMentionTeam[];
  /**
   * Cloud agents filtered by the alias. They come between the members and the
   * teams. The editor skips the ones that can't be chosen.
   */
  agents?: readonly ComposerMentionAgent[];
  /** A conversation-wide restriction takes precedence over per-agent access. */
  agentsBlockedBy?: ComposerMentionAgentsBlock;
  /**
   * A member ID, composerMentionAgentId, or composerMentionTeamId. The editor
   * moves it with the arrow keys.
   */
  activeId: string | null;
  onActiveChange?: (id: string) => void;
  onSelectPerson?: (person: ComposerMentionPerson) => void;
  /** Called for a connected agent outside agentsBlockedBy only. */
  onSelectAgent?: (agent: ComposerMentionAgent) => void;
  onSelectTeam?: (team: ComposerMentionTeam) => void;
  place?: ComposerMentionPlace;
  /** The members or teams are still loading. */
  loading?: boolean;
}

/**
 * The mention list over the caret (01 I-08, 화면의 멘션 목록). It goes inside
 * the editor's caret popup like ComposerSlashMenu.
 */
export function ComposerMentionMenu({
  id,
  people,
  teams = [],
  agents = [],
  agentsBlockedBy,
  activeId,
  onActiveChange,
  onSelectPerson,
  onSelectAgent,
  onSelectTeam,
  place = "channel",
  loading = false,
}: ComposerMentionMenuProps) {
  const teamNote = teamNotes[place];
  const teamNoteId = `${id}:teams-note`;
  const empty =
    people.length === 0 && agents.length === 0 && teams.length === 0;
  return (
    <>
      <div
        id={id}
        role="listbox"
        aria-label="Mention someone"
        className="grid w-88 max-w-full"
        onMouseDown={(event) => event.preventDefault()}
      >
        {people.length > 0 && (
          <fieldset className="m-0 grid min-w-0 border-0 p-0">
            <legend className="sr-only">People</legend>
            {people.map((person) => (
              <Button
                key={person.id}
                id={composerSlashOptionDomId(id, person.id)}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={person.id === activeId}
                variant={person.id === activeId ? "secondary" : "ghost"}
                className="h-auto min-w-0 justify-start gap-2 py-1 font-normal"
                onMouseMove={() => {
                  if (person.id !== activeId) onActiveChange?.(person.id);
                }}
                onClick={() => onSelectPerson?.(person)}
              >
                <PersonAvatar size="sm" person={person} />
                <span
                  className={cn(
                    "min-w-0 truncate",
                    person.email && "max-w-1/2 shrink-0",
                  )}
                  title={person.name}
                >
                  {person.name}
                </span>
                {person.email && (
                  <span
                    className="min-w-0 truncate text-muted-foreground"
                    title={person.email}
                  >
                    {person.email}
                  </span>
                )}
              </Button>
            ))}
          </fieldset>
        )}
        {agents.length > 0 && (
          <fieldset className="m-0 grid min-w-0 border-0 p-0">
            <legend className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">
              Agents
            </legend>
            {agents.map((agent) => {
              const optionId = composerMentionAgentId(agent);
              const block = agentsBlockedBy ?? agent.blocked;
              const reason = block && agentsBlockNotes[block];
              const disabled = !!reason || agent.status !== "connected";
              const active = optionId === activeId && !disabled;
              const option = (
                <Button
                  key={optionId}
                  id={composerSlashOptionDomId(id, optionId)}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={active}
                  aria-disabled={disabled || undefined}
                  data-slot="mention-agent"
                  variant={active ? "secondary" : "ghost"}
                  className={cn(
                    "h-auto min-w-0 justify-start gap-2 py-1 font-normal",
                    disabled &&
                      "cursor-default opacity-50 hover:bg-transparent hover:text-foreground",
                  )}
                  onMouseMove={() => {
                    if (!disabled && optionId !== activeId)
                      onActiveChange?.(optionId);
                  }}
                  onClick={() => {
                    if (!disabled) onSelectAgent?.(agent);
                  }}
                >
                  <Avatar size="sm">
                    <AvatarFallback>
                      <CloudIcon aria-hidden />
                    </AvatarFallback>
                  </Avatar>
                  <span className="min-w-0 shrink truncate">{agent.alias}</span>
                  <span
                    className={cn(
                      "min-w-0 truncate text-muted-foreground",
                      disabled && "shrink-0",
                    )}
                  >
                    {agent.status === "connected"
                      ? agent.service
                      : "Not connected yet"}
                  </span>
                </Button>
              );
              if (!reason) return option;
              return (
                <Tooltip key={optionId}>
                  <TooltipTrigger render={option} />
                  <TooltipContent side="top">{reason}</TooltipContent>
                </Tooltip>
              );
            })}
          </fieldset>
        )}
        {teams.length > 0 && (
          <fieldset className="m-0 grid min-w-0 border-0 p-0">
            <legend className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">
              Teams
            </legend>
            {teamNote && (
              <p
                id={teamNoteId}
                className="px-2 pb-1 text-xs text-muted-foreground"
              >
                {teamNote}
              </p>
            )}
            {teams.map((team) => {
              const optionId = composerMentionTeamId(team);
              const handle = `@${team.organization}/${team.slug}`;
              return (
                <Button
                  key={optionId}
                  id={composerSlashOptionDomId(id, optionId)}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={optionId === activeId}
                  aria-describedby={teamNote ? teamNoteId : undefined}
                  variant={optionId === activeId ? "secondary" : "ghost"}
                  className="h-auto min-w-0 justify-start gap-2 py-1 font-normal"
                  onMouseMove={() => {
                    if (optionId !== activeId) onActiveChange?.(optionId);
                  }}
                  onClick={() => onSelectTeam?.(team)}
                >
                  <Avatar size="sm">
                    <AvatarFallback>
                      <UsersIcon aria-hidden />
                    </AvatarFallback>
                  </Avatar>
                  <span className="min-w-0 shrink truncate">{handle}</span>
                  <span className="min-w-0 truncate text-muted-foreground">
                    {team.name}
                  </span>
                </Button>
              );
            })}
          </fieldset>
        )}
      </div>
      {empty && loading && (
        <span
          role="status"
          className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground"
        >
          <Spinner aria-hidden />
          Loading
        </span>
      )}
      {empty && !loading && (
        <span
          role="status"
          className="block px-2 py-1.5 text-sm text-muted-foreground"
        >
          No people found
        </span>
      )}
    </>
  );
}
