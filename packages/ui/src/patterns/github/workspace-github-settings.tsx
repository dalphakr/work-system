import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Card } from "@work-system/ui/components/ui/card";
import {
  Field,
  FieldContent,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import { useReadOnlyTextInput } from "@work-system/ui/screens/settings/settings-parts";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  ExternalLinkIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import {
  type GitHubAccount,
  GitHubAccountAvatar,
  GitHubSettingsLoadError,
  GitHubSettingsSkeleton,
  WaitingForGitHub,
} from "./github-parts";
import { GitHubDeliveryStatus } from "./github-webhook-controls";

export type GitHubInstallation = {
  id: string;
  account: GitHubAccount;
  /** `all` for All repositories, otherwise the number of selected repositories. */
  repositories: "all" | number;
};

/** How the server hears about changes on GitHub (GH-08). */
export type GitHubChangeDelivery = "webhooks" | "polling";

export type GitHubMemberConnections = {
  connected: number;
  total: number;
  /** Workspace members who haven't connected a GitHub account. */
  notConnected: ThreadPerson[];
};

/** The steps that send the user to GitHub in the system browser. */
export type GitHubSetupStep = "create-app" | "install";

/** The GitHub account that will own the App. */
export type GitHubAppAccountType = "personal" | "organization";

export type WorkspaceGitHubSettingsContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | {
      state: "ready";
      /** Null until the App is created (GH-02). */
      app: { name: string } | null;
      installations: GitHubInstallation[];
      installationRequests?: { login: string }[];
      /** A request callback that has not yet been resolved to an account. */
      installationRequested?: boolean;
      delivery: GitHubChangeDelivery;
      webhookUrl?: string | null;
      webhookSecretConfigured?: boolean;
      members: GitHubMemberConnections;
    };

export type WorkspaceGitHubSettingsProps = {
  content: WorkspaceGitHubSettingsContent;
  /** Workspace Owner and Admin. Members see the status without buttons. */
  canManage: boolean;
  webhookControls?: ReactNode;
  /** The App's callback and webhook addresses, shown inside the Create GitHub App step. */
  appAddresses?: ReactNode;
  /** Personal account by default. */
  accountType: GitHubAppAccountType;
  onAccountTypeChange?: (accountType: GitHubAppAccountType) => void;
  /** Organization that will own the App. Kept while Personal account is chosen. */
  organization: string;
  onOrganizationChange?: (organization: string) => void;
  /** Why the organization name was refused, shown under the field. */
  organizationError?: string;
  /** The step waiting for the user to finish in GitHub. */
  waitingFor?: GitHubSetupStep;
  /** The reason GitHub returned for a failed step. */
  error?: { step: GitHubSetupStep; message: string };
  /** Create GitHub App, and Try again after it failed. */
  onCreateApp?: () => void;
  /** Opens the App settings on GitHub. */
  onEditApp?: () => void;
  /** Install on GitHub, Install on another account, and Try again after installing failed. */
  onInstall?: () => void;
  checkingRequests?: boolean;
  onCheckRequests?: () => void;
  onConfigureInstallation?: (installationId: string) => void;
  /** Stops waiting for GitHub. */
  onCancel?: () => void;
};

/** Workspace settings › GitHub. Creates and installs the workspace's GitHub App (GH-01~GH-04). */
export function WorkspaceGitHubSettings({
  content,
  canManage,
  webhookControls,
  appAddresses,
  accountType,
  onAccountTypeChange,
  organization,
  onOrganizationChange,
  organizationError,
  waitingFor,
  error,
  onCreateApp,
  onEditApp,
  onInstall,
  checkingRequests,
  onCheckRequests,
  onConfigureInstallation,
  onCancel,
}: WorkspaceGitHubSettingsProps) {
  if (content.state === "loading") {
    return <GitHubSettingsSkeleton cards={3} />;
  }
  if (content.state === "error") {
    return <GitHubSettingsLoadError onRetry={content.onRetry} />;
  }
  const { app, installations, delivery, members } = content;
  const installed = installations.length > 0;
  const requests: (GitHubAccount | null)[] =
    app && canManage
      ? (content.installationRequests ?? []).filter(
          ({ login }) =>
            !installations.some(
              ({ account }) =>
                account.login.toLowerCase() === login.toLowerCase(),
            ),
        )
      : [];
  if (
    app &&
    canManage &&
    content.installationRequested &&
    !content.installationRequests
  )
    requests.push(null);
  const pending = requests.length > 0;
  const deliveryControls = installed && canManage && webhookControls;

  return (
    <div
      data-slot="workspace-github-settings"
      // token-check-ignore-next-line: Leave room for the first card's 1px ring inside the scroll area.
      className="flex min-w-0 flex-col gap-4 pt-px"
    >
      <SetupStep
        number={1}
        title="Create GitHub App"
        done={app !== null}
        status={app && <Badge variant="green">App created</Badge>}
        description={
          app
            ? undefined
            : canManage
              ? "Work System connects to GitHub through an App that your GitHub account or organization owns."
              : "Ask a workspace admin to set up GitHub."
        }
      >
        {app ? (
          <CreatedApp
            name={app.name}
            canManage={canManage}
            onEdit={onEditApp}
          />
        ) : (
          canManage && (
            <CreateAppForm
              accountType={accountType}
              onAccountTypeChange={onAccountTypeChange}
              organization={organization}
              onOrganizationChange={onOrganizationChange}
              organizationError={organizationError}
              waiting={waitingFor === "create-app"}
              error={error?.step === "create-app" ? error.message : undefined}
              onCreate={onCreateApp}
              onCancel={onCancel}
            />
          )
        )}
        {appAddresses}
      </SetupStep>
      <SetupStep
        number={2}
        title="Install on GitHub"
        disabled={app === null}
        done={installed}
        status={
          installed ? (
            <Badge variant="green" className="max-w-full">
              <span className="truncate">{installedStatus(installations)}</span>
            </Badge>
          ) : (
            pending && (
              <Badge role="status" variant="secondary">
                Waiting for approval
              </Badge>
            )
          )
        }
        description={
          !installed && !pending
            ? "Install it on your GitHub account or organization and choose All repositories so every repository can be connected to a project."
            : installations.some((item) => item.repositories !== "all")
              ? "Only selected repositories can be used. Choose All repositories on GitHub to use every repository."
              : undefined
        }
      >
        {app && (
          <Installations
            installations={installations}
            requests={requests}
            checkingRequests={checkingRequests}
            onCheckRequests={onCheckRequests}
            canManage={canManage}
            waiting={waitingFor === "install"}
            error={error?.step === "install" ? error.message : undefined}
            onInstall={onInstall}
            onConfigure={onConfigureInstallation}
            onCancel={onCancel}
          />
        )}
      </SetupStep>
      <SetupStep
        number={3}
        title="Receive changes"
        disabled={!installed}
        done={installed && delivery === "webhooks"}
        status={
          installed && (
            <GitHubDeliveryStatus
              verified={delivery === "webhooks"}
              waiting={
                !!content.webhookUrl && !!content.webhookSecretConfigured
              }
            />
          )
        }
        description={
          installed &&
          canManage &&
          delivery === "polling" &&
          content.webhookUrl === null
            ? "Set the server's Public URL to receive changes through webhooks."
            : "Pull requests, reviews, and pushes on GitHub show up in Work System."
        }
      >
        {deliveryControls}
      </SetupStep>
      {app && <MemberConnections members={members} />}
    </div>
  );
}

function installedStatus(installations: GitHubInstallation[]) {
  const [first] = installations;
  if (installations.length === 1 && first) {
    return `Installed on ${first.account.login}`;
  }
  return `Installed on ${installations.length} accounts`;
}

type SetupStepProps = {
  number: number;
  title: string;
  description?: string;
  /** Current state of this step, including delivery that is still pending. */
  status?: ReactNode;
  done?: boolean;
  /** The step waits for an earlier step. */
  disabled?: boolean;
  children?: ReactNode;
};

function SetupStep({
  number,
  title,
  description,
  status,
  done = false,
  disabled = false,
  children,
}: SetupStepProps) {
  const titleId = useId();
  return (
    <section
      data-slot="github-setup-step"
      aria-labelledby={titleId}
      aria-disabled={disabled || undefined}
      className={cn("min-w-0 shrink-0", disabled && "opacity-50")}
    >
      <Card size="sm" className="gap-0 py-0">
        <header className="flex items-start gap-2 p-3">
          <StepMarker number={number} done={done} />
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <h3 id={titleId} className="text-sm font-medium text-foreground">
              {title}
            </h3>
            {status}
          </div>
        </header>
        {(description || children) && (
          <div className="flex min-w-0 flex-col gap-3 border-t p-3 has-[>[data-slot=github-app]]:pt-2">
            {description && (
              <p className="text-caption/5 tracking-normal text-muted-foreground">
                {description}
              </p>
            )}
            {children}
          </div>
        )}
      </Card>
    </section>
  );
}

function StepMarker({ number, done }: { number: number; done: boolean }) {
  if (done) {
    return (
      <CircleCheckIcon
        aria-label="Done"
        className="size-5 shrink-0 text-success-foreground"
      />
    );
  }
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
      {number}
    </span>
  );
}

