import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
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
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import {
  ArrowRightLeftIcon,
  CheckIcon,
  CopyIcon,
  PencilIcon,
  PlusIcon,
  RotateCwIcon,
  SettingsIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UserPlusIcon,
  UsersRoundIcon,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import { returnFocusAfterKeyboard } from "./account-menu";

/** A workspace registration of the desktop app (A-13). */
export interface WorkspaceRegistration {
  id: string;
  workspaceName: string;
  serverAddress: string;
  email: string;
  signedIn: boolean;
  /** Unread notifications while the registration isn't shown (A-13). */
  unread?: boolean;
}

/**
 * Menu items. workspace-settings opens Workspace › General for Owner and
 * Admin, and Workspace › GitHub for a Member (S-04).
 */
export type WorkspaceMenuAction =
  | "members"
  | "invite"
  | "workspace-settings"
  | "add-workspace";

/** update-address opens UpdateServerAddressDialogContent (A-63). */
export type RegistrationAction =
  | "switch"
  | "copy-address"
  | "update-address"
  | "remove";

export interface WorkspaceMenuContentProps {
  workspaceName: string;
  serverAddress: string;
  /** Owner and Admin see Invite people. Every member sees Workspace settings (S-04). */
  canManage: boolean;
  /**
   * Items that features register, already filtered by role. 02 has none
   * beyond the fixed items (P-256). Pass DropdownMenuItem elements with a
   * Lucide icon, as the fixed items have one. They follow Workspace settings.
   */
  extraItems?: ReactNode;
  /** Desktop only. Leave it out on the web, which has one workspace (A-12). */
  registrations?: WorkspaceRegistration[];
  currentRegistrationId?: string;
  onAction?: (action: WorkspaceMenuAction) => void;
  /** Click switches, or opens sign-in for a signed-out registration. The right-click menu sends the others. */
  onRegistrationAction?: (
    registration: WorkspaceRegistration,
    action: RegistrationAction,
  ) => void;
}

/** First letter of the workspace for its square avatar. */
export function WorkspaceAvatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-sm font-medium text-muted-foreground"
    >
      {Array.from(name.trim())[0]?.toUpperCase()}
    </span>
  );
}

