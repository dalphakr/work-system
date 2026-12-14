import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@work-system/ui/components/ui/avatar";
import { nameInitials } from "@work-system/ui/lib/initials";
import { cn } from "@work-system/ui/lib/utils";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import { UsersRoundIcon } from "lucide-react";

/** dm: a 1:1 DM. group-dm: a group DM. self: the self chat (05 DM-01). */
export type DmKind = "dm" | "group-dm" | "self";

/**
 * The display name of a group DM (05 DM-05, DM-18). The name set for it if
 * any, else the other participants in name order joined by commas, else
 * `Only you` when everyone else has left.
 */
export function groupDmName(
  name: string | undefined,
  otherParticipantNames: ReadonlyArray<string>,
) {
  if (name !== undefined && name.trim() !== "") {
    return name;
  }
  if (otherParticipantNames.length === 0) {
    return "Only you";
  }
  return [...otherParticipantNames]
    .sort((first, second) => first.localeCompare(second))
    .join(", ");
}

/** Matches the adjacent person avatar in mixed lists of people and DMs. */
export function GroupDmAvatar({ size }: { size?: "xs" | "sm" }) {
  return (
    <Avatar aria-hidden="true" size={size}>
      <AvatarFallback>
        <UsersRoundIcon aria-hidden />
      </AvatarFallback>
    </Avatar>
  );
}

export interface DmConversation {
  id: string;
  kind: DmKind;
  /**
   * The other person's name in a 1:1 DM, the participants other than the viewer
   * in name order or its set name for a group DM (`groupDmName`), or
   * `{name} (you)` for the self chat (DM-21). A deactivated person's name
   * ends with ` (deactivated)` (DM-14).
   */
  name: string;
  /** The other person of a 1:1 DM, or the viewer in the self chat. */
  person?: ThreadPerson;
}

/**
 * xs: 20px, the sidebar item (05 DM 앱의 사이드바 메뉴).
 * tab: 16px, the tab and the tab header, like the author Avatar on the thread tab of the shell.
 * default: 32px, the empty conversation.
 */
export type DmIconSize = "xs" | "tab" | "default";

/**
 * The person's Avatar for a 1:1 DM and the self chat, users-round for a group DM.
 * Without a photo it shows the initials of every size, from `avatarName` when the
 * name carries a state such as `(deactivated)`, as the thread Avatars do.
 */
export function DmIcon({
  conversation,
  size,
}: {
  conversation: DmConversation;
  size: DmIconSize;
}) {
  const person = conversation.person;
  if (conversation.kind === "group-dm" || person === undefined) {
    return <UsersRoundIcon />;
  }
  const isTab = size === "tab";
  return (
    // The tab size is the xs Avatar at 16px, as the shell draws the thread tab's author.
    <Avatar
      aria-hidden="true"
      size={isTab ? "xs" : size}
      className={cn(isTab && "data-[size=xs]:size-4")}
    >
      {person.avatarSrc && <AvatarImage src={person.avatarSrc} alt="" />}
      <AvatarFallback>
        {nameInitials(person.avatarName ?? person.name)}
      </AvatarFallback>
    </Avatar>
  );
}
