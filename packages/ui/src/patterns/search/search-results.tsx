import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { GroupDmAvatar } from "@work-system/ui/patterns/dm/dm-conversation";
import { FeedRow } from "@work-system/ui/patterns/feed/feed-row";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import type {
  ThreadPerson,
  ThreadSize,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import {
  type BrowseChannel,
  BrowseChannelRow,
} from "@work-system/ui/screens/channel/browse-channels-dialog";
import {
  type OpenMenuFrame,
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import {
  BellIcon,
  BellOffIcon,
  BookmarkIcon,
  BookmarkMinusIcon,
  FolderClosedIcon,
  LockIcon,
  LogInIcon,
  LogOutIcon,
  MailIcon,
  UserIcon,
} from "lucide-react";
import type * as React from "react";

/** The open control of every result row. Arrow keys move between them. */
export const searchResultOpenSelector =
  "[data-slot=search-result-open], [data-slot=browse-channel-open]";

/** A matched part of the excerpt, as character offsets (05 SR-07). */
export interface SearchHighlight {
  start: number;
  end: number;
}

/** The excerpt with its matched parts marked. */
export function HighlightedText({
  text,
  highlights,
}: {
  text: string;
  highlights: SearchHighlight[];
}) {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const { start, end } of [...highlights].sort(
    (a, b) => a.start - b.start,
  )) {
    if (start < cursor) continue;
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(
      <mark
        key={start}
        className="rounded-sm bg-badge-amber font-medium text-foreground"
      >
        {text.slice(start, end)}
      </mark>,
    );
    cursor = end;
  }
  parts.push(text.slice(cursor));
  return <>{parts}</>;
}

export interface SearchThreadResultProps {
  size?: ThreadSize;
  /** The location text of 05 용어. */
  location: string;
  onOpenLocation?: () => void;
  /** For a reply: the first line of the parent thread's body. */
  repliedTo?: React.ReactNode;
  onOpenParent?: () => void;
  author: ThreadPerson;
  /** Written with a local Agent. Pass the Agent's name to show it in the avatar's Tooltip (04 3-1). */
  withAgent?: boolean | string;
  timestamp: string;
  /** Exact local date and time of the displayed post (05 SR-07, 01 V-07). */
  timestampTitle?: string;
  isPrivate?: boolean;
  /** The part of the body around the match. Cut to three lines. */
  excerpt: string;
  excerptPlaceholder?: React.ReactNode;
  highlights: SearchHighlight[];
  /** An IssueItem or the PR of an Issue or PR thread. */
  attachment?: React.ReactNode;
  /** The frame that holds the search screen. */
  frame?: OpenMenuFrame;
  followed?: boolean;
  saved?: boolean;
  /** A reply opens its parent's detail, scrolled to the reply. */
  onOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
  onFollowedChange?: (followed: boolean) => void;
  onSavedChange?: (saved: boolean) => void;
}

/** A thread or reply in the Threads section: location line and thread row without actions. */
export function SearchThreadResult({
  size = "standard",
  location,
  onOpenLocation,
  repliedTo,
  onOpenParent,
  author,
  withAgent,
  timestamp,
  timestampTitle,
  isPrivate = false,
  excerpt,
  excerptPlaceholder,
  highlights,
  attachment,
  frame = "main",
  followed = false,
  saved = false,
  onOpen,
  onCopyLink,
  onFollowedChange,
  onSavedChange,
}: SearchThreadResultProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        onClick={(event) => {
          // The date sits above the row button so it can show its Tooltip.
          if (
            event.target instanceof Element &&
            event.target.closest(
              "[data-slot=thread-header] [data-slot=tooltip-trigger]",
            )
          ) {
            onOpen?.("default");
          }
        }}
        render={
          <div
            data-slot="search-thread-result"
            className="relative hover:bg-muted/50 has-[[data-slot=search-result-open]:focus-visible]:bg-muted/50"
          />
        }
      >
        {/* Covers the row. The location buttons sit above it. */}
        <button
          type="button"
          data-slot="search-result-open"
          aria-label={`${author.name} in ${location}: ${excerpt}`}
          className="absolute inset-0 outline-hidden"
          onClick={() => onOpen?.("default")}
        />
        <FeedRow
          size={size}
          location={location}
          onOpenLocation={onOpenLocation}
          repliedTo={repliedTo}
          onOpenParent={onOpenParent}
        >
          <ThreadRow
            size={size}
            author={author}
            withAgent={withAgent}
            timestamp={timestamp}
            timestampTitle={timestampTitle}
            className="[&_[data-slot=thread-header]_[data-slot=tooltip-trigger]]:relative"
            status={isPrivate ? "private" : undefined}
            saved={saved}
            attachments={attachment}
          >
            {excerptPlaceholder ?? (
              <p className="line-clamp-3">
                <HighlightedText text={excerpt} highlights={highlights} />
              </p>
            )}
          </ThreadRow>
        </FeedRow>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <OpenMenuItems frame={frame} onOpen={onOpen} onCopyLink={onCopyLink} />
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => onSavedChange?.(!saved)}>
          {saved ? (
            <BookmarkMinusIcon aria-hidden />
          ) : (
            <BookmarkIcon aria-hidden />
          )}
          {saved ? "Remove from Later" : "Save for later"}
          <ContextMenuShortcut>A</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onFollowedChange?.(!followed)}>
          {followed ? <BellOffIcon aria-hidden /> : <BellIcon aria-hidden />}
          {followed ? "Unfollow thread" : "Follow thread"}
          <ContextMenuShortcut>F</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export interface SearchChannelResultProps {
  /** Set `location` to the project and folder path, such as `Project A · docs`. */
  channel: BrowseChannel;
  frame?: OpenMenuFrame;
  onOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
  /** Turns the row to Joined without leaving the screen. */
  onJoin?: () => void;
  onJoinProject?: () => void;
  /**
   * Leave it out for a channel the viewer cannot leave, such as the default
   * channel or while a membership change is pending. Leave channel is then disabled.
   */
  onLeave?: () => void;
}