/** Workspace menu from the workspace switch button of the menu header. */
export function WorkspaceMenuContent({
  workspaceName,
  serverAddress,
  canManage,
  extraItems,
  registrations,
  currentRegistrationId,
  onAction,
  onRegistrationAction,
}: WorkspaceMenuContentProps) {
  let shortcutNumber = 0;
  return (
    <DropdownMenuContent
      align="start"
      className="w-64"
      finalFocus={returnFocusAfterKeyboard}
    >
      <DropdownMenuGroup className="space-y-0.5">
        <DropdownMenuLabel className="mb-2 flex flex-col items-start gap-0.5 px-2 pt-2">
          <span className="max-w-full truncate text-sm font-medium text-foreground">
            {workspaceName}
          </span>
          <span className="max-w-full truncate font-normal">
            {serverAddress}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuItem onClick={() => onAction?.("members")}>
          <UsersRoundIcon />
          Members
        </DropdownMenuItem>
        {canManage && (
          <DropdownMenuItem onClick={() => onAction?.("invite")}>
            <UserPlusIcon />
            Invite people
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => onAction?.("workspace-settings")}>
          <SettingsIcon />
          Workspace settings
        </DropdownMenuItem>
        {extraItems}
      </DropdownMenuGroup>
      {registrations && (
        <>
          <DropdownMenuSeparator className="my-2" />
          <DropdownMenuGroup className="space-y-0.5 pb-1">
            <DropdownMenuLabel className="px-2 pb-2">
              Workspaces
            </DropdownMenuLabel>
            {registrations.map((registration) => {
              // Signed-out registrations have no switch key, so the numbers skip them.
              const shortcut =
                registration.signedIn && shortcutNumber < 9
                  ? `⌃⇧${++shortcutNumber}`
                  : undefined;
              return (
                <RegistrationItem
                  key={registration.id}
                  registration={registration}
                  current={registration.id === currentRegistrationId}
                  shortcut={shortcut}
                  onAction={(action) =>
                    onRegistrationAction?.(registration, action)
                  }
                />
              );
            })}
            <DropdownMenuItem onClick={() => onAction?.("add-workspace")}>
              <PlusIcon />
              Add workspace
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </>
      )}
    </DropdownMenuContent>
  );
}

function RegistrationItem({
  registration,
  current,
  shortcut,
  onAction,
}: {
  registration: WorkspaceRegistration;
  current: boolean;
  /** ⌃⇧1~⌃⇧9 for the first nine signed-in rows (02 S-81, S-82). */
  shortcut?: string;
  onAction: (action: RegistrationAction) => void;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<DropdownMenuItem onClick={() => onAction("switch")} />}
      >
        <WorkspaceAvatar name={registration.workspaceName} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{registration.workspaceName}</span>
          <span className="truncate text-xs text-muted-foreground">
            {registration.signedIn ? registration.email : "Signed out"}
          </span>
        </span>
        {registration.unread && (
          <span
            role="img"
            aria-label="Unread notifications"
            className="size-2 shrink-0 rounded-full bg-primary"
          />
        )}
        {current && <CheckIcon aria-label="Current workspace" />}
        {shortcut && <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuItem onClick={() => onAction("switch")}>
          <ArrowRightLeftIcon aria-hidden />
          Switch to this workspace
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onAction("copy-address")}>
          <CopyIcon aria-hidden />
          Copy server address
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onAction("update-address")}>
          <PencilIcon aria-hidden />
          Update server address
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          onClick={() => onAction("remove")}
        >
          <Trash2Icon aria-hidden />
          Remove from this app
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Work on this device that Remove from this app deletes (A-14, A-23). */
export type LocalWorkCount =
  | { state: "counting"; retrying?: boolean }
  | { state: "failed" }
  | {
      state: "counted";
      /** Unapplied data changes in every RDB and data branch of the registration (08 DV-17, DV-18). */
      dataChanges: number;
      /** Agent threads with posts that aren't synced yet (04 13-9). */
      agentThreads: number;
      /** The counts changed when Remove was pressed. Remove again confirms the new counts. */
      changed?: boolean;
    };

export interface RemoveWorkspaceDialogContentProps {
  workspaceName: string;
  email?: string;
  serverAddress?: string;
  /** Leave it out when the app has nothing to count. Remove stays off while counting or after a failed count. */
  localWork?: LocalWorkCount;
  /** Count again after the count failed. */
  onRetryCount?: () => void;
  onRemove?: () => void;
  pending?: boolean;
}

function dataChangesWarning(count: number) {
  return count === 1
    ? "1 local data change on this device will be deleted. It hasn't been applied or added to a pull request."
    : `${count} local data changes on this device will be deleted. They haven't been applied or added to a pull request.`;
}

function agentThreadsWarning(count: number) {
  return count === 1
    ? "1 agent thread isn't synced yet. Its unsynced posts will be deleted."
    : `${count} agent threads aren't synced yet. Their unsynced posts will be deleted.`;
}

/** Confirms Remove from this app with the work it deletes on this device (A-14, A-23). */
export function RemoveWorkspaceDialogContent({
  workspaceName,
  email,
  serverAddress,
  localWork,
  onRetryCount,
  onRemove,
  pending = false,
}: RemoveWorkspaceDialogContentProps) {
  const retrying = localWork?.state === "counting" && localWork.retrying;
  const counted = localWork?.state === "counted" ? localWork : undefined;
  const losesWork =
    counted !== undefined &&
    (counted.dataChanges > 0 || counted.agentThreads > 0);
  const canRemove =
    !pending &&
    localWork?.state !== "counting" &&
    localWork?.state !== "failed";
  return (
    <AlertDialogContent className="max-h-full overflow-y-auto">
      <AlertDialogHeader>
        <AlertDialogTitle className="wrap-anywhere">{`Remove ${workspaceName} from this app?`}</AlertDialogTitle>
        <AlertDialogDescription>
          This signs you out and removes saved tabs on this device. Nothing is
          deleted from the server.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {(email || serverAddress) && (
        <RegistrationDetails
          email={email}
          address={serverAddress}
          addressLabel="Server address"
        />
      )}
      {localWork?.state === "counting" && !retrying && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          Checking this device for local changes…
        </p>
      )}
      {(localWork?.state === "failed" || retrying) && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>Couldn't check this device for local changes.</AlertTitle>
          <AlertDescription className="mt-2 text-foreground">
            <RetryButton size="xs" pending={retrying} onClick={onRetryCount} />
          </AlertDescription>
        </Alert>
      )}
      {counted && losesWork && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          {counted.changed && (
            <AlertTitle>The count changed. Check it again.</AlertTitle>
          )}
          <AlertDescription>
            {counted.dataChanges > 0 && (
              <p>{dataChangesWarning(counted.dataChanges)}</p>
            )}
            {counted.agentThreads > 0 && (
              <p>{agentThreadsWarning(counted.agentThreads)}</p>
            )}
          </AlertDescription>
        </Alert>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
        <Button variant="destructive" disabled={!canRemove} onClick={onRemove}>
          {pending && <Spinner />}
          Remove from this app
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

function RegistrationDetails({
  email,
  address,
  addressLabel,
}: {
  email?: string;
  address?: string;
  addressLabel: string;
}) {
  return (
    <dl className="flex min-w-0 flex-col gap-2 text-sm">
      {email && (
        <div className="flex min-w-0 gap-3">
          <dt className="w-32 shrink-0 text-muted-foreground">Account</dt>
          <dd className="min-w-0 flex-1 wrap-anywhere">{email}</dd>
        </div>
      )}
      {address && (
        <div className="flex min-w-0 gap-3">
          <dt className="w-32 shrink-0 text-muted-foreground">
            {addressLabel}
          </dt>
          <dd className="min-w-0 flex-1 font-mono text-xs/5 break-all">
            {address}
          </dd>
        </div>
      )}
    </dl>
  );
}

export interface UpdateServerAddressDialogContentProps {
  workspaceName: string;
  /** The account of the registration. */
  email: string;
  currentAddress: string;
  /** The typed new address. */
  address: string;
  onAddressChange?: (address: string) => void;
  /** The app checks that the new address is the same server (A-63 2). */
  verifying?: boolean;
  /**
   * The check failed (A-63 4). reason is the second sentence, such as
   * `Can't reach the server.` or a different server's answer.
   */
  failure?: { code?: string; reason?: string };
  onVerify?: () => void;
  /** Registers the address as a separate workspace instead. Shown after a failure. */
  onAddWorkspace?: () => void;
}

/**
 * Moves a registration to a new address of the same server (02 A-63, Update server address).
 * Render it inside a Dialog. Pressing Enter in the field verifies.
 */
export function UpdateServerAddressDialogContent({
  workspaceName,
  email,
  currentAddress,
  address,
  onAddressChange,
  verifying = false,
  failure,
  onVerify,
  onAddWorkspace,
}: UpdateServerAddressDialogContentProps) {
  const id = useId();
  const canVerify = !verifying && address.trim() !== "";
  const mismatch = failure?.code === "identity_mismatch";
  const addWorkspace = failure && onAddWorkspace && (
    <Button
      type="button"
      variant={mismatch ? "default" : "ghost"}
      disabled={verifying}
      onClick={onAddWorkspace}
    >
      Add a workspace
    </Button>
  );
  return (
    <DialogContent
      data-slot="update-server-address-dialog"
      className="sm:max-w-md"
    >
      <form
        className="contents"
        onSubmit={(event) => {
          event.preventDefault();
          if (canVerify) onVerify?.();
        }}
      >
        <DialogHeader>
          <DialogTitle>Update server address</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {`Connect to ${workspaceName} at its new address. Your tabs, linked folders, and changes on this device stay with this account.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <RegistrationDetails
            email={email}
            address={currentAddress}
            addressLabel="Current address"
          />
          <Field>
            <FieldLabel htmlFor={`${id}-address`}>New address</FieldLabel>
            <Input
              id={`${id}-address`}
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://work.example.com"
              value={address}
              disabled={verifying}
              aria-invalid={failure !== undefined || undefined}
              aria-describedby={
                failure ? `${id}-error ${id}-hint` : `${id}-hint`
              }
              onChange={(event) => onAddressChange?.(event.target.value)}
            />
            {failure && (
              <FieldError id={`${id}-error`} className="wrap-anywhere">
                {failure.reason
                  ? `Couldn't verify this workspace. ${failure.reason}`
                  : "Couldn't verify this workspace."}
              </FieldError>
            )}
            <FieldDescription id={`${id}-hint`}>
              {mismatch && onAddWorkspace
                ? "Check the address. Only add a separate workspace if you trust this server."
                : "Your sign-in isn't sent until the server at this address proves it's the same server."}
            </FieldDescription>
          </Field>
        </DialogBody>
        <DialogFooter>
          <DialogClose
            render={
              <Button type="button" variant={failure ? "ghost" : "outline"} />
            }
            disabled={verifying}
          >
            Cancel
          </DialogClose>
          {!mismatch && addWorkspace}
          <Button
            variant={failure ? "outline" : "default"}
            type="submit"
            disabled={!canVerify}
          >
            {verifying ? (
              <Spinner data-icon="inline-start" />
            ) : (
              failure && <RotateCwIcon data-icon="inline-start" />
            )}
            {failure ? "Try again" : "Verify address"}
          </Button>
          {mismatch && addWorkspace}
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