type CreateAppFormProps = {
  accountType: GitHubAppAccountType;
  onAccountTypeChange?: (accountType: GitHubAppAccountType) => void;
  organization: string;
  onOrganizationChange?: (organization: string) => void;
  organizationError?: string;
  waiting: boolean;
  error?: string;
  onCreate?: () => void;
  onCancel?: () => void;
};

const accountTypes: { value: GitHubAppAccountType; label: string }[] = [
  { value: "personal", label: "Personal account" },
  { value: "organization", label: "Organization" },
];

function CreateAppForm({
  accountType,
  onAccountTypeChange,
  organization,
  onOrganizationChange,
  organizationError,
  waiting,
  error,
  onCreate,
  onCancel,
}: CreateAppFormProps) {
  const id = useId();
  const inputId = useId();
  const ready = accountType === "personal" || organization.trim() !== "";
  return (
    <div data-slot="create-github-app" className="flex flex-col gap-4">
      <Field data-disabled={waiting || undefined}>
        <FieldLabel id={id}>Account type</FieldLabel>
        <RadioGroup
          aria-labelledby={id}
          value={accountType}
          disabled={waiting}
          onValueChange={(value: GitHubAppAccountType) =>
            onAccountTypeChange?.(value)
          }
        >
          {accountTypes.map((option) => (
            <Field key={option.value} orientation="horizontal">
              <RadioGroupItem
                value={option.value}
                id={`${id}-${option.value}`}
              />
              <FieldContent>
                <FieldLabel
                  className="font-normal"
                  htmlFor={`${id}-${option.value}`}
                >
                  {option.label}
                </FieldLabel>
              </FieldContent>
            </Field>
          ))}
        </RadioGroup>
      </Field>
      {accountType === "organization" && (
        <Field data-disabled={waiting || undefined}>
          <FieldLabel htmlFor={inputId}>Organization name</FieldLabel>
          <Input
            id={inputId}
            value={organization}
            disabled={waiting}
            required
            placeholder="teamname"
            aria-invalid={organizationError ? true : undefined}
            aria-describedby={
              organizationError ? `${inputId}-error` : undefined
            }
            onChange={(event) => onOrganizationChange?.(event.target.value)}
          />
          {organizationError && (
            <FieldError id={`${inputId}-error`}>{organizationError}</FieldError>
          )}
        </Field>
      )}
      <StepAction
        waiting={waiting}
        error={error}
        canRun={ready}
        onRun={onCreate}
        onCancel={onCancel}
      >
        <Button className="self-start" disabled={!ready} onClick={onCreate}>
          Create GitHub App
        </Button>
      </StepAction>
    </div>
  );
}