/** A channel in the Channels section, the same row as Browse channels (05 SR-08). */
export function SearchChannelResult({
  channel,
  frame = "main",
  onOpen,
  onCopyLink,
  onJoin,
  onJoinProject,
  onLeave,
}: SearchChannelResultProps) {
  let membershipItem = (
    <ContextMenuItem disabled={!!channel.membershipPending} onClick={onJoin}>
      <LogInIcon aria-hidden />
      Join channel
    </ContextMenuItem>
  );
  if (channel.membership === "joined") {
    membershipItem = (
      <ContextMenuItem disabled={!onLeave} onClick={onLeave}>
        <LogOutIcon aria-hidden />
        Leave channel
      </ContextMenuItem>
    );
  } else if (channel.membership === "join-project") {
    membershipItem = (
      <ContextMenuItem
        disabled={!!channel.membershipPending}
        onClick={onJoinProject}
      >
        <LogInIcon aria-hidden />
        Join project
      </ContextMenuItem>
    );
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div data-slot="search-channel-result" />}>
        <BrowseChannelRow
          channel={channel}
          onOpen={() => onOpen?.("default")}
          onJoin={onJoin}
          onJoinProject={onJoinProject}
        />
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <OpenMenuItems frame={frame} onOpen={onOpen} onCopyLink={onCopyLink} />
        <ContextMenuSeparator />
        {membershipItem}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export type SearchPersonResultProps = {
  frame?: OpenMenuFrame;
  /** Opens the 1:1 DM, the self chat for the viewer, or the group DM (05 SR-09). */
  onOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
} & (
  | {
      kind: "person";
      person: ThreadPerson;
      email: string;
      onCopyEmail?: () => void;
    }
  /** A group DM of the viewer whose participant names match. `name` follows 05 DM-05. */
  | { kind: "group-dm"; name: string }
);

/** A person or group DM in the People section. */
export function SearchPersonResult(props: SearchPersonResultProps) {
  const { frame = "main", onOpen, onCopyLink } = props;
  const name = props.kind === "person" ? props.person.name : props.name;
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <Item
            data-slot="search-person-result"
            size="sm"
            className="relative flex-nowrap hover:bg-muted has-[[data-slot=search-result-open]:focus-visible]:ring-3 has-[[data-slot=search-result-open]:focus-visible]:ring-ring"
          />
        }
      >
        <ItemMedia>
          {props.kind === "person" ? (
            <PersonAvatar person={props.person} size="sm" />
          ) : (
            <GroupDmAvatar size="sm" />
          )}
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="block w-full truncate">
            <button
              type="button"
              data-slot="search-result-open"
              className="outline-none after:absolute after:inset-0"
              onClick={() => onOpen?.("default")}
            >
              {name}
            </button>
          </ItemTitle>
          {props.kind === "person" && (
            <ItemDescription className="truncate">
              {props.email}
            </ItemDescription>
          )}
        </ItemContent>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <OpenMenuItems frame={frame} onOpen={onOpen} onCopyLink={onCopyLink} />
        {props.kind === "person" && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={props.onCopyEmail}>
              <MailIcon aria-hidden />
              Copy email
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export interface SearchProjectResultProps {
  name: string;
  /** The project key, such as `PRA`. */
  identifier: string;
  /** `{owner}/{repo}`. */
  repository: string;
  memberCount: number;
  isPrivate?: boolean;
  joined: boolean;
  frame?: OpenMenuFrame;
  /** Opens the project's default channel (03 프로젝트 찾아보기). */
  onOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
  /** Joins a public project (03 PJ-08). */
  onJoin?: () => void;
}

/** A project in the Projects section, the same row as Browse projects of 03. */
export function SearchProjectResult({
  name,
  identifier,
  repository,
  memberCount,
  isPrivate = false,
  joined,
  frame = "main",
  onOpen,
  onCopyLink,
  onJoin,
}: SearchProjectResultProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <Item
            data-slot="search-project-result"
            size="sm"
            className="relative flex-nowrap hover:bg-muted has-[[data-slot=search-result-open]:focus-visible]:ring-3 has-[[data-slot=search-result-open]:focus-visible]:ring-ring"
          />
        }
      >
        <ItemMedia>
          <FolderClosedIcon className="size-4" />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="flex w-full min-w-0 items-center gap-1">
            <button
              type="button"
              data-slot="search-result-open"
              className="truncate outline-none after:absolute after:inset-0"
              onClick={() => onOpen?.("default")}
            >
              {name}
            </button>
            {isPrivate && (
              <LockIcon
                aria-label="Private"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            )}
          </ItemTitle>
          <ItemDescription className="truncate">
            {identifier} · {repository}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="relative">
          <span className="flex items-center gap-1 text-paragraph-small text-muted-foreground">
            <UserIcon aria-hidden className="size-4" />
            {memberCount}
            <span className="sr-only">members</span>
          </span>
          {joined ? (
            <span className="w-20 text-center text-paragraph-small text-muted-foreground">
              Joined
            </span>
          ) : (
            <Button
              variant="outline"
              size="sm"
              className="w-20"
              onClick={onJoin}
            >
              Join
            </Button>
          )}
        </ItemActions>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <OpenMenuItems frame={frame} onOpen={onOpen} onCopyLink={onCopyLink} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
