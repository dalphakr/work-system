import {
  Alert,
  AlertAction,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { FieldError } from "@work-system/ui/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Label } from "@work-system/ui/components/ui/label";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Switch } from "@work-system/ui/components/ui/switch";
import {
  HashIcon,
  PlusIcon,
  SearchIcon,
  TriangleAlertIcon,
  UserIcon,
} from "lucide-react";

/**
 * - joined: the viewer is in the channel
 * - can-join: the viewer can join without an invitation (01 C-06)
 * - join-project: a channel of a public project the viewer isn't a member of
 */
export type BrowseChannelMembership = "joined" | "can-join" | "join-project";

export interface BrowseChannel {
  id: string;
  name: string;
  /** Folder path of a project channel, such as `docs`. Leave it out for the top-level folder. */
  folder?: string;
  /**
   * Shown in place of the folder at the start of the second line, such as
   * `Project A · docs` in search results (05 검색 화면).
   */
  location?: string;
  description?: string;
  memberCount: number;
  membership: BrowseChannelMembership;
  membershipPending?: "join" | "join-project" | "leave";
  membershipDisabled?: boolean;
  /** Shown only while the Archived switch is on (01 C-10). */
  archived?: boolean;
}

export interface BrowseChannelGroup {
  /** `Workspace` or a project name. */
  label: string;
  channels: BrowseChannel[];
}

export interface BrowseChannelsDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  status: "ready" | "loading" | "error";
  /** Channels that match the search, grouped by Workspace and project. */
  groups: BrowseChannelGroup[];
  query: string;
  onQueryChange?: (query: string) => void;
  showArchived: boolean;
  onShowArchivedChange?: (checked: boolean) => void;
  /** Closes the Dialog and opens the channel. */
  onOpenChannel?: (channelId: string) => void;
  /** Joins and keeps the Dialog open. The row turns to `Joined`. */
  onJoin?: (channelId: string) => void;
  onJoinProject?: (channelId: string) => void;
  /** Why the last Join or Join project failed, shown under the list. */
  joinError?: string;
  onCreateChannel?: () => void;
  onRetry?: () => void;
}

const skeletonRows = ["first", "second", "third"];

