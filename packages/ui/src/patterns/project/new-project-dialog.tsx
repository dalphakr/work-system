import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@work-system/ui/components/ui/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { InputGroupAddon } from "@work-system/ui/components/ui/input-group";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import {
  type GitHubAccount,
  GitHubAccountAvatar,
} from "@work-system/ui/patterns/github/github-parts";
import {
  CircleAlertIcon,
  ExternalLinkIcon,
  LinkIcon,
  SettingsIcon,
} from "lucide-react";
import { useId } from "react";
import { MembersCombobox, type ProjectMemberOption } from "./members-combobox";
import { suggestRepositoryName } from "./new-project-defaults";

export type ProjectVisibility = "public" | "private";

/** Existing repository or New repository (PJ-03). */
export type NewProjectSource = "existing" | "new";

export type NewProjectRepository = {
  /** `{owner}/{repo}` */
  fullName: string;
  /**
   * Already connected to a project, so it can't be picked (PJ-01). The project
   * isn't named, since it may be private (PJ-03).
   */
  connected?: boolean;
  /** @deprecated Use `connected`. Still marks the row connected, without the name. */
  connectedProject?: string;
};

/** The values of PJ-04. The caller applies their defaults. */
export type NewProjectValues = {
  source: NewProjectSource;
  /** Existing repository, `{owner}/{repo}`. */
  repository: string | null;
  /** Login of the account that will own a new repository. */
  owner: string | null;
  /** Editable suggestion. Clearing it uses the same default as the placeholder. */
  repositoryName: string;
  name: string;
  identifier: string;
  visibility: ProjectVisibility;
  memberIds: string[];
};

export type NewProjectFieldErrors = {
  repositoryName?: "invalid";
  /** The picked repository got connected to another project. */
  repositoryConnected?: boolean;
  /** @deprecated Use `repositoryConnected`. Still shows the error, without the name. */
  repositoryConnectedTo?: string;
  /** `taken` is used by another project, `invalid` breaks the PJ-04 rule. */
  identifier?: "taken" | "invalid";
};

/**
 * What the server was doing when creating failed (PJ-03, PJ-06 1~3). Repository
 * access that fails afterwards leaves the project made (PJ-20).
 */
export type NewProjectStep =
  | "create-repository"
  | "save-default-branch"
  | "create-channel"
  | "add-members"
  /** @deprecated Repository access no longer fails creating a project (PJ-06, PJ-20). */
  | "grant-access";

const STEP_FAILURES: Record<NewProjectStep, string> = {
  "create-repository": "Couldn't create the repository",
  "save-default-branch": "Couldn't read the default branch",
  "create-channel": "Couldn't create the default channel",
  "add-members": "Couldn't add members",
  "grant-access": "Couldn't give members access to the repository",
};

export type NewProjectDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * `no-app` while the workspace has no installed GitHub App (GH-09),
   * `not-connected` while the creator hasn't connected GitHub (GH-07).
   * `loading` while the GitHub status is being read.
   */
  github: "ready" | "no-app" | "not-connected" | "loading";
  /** Workspace Owner and Admin can open Workspace settings to set up GitHub. */
  canManageWorkspace: boolean;
  workspaceName: string;
  values: NewProjectValues;
  /** Send only edits so generated values never become overrides. */
  onValuesChange?: (changes: Partial<NewProjectValues>) => void;
  /** Repositories the creator can connect. Null while they load. */
  repositories: NewProjectRepository[] | null;
  /** Accounts the App is installed on. A new repository goes to one of them. */
  owners: GitHubAccount[];
  /** Workspace members who connected GitHub. */
  memberOptions: ProjectMemberOption[];
  /** The creator is always a member (PJ-04). */
  creatorId: string;
  errors?: NewProjectFieldErrors;
  checkingIdentifier?: boolean;
  creating?: boolean;
  /** The step that failed and the reason. The values stay. */
  failure?: { step: NewProjectStep; reason: string };
  onCreate?: () => void;
  onCancel?: () => void;
  onConnectGitHub?: () => void;
  onOpenWorkspaceSettings?: () => void;
  /**
   * Opens the installation on GitHub to change which repositories the App can
   * reach. Leave it out when the installation address is unknown: the button hides.
   */
  onConfigureRepositories?: () => void;
};

