import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  BellIcon,
  BellOffIcon,
  BellRingIcon,
  EllipsisVerticalIcon,
  InfoIcon,
  LinkIcon,
  LogOutIcon,
  MailOpenIcon,
  SearchIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";

import { type DmConversation, DmIcon } from "./dm-conversation";

export interface DmTabHeaderProps {
  layout: TabHeaderLayout;
  conversation: DmConversation;
  /** Participants of a group DM, the viewer included. Other kinds don't show the count. */
  memberCount?: number;
  /** The notification level is Mute (05 NS-02). The self chat has no level. */
  muted?: boolean;
  /**
   * Opens the Members Dialog of 01. A group DM's participants see `Add people`
   * there, which opens AddPeopleDialog (05 DM-16).
   */
  onOpenMembers?: () => void;
  onMutedChange?: (muted: boolean) => void;
  /** Search in this conversation, also ⌘F. */
  onSearch?: () => void;
  onMarkAsRead?: () => void;
  onCopyLink?: () => void;
  /** Close conversation (05 DM-08). The self chat can't be closed. */
  onClose?: () => void;
  /** Conversation details of a group DM, ConversationDetailsDialog (05 DM-15). */
  onOpenDetails?: () => void;
  /** Leave conversation of a group DM, LeaveConversationDialog (05 DM-17). */
  onLeave?: () => void;
}

/**
 * The Tab Header of a DM or the self chat (05 DM 화면). The path is the
 * conversation alone, with the same icon as its tab.
 */
export function DmTabHeader({
  layout,
  conversation,
  memberCount,
  muted = false,
  onOpenMembers,
  onMutedChange,
  onSearch,
  onMarkAsRead,
  onCopyLink,
  onClose,
  onOpenDetails,
  onLeave,
}: DmTabHeaderProps) {
  const isSelf = conversation.kind === "self";
  const isGroup = conversation.kind === "group-dm";

  return (
    <TabHeader
      layout={layout}
      path={[]}
      current={{
        label: conversation.name,
        icon: <DmIcon conversation={conversation} size="tab" />,
      }}
      actions={
        <>
          {isGroup && memberCount !== undefined && (
            <Button
              variant="ghost"
              size="lg"
              aria-label={`${memberCount} members`}
              onClick={onOpenMembers}
            >
              <UserRoundIcon />
              {memberCount}
            </Button>
          )}
          {!isSelf && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    aria-label="Notifications"
                  />
                }
              >
                {muted ? <BellOffIcon /> : <BellRingIcon />}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-50">
                <DropdownMenuItem onClick={() => onMutedChange?.(!muted)}>
                  {muted ? (
                    <BellIcon aria-hidden />
                  ) : (
                    <BellOffIcon aria-hidden />
                  )}
                  {muted ? "Unmute" : "Mute"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label="Search"
            onClick={onSearch}
          >
            <SearchIcon />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="icon-lg" aria-label="More" />
              }
            >
              <EllipsisVerticalIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-50">
              {!isSelf && (
                <DropdownMenuItem onClick={onMarkAsRead}>
                  <MailOpenIcon aria-hidden />
                  Mark as read
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onCopyLink}>
                <LinkIcon aria-hidden />
                Copy link
              </DropdownMenuItem>
              {!isSelf && (
                <DropdownMenuItem onClick={onClose}>
                  <XIcon aria-hidden />
                  Close conversation
                </DropdownMenuItem>
              )}
              {isGroup && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={onOpenDetails}>
                    <InfoIcon aria-hidden />
                    Conversation details
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onLeave}>
                    <LogOutIcon aria-hidden />
                    Leave conversation
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    />
  );
}
