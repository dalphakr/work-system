import "./post-separators.css";
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarImage,
} from "@work-system/ui/components/ui/avatar";
import { Badge } from "@work-system/ui/components/ui/badge";

import { nameInitials } from "@work-system/ui/lib/initials";
import { cn } from "@work-system/ui/lib/utils";
import { unknownSpeakerName } from "@work-system/ui/patterns/transcription/format";
import {
  BookmarkIcon,
  BotIcon,
  CheckIcon,
  CloudIcon,
  CloudOffIcon,
  LockIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import type * as React from "react";
import type { AgentRunStatus } from "./agent-reply";
import { AgentRunBadge, type PendingRequestCounts } from "./agent-run-badge";
import { DescribedTooltip } from "./described-tooltip";
import { ThreadTimestamp } from "./thread-timestamp";

/**
 * Width of the tab that shows the thread. Named after the Composer `Size`.
 * - standard: main tab (1424)
 * - compact: split tab (710)
 * - floating: floating tab dialog or drawer tab (480)
 */
export type ThreadSize = "standard" | "compact" | "floating";

export interface ThreadPerson {
  /** An unlinked speaker has no workspace profile. */
  unlinked?: boolean;
  timestampContent?: React.ReactNode;
  transcribed?: boolean;
  id?: string;
  name: string;
  /** Member name used for initials when the displayed name includes a status. */
  avatarName?: string;
  avatarSrc?: string;
  /** Display name of the plugin that posted on behalf of this author (07 PB-04). */
  viaPlugin?: string;
  /** The GitHub account is not linked to a workspace member (03 SY-04, SY-07). */
  isGitHub?: boolean;
  /** The local Agent. Shown as the bot icon avatar inside avatar stacks. */
  isAgent?: boolean;
  /** A cloud agent such as a ChatGPT Dot wrote the post (P-249). `name` is its alias. */
  cloudAgent?: ThreadCloudAgent;
}

/** Who connected the cloud agent that wrote the post, shown on its `Agent` Badge. */
export interface ThreadCloudAgent {
  /** For example `ChatGPT Dot`. */
  service: string;
  /** Name of the member who connected it. */
  connectedBy: string;
  /** The agent was disconnected. Its posts stay. */
  disconnected?: boolean;
}

/**
 * Linked accounts use the member name. Only unlinked accounts show the GitHub
 * badge, and cloud agents show the `Agent` badge after their alias.
 */
export function ThreadAuthorName({
  person,
  viaPlugin,
  className,
}: {
  person: Pick<ThreadPerson, "name" | "isGitHub" | "cloudAgent">;
  viaPlugin?: string;
  className?: string;
}) {
  const author = viaPlugin ? `${person.name} via ${viaPlugin}` : person.name;
  const label = (
    <span
      data-slot="thread-author-name"
      title={author}
      className={cn("truncate", className)}
    >
      {author}
    </span>
  );
  const { cloudAgent } = person;
  if (cloudAgent) {
    return (
      <span className="inline-flex max-w-full min-w-0 items-center gap-1 align-middle">
        {label}{" "}
        <DescribedTooltip
          focusable
          title={`${cloudAgent.service} · ${cloudAgent.disconnected ? "Disconnected" : `Connected by ${cloudAgent.connectedBy}`}`}
        >
          <Badge variant="secondary" data-slot="cloud-agent-author-badge">
            Agent
          </Badge>
        </DescribedTooltip>
      </span>
    );
  }
  if (!person.isGitHub) return label;
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 align-middle">
      {label}{" "}
      <Badge variant="secondary" data-slot="github-author-badge">
        GitHub
      </Badge>
    </span>
  );
}

function avatarFallback(person: ThreadPerson) {
  const name = person.avatarName ?? person.name;
  if (person.unlinked && unknownSpeakerName(name))
    return <UserRoundIcon aria-hidden />;
  if (person.unlinked && /^Speaker \d+$/i.test(name)) return name.slice(8);
  return person.isGitHub
    ? person.name.charAt(0).toUpperCase()
    : nameInitials(name);
}

/** Badge after the timestamp. Review results come from PR threads. */
export type ThreadStatus =
  | "private"
  | "changes-requested"
  | "approved"
  | "dismissed"
  | "outdated";

/** Horizontal padding of every thread pattern at each size. */
export const threadPaddingX: Record<ThreadSize, string> = {
  standard: "px-6",
  compact: "px-4",
  floating: "px-4",
};

