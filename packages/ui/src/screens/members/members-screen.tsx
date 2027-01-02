import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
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
import { Popover, PopoverTrigger } from "@work-system/ui/components/ui/popover";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tabs,
  TabsCounter,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { formatExactDateTime } from "@work-system/ui/lib/date-time";
import { cn } from "@work-system/ui/lib/utils";
import {
  MemberContextMenuContent,
  MemberDropdownMenuContent,
} from "@work-system/ui/patterns/member/member-menu";
import {
  type MemberAction,
  memberPermissions,
  roleLabels,
  type WorkspaceMember,
  type WorkspaceRole,
} from "@work-system/ui/patterns/member/member-types";
import { ProfilePopoverContent } from "@work-system/ui/patterns/member/profile-popover";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadTimestamp } from "@work-system/ui/patterns/thread/thread-timestamp";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import {
  MailIcon,
  MoreHorizontalIcon,
  RotateCwIcon,
  SearchIcon,
  TriangleAlertIcon,
  UserRoundSearchIcon,
  UsersRoundIcon,
} from "lucide-react";
import { type ReactNode, type RefObject, useId, useRef, useState } from "react";

export type MembersSection = "members" | "invitations";
export type MemberStatusFilter = "active" | "deactivated";

export interface WorkspaceInvitation {
  id: string;
  email: string;
  role: Exclude<WorkspaceRole, "owner">;
  inviterName: string;
  status: "pending" | "accepted" | "revoked" | "expired";
  /** ISO time the invite expires (A-30). */
  expiresAt: string;
}

export type InvitationAction = "copy-link" | "revoke";

type DirectoryMember = WorkspaceMember & {
  roleChange?: {
    target: Exclude<WorkspaceRole, "owner">;
    status: "pending" | "error";
  };
};

export type MembersContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | {
      state: "ready";
      /** Every member, active and deactivated. The screen filters and sorts them. */
      members: DirectoryMember[];
      /** Invitations of the last 30 days (A-35). Only Owner and Admin get them. */
      invitations: WorkspaceInvitation[];
    };

export interface MembersScreenProps {
  size?: ThreadSize;
  /** Tab Header of the shell. Leave it out in a floating tab, where the dialog header shows the path. */
  header?: ReactNode;
  viewer: { id: string; role: WorkspaceRole };
  section: MembersSection;
  onSectionChange?: (section: MembersSection) => void;
  search: string;
  onSearchChange?: (search: string) => void;
  status: MemberStatusFilter;
  onStatusChange?: (status: MemberStatusFilter) => void;
  content: MembersContent;
  onMemberAction?: (
    member: WorkspaceMember,
    action: MemberAction,
    focusTarget: () => HTMLElement | null,
  ) => void;
  memberProgress?: (id: string) => string | undefined;
  isRevokingInvitation?: (id: string) => boolean;
  onInvitationAction?: (
    invitation: WorkspaceInvitation,
    action: InvitationAction,
  ) => void;
  /** Invite people. Owner and Admin only. */
  onInvite?: () => void;
  /** Reference time for Expires in. */
  now?: Date;
  className?: string;
}

/** Tab Header of the Members tab with Invite people for Owner and Admin. */
export function MembersTabHeader({ onInvite }: { onInvite?: () => void }) {
  return (
    <TabHeader
      layout="wide"
      path={[]}
      current={{ label: "Members", icon: <UsersRoundIcon /> }}
      actions={
        onInvite && (
          <Button size="sm" onClick={onInvite}>
            Invite people
          </Button>
        )
      }
    />
  );
}