type StepActionProps = {
  waiting: boolean;
  error?: string;
  /** False while the step's input is incomplete. */
  canRun?: boolean;
  /** Runs the step again from the error Alert. */
  onRun?: () => void;
  onCancel?: () => void;
  /** The button that starts the step. */
  children: ReactNode;
};

/** The button of a step, or what replaces it while waiting and after a failure. */
function StepAction({
  waiting,
  error,
  canRun = true,
  onRun,
  onCancel,
  children,
}: StepActionProps) {
  const [retrying, setRetrying] = useState(false);
  if (waiting) {
    return (
      <WaitingForGitHub
        retrying={retrying}
        onCancel={() => {
          setRetrying(false);
          onCancel?.();
        }}
      />
    );
  }
  if (error) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon />
        <AlertTitle className="wrap-anywhere">{error}</AlertTitle>
        <AlertDescription className="mt-2 text-foreground">
          <RetryButton
            size="sm"
            disabled={!canRun}
            onClick={() => {
              setRetrying(true);
              onRun?.();
            }}
          />
        </AlertDescription>
      </Alert>
    );
  }
  return children;
}

function GitHubLink({
  children,
  onClick,
}: {
  children: string;
  onClick?: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-mr-2 ml-auto text-muted-foreground"
      onClick={onClick}
    >
      {children}
      <ExternalLinkIcon data-icon="inline-end" />
    </Button>
  );
}

