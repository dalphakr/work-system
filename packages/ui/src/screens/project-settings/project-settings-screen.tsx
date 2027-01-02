import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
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
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { useDeviceFileLabels } from "@work-system/ui/patterns/files/device-labels";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import type { ProjectRole } from "@work-system/ui/patterns/project/browse-projects-dialog";
import { ProjectMemberAvatar } from "@work-system/ui/patterns/project/members-combobox";
import {
  type ProjectVisibility,
  VisibilityField,
} from "@work-system/ui/patterns/project/new-project-dialog";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import {
  CircleAlertIcon,
  EllipsisVerticalIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  GitBranchIcon,
  PlusIcon,
  TriangleAlertIcon,
  UserMinusIcon,
} from "lucide-react";
import { type ReactNode, useId } from "react";

export type ProjectSettingsProject = {
  name: string;
  identifier: string;
  /** `{owner}/{repo}` */
  repository: string;
  visibility: ProjectVisibility;
  archived: boolean;
  /** The viewer's role, or null in a public project the viewer hasn't joined. */
  role: ProjectRole | null;
  /** Unknown while checking or when GitHub can't be reached. False is GH-09. */
  repositoryAccessible: boolean | null;
};

/**
 * Repository access of a member (PJ-10). Until it's granted the member waits
 * to take part (PJ-20).
 * - pending: GitHub waits for the member to accept the invitation
 * - failed: granting failed and the server retries every 10 minutes
 * - unlinked: no repository grant is recorded for this member
 */
export type RepositoryAccess =
  | "granted"
  | "pending"
  | "failed"
  | "unlinked"
  | "revoke"
  | "retained";

export type ProjectSettingsMember = {
  kind?: "person";
  id: string;
  person: ThreadPerson;
  githubLogin: string | null;
  deactivated?: boolean;
  role: ProjectRole;
  access: RepositoryAccess;
  /** The viewer's own row. Only the viewer can accept their invitation. */
  isViewer?: boolean;
  retryingAccess?: boolean;
  accessError?: string;
};

export type ProjectSettingsAgent = {
  kind: "agent";
  id: string;
  alias: string;
  role: "admin" | "member";
};

type ProjectSettingsEntry = ProjectSettingsMember | ProjectSettingsAgent;

type ProjectAgents = {
  members: ProjectSettingsAgent[];
  canInvite: boolean;
  pendingId?: string;
  roleError?: { id: string; message: string };
  loadError?: { retrying: boolean; onRetry: () => void };
};

export type GitHubPermission =
  | "read"
  | "triage"
  | "write"
  | "maintain"
  | "admin";

/**
 * Someone out of the project who can still reach the repository after Work
 * System took back its grant (PJ-10 2): through the organization, or with the
 * direct permission they had before.
 */
export type ProjectRemainingAccess = {
  id: string;
  person: ThreadPerson;
  access: "organization" | GitHubPermission;
};

/** The project's folder on this device (LF-01). */
export type ProjectLocalFolder =
  | { state: "loading" }
  | { state: "error" }
  | { state: "runtime-disconnected" }
  | { state: "unlinked" }
  | { state: "linked"; path: string; branch: string }
  /** The linked path is gone or no longer a Git working folder (LF-06). */
  | { state: "not-found"; path: string };

export type ProjectSettingsContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void; retrying?: boolean }
  /** A private project the viewer isn't in, or one that doesn't exist (P-09). */
  | { state: "no-access" }
  | {
      state: "ready";
      project: ProjectSettingsProject;
      members: ProjectSettingsMember[];
      agents?: ProjectAgents;
      localFolder?: ProjectLocalFolder;
      repositoryNotice?: ReactNode;
      repositoryError?: { retrying: boolean; onRetry: () => void };
      /** Shown to project admins and the owner only. */
      remainingAccess?: ProjectRemainingAccess[];
    };

