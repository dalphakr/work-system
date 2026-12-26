import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { CircleAlertIcon, RotateCwIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import {
  type GitHubAccount,
  GitHubAccountAvatar,
  GitHubSettingsLoadError,
  GitHubSettingsSkeleton,
  WaitingForGitHub,
} from "./github-parts";

export type AccountGitHubSettingsContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | {
      state: "ready";
      /** False while the workspace has no installed GitHub App (GH-09). */
      appInstalled: boolean;
      /** The connected GitHub account, or null before connecting (GH-05). */
      account: GitHubAccount | null;
      /** GitHub revoked or expired the approval, so it has to be given again. */
      needsReconnect?: boolean;
    };

export type AccountGitHubSettingsProps = {
  content: AccountGitHubSettingsContent;
  /** Workspace Owner and Admin get a way to Workspace settings when GitHub isn't set up. */
  canManageWorkspace: boolean;
  /** The user is approving in GitHub. */
  waiting?: boolean;
  /** Approval error from Connect GitHub or Reconnect. */
  error?: string;
  /** Failure of the disconnect request, shown in its confirmation dialog. */
  disconnectError?: string;
  /** True while the confirmed disconnect request is in flight. */
  disconnectPending?: boolean;
  /** Connect GitHub and Reconnect. */
  onConnect?: () => void;
  onCancel?: () => void;
  /** Runs both the initial disconnect and a retry from the confirmation dialog. */
  onDisconnect?: () => void;
  /** Lets the caller reset the disconnect mutation when the confirmation is dismissed. */
  onDisconnectOpenChange?: (open: boolean) => void;
  onOpenWorkspaceSettings?: () => void;
};

/** Account settings › GitHub. Connects the member's own GitHub account (GH-05). */
export function AccountGitHubSettings({
  content,
  canManageWorkspace,
  waiting = false,
  error,
  disconnectError,
  disconnectPending = false,
  onConnect,
  onCancel,
  onDisconnect,
  onDisconnectOpenChange,
  onOpenWorkspaceSettings,
}: AccountGitHubSettingsProps) {
  if (content.state === "loading") {
    return <GitHubSettingsSkeleton cards={1} />;
  }
  if (content.state === "error") {
    return <GitHubSettingsLoadError onRetry={content.onRetry} />;
  }
  const { appInstalled, account, needsReconnect = false } = content;

  return (
    <div data-slot="account-github-settings" className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Pull requests, reviews, and comments are posted under your GitHub
        account.
      </p>
      {account &&
        needsReconnect &&
        (waiting ? (
          <WaitingForGitHub onCancel={onCancel} />
        ) : (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>Reconnect your GitHub account</AlertTitle>
            <AlertDescription>
              GitHub no longer accepts the approval you gave Work System.
            </AlertDescription>
            <div className="col-start-2 mt-2">
              <Button variant="outline" size="sm" onClick={onConnect}>
                Reconnect
              </Button>
            </div>
          </Alert>
        ))}
      {account ? (
        <Item data-slot="github-account" className="px-0" size="sm">
          <ItemMedia>
            <GitHubAccountAvatar account={account} />
          </ItemMedia>
          <ItemContent className="min-w-0 basis-32">
            <ItemTitle className="block w-full line-clamp-none wrap-anywhere">
              {account.login}
            </ItemTitle>
          </ItemContent>
          <ItemActions>
            <AlertDialog
              onOpenChange={(open, details) => {
                if (!open && disconnectPending) {
                  details.cancel();
                  return;
                }
                onDisconnectOpenChange?.(open);
              }}
            >
              <AlertDialogTrigger
                render={<Button variant="ghost-destructive" size="sm" />}
              >
                Disconnect
              </AlertDialogTrigger>
              <DisconnectGitHubDialogContent
                login={account.login}
                error={disconnectError}
                pending={disconnectPending}
                onConfirm={onDisconnect}
              />
            </AlertDialog>
          </ItemActions>
        </Item>
      ) : (
        <ConnectAction
          appInstalled={appInstalled}
          canManageWorkspace={canManageWorkspace}
          waiting={waiting}
          onConnect={onConnect}
          onCancel={onCancel}
          onOpenWorkspaceSettings={onOpenWorkspaceSettings}
        />
      )}
      {error && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
    </div>
  );
}

type ConnectActionProps = {
  appInstalled: boolean;
  canManageWorkspace: boolean;
  waiting: boolean;
  onConnect?: () => void;
  onCancel?: () => void;
  onOpenWorkspaceSettings?: () => void;
};

function ConnectAction({
  appInstalled,
  canManageWorkspace,
  waiting,
  onConnect,
  onCancel,
  onOpenWorkspaceSettings,
}: ConnectActionProps) {
  if (waiting) {
    return <WaitingForGitHub onCancel={onCancel} />;
  }
  return (
    <div data-slot="connect-github" className="flex flex-col items-start gap-2">
      <Button disabled={!appInstalled} onClick={onConnect}>
        Connect GitHub
      </Button>
      {!appInstalled && (
        <GitHubSetupRequired
          canManageWorkspace={canManageWorkspace}
          onOpenWorkspaceSettings={onOpenWorkspaceSettings}
        />
      )}
    </div>
  );
}

/** What a member sees while the workspace has no installed GitHub App (GH-09). */
function GitHubSetupRequired({
  canManageWorkspace,
  onOpenWorkspaceSettings,
}: {
  canManageWorkspace: boolean;
  onOpenWorkspaceSettings?: () => void;
}) {
  if (!canManageWorkspace) {
    return (
      <p className="text-sm text-muted-foreground">
        Ask a workspace admin to set up GitHub.
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground">
        Set up GitHub first.
      </span>
      <Button variant="ghost" size="sm" onClick={onOpenWorkspaceSettings}>
        Open workspace settings
      </Button>
    </div>
  );
}

export type DisconnectGitHubDialogContentProps = {
  login: string;
  error?: string;
  pending?: boolean;
  onConfirm?: () => void;
};

/** Confirms Disconnect. Repository access granted by Work System is removed (GH-05). */
export function DisconnectGitHubDialogContent({
  login,
  error,
  pending = false,
  onConfirm,
}: DisconnectGitHubDialogContentProps) {
  const [retrying, setRetrying] = useState(false);
  const retry = !!error || (pending && retrying);
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Disconnect {login}?</AlertDialogTitle>
        <AlertDialogDescription>
          You'll lose the repository access Work System gave this account. You
          stay in your projects.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error && !pending && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
        <AlertDialogAction
          variant={retry ? "outline" : "destructive"}
          disabled={pending}
          aria-busy={pending || undefined}
          onClick={() => {
            setRetrying(!!error);
            onConfirm?.();
          }}
        >
          {pending ? (
            <Spinner aria-hidden data-icon="inline-start" />
          ) : (
            retry && <RotateCwIcon aria-hidden data-icon="inline-start" />
          )}
          {retry ? "Try again" : "Disconnect"}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