function CreatedApp({
  name,
  canManage,
  onEdit,
}: {
  name: string;
  canManage: boolean;
  onEdit?: () => void;
}) {
  const id = useId();
  const input = useReadOnlyTextInput(name);
  return (
    <div data-slot="github-app" className="flex min-w-0 flex-col gap-1">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
        <FieldLabel htmlFor={id} className="leading-5">
          App name
        </FieldLabel>
        {canManage && <GitHubLink onClick={onEdit}>Edit on GitHub</GitHubLink>}
      </div>
      <Input
        ref={input}
        id={id}
        type="text"
        value={name}
        readOnly
        className="font-sans text-sm leading-5 font-normal text-foreground"
      />
    </div>
  );
}

type InstallationsProps = {
  installations: GitHubInstallation[];
  requests: (GitHubAccount | null)[];
  checkingRequests?: boolean;
  onCheckRequests?: () => void;
  canManage: boolean;
  waiting: boolean;
  error?: string;
  onInstall?: () => void;
  onConfigure?: (installationId: string) => void;
  onCancel?: () => void;
};

function Installations({
  installations,
  requests,
  checkingRequests,
  onCheckRequests,
  canManage,
  waiting,
  error,
  onInstall,
  onConfigure,
  onCancel,
}: InstallationsProps) {
  const requestsId = useId();
  const hasAccounts = installations.length > 0 || requests.length > 0;
  const multipleRequests = requests.length > 1;
  const showCheck = canManage && !waiting && !error;
  return (
    <div data-slot="github-installations" className="flex flex-col gap-2">
      {installations.length > 0 && (
        <ItemGroup>
          {installations.map((installation) => (
            <Item
              key={installation.id}
              role="listitem"
              className="border-0 p-0"
              size="xs"
            >
              <ItemMedia className="self-center! translate-y-0!">
                <GitHubAccountAvatar account={installation.account} size="sm" />
              </ItemMedia>
              <ItemContent className="min-w-0 basis-32">
                <ItemTitle className="block w-full line-clamp-none wrap-anywhere">
                  {installation.account.login}
                </ItemTitle>
                <ItemDescription>
                  {installation.repositories === "all"
                    ? "All repositories"
                    : installation.repositories === 1
                      ? "1 repository"
                      : `${installation.repositories} repositories`}
                </ItemDescription>
              </ItemContent>
              {canManage && (
                <ItemActions className="ml-auto">
                  <GitHubLink onClick={() => onConfigure?.(installation.id)}>
                    Configure on GitHub
                  </GitHubLink>
                </ItemActions>
              )}
            </Item>
          ))}
        </ItemGroup>
      )}
      {requests.length > 0 && (
        // biome-ignore lint/a11y/useSemanticElements: This group associates a list of requests with its shared action.
        <div
          data-slot="approval-requests"
          role="group"
          aria-label="Waiting for approval"
          className="@container"
        >
          <div className="flex min-w-0 flex-col items-start gap-2 @lg:flex-row @lg:items-center">
            <ItemGroup
              id={requestsId}
              className={cn(
                "min-w-0",
                multipleRequests && showCheck && "@lg:border-e @lg:pe-2",
              )}
            >
              {requests.map((account) => (
                <Item
                  key={`request-${account?.login ?? ""}`}
                  role="listitem"
                  className="border-0 p-0"
                  size="xs"
                >
                  <ItemMedia className="self-center! translate-y-0!">
                    {account ? (
                      <GitHubAccountAvatar account={account} size="sm" />
                    ) : (
                      <span className="flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground">
                        <ClockIcon className="size-3.5" aria-hidden />
                      </span>
                    )}
                  </ItemMedia>
                  <ItemContent className="min-w-0 basis-32">
                    <ItemTitle className="block w-full line-clamp-none wrap-anywhere">
                      {account?.login ?? "Installation requested"}
                    </ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      An organization owner must approve the installation on
                      GitHub
                    </ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
            {showCheck && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={multipleRequests ? "@max-lg:w-full" : "@max-lg:ms-8"}
                aria-controls={requestsId}
                aria-busy={checkingRequests}
                disabled={checkingRequests}
                onClick={onCheckRequests}
              >
                {checkingRequests ? (
                  <Spinner
                    className="size-3.5"
                    data-icon="inline-start"
                    aria-hidden
                  />
                ) : (
                  <RefreshCwIcon data-icon="inline-start" aria-hidden />
                )}
                Check status
              </Button>
            )}
          </div>
        </div>
      )}
      {canManage && (
        <StepAction
          waiting={waiting}
          error={error}
          onRun={onInstall}
          onCancel={onCancel}
        >
          {hasAccounts ? (
            <div className="mt-1.5 mb-1 flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2 pl-1"
                onClick={onInstall}
              >
                <PlusIcon />
                Install on another account
              </Button>
            </div>
          ) : (
            <Button className="self-start" onClick={onInstall}>
              Install on GitHub
            </Button>
          )}
        </StepAction>
      )}
    </div>
  );
}

function MemberConnections({ members }: { members: GitHubMemberConnections }) {
  const titleId = useId();
  return (
    <section
      data-slot="github-member-connections"
      aria-labelledby={titleId}
      className="flex flex-col gap-4 border-t pt-5"
    >
      <div className="flex flex-col gap-1">
        <h3 id={titleId} className="text-base font-medium">
          {members.connected} of {members.total} members have connected GitHub
        </h3>
        <p className="text-caption/5 tracking-normal text-muted-foreground">
          Members connect their own account in Account settings.
        </p>
      </div>
      {members.notConnected.length > 0 && (
        <ItemGroup aria-label="Not connected yet">
          {members.notConnected.map((person) => (
            <Item key={person.name} role="listitem" size="xs" className="px-0">
              <ItemMedia>
                <PersonAvatar person={person} size="sm" />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="block w-full line-clamp-none wrap-anywhere">
                  {person.name}
                </ItemTitle>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      )}
    </section>
  );
}