/** Members tab (A-40). Members and, for Owner and Admin, Invitations. */
export function MembersScreen({
  size = "standard",
  header,
  viewer,
  section,
  onSectionChange,
  search,
  onSearchChange,
  status,
  onStatusChange,
  content,
  onMemberAction,
  memberProgress,
  isRevokingInvitation,
  onInvitationAction,
  onInvite,
  now = new Date(),
  className,
}: MembersScreenProps) {
  const canInvite = viewer.role !== "member";
  const ready = content.state === "ready" ? content : undefined;
  const sections: { value: MembersSection; label: string; count?: number }[] = [
    {
      value: "members",
      label: "Members",
      count: ready?.members.filter((member) => member.active).length,
    },
  ];
  if (canInvite) {
    sections.push({
      value: "invitations",
      label: "Invitations",
      count: ready?.invitations.filter(
        (invitation) => invitation.status === "pending",
      ).length,
    });
  }
  const shown = canInvite ? section : "members";
  const statusRef = useRef<HTMLButtonElement>(null);

  return (
    <div
      data-slot="members-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      <div data-slot="tab-body" className="flex min-h-0 flex-1 flex-col">
        <div
          data-slot="section-tabs"
          className={cn(
            "flex shrink-0 flex-wrap items-center justify-between gap-2 pt-4",
            threadPaddingX[size],
          )}
        >
          <Tabs
            value={shown}
            onValueChange={(next) => {
              const selected = sections.find((item) => item.value === next);
              if (selected) onSectionChange?.(selected.value);
            }}
          >
            <TabsList variant="line">
              {sections.map((item) => (
                <TabsTrigger key={item.value} value={item.value}>
                  {item.label}
                  {item.count !== undefined && (
                    <TabsCounter>
                      {item.value === "invitations"
                        ? `${item.count} pending`
                        : item.count}
                    </TabsCounter>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {size !== "standard" && canInvite && onInvite && (
            <Button size="sm" className="ml-auto" onClick={onInvite}>
              Invite people
            </Button>
          )}
        </div>
        <Separator />
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-y-auto pt-4 pb-6",
            threadPaddingX[size],
          )}
        >
          <div className="flex w-full max-w-310.5 flex-1 flex-col gap-4">
            {shown === "members" && (
              <MembersToolbar
                statusRef={statusRef}
                inactiveCount={
                  ready?.members.filter((member) => !member.active).length
                }
                search={search}
                onSearchChange={onSearchChange}
                status={status}
                onStatusChange={onStatusChange}
              />
            )}
            {content.state === "loading" && <RowsSkeleton />}
            {content.state === "error" && (
              <ListMessage
                icon={<TriangleAlertIcon />}
                title="Couldn't load members."
                action={
                  <Button variant="outline" onClick={content.onRetry}>
                    <RotateCwIcon data-icon="inline-start" />
                    Try again
                  </Button>
                }
              />
            )}
            {ready && shown === "members" && (
              <MemberList
                statusRef={statusRef}
                members={ready.members}
                viewer={viewer}
                search={search}
                status={status}
                onMemberAction={onMemberAction}
                memberProgress={memberProgress}
              />
            )}
            {ready && shown === "invitations" && (
              <InvitationList
                invitations={ready.invitations}
                viewer={viewer}
                now={now}
                onInvitationAction={onInvitationAction}
                isRevoking={isRevokingInvitation}
                onInvite={onInvite}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function MembersToolbar({
  statusRef,
  inactiveCount,
  search,
  onSearchChange,
  status,
  onStatusChange,
}: Pick<
  MembersScreenProps,
  "search" | "onSearchChange" | "status" | "onStatusChange"
> & {
  statusRef: RefObject<HTMLButtonElement | null>;
  inactiveCount?: number;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <InputGroup className="min-w-44 max-w-72 flex-1">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          aria-label="Search members"
          placeholder="Search members"
          value={search}
          onChange={(event) => onSearchChange?.(event.target.value)}
        />
      </InputGroup>
      <Tabs
        value={status}
        onValueChange={(value) => {
          if (value === "active" || value === "deactivated")
            onStatusChange?.(value);
        }}
      >
        <TabsList aria-label="Member status">
          <TabsTrigger
            ref={status === "active" ? statusRef : undefined}
            value="active"
          >
            Active
          </TabsTrigger>
          <TabsTrigger
            ref={status === "deactivated" ? statusRef : undefined}
            value="deactivated"
          >
            Deactivated
            {inactiveCount !== undefined && (
              <TabsCounter>{inactiveCount}</TabsCounter>
            )}
          </TabsTrigger>
        </TabsList>
      </Tabs>
    </div>
  );
}

function MemberList({
  statusRef,
  members,
  viewer,
  search,
  status,
  onMemberAction,
  memberProgress,
}: {
  statusRef: RefObject<HTMLButtonElement | null>;
  members: DirectoryMember[];
  viewer: MembersScreenProps["viewer"];
  search: string;
  status: MemberStatusFilter;
  onMemberAction?: MembersScreenProps["onMemberAction"];
  memberProgress?: MembersScreenProps["memberProgress"];
}) {
  const query = search.trim().toLocaleLowerCase();
  const rows = members
    .filter((member) => member.active === (status === "active"))
    .filter((member) =>
      `${member.name} ${member.email}`.toLocaleLowerCase().includes(query),
    )
    .toSorted((a, b) => a.name.localeCompare(b.name));
  if (rows.length === 0) {
    return (
      <ListMessage
        icon={<UserRoundSearchIcon />}
        title={
          query
            ? `No members match "${search.trim()}"`
            : status === "active"
              ? "No active members"
              : "No deactivated members"
        }
      />
    );
  }
  return (
    <ul className="flex flex-col">
      {rows.map((member) => (
        <MemberRow
          key={member.id}
          member={member}
          viewer={viewer}
          progress={memberProgress?.(member.id)}
          onAction={(action, trigger) =>
            onMemberAction?.(member, action, () =>
              trigger?.isConnected && !trigger.matches(":disabled")
                ? trigger
                : statusRef.current,
            )
          }
        />
      ))}
    </ul>
  );
}

function MemberRow({
  member,
  viewer,
  onAction,
  progress,
}: {
  member: DirectoryMember;
  viewer: MembersScreenProps["viewer"];
  onAction: (action: MemberAction, trigger?: HTMLElement | null) => void;
  progress?: string;
}) {
  const isSelf = member.id === viewer.id;
  const permissions = memberPermissions(viewer, member);
  const canReactivate = !member.active && permissions.changeStatus;
  const roleBadge = (
    <Badge variant="secondary">{roleLabels[member.role]}</Badge>
  );
  const reactivating = progress === "Reactivating…";
  const roleChange = member.roleChange;
  const feedbackId = useId();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  // View profile in the row menu and the right-click menu opens the same Popover as the name.
  const [profileOpen, setProfileOpen] = useState(false);
  const menuProps = {
    member,
    permissions,
    onAction: (action: MemberAction) => {
      if (action === "view-profile") setProfileOpen(true);
      else if (progress && action !== "copy-email") return;
      onAction(action, menuTrigger.current);
    },
  };
  return (
    <li
      className="@container"
      aria-describedby={roleChange ? feedbackId : undefined}
    >
      <ContextMenu>
        <ContextMenuTrigger
          render={<Item size="sm" className="hover:bg-muted/50" />}
        >
          <Popover open={profileOpen} onOpenChange={setProfileOpen}>
            <PopoverTrigger className="flex min-w-0 flex-1 cursor-default items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring">
              <ItemMedia>
                <PersonAvatar
                  person={{ name: member.name, avatarSrc: member.avatarUrl }}
                />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="max-w-full min-w-0">
                  <span className="min-w-0 truncate" title={member.name}>
                    {member.name}
                  </span>
                  {!member.active && roleBadge}
                  {isSelf && (
                    <span className="font-normal text-muted-foreground">
                      You
                    </span>
                  )}
                </ItemTitle>
                <ItemDescription className="line-clamp-none wrap-anywhere">
                  {member.email}
                </ItemDescription>
              </ItemContent>
            </PopoverTrigger>
            <ProfilePopoverContent
              member={member}
              isSelf={isSelf}
              messagePending={progress === "Opening conversation…"}
              onAction={onAction}
            />
          </Popover>
          <ItemActions
            className={cn("shrink-0", canReactivate && "contents @lg:flex")}
          >
            {member.active && roleBadge}
            {canReactivate && (
              <div className="order-last flex w-full flex-wrap items-center justify-end gap-2 @lg:order-none @lg:w-auto">
                {permissions.reassign && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Reassign projects for ${member.name}`}
                    disabled={!!progress}
                    onClick={(event) =>
                      onAction("reassign", event.currentTarget)
                    }
                  >
                    Reassign projects
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Reactivate ${member.name}`}
                  aria-busy={reactivating}
                  disabled={!!progress}
                  onClick={(event) =>
                    onAction("reactivate", event.currentTarget)
                  }
                >
                  {reactivating && <Spinner />}
                  Reactivate
                </Button>
              </div>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                ref={menuTrigger}
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-busy={!!progress && !reactivating}
                    disabled={!!progress}
                    aria-label={
                      progress && !reactivating
                        ? progress
                        : `More actions for ${member.name}`
                    }
                  />
                }
              >
                {progress && !reactivating ? (
                  <Spinner aria-hidden />
                ) : (
                  <MoreHorizontalIcon />
                )}
              </DropdownMenuTrigger>
              <MemberDropdownMenuContent {...menuProps} />
            </DropdownMenu>
          </ItemActions>
          {roleChange && (
            <div
              id={feedbackId}
              role={roleChange.status === "error" ? "alert" : "status"}
              className={cn(
                "w-full text-sm",
                roleChange.status === "error"
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
            >
              {roleChange.status === "error"
                ? `Couldn't change the role to ${roleLabels[roleChange.target]}.`
                : `Changing role to ${roleLabels[roleChange.target]}…`}
            </div>
          )}
        </ContextMenuTrigger>
        <MemberContextMenuContent {...menuProps} />
      </ContextMenu>
    </li>
  );
}

const invitationBadges: Record<
  WorkspaceInvitation["status"],
  { label: string; variant: "secondary" | "green" | "outline" }
> = {
  pending: { label: "Pending", variant: "secondary" },
  accepted: { label: "Accepted", variant: "green" },
  revoked: { label: "Revoked", variant: "outline" },
  expired: { label: "Expired", variant: "outline" },
};

/** Expires in 6 days. Rounds up so an invite never reads as expired while it is valid. */
function expiresIn(expiresAt: string, now: Date) {
  const hours = Math.ceil(
    (new Date(expiresAt).getTime() - now.getTime()) / 3_600_000,
  );
  if (hours < 24)
    return `Expires in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.ceil(hours / 24);
  return `Expires in ${days} ${days === 1 ? "day" : "days"}`;
}

function InvitationList({
  invitations,
  viewer,
  now,
  onInvitationAction,
  isRevoking,
  onInvite,
}: {
  invitations: WorkspaceInvitation[];
  viewer: MembersScreenProps["viewer"];
  now: Date;
  onInvitationAction?: MembersScreenProps["onInvitationAction"];
  isRevoking?: MembersScreenProps["isRevokingInvitation"];
  onInvite?: () => void;
}) {
  if (invitations.length === 0) {
    return (
      <ListMessage
        icon={<MailIcon />}
        title="No invitations yet"
        action={onInvite && <Button onClick={onInvite}>Invite people</Button>}
      />
    );
  }
  return (
    <ul className="flex flex-col">
      {invitations.map((invitation) => {
        const badge = invitationBadges[invitation.status];
        const revoking = isRevoking?.(invitation.id);
        const canManage =
          invitation.status === "pending" &&
          (viewer.role === "owner" || invitation.role === "member");
        return (
          <li key={invitation.id}>
            <Item size="sm">
              <ItemMedia variant="icon" className="size-8">
                <MailIcon className="text-muted-foreground" />
              </ItemMedia>
              <ItemContent className="min-w-0 basis-48">
                <ItemTitle className="block w-full line-clamp-none wrap-anywhere">
                  {invitation.email}
                </ItemTitle>
                <ItemDescription className="truncate">
                  {roleLabels[invitation.role]} · Invited by{" "}
                  {invitation.inviterName}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="min-w-0 flex-wrap">
                {invitation.status === "pending" && (
                  <ThreadTimestamp
                    label={expiresIn(invitation.expiresAt, now)}
                    exact={formatExactDateTime(invitation.expiresAt)}
                    className="text-muted-foreground"
                  />
                )}
                <Badge variant={badge.variant}>{badge.label}</Badge>
                {canManage && (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        onInvitationAction?.(invitation, "copy-link")
                      }
                    >
                      Copy link
                    </Button>
                    <Button
                      variant="ghost-destructive"
                      size="sm"
                      aria-busy={revoking}
                      disabled={revoking}
                      onClick={() => onInvitationAction?.(invitation, "revoke")}
                    >
                      {revoking && <Spinner aria-hidden />}
                      {revoking ? "Revoking…" : "Revoke"}
                    </Button>
                  </>
                )}
              </ItemActions>
            </Item>
          </li>
        );
      })}
    </ul>
  );
}

function ListMessage({
  icon,
  title,
  action,
}: {
  icon: ReactNode;
  title: string;
  action?: ReactNode;
}) {
  return (
    <Empty className="p-8">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle className="wrap-anywhere">{title}</EmptyTitle>
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

const skeletonNameWidths = ["w-28", "w-36", "w-24", "w-32", "w-20"];

function RowsSkeleton() {
  return (
    <ul aria-busy="true" className="flex flex-col">
      {skeletonNameWidths.map((width) => (
        <li key={width} className="flex items-center gap-2.5 px-3 py-2.5">
          <Skeleton className="size-8 rounded-full" />
          <div className="flex flex-col gap-1.5">
            <Skeleton className={cn("h-4", width)} />
            <Skeleton className="h-3 w-44" />
          </div>
        </li>
      ))}
    </ul>
  );
}