/**
 * Separators between the posts of ThreadList and ReplyList. They follow the
 * DOM order, so fragments and wrappers around rows do not matter. A
 * NestedReply stays attached to the post above it, a DateDivider takes the
 * place of the separator, and consecutive activity rows of a PR thread have
 * none.
 */
export const postSeparators = "thread-posts";

/**
 * Other props go to the Avatar, so a Tooltip trigger (DescribedTooltip) can render it and
 * attach its ref, pointer events, and aria-describedby.
 */
export interface ThreadAvatarProps
  extends Omit<
    React.ComponentProps<typeof Avatar>,
    "children" | "className" | "size"
  > {
  person: ThreadPerson;
  size: ThreadSize;
  /**
   * The person wrote the post with a local Agent. Adds the bot badge. Pass the Agent's name
   * to show it in the avatar's Tooltip (04 3-1).
   */
  withAgent?: boolean | string;
  className?: string;
}

/** Author avatar. 32px, or 24px in the floating size. */
export function ThreadAvatar({
  person,
  size,
  withAgent = false,
  className,
  ...avatarProps
}: ThreadAvatarProps) {
  const avatarSize = size === "floating" ? "sm" : "default";

  if (person.cloudAgent) {
    return (
      <Avatar size={avatarSize} className={className} {...avatarProps}>
        <AvatarFallback aria-label={person.name}>
          <CloudIcon />
        </AvatarFallback>
      </Avatar>
    );
  }

  if (person.isAgent) {
    return (
      <Avatar size={avatarSize} className={className} {...avatarProps}>
        <AvatarFallback aria-label={person.name}>
          <BotIcon />
        </AvatarFallback>
      </Avatar>
    );
  }

  const avatar = (
    <Avatar
      size={avatarSize}
      className={cn(
        person.unlinked &&
          "border border-dashed border-muted-foreground bg-background [&_[data-slot=avatar-fallback]]:bg-transparent",
        className,
      )}
      {...avatarProps}
    >
      {person.avatarSrc ? (
        <AvatarImage src={person.avatarSrc} alt={person.name} />
      ) : null}
      <AvatarFallback>{avatarFallback(person)}</AvatarFallback>
      {withAgent ? (
        <AvatarBadge
          role="img"
          aria-label="Written with Agent"
          // The small avatar normally hides the glyph and leaves a status dot.
          className="group-data-[size=sm]/avatar:-right-1 group-data-[size=sm]/avatar:-bottom-1 group-data-[size=sm]/avatar:size-3.5 group-data-[size=sm]/avatar:[&>svg]:block group-data-[size=sm]/avatar:[&>svg]:size-3"
        >
          <BotIcon />
        </AvatarBadge>
      ) : null}
    </Avatar>
  );
  return typeof withAgent === "string" ? (
    <DescribedTooltip title={withAgent}>{avatar}</DescribedTooltip>
  ) : (
    avatar
  );
}

/** Extra Small for reactions, Extra Small or Small for the channel's repliers. */
export function ThreadStackAvatar({
  person,
  size = "xs",
  className,
}: {
  person: ThreadPerson;
  size?: "xs" | "sm";
  className?: string;
}) {
  return (
    <Avatar
      size={size}
      className={cn(
        person.unlinked &&
          "border border-dashed border-muted-foreground bg-background [&_[data-slot=avatar-fallback]]:bg-transparent",
        className,
      )}
    >
      {person.avatarSrc ? (
        <AvatarImage src={person.avatarSrc} alt={person.name} />
      ) : null}
      <AvatarFallback aria-label={person.name}>
        {person.cloudAgent ? (
          <CloudIcon />
        ) : person.isAgent ? (
          <BotIcon />
        ) : (
          avatarFallback(person)
        )}
      </AvatarFallback>
    </Avatar>
  );
}

const statusBadges = {
  private: { label: "Private", variant: "amber", Icon: LockIcon },
  "changes-requested": {
    label: "Changes requested",
    variant: "destructive",
    Icon: XIcon,
  },
  approved: { label: "Approved", variant: "green", Icon: CheckIcon },
  dismissed: { label: "Dismissed", variant: "secondary", Icon: null },
  outdated: { label: "Outdated", variant: "amber", Icon: null },
} as const;

/** Cloud agent reviews are shown but do not count toward merging (P-260). */
export const agentReviewNote = "Agent reviews don't count toward merging.";