/** New project Dialog (PJ-03~PJ-06). Same frame as the Create a channel Dialog of 01. */
export function NewProjectDialog({
  open,
  onOpenChange,
  github,
  canManageWorkspace,
  workspaceName,
  values,
  onValuesChange: update,
  repositories,
  owners,
  memberOptions,
  creatorId,
  errors,
  checkingIdentifier = false,
  creating = false,
  failure,
  onCreate,
  onCancel,
  onConnectGitHub,
  onOpenWorkspaceSettings,
  onConfigureRepositories,
}: NewProjectDialogProps) {
  const ids = {
    repository: useId(),
    owner: useId(),
    repositoryName: useId(),
    name: useId(),
    identifier: useId(),
    members: useId(),
  };
  const repositoryConnected =
    errors?.repositoryConnected === true ||
    errors?.repositoryConnectedTo !== undefined;
  const selectedOwner = owners.find((item) => item.login === values.owner);
  const repositoryPicked =
    values.source === "existing"
      ? repositories?.some((item) => item.fullName === values.repository) &&
        !repositoryConnected
      : !!selectedOwner && !errors?.repositoryName;
  const canCreate =
    github === "ready" &&
    repositoryPicked &&
    values.name.trim() !== "" &&
    values.identifier.trim() !== "" &&
    !errors?.identifier &&
    !checkingIdentifier &&
    !creating;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="new-project-dialog"
        className="max-h-11/12 sm:max-w-120"
      >
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
        </DialogHeader>
        {github === "ready" ? (
          <DialogBody className="min-h-0 overflow-y-auto">
            {failure && (
              <Alert variant="destructive">
                <CircleAlertIcon />
                <AlertTitle>{STEP_FAILURES[failure.step]}</AlertTitle>
                <AlertDescription>{failure.reason}</AlertDescription>
              </Alert>
            )}
            <fieldset
              disabled={creating}
              className="flex min-w-0 shrink-0 flex-col gap-4"
            >
              <Tabs
                value={values.source}
                onValueChange={(source: NewProjectSource) =>
                  update?.({ source })
                }
              >
                <TabsList aria-label="Repository source" className="w-full">
                  <TabsTrigger value="existing">
                    Existing repository
                  </TabsTrigger>
                  <TabsTrigger value="new" disabled={!owners.length}>
                    New repository
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              {values.source === "existing" && (
                <Field data-invalid={repositoryConnected || undefined}>
                  <FieldLabel htmlFor={ids.repository}>Repository</FieldLabel>
                  <Combobox
                    items={
                      repositories?.map((repository) => repository.fullName) ??
                      []
                    }
                    value={values.repository}
                    onValueChange={(repository: string | null) =>
                      update?.({ repository })
                    }
                  >
                    <ComboboxInput
                      id={ids.repository}
                      placeholder="Search repositories"
                      showTrigger={repositories !== null}
                      aria-invalid={repositoryConnected || undefined}
                    >
                      {repositories === null && (
                        <InputGroupAddon align="inline-end">
                          <Spinner />
                        </InputGroupAddon>
                      )}
                    </ComboboxInput>
                    <ComboboxContent>
                      <ComboboxEmpty>
                        <div className="flex flex-col items-center gap-1">
                          No repositories found
                          {onConfigureRepositories && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={onConfigureRepositories}
                            >
                              Configure on GitHub
                              <ExternalLinkIcon />
                            </Button>
                          )}
                        </div>
                      </ComboboxEmpty>
                      <ComboboxList>
                        {(fullName: string) => {
                          const repository = repositories?.find(
                            (repository) => repository.fullName === fullName,
                          );
                          const connected =
                            repository?.connected === true ||
                            repository?.connectedProject !== undefined;
                          return (
                            <ComboboxItem
                              key={fullName}
                              value={fullName}
                              disabled={connected}
                            >
                              <span className="min-w-0 flex-1 truncate">
                                {fullName}
                              </span>
                              {connected && (
                                <span className="shrink-0 text-xs text-muted-foreground">
                                  Already connected to a project
                                </span>
                              )}
                            </ComboboxItem>
                          );
                        }}
                      </ComboboxList>
                    </ComboboxContent>
                  </Combobox>
                  {repositoryConnected && (
                    <FieldError>
                      This repository is already connected to another project
                    </FieldError>
                  )}
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor={ids.name}>Project name</FieldLabel>
                <Input
                  id={ids.name}
                  value={values.name}
                  maxLength={50}
                  onChange={(event) => update?.({ name: event.target.value })}
                />
              </Field>
              {values.source === "new" && (
                <div className="flex gap-2">
                  <Field className="w-40 min-w-0 shrink-0">
                    <FieldLabel htmlFor={ids.owner}>Owner</FieldLabel>
                    <Select
                      value={values.owner}
                      onValueChange={(owner: string | null) =>
                        update?.({ owner })
                      }
                    >
                      <SelectTrigger id={ids.owner} className="w-full">
                        <SelectValue
                          className="min-w-0"
                          placeholder="Select an owner"
                        >
                          {selectedOwner && (
                            <>
                              <GitHubAccountAvatar
                                account={selectedOwner}
                                size="xs"
                                aria-hidden
                              />
                              <span className="truncate">
                                {selectedOwner.login}
                              </span>
                            </>
                          )}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {owners.map((owner) => (
                            <SelectItem key={owner.login} value={owner.login}>
                              <GitHubAccountAvatar account={owner} size="xs" />
                              {owner.login}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field
                    className="min-w-0 flex-1"
                    data-invalid={!!errors?.repositoryName || undefined}
                  >
                    <FieldLabel htmlFor={ids.repositoryName}>
                      Repository name
                    </FieldLabel>
                    <Input
                      id={ids.repositoryName}
                      value={values.repositoryName}
                      maxLength={100}
                      placeholder={
                        values.repositoryName
                          ? undefined
                          : suggestRepositoryName(values.name)
                      }
                      aria-invalid={!!errors?.repositoryName || undefined}
                      aria-describedby={
                        errors?.repositoryName
                          ? `${ids.repositoryName}-error`
                          : undefined
                      }
                      onChange={(event) =>
                        update?.({ repositoryName: event.target.value })
                      }
                    />
                    {errors?.repositoryName && (
                      <FieldError id={`${ids.repositoryName}-error`}>
                        Use English letters, numbers, hyphens, underscores or
                        periods. Don't start with a period.
                      </FieldError>
                    )}
                  </Field>
                </div>
              )}
              <Field
                data-invalid={errors?.identifier !== undefined || undefined}
              >
                <FieldLabel htmlFor={ids.identifier}>Identifier</FieldLabel>
                <Input
                  id={ids.identifier}
                  value={values.identifier}
                  maxLength={10}
                  aria-invalid={errors?.identifier !== undefined || undefined}
                  aria-describedby={`${ids.identifier}-hint`}
                  onChange={(event) =>
                    update?.({ identifier: event.target.value.toUpperCase() })
                  }
                />
                {errors?.identifier ? (
                  <FieldError id={`${ids.identifier}-hint`}>
                    {errors.identifier === "taken"
                      ? "This identifier is already in use"
                      : "Use 2 to 10 capital letters or numbers, starting with a letter"}
                  </FieldError>
                ) : (
                  <FieldDescription id={`${ids.identifier}-hint`}>
                    Used in issue IDs like {values.identifier.trim() || "PRA"}
                    -001. Can't be changed later.
                  </FieldDescription>
                )}
              </Field>
              <VisibilityField
                workspaceName={workspaceName}
                value={values.visibility}
                onValueChange={(visibility) => update?.({ visibility })}
              />
              <MembersField
                inputId={ids.members}
                options={memberOptions}
                creatorId={creatorId}
                value={values.memberIds}
                onValueChange={(memberIds) => update?.({ memberIds })}
              />
            </fieldset>
          </DialogBody>
        ) : github === "loading" ? (
          <DialogBody>
            <Empty data-slot="github-loading" aria-busy="true">
              <EmptyHeader>
                <Spinner />
                <EmptyTitle>Checking GitHub</EmptyTitle>
              </EmptyHeader>
            </Empty>
          </DialogBody>
        ) : (
          <DialogBody>
            <GitHubNotReady
              github={github}
              canManageWorkspace={canManageWorkspace}
              onConnectGitHub={onConnectGitHub}
              onOpenWorkspaceSettings={onOpenWorkspaceSettings}
            />
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          {github === "ready" && (
            <Button disabled={!canCreate} onClick={onCreate}>
              {creating ? (
                <>
                  <Spinner />
                  Creating
                </>
              ) : (
                "Create project"
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type VisibilityFieldProps = {
  workspaceName: string;
  value: ProjectVisibility;
  onValueChange?: (visibility: ProjectVisibility) => void;
  /** Shows only the current visibility, for people who can't change it (PJ-11). */
  readOnly?: boolean;
};

/** The Visibility Radio Group of New project and Project settings (PJ-07). */
export function VisibilityField({
  workspaceName,
  value,
  onValueChange,
  readOnly = false,
}: VisibilityFieldProps) {
  const id = useId();
  const options: ReadonlyArray<{
    value: ProjectVisibility;
    label: string;
    description: string;
  }> = [
    {
      value: "public",
      label: "Public",
      description: `Anyone in ${workspaceName} can find and join. Everyone gets access to the repository.`,
    },
    {
      value: "private",
      label: "Private",
      description: "Only invited members can see it and access the repository.",
    },
  ];
  const current = options.find((option) => option.value === value);
  if (readOnly && current) {
    return (
      <Field data-slot="visibility-field">
        <FieldLabel>Visibility</FieldLabel>
        <span className="text-sm">{current.label}</span>
        <FieldDescription>{current.description}</FieldDescription>
      </Field>
    );
  }
  return (
    <Field data-slot="visibility-field">
      <FieldLabel id={id}>Visibility</FieldLabel>
      <RadioGroup
        aria-labelledby={id}
        value={value}
        onValueChange={(visibility: ProjectVisibility) =>
          onValueChange?.(visibility)
        }
      >
        {options.map((option) => (
          <Field key={option.value} orientation="horizontal">
            <RadioGroupItem value={option.value} id={`${id}-${option.value}`} />
            <FieldContent>
              <FieldLabel htmlFor={`${id}-${option.value}`}>
                {option.label}
              </FieldLabel>
              <FieldDescription>{option.description}</FieldDescription>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
    </Field>
  );
}

type MembersFieldProps = {
  inputId: string;
  options: ProjectMemberOption[];
  creatorId: string;
  value: string[];
  onValueChange: (memberIds: string[]) => void;
};

function MembersField({
  inputId,
  options,
  creatorId,
  value,
  onValueChange,
}: MembersFieldProps) {
  const available = options.filter(
    (option) => option.unavailable === undefined,
  );
  const allSelected = available.every((option) => value.includes(option.id));
  return (
    <Field data-slot="members-field">
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={inputId}>Members</FieldLabel>
        <Button
          variant="ghost"
          size="xs"
          disabled={allSelected}
          onClick={() => onValueChange(available.map((option) => option.id))}
        >
          Select all
        </Button>
      </div>
      <MembersCombobox
        inputId={inputId}
        options={options}
        value={value}
        onValueChange={onValueChange}
        lockedId={creatorId}
      />
    </Field>
  );
}

function GitHubNotReady({
  github,
  canManageWorkspace,
  onConnectGitHub,
  onOpenWorkspaceSettings,
}: {
  github: "no-app" | "not-connected";
  canManageWorkspace: boolean;
  onConnectGitHub?: () => void;
  onOpenWorkspaceSettings?: () => void;
}) {
  if (github === "not-connected") {
    return (
      <Empty data-slot="github-not-ready">
        <EmptyHeader>
          <EmptyTitle>Connect your GitHub account</EmptyTitle>
          <EmptyDescription>
            Pull requests, reviews, and comments are posted under your GitHub
            account.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" onClick={onConnectGitHub}>
            <LinkIcon data-icon="inline-start" />
            Connect GitHub
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <Empty data-slot="github-not-ready">
      <EmptyHeader>
        <EmptyTitle>
          {canManageWorkspace
            ? "Set up GitHub first"
            : "Ask a workspace admin to set up GitHub"}
        </EmptyTitle>
        <EmptyDescription>
          Each project connects to a repository through the workspace's GitHub
          App.
        </EmptyDescription>
      </EmptyHeader>
      {canManageWorkspace && (
        <EmptyContent>
          <Button variant="outline" onClick={onOpenWorkspaceSettings}>
            <SettingsIcon data-icon="inline-start" />
            Open workspace settings
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}