export type ProjectSettingsScreenProps = {
  /** wide: main and split tabs. narrow: floating tab and widths under 710. */
  layout?: "wide" | "narrow";
  /** Tab Header of the shell. Leave it out in a floating tab. */
  header?: ReactNode;
  content: ProjectSettingsContent;
  workspaceName: string;
  /** The Project name Input. Save is active once it differs from the name. */
  nameDraft: string;
  onNameDraftChange?: (name: string) => void;
  onSaveName?: () => void;
  savingName?: boolean;
  nameError?: string;
  /** Opens the Make private or Make public Alert Dialog (PJ-15). */
  onVisibilityChange?: (visibility: ProjectVisibility) => void;
  onOpenRepository?: () => void;
  onOpenWorkspaceSettings?: () => void;
  onJoin?: () => void;
  joining?: boolean;
  onAddMembers?: () => void;
  onRoleChange?: (
    member: ProjectSettingsEntry,
    role: "admin" | "member",
  ) => void;
  /** Opens the Remove Alert Dialog. */
  onRemoveMember?: (member: ProjectSettingsEntry) => void;
  onRetryAccess?: (memberId: string) => void;
  onAcceptInvitation?: () => void;
  onRetryFolder?: () => void;
  retryingFolder?: boolean;
  onRevealFolder?: () => void;
  onChangeFolder?: () => void;
  onUnlinkFolder?: () => void;
  onLinkFolder?: () => void;
  /** Leaves a public project right away. A private one opens the Leave Alert Dialog first. */
  onLeave?: () => void;
  /** Opens the Archive Alert Dialog. */
  onArchive?: () => void;
  onUnarchive?: () => void;
  unarchiving?: boolean;
  /** Opens the Delete Alert Dialog. */
  onDelete?: () => void;
};

const ROLE_LABELS: Record<ProjectRole, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

/** Project settings, opened as a tab (03 프로젝트 설정, PJ-11~PJ-17). */
export function ProjectSettingsScreen({
  layout = "wide",
  header,
  content,
  ...props
}: ProjectSettingsScreenProps) {
  return (
    <div
      data-slot="project-settings-screen"
      className="flex size-full min-h-0 flex-col"
    >
      {header}
      <div data-slot="tab-body" className="min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            "mx-auto flex min-h-full w-full max-w-160 flex-col gap-6 py-6",
            layout === "wide" ? "px-6" : "px-4",
          )}
        >
          {content.state === "loading" && <SettingsSkeleton />}
          {content.state === "error" && (
            <SettingsEmpty
              title="Couldn't load project settings."
              description="Check your connection and try again."
              action={
                <RetryButton
                  pending={content.retrying}
                  onClick={content.onRetry}
                />
              }
            />
          )}
          {content.state === "no-access" && (
            <SettingsEmpty title="This page doesn't exist or you don't have access." />
          )}
          {content.state === "ready" && (
            <ReadySettings
              project={content.project}
              members={content.members}
              agents={content.agents}
              localFolder={content.localFolder}
              repositoryNotice={content.repositoryNotice}
              repositoryError={content.repositoryError}
              remainingAccess={content.remainingAccess ?? []}
              {...props}
            />
          )}
        </div>
      </div>
    </div>
  );
}

type ReadySettingsProps = Omit<
  ProjectSettingsScreenProps,
  "layout" | "header" | "content"
> & {
  project: ProjectSettingsProject;
  members: ProjectSettingsMember[];
  agents?: ProjectAgents;
  localFolder?: ProjectLocalFolder;
  repositoryNotice?: ReactNode;
  repositoryError?: { retrying: boolean; onRetry: () => void };
  remainingAccess: ProjectRemainingAccess[];
};

