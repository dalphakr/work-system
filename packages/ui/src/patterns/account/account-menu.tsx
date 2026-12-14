import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { LogOutIcon, SettingsIcon, UserRoundIcon } from "lucide-react";
import type { ReactNode } from "react";

/** sign-out first counts unsynced agent threads on the desktop and opens SignOutDialogContent if there are any (A-23). */
export type AccountMenuAction = "profile" | "settings" | "sign-out";

/**
 * The account and workspace menus give focus back to their trigger only when a key
 * closed them. A pointer choice leaves no focus ring on the avatar or switch button.
 */
export function returnFocusAfterKeyboard(closeType: string) {
  return closeType === "keyboard";
}

export interface AccountMenuContentProps {
  name: string;
  email: string;
  /**
   * Items that features register, already filtered by role. 02 has none
   * beyond Profile, Settings, and Sign out (P-256).
   * Pass DropdownMenuItem elements.
   * They follow Settings, before the separator and Sign out.
   */
  extraItems?: ReactNode;
  onAction?: (action: AccountMenuAction) => void;
  /** The App List opens it to the right of the avatar. The vertical layout opens it above the account area. */
  side?: "right" | "top";
}

/** Account menu from the account avatar at the bottom of the App List. */
export function AccountMenuContent({
  name,
  email,
  extraItems,
  onAction,
  side = "right",
}: AccountMenuContentProps) {
  return (
    <DropdownMenuContent
      side={side}
      align="end"
      className="w-56"
      finalFocus={returnFocusAfterKeyboard}
    >
      <DropdownMenuGroup>
        <DropdownMenuLabel className="flex flex-col items-start">
          <span className="max-w-full truncate text-sm font-medium text-foreground">
            {name}
          </span>
          <span className="max-w-full truncate font-normal">{email}</span>
        </DropdownMenuLabel>
        <DropdownMenuItem onClick={() => onAction?.("profile")}>
          <UserRoundIcon aria-hidden />
          Profile
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAction?.("settings")}>
          <SettingsIcon aria-hidden />
          Settings
          <DropdownMenuShortcut>⌘,</DropdownMenuShortcut>
        </DropdownMenuItem>
        {extraItems}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => onAction?.("sign-out")}>
        <LogOutIcon aria-hidden />
        Sign out
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}

export interface SignOutDialogContentProps {
  /** Agent threads on this device with posts that aren't synced yet (04 13-9). Open the dialog only when there is one or more. */
  unsyncedAgentThreads: number;
  onSignOut?: () => void;
  pending?: boolean;
}

/** Confirms Sign out on the desktop while agent threads aren't synced yet (A-23). */
export function SignOutDialogContent({
  unsyncedAgentThreads,
  onSignOut,
  pending = false,
}: SignOutDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>
          {unsyncedAgentThreads === 1
            ? "1 agent thread isn't synced yet. Sign out anyway?"
            : `${unsyncedAgentThreads} agent threads aren't synced yet. Sign out anyway?`}
        </AlertDialogTitle>
        <AlertDialogDescription>
          They stay on this device and sync when you sign in to this account
          again.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
        <Button disabled={pending} onClick={onSignOut}>
          {pending && <Spinner />}
          Sign out
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
