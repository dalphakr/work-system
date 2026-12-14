import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { PopoverContent } from "@work-system/ui/components/ui/popover";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import {
  type MemberAction,
  roleLabels,
  type WorkspaceMember,
} from "./member-types";

export interface ProfilePopoverContentProps {
  member: WorkspaceMember;
  /** The viewer's own profile shows Edit profile instead of Message and Copy email. */
  isSelf?: boolean;
  messagePending?: boolean;
  onAction?: (
    action: Extract<MemberAction, "message" | "copy-email" | "edit-profile">,
  ) => void;
  /** PopoverContent placement next to the avatar, name, or row that opened it. */
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
}

/** Profile Popover (A-45). Opens from a member's avatar, name, or mention. */
export function ProfilePopoverContent({
  member,
  isSelf = false,
  messagePending,
  onAction,
  side = "bottom",
  align = "start",
}: ProfilePopoverContentProps) {
  return (
    <PopoverContent side={side} align={align} className="w-72 gap-4">
      <div className="flex items-start gap-3">
        <PersonAvatar
          person={{ name: member.name, avatarSrc: member.avatarUrl }}
          size="lg"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium">{member.name}</span>
            {!member.active && <Badge variant="outline">Deactivated</Badge>}
          </div>
          <span className="truncate text-muted-foreground">{member.email}</span>
          <span className="text-muted-foreground">
            {roleLabels[member.role]}
          </span>
        </div>
      </div>
      {isSelf ? (
        <Button variant="outline" onClick={() => onAction?.("edit-profile")}>
          Edit profile
        </Button>
      ) : (
        <div className="flex gap-2">
          {member.active && (
            <Button
              variant="outline"
              className="flex-1"
              aria-busy={messagePending}
              disabled={messagePending}
              onClick={() => onAction?.("message")}
            >
              {messagePending && <Spinner aria-hidden />}
              {messagePending ? "Opening…" : "Message"}
            </Button>
          )}
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => onAction?.("copy-email")}
          >
            Copy email
          </Button>
        </div>
      )}
    </PopoverContent>
  );
}
