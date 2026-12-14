import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@work-system/ui/components/ui/avatar";
import { nameInitials } from "@work-system/ui/lib/initials";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import { BotIcon, CloudIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

export type PersonAvatarProps = ComponentProps<typeof Avatar> & {
  person: ThreadPerson;
};

/**
 * Avatar of a person in any size, with room for an AvatarBadge child.
 * Thread authors use ThreadAvatar of the thread patterns instead. A cloud agent shows the
 * cloud icon and a local Agent the bot icon, as ThreadAvatar does (P-249).
 */
export function PersonAvatar({
  person,
  children,
  ...props
}: PersonAvatarProps) {
  let fallback: ReactNode = nameInitials(person.avatarName ?? person.name);
  if (person.cloudAgent) fallback = <CloudIcon />;
  else if (person.isAgent) fallback = <BotIcon />;
  return (
    <Avatar {...props}>
      {person.avatarSrc !== undefined && (
        <AvatarImage src={person.avatarSrc} alt="" />
      )}
      <AvatarFallback>{fallback}</AvatarFallback>
      {children}
    </Avatar>
  );
}