export function ThreadStatusBadge({
  status,
  byCloudAgent = false,
}: {
  status: ThreadStatus;
  /** A cloud agent's Approved or Changes requested is drawn neutral with agentReviewNote. */
  byCloudAgent?: boolean;
}) {
  const { label, variant, Icon } = statusBadges[status];
  const advisory =
    byCloudAgent && (status === "approved" || status === "changes-requested");
  const badge = (
    <Badge variant={advisory ? "outline" : variant} data-slot="thread-status">
      {Icon ? <Icon /> : null}
      {label}
    </Badge>
  );
  if (!advisory) return badge;
  return (
    <DescribedTooltip focusable title={agentReviewNote}>
      {badge}
    </DescribedTooltip>
  );
}

export interface ThreadHeaderProps
  extends Pick<
    ThreadPerson,
    | "name"
    | "isGitHub"
    | "viaPlugin"
    | "cloudAgent"
    | "timestampContent"
    | "transcribed"
  > {
  timestamp: string;
  /** Exact local date and time for the Tooltip (01 T-08). */
  timestampTitle?: string;
  afterTimestamp?: React.ReactNode;
  /** Where the post is, such as `# general`. Shown in the Shares section of a thread. */
  location?: string;
  status?: ThreadStatus;
  runStatus?: AgentRunStatus;
  pendingRequests?: PendingRequestCounts;
  /** Saved for later (v0.1 05 HV-07). A bookmark follows the time. */
  saved?: boolean;
  /** The post is saved on this device only and hasn't reached the server (04 13-4). */
  notSynced?: boolean;
  /** Announce an outgoing post without changing the header's height. */
  sending?: boolean;
  /** The avatar sits in the header line in RootPost. */
  avatar?: React.ReactNode;
  className?: string;
}

/** Name, time, saved mark, location, and status badge. */
export function ThreadHeader({
  name,
  isGitHub,
  cloudAgent,
  viaPlugin,
  timestamp,
  timestampContent,
  transcribed,
  timestampTitle,
  afterTimestamp,
  location,
  status,
  runStatus,
  pendingRequests,
  saved = false,
  notSynced = false,
  sending = false,
  avatar,
  className,
}: ThreadHeaderProps) {
  return (
    <div
      data-slot="thread-header"
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1",
        className,
      )}
    >
      {avatar}
      <ThreadAuthorName
        person={{ name, isGitHub, cloudAgent }}
        viaPlugin={viaPlugin}
        className="line-clamp-2 min-w-0 text-paragraph font-semibold wrap-anywhere whitespace-normal text-foreground"
      />
      {timestampContent ?? (
        <ThreadTimestamp
          label={timestamp}
          exact={timestampTitle}
          className="shrink-0 text-paragraph-small text-muted-foreground"
        />
      )}
      {afterTimestamp}
      {transcribed && !timestampContent && (
        <Badge variant="secondary">Transcribed</Badge>
      )}
      {notSynced ? <NotSyncedMark /> : null}
      {saved ? (
        <BookmarkIcon
          role="img"
          aria-label="Saved for later"
          data-slot="thread-saved"
          className="size-3 shrink-0 text-muted-foreground"
        />
      ) : null}
      {location ? (
        <span
          title={location}
          className="min-w-0 truncate text-paragraph-small text-muted-foreground"
        >
          in {location}
        </span>
      ) : null}
      {status ? (
        <ThreadStatusBadge
          status={status}
          byCloudAgent={cloudAgent !== undefined}
        />
      ) : null}
      {runStatus && (
        <AgentRunBadge status={runStatus} pending={pendingRequests} />
      )}
      {sending && (
        <span
          role="status"
          className="shrink-0 text-paragraph-small font-medium text-foreground"
        >
          Sending…
        </span>
      )}
    </div>
  );
}

export const privateThreadShareHint = "Make this thread public to share it.";

/**
 * A cloud-off icon after the time of a post that is saved on this device and
 * hasn't reached the server yet (04 13-4). Keyboard focus shows the Tooltip.
 */
export function NotSyncedMark() {
  return (
    <DescribedTooltip title="Not synced yet" focusable>
      <span
        role="img"
        aria-label="Not synced"
        data-slot="thread-not-synced"
        className="inline-flex shrink-0 rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CloudOffIcon aria-hidden className="size-3" />
      </span>
    </DescribedTooltip>
  );
}

/** The disabled button remains a keyboard-accessible Tooltip trigger (01 T-45). */
export function DisabledHint({
  hint,
  children,
}: {
  hint?: string;
  children: React.ReactElement<{ "aria-describedby"?: string }>;
}) {
  return <DescribedTooltip title={hint}>{children}</DescribedTooltip>;
}