function ReadySettings({
  project,
  members,
  agents,
  localFolder,
  repositoryNotice,
  repositoryError,
  remainingAccess,
  workspaceName,
  nameDraft,
  onNameDraftChange,
  onSaveName,
  savingName,
  nameError,
  onVisibilityChange,
  onOpenRepository,
  onOpenWorkspaceSettings,
  onJoin,
  joining,
  onAddMembers,
  onRoleChange,
  onRemoveMember,
  onRetryAccess,
  onAcceptInvitation,
  onRetryFolder,
  retryingFolder,
  onRevealFolder,
  onChangeFolder,
  onUnlinkFolder,
  onLinkFolder,
  onLeave,
  onArchive,
  onUnarchive,
  unarchiving,
  onDelete,
}: ReadySettingsProps) {
  const isManager = project.role === "owner" || project.role === "admin";
  // Archived projects are read-only (PJ-16).
  const canEdit = isManager && !project.archived;
  const canUseRepository = project.repositoryAccessible === true;
  return (
    <>
      {(project.archived ||
        project.repositoryAccessible === false ||
        project.role === null) && (
        <div className="flex flex-col gap-2">
          {project.archived && (
            <Alert>
              <TriangleAlertIcon />
              <AlertTitle>This project is archived</AlertTitle>
            </Alert>
          )}
          {project.repositoryAccessible === false && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertTitle className="min-w-0 wrap-anywhere">
                GitHub can't access{" "}
                <span className="font-mono text-xs break-all">
                  {project.repository}
                </span>
              </AlertTitle>
              <AlertDescription className="mt-2 flex flex-wrap gap-2 text-foreground">
                <Button
                  variant="outline"
                  size="xs"
                  onClick={onOpenWorkspaceSettings}
                >
                  Open workspace settings
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {project.role === null && (
            <Item variant="outline" size="sm">
              <ItemContent>
                <ItemTitle>{project.name} is public</ItemTitle>
                <ItemDescription>
                  Join to write in its channels and work on its issues.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  onClick={onJoin}
                  aria-busy={joining}
                  disabled={joining || !canUseRepository}
                >
                  {joining && <Spinner aria-hidden />}
                  {joining ? "Joining project…" : "Join project"}
                </Button>
              </ItemActions>
            </Item>
          )}
        </div>
      )}
      <GeneralSection
        project={project}
        canEdit={canEdit}
        workspaceName={workspaceName}
        nameDraft={nameDraft}
        onNameDraftChange={onNameDraftChange}
        onSaveName={onSaveName}
        savingName={savingName}
        nameError={nameError}
        onVisibilityChange={onVisibilityChange}
        onOpenRepository={onOpenRepository}
        repositoryNotice={repositoryNotice}
        repositoryError={repositoryError}
      />
      <MembersSection
        project={project}
        members={members}
        agents={agents}
        remainingAccess={remainingAccess}
        canEdit={canEdit}
        onAddMembers={onAddMembers}
        onRoleChange={onRoleChange}
        onRemoveMember={onRemoveMember}
        onRetryAccess={onRetryAccess}
        onAcceptInvitation={onAcceptInvitation}
      />
      {project.role !== null && localFolder && (
        <LocalFolderSection
          folder={localFolder}
          retrying={retryingFolder}
          onRetry={onRetryFolder}
          onRevealFolder={onRevealFolder}
          onChangeFolder={onChangeFolder}
          onUnlinkFolder={onUnlinkFolder}
          onLinkFolder={onLinkFolder}
        />
      )}
      {project.role !== null && (
        <DangerZone
          role={project.role}
          repositoryUnavailableReason={
            canUseRepository
              ? undefined
              : repositoryError
                ? "Repository access couldn't be checked. Try again under Repository."
                : project.repositoryAccessible === false
                  ? "GitHub can't access this repository."
                  : "Checking repository access…"
          }
          archived={project.archived}
          onLeave={onLeave}
          onArchive={onArchive}
          onUnarchive={onUnarchive}
          unarchiving={unarchiving}
          onDelete={onDelete}
        />
      )}
    </>
  );
}

function SettingsSection({
  title,
  action,
  children,
}: {
  title: string;
  /** A button on the right of the title. */
  action?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-4 border-t pt-6 first:border-t-0 first:pt-0 [&_[data-slot=radio-group]_label]:font-normal"
    >
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
        <h2 id={titleId} className="text-base font-medium">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function GeneralSection({
  project,
  canEdit,
  workspaceName,
  nameDraft,
  onNameDraftChange,
  onSaveName,
  savingName,
  nameError,
  onVisibilityChange,
  onOpenRepository,
  repositoryNotice,
  repositoryError,
}: {
  project: ProjectSettingsProject;
  canEdit: boolean;
  workspaceName: string;
  nameDraft: string;
  onNameDraftChange?: (name: string) => void;
  onSaveName?: () => void;
  savingName?: boolean;
  nameError?: string;
  onVisibilityChange?: (visibility: ProjectVisibility) => void;
  onOpenRepository?: () => void;
  repositoryNotice?: ReactNode;
  repositoryError?: { retrying: boolean; onRetry: () => void };
}) {
  const nameId = useId();
  const repositoryErrorId = useId();
  const nameChanged =
    nameDraft.trim() !== "" && nameDraft.trim() !== project.name;
  return (
    <SettingsSection title="General">
      <Field>
        {canEdit ? (
          <>
            <FieldLabel htmlFor={nameId}>Project name</FieldLabel>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={nameId}
                className="grow basis-40"
                value={nameDraft}
                maxLength={50}
                disabled={savingName}
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? `${nameId}-error` : undefined}
                onChange={(event) => onNameDraftChange?.(event.target.value)}
              />
              <Button
                variant="outline"
                aria-busy={savingName}
                disabled={!nameChanged || savingName}
                onClick={onSaveName}
              >
                {savingName && <Spinner aria-hidden />}
                {savingName ? "Saving…" : "Save"}
              </Button>
            </div>
          </>
        ) : (
          <>
            <FieldTitle>Project name</FieldTitle>
            <span className="text-sm wrap-anywhere">{project.name}</span>
          </>
        )}
        {canEdit && nameError && (
          <FieldError id={`${nameId}-error`}>{nameError}</FieldError>
        )}
      </Field>
      <Field>
        <FieldTitle>Identifier</FieldTitle>
        <span className="text-sm">{project.identifier}</span>
        <FieldDescription className="text-caption/5 tracking-normal">
          Used in issue IDs like {project.identifier}-001. Can't be changed.
        </FieldDescription>
      </Field>
      <Field>
        <FieldTitle>Repository</FieldTitle>
        <div className="flex">
          <Button
            variant="outline"
            className="min-w-0 flex-1 justify-between font-normal"
            title={project.repository}
            onClick={onOpenRepository}
            disabled={project.repositoryAccessible !== true}
            aria-describedby={repositoryError ? repositoryErrorId : undefined}
          >
            <span className="truncate">{project.repository}</span>
            <ExternalLinkIcon />
          </Button>
        </div>
        {repositoryNotice}
        {repositoryError && (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p id={repositoryErrorId} className="text-sm text-destructive">
              Couldn't load the repository.
            </p>
            <RetryButton
              size="sm"
              pending={repositoryError.retrying}
              onClick={repositoryError.onRetry}
            />
          </div>
        )}
      </Field>
      <VisibilityField
        workspaceName={workspaceName}
        value={project.visibility}
        readOnly={!canEdit || project.repositoryAccessible !== true}
        onValueChange={onVisibilityChange}
      />
    </SettingsSection>
  );
}

function MembersSection({
  project,
  members,
  agents,
  remainingAccess,
  canEdit,
  onAddMembers,
  onRoleChange,
  onRemoveMember,
  onRetryAccess,
  onAcceptInvitation,
}: {
  project: ProjectSettingsProject;
  members: ProjectSettingsMember[];
  agents?: ProjectAgents;
  remainingAccess: ProjectRemainingAccess[];
  canEdit: boolean;
  onAddMembers?: () => void;
  onRoleChange?: ProjectSettingsScreenProps["onRoleChange"];
  onRemoveMember?: ProjectSettingsScreenProps["onRemoveMember"];
  onRetryAccess?: (memberId: string) => void;
  onAcceptInvitation?: () => void;
}) {
  const canEditPeople = canEdit && project.repositoryAccessible === true;
  const editable = (member: ProjectSettingsEntry) =>
    member.kind === "agent" ? canEdit : canEditPeople;
  // Admins remove members. The owner also removes admins (PJ-11).
  const canRemove = (member: ProjectSettingsEntry) =>
    editable(member) &&
    member.role !== "owner" &&
    (project.role === "owner" || member.role === "member");
  const canChangeRole = (member: ProjectSettingsEntry) =>
    editable(member) &&
    (member.kind === "agent" || !member.deactivated) &&
    project.role === "owner" &&
    member.role !== "owner";
  const isManager = project.role === "owner" || project.role === "admin";
  return (
    <SettingsSection
      title="Members"
      action={
        (canEditPeople || (canEdit && agents?.canInvite)) && (
          <Button variant="outline" size="sm" onClick={onAddMembers}>
            <PlusIcon />
            Add members
          </Button>
        )
      }
    >
      <div
        data-slot="project-members"
        className="flex flex-col *:not-first:rounded-t-none *:not-first:border-t-border"
      >
        {[...members, ...(agents?.members ?? [])].map((member) => (
          <Item
            key={`${member.kind ?? "person"}:${member.id}`}
            size="sm"
            className="grid grid-cols-list-item gap-x-1 gap-y-1.5 px-0"
          >
            <ItemMedia className="mr-1.5">
              <ProjectMemberAvatar member={member} />
            </ItemMedia>
            <ItemContent className="mr-2 min-w-0">
              <ItemTitle
                className="block w-full truncate"
                title={
                  member.kind === "agent"
                    ? `@${member.alias}`
                    : member.person.name
                }
              >
                {member.kind === "agent"
                  ? `@${member.alias}`
                  : member.person.name}
              </ItemTitle>
              <ItemDescription className="truncate">
                {member.kind === "agent"
                  ? "Cloud agent"
                  : member.deactivated
                    ? "Deactivated"
                    : (member.githubLogin ?? "GitHub not connected")}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="w-26">
              {canChangeRole(member) ? (
                <Select
                  value={member.role}
                  disabled={member.kind === "agent" && !!agents?.pendingId}
                  onValueChange={(next) => {
                    if (next === "admin" || next === "member") {
                      onRoleChange?.(member, next);
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    variant="ghost"
                    aria-label="Role"
                    className="w-full"
                  >
                    <SelectValue>{ROLE_LABELS[member.role]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent align="end">
                    <SelectGroup>
                      <SelectItem value="admin">Admin</SelectItem>
                      <SelectItem value="member">Member</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              ) : (
                <span className="border-l border-transparent pl-2.5 text-sm/7 text-muted-foreground">
                  {ROLE_LABELS[member.role]}
                </span>
              )}
            </ItemActions>
            {editable(member) && (
              <ItemActions className="col-start-4 row-start-1 size-7">
                {canRemove(member) && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="More"
                          disabled={
                            member.kind === "agent" && !!agents?.pendingId
                          }
                        />
                      }
                    >
                      <EllipsisVerticalIcon />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto">
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => onRemoveMember?.(member)}
                      >
                        <UserMinusIcon aria-hidden />
                        Remove from project
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </ItemActions>
            )}
            {member.kind === "agent" ? (
              agents?.roleError?.id === member.id && (
                <FieldError className="col-start-2 col-end-5 wrap-anywhere">
                  {agents.roleError.message}
                </FieldError>
              )
            ) : (
              <AccessState
                member={member}
                canEdit={canEditPeople}
                repositoryAccessible={project.repositoryAccessible === true}
                onRetry={onRetryAccess}
                onAccept={onAcceptInvitation}
              />
            )}
          </Item>
        ))}
      </div>
      {agents?.loadError && (
        <div className="flex flex-wrap items-center gap-2">
          <FieldError>Couldn't load cloud agents.</FieldError>
          <RetryButton
            size="xs"
            pending={agents.loadError.retrying}
            onClick={agents.loadError.onRetry}
          />
        </div>
      )}
      {isManager &&
        project.repositoryAccessible === true &&
        remainingAccess.length > 0 && (
          <RemainingAccessList people={remainingAccess} />
        )}
    </SettingsSection>
  );
}

const PERMISSION_LABELS: Record<GitHubPermission, string> = {
  read: "Read",
  triage: "Triage",
  write: "Write",
  maintain: "Maintain",
  admin: "Admin",
};

/** People out of the project who still reach the repository (PJ-10 2). */
function RemainingAccessList({ people }: { people: ProjectRemainingAccess[] }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h3 id={titleId} className="text-sm font-medium">
        Still have repository access
      </h3>
      <div
        data-slot="remaining-access"
        className="flex flex-col *:not-first:rounded-t-none *:not-first:border-t-border"
      >
        {people.map((entry) => (
          <Item key={entry.id} size="sm" className="flex-nowrap px-0">
            <ItemMedia>
              <PersonAvatar person={entry.person} />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="block w-full truncate">
                {entry.person.name}
              </ItemTitle>
              <ItemDescription className="truncate">
                {entry.access === "organization"
                  ? "Through the organization"
                  : `${PERMISSION_LABELS[entry.access]} access from before`}
              </ItemDescription>
            </ItemContent>
          </Item>
        ))}
      </div>
    </section>
  );
}

function AccessState({
  member,
  canEdit,
  repositoryAccessible,
  onRetry,
  onAccept,
}: {
  member: ProjectSettingsMember;
  canEdit: boolean;
  repositoryAccessible: boolean;
  onRetry?: (memberId: string) => void;
  onAccept?: () => void;
}) {
  const { access, isViewer, retryingAccess: retrying, accessError } = member;
  if (member.deactivated || (access === "granted" && !retrying)) return null;
  const invitationPending = access === "pending" && !retrying;
  const canRetry = repositoryAccessible && (canEdit || isViewer);
  return (
    <div
      className={cn(
        "col-start-2 row-start-2 flex min-w-0 flex-col gap-1",
        canEdit ? "col-end-5" : "col-end-4",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        {access === "failed" && !retrying ? (
          <Badge variant="destructive">Couldn't grant repository access</Badge>
        ) : (
          <Badge variant="amber">
            {invitationPending
              ? "GitHub invitation pending"
              : "Waiting for repository access"}
          </Badge>
        )}
        {invitationPending && isViewer && repositoryAccessible && onAccept && (
          <Button variant="ghost" size="xs" onClick={onAccept}>
            Accept invitation on GitHub
            <ExternalLinkIcon data-icon="inline-end" />
          </Button>
        )}
        {(access === "failed" || retrying) && canRetry && (
          <RetryButton
            size="xs"
            pending={retrying}
            onClick={() => onRetry?.(member.id)}
          />
        )}
      </div>
      {accessError && !retrying && (
        <FieldError className="wrap-anywhere">{accessError}</FieldError>
      )}
    </div>
  );
}

function LocalFolderSection({
  folder,
  retrying,
  onRetry,
  onRevealFolder,
  onChangeFolder,
  onUnlinkFolder,
  onLinkFolder,
}: {
  folder: ProjectLocalFolder;
  retrying?: boolean;
  onRetry?: () => void;
  onRevealFolder?: () => void;
  onChangeFolder?: () => void;
  onUnlinkFolder?: () => void;
  onLinkFolder?: () => void;
}) {
  const labels = useDeviceFileLabels();
  return (
    <SettingsSection title="Local folder">
      {folder.state === "loading" && (
        <Skeleton aria-label="Loading the local folder" className="h-14" />
      )}
      {(folder.state === "runtime-disconnected" ||
        folder.state === "error") && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>
            {folder.state === "runtime-disconnected"
              ? "Couldn't connect to the local runtime."
              : "Couldn't load the local folder."}
          </AlertTitle>
          <AlertDescription>
            {folder.state === "runtime-disconnected" ? (
              "Restart Work System and try again."
            ) : (
              <RetryButton
                className="mt-2 text-foreground"
                size="sm"
                pending={retrying}
                onClick={onRetry}
              />
            )}
          </AlertDescription>
        </Alert>
      )}
      {folder.state === "unlinked" && (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">
            No folder on this device is linked to the repository.
          </p>
          <Button variant="outline" onClick={onLinkFolder}>
            Link local folder
          </Button>
        </div>
      )}
      {(folder.state === "linked" || folder.state === "not-found") && (
        <Item size="sm" className="@container items-start px-0">
          <ItemMedia variant="icon">
            <FolderGit2Icon />
          </ItemMedia>
          <ItemContent>
            {folder.path && (
              <p className="font-mono text-xs break-all">{folder.path}</p>
            )}
            {folder.state === "linked" ? (
              <ItemDescription className="flex items-center gap-1">
                <GitBranchIcon aria-hidden className="size-3 shrink-0" />
                <span className="truncate">{folder.branch}</span>
              </ItemDescription>
            ) : (
              <Badge variant="destructive">Folder not found</Badge>
            )}
          </ItemContent>
          <ItemActions className="min-w-0 flex-wrap @max-lg:basis-full">
            {folder.state === "linked" && (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${labels.reveal} ${folder.path}`}
                onClick={onRevealFolder}
              >
                {labels.reveal}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Change folder ${folder.path}`}
              onClick={onChangeFolder}
            >
              Change folder
            </Button>
            <Button
              variant="ghost-destructive"
              size="sm"
              aria-label={`Unlink ${folder.path}`}
              onClick={onUnlinkFolder}
            >
              Unlink
            </Button>
          </ItemActions>
        </Item>
      )}
    </SettingsSection>
  );
}

type DangerAction = {
  title: string;
  description: string;
  button: string;
  destructive?: boolean;
  disabledReason?: string;
  pending?: boolean;
  onClick?: () => void;
};

function DangerZone({
  role,
  repositoryUnavailableReason,
  archived,
  onLeave,
  onArchive,
  onUnarchive,
  unarchiving,
  onDelete,
}: {
  role: ProjectRole;
  repositoryUnavailableReason?: string;
  archived: boolean;
  onLeave?: () => void;
  onArchive?: () => void;
  onUnarchive?: () => void;
  unarchiving?: boolean;
  onDelete?: () => void;
}) {
  const reasonId = useId();
  const isManager = role === "owner" || role === "admin";
  const leave: DangerAction = {
    title: "Leave project",
    description:
      "The project leaves your sidebar. Your threads, issues, and pull requests stay.",
    button: "Leave project",
    disabledReason: repositoryUnavailableReason,
    onClick: onLeave,
  };
  const archive: DangerAction = {
    title: "Archive project",
    description: "The project leaves everyone's sidebar and becomes read-only.",
    button: "Archive project",
    onClick: onArchive,
  };
  const unarchive: DangerAction = {
    title: "Unarchive",
    description: "The project comes back to its members' sidebars.",
    button: unarchiving ? "Unarchiving…" : "Unarchive",
    pending: unarchiving,
    onClick: onUnarchive,
  };
  const remove: DangerAction = {
    title: "Delete project",
    description:
      "Channels, threads, and issues are permanently deleted. The GitHub repository is kept.",
    button: "Delete project",
    destructive: true,
    disabledReason: repositoryUnavailableReason,
    onClick: onDelete,
  };
  // The owner can't leave, admins and the owner archive, only the owner deletes (PJ-11).
  const actions = archived
    ? [isManager && unarchive, role === "owner" && remove]
    : [role !== "owner" && leave, isManager && archive];
  const visible = actions.filter((action) => action !== false);
  if (visible.length === 0) {
    return null;
  }
  return (
    <SettingsSection title="Danger zone">
      <ItemGroup className="divide-y divide-border">
        {visible.map((action) => (
          <Item key={action.title} role="listitem" className="px-0" size="sm">
            <ItemContent className="min-w-0 basis-56">
              <ItemTitle>{action.title}</ItemTitle>
              <ItemDescription className="line-clamp-none text-caption/5 tracking-normal">
                {action.description}
              </ItemDescription>
              {action.disabledReason && (
                <p id={reasonId} className="text-sm text-muted-foreground">
                  {action.disabledReason}
                </p>
              )}
            </ItemContent>
            <ItemActions>
              <Button
                variant={action.destructive ? "destructive" : "outline"}
                size="sm"
                aria-busy={action.pending}
                aria-describedby={action.disabledReason ? reasonId : undefined}
                disabled={action.pending || !!action.disabledReason}
                onClick={action.onClick}
              >
                {action.pending && <Spinner aria-hidden />}
                {action.button}
              </Button>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </SettingsSection>
  );
}

function SettingsSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      {["general", "members", "local-folder", "danger-zone"].map((section) => (
        <div key={section} className="flex flex-col gap-4">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-2/3" />
        </div>
      ))}
    </div>
  );
}

function SettingsEmpty({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <TriangleAlertIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}