/** Browse channels (01 채널 찾아보기 Dialog, C-06, C-10, C-12). */
export function BrowseChannelsDialog({
  open,
  onOpenChange,
  status,
  groups,
  query,
  onQueryChange,
  showArchived,
  onShowArchivedChange,
  onOpenChannel,
  onJoin,
  onJoinProject,
  joinError,
  onCreateChannel,
  onRetry,
}: BrowseChannelsDialogProps) {
  const visibleGroups = groups.filter((group) => group.channels.length > 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="browse-channels-dialog" className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Browse channels</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Search channels"
              placeholder="Search channels"
              value={query}
              onChange={(event) => onQueryChange?.(event.target.value)}
            />
          </InputGroup>
          <div
            data-slot="browse-channels-list"
            className="flex h-96 flex-col gap-4 overflow-y-auto"
          >
            {status === "loading"
              ? skeletonRows.map((row) => (
                  <div
                    key={row}
                    className="flex items-center gap-2.5 px-3 py-2.5"
                  >
                    <Skeleton className="size-4" />
                    <div className="flex flex-1 flex-col gap-1.5">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-3 w-56" />
                    </div>
                  </div>
                ))
              : null}
            {status === "error" ? (
              <Alert>
                <TriangleAlertIcon />
                <AlertTitle>Couldn't load channels.</AlertTitle>
                <AlertAction>
                  <Button variant="outline" size="xs" onClick={onRetry}>
                    Try again
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}
            {status === "ready" && visibleGroups.length === 0 ? (
              <p className="py-6 text-center text-paragraph-small text-muted-foreground">
                No channels match "{query}"
              </p>
            ) : null}
            {status === "ready"
              ? visibleGroups.map((group) => (
                  <section
                    key={group.label}
                    aria-label={group.label}
                    className="flex flex-col"
                  >
                    <h3 className="px-3 py-1.5 text-paragraph-mini font-medium text-muted-foreground">
                      {group.label}
                    </h3>
                    {group.channels.map((channel) => (
                      <BrowseChannelRow
                        key={channel.id}
                        channel={channel}
                        onOpen={onOpenChannel}
                        onJoin={onJoin}
                        onJoinProject={onJoinProject}
                      />
                    ))}
                  </section>
                ))
              : null}
          </div>
          {joinError ? <FieldError>{joinError}</FieldError> : null}
        </DialogBody>
        <DialogFooter className="sm:justify-between">
          <div className="flex items-center gap-2">
            <Switch
              id="browse-channels-archived"
              checked={showArchived}
              onCheckedChange={(checked) => onShowArchivedChange?.(checked)}
            />
            <Label htmlFor="browse-channels-archived">Archived</Label>
          </div>
          <Button variant="outline" onClick={onCreateChannel}>
            <PlusIcon />
            Create channel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface BrowseChannelRowProps {
  channel: BrowseChannel;
  /** A click anywhere on the row opens the channel. */
  onOpen?: (channelId: string) => void;
  onJoin?: (channelId: string) => void;
  onJoinProject?: (channelId: string) => void;
}

/** One channel row of Browse channels. Search results reuse it (05 검색 화면). */
export function BrowseChannelRow({
  channel,
  onOpen,
  onJoin,
  onJoinProject,
}: BrowseChannelRowProps) {
  const secondLine = [channel.location ?? channel.folder, channel.description]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ");

  return (
    <Item
      data-slot="browse-channel"
      size="sm"
      className="relative flex-nowrap hover:bg-muted has-[button[data-slot=browse-channel-open]:focus-visible]:ring-3 has-[button[data-slot=browse-channel-open]:focus-visible]:ring-ring"
    >
      <ItemMedia>
        <HashIcon className="size-4" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="block w-full truncate">
          {/* The name's button covers the row, so a click anywhere opens the channel. */}
          <button
            type="button"
            data-slot="browse-channel-open"
            className="outline-none after:absolute after:inset-0"
            onClick={() => onOpen?.(channel.id)}
          >
            {channel.name}
          </button>
        </ItemTitle>
        {secondLine ? (
          <ItemDescription className="truncate">{secondLine}</ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="relative">
        <span className="flex shrink-0 items-center gap-1 text-paragraph-small text-muted-foreground tabular-nums">
          <UserIcon aria-hidden className="size-4" />
          {channel.memberCount}
          <span className="sr-only">members</span>
        </span>
        <div className="grid w-24 shrink-0 justify-items-center">
          <MembershipAction
            channel={channel}
            onJoin={onJoin}
            onJoinProject={onJoinProject}
          />
        </div>
      </ItemActions>
    </Item>
  );
}

function MembershipAction({
  channel,
  onJoin,
  onJoinProject,
}: {
  channel: BrowseChannel;
  onJoin?: (channelId: string) => void;
  onJoinProject?: (channelId: string) => void;
}) {
  if (channel.archived) {
    return <Badge variant="secondary">Archived</Badge>;
  }
  const pending = channel.membershipPending;
  const label = channel.membership === "join-project" ? "Join project" : "Join";
  const progress =
    pending === "leave"
      ? "Leaving channel…"
      : pending === "join-project"
        ? "Joining project…"
        : "Joining channel…";
  if (pending === "leave") {
    return (
      <span
        role="status"
        className="flex items-center gap-1 text-paragraph-small leading-tight text-muted-foreground"
      >
        <Spinner aria-hidden />
        {progress}
      </span>
    );
  }
  if (channel.membership === "joined") {
    return (
      <span className="w-20 text-center text-paragraph-small text-muted-foreground">
        Joined
      </span>
    );
  }
  return (
    <Button
      variant="outline"
      size="sm"
      className={channel.membership === "can-join" ? "w-20" : undefined}
      aria-busy={pending !== undefined}
      aria-label={pending ? progress : undefined}
      disabled={channel.membershipDisabled || !!pending}
      onClick={() =>
        (channel.membership === "join-project" ? onJoinProject : onJoin)?.(
          channel.id,
        )
      }
    >
      {pending ? <Spinner aria-hidden /> : label}
    </Button>
  );
}
