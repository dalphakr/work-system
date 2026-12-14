import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  ArrowRightLeftIcon,
  KeyRoundIcon,
  MailIcon,
  MessageCircleIcon,
  ShieldIcon,
  UserCheckIcon,
  UserIcon,
  UserMinusIcon,
} from "lucide-react";
import type {
  MemberAction,
  MemberPermissions,
  WorkspaceMember,
} from "./member-types";

export interface MemberMenuProps {
  member: WorkspaceMember;
  permissions: MemberPermissions;
  onAction?: (action: MemberAction) => void;
}

const dropdownParts = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
  RadioGroup: DropdownMenuRadioGroup,
  RadioItem: DropdownMenuRadioItem,
};

const contextParts: typeof dropdownParts = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
  RadioGroup: ContextMenuRadioGroup,
  RadioItem: ContextMenuRadioItem,
};

/** Right-click menu of a member row. */
export function MemberContextMenuContent(props: MemberMenuProps) {
  return (
    <ContextMenuContent className="w-56">
      <MemberMenuItems {...props} parts={contextParts} />
    </ContextMenuContent>
  );
}

/** Menu of the more button on a member row. Same items as the right-click menu. */
export function MemberDropdownMenuContent(props: MemberMenuProps) {
  return (
    <DropdownMenuContent align="end" className="w-56">
      <MemberMenuItems {...props} parts={dropdownParts} />
    </DropdownMenuContent>
  );
}

function MemberMenuItems({
  member,
  permissions,
  onAction,
  parts: {
    Item,
    Separator,
    Sub,
    SubTrigger,
    SubContent,
    RadioGroup,
    RadioItem,
  },
}: MemberMenuProps & { parts: typeof dropdownParts }) {
  const manages =
    permissions.changeRole ||
    permissions.resetLink ||
    permissions.transferOwnership;
  return (
    <>
      <Item onClick={() => onAction?.("view-profile")}>
        <UserIcon aria-hidden />
        View profile
      </Item>
      <Item onClick={() => onAction?.("copy-email")}>
        <MailIcon aria-hidden />
        Copy email
      </Item>
      {permissions.message && (
        <Item onClick={() => onAction?.("message")}>
          <MessageCircleIcon aria-hidden />
          Message
        </Item>
      )}
      {manages && <Separator />}
      {permissions.changeRole && (
        <Sub>
          <SubTrigger>
            <ShieldIcon aria-hidden />
            Change role
          </SubTrigger>
          <SubContent className="w-36">
            <RadioGroup
              value={member.role}
              onValueChange={(role) =>
                onAction?.(
                  role === "admin" ? "set-role-admin" : "set-role-member",
                )
              }
            >
              <RadioItem value="admin" closeOnClick>
                Admin
              </RadioItem>
              <RadioItem value="member" closeOnClick>
                Member
              </RadioItem>
            </RadioGroup>
          </SubContent>
        </Sub>
      )}
      {permissions.resetLink && (
        <Item onClick={() => onAction?.("create-reset-link")}>
          <KeyRoundIcon aria-hidden />
          Create password reset link
        </Item>
      )}
      {permissions.transferOwnership && (
        <Item onClick={() => onAction?.("transfer-ownership")}>
          <ArrowRightLeftIcon aria-hidden />
          Transfer ownership
        </Item>
      )}
      {permissions.changeStatus && <Separator />}
      {permissions.changeStatus &&
        (member.active ? (
          <Item variant="destructive" onClick={() => onAction?.("deactivate")}>
            <UserMinusIcon aria-hidden />
            Deactivate
          </Item>
        ) : (
          <Item onClick={() => onAction?.("reactivate")}>
            <UserCheckIcon aria-hidden />
            Reactivate
          </Item>
        ))}
    </>
  );
}
