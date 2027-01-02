import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import {
  grantCommands,
  managementCommands as manage,
  type Project,
  projectAgentCommands,
  projectCommands as projects,
} from "@work-system/protocol/projects";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import { AddMembersDialog } from "@work-system/ui/patterns/project/add-members-dialog";
import {
  BrowseProjectsDialog,
  type BrowseProjectsSection,
  canOpenBrowseProject,
  projectJoinWarning,
} from "@work-system/ui/patterns/project/browse-projects-dialog";
import type { ProjectMemberOption } from "@work-system/ui/patterns/project/members-combobox";
import {
  ArchiveProjectDialogContent,
  ChangeVisibilityDialogContent,
  DeleteProjectDialogContent,
  LeaveProjectDialogContent,
  RemoveMemberDialogContent,
} from "@work-system/ui/patterns/project/project-alert-dialogs";
import {
  type ProjectLocalFolder,
  type ProjectRemainingAccess,
  type ProjectSettingsAgent,
  type ProjectSettingsContent,
  ProjectSettingsScreen,
} from "@work-system/ui/screens/project-settings/project-settings-screen";
import { RemoveAgentDialogContent } from "@work-system/ui/screens/project-settings/remove-agent-dialog";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { SettingsIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import {
  connectProjectFolder,
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client";
import { isRereading, projectKey, useAction, useData } from "./data";
import {
  githubConnectionCancelled,
  useGitHubConnected,
  withGitHubConnection,
} from "./github-gate";
import { joinActiveProject, projectJoinFailureReason } from "./join-project";
import { useProjectEvents } from "./live";
import {
  projectDestination,
  projectSettingsTitle,
} from "./project-destination";

export { projectSettingsTitle };

function useProjectAction(p: ScreenProps, operation: "join" | "unarchive") {
  const client = useQueryClient();
  const projectQueries = projectKey(p);
  const mutationKey = [...projectQueries, "management", operation];
  const pendingProjects = useMutationState({
    filters: { mutationKey, exact: true, status: "pending" },
    select: ({ state }) => state.variables,
  });
  const mutation = useMutation({
    mutationKey,
    mutationFn: (projectId: string) =>
      operation === "unarchive"
        ? p.command(manage.archive, { projectId, archived: false })
        : p.location.kind === "projects"
          ? p.command(manage.join, { projectId })
          : joinActiveProject(p, projectId),
    onSuccess: () => client.invalidateQueries({ queryKey: projectQueries }),
  });
  return {
    isPending: (projectId: string) => pendingProjects.includes(projectId),
    error: githubConnectionCancelled(mutation.error) ? null : mutation.error,
    projectId: mutation.variables,
    reset: mutation.reset,
    run: (projectId: string) => {
      const pending = client.isMutating({
        mutationKey,
        exact: true,
        predicate: ({ state }) => state.variables === projectId,
      });
      if (!pending) mutation.mutate(projectId);
    },
  };
}

const ConnectedBrowse = withGitHubConnection(BrowseDialog);

export function Browse(p: ScreenProps) {
  // Discard warnings, confirmation and pending GitHub prompts together
  // when workspace ownership changes, even if the same dialog stays open.
  return (
    <ConnectedBrowse
      key={JSON.stringify([...projectKey(p), p.session.member.role])}
      {...p}
    />
  );
}

function BrowseDialog(p: ScreenProps) {
  useProjectEvents(p.session);
  const notices = useFrameToastManager();
  const [warnings] = useState(() => createToastManager());
  const [section, setSection] = useState<BrowseProjectsSection>("active"),
    [query, setQuery] = useState(""),
    [deleting, setDeleting] = useState<Pick<Project, "id" | "name"> | null>(
      null,
    ),
    [confirmation, setConfirmation] = useState("");
  const owner = p.session.member.role === "owner";
  const input = { archived: section === "archived" };
  // Never put directory metadata in the browse cache used for content lookups.
  // An older server must fail the read rather than offering its legacy Join.
  const q = useQuery<z.output<typeof projects.directory.output>>({
    queryKey: [
      ...projectKey(p),
      owner ? projects.directory.name : projects.browse.name,
      input,
    ],
    queryFn: ({ signal }) =>
      owner
        ? p.command(projects.directory, input, signal)
        : p.command(projects.browse, input, signal),
    gcTime: owner ? 0 : undefined,
    retry: false,
  });
  const action = useAction(p);
  // The mutation observer follows only the latest click. Older requests can
  // still show progress, but their late failures cannot replace its feedback.
  const join = useProjectAction(p, "join");
  const unarchive = useProjectAction(p, "unarchive");
  useEffect(() => {
    if (!join.error) return;
    const id = warnings.add(
      projectJoinWarning(projectJoinFailureReason(join.error)),
    );
    return () => warnings.close(id);
  }, [join.error, warnings]);
  useEffect(() => {
    if (action.error)
      notices?.add({ type: "error", title: action.error.message });
  }, [action.error, notices]);
  const results = q.isSuccess
    ? q.data.projects.filter((pr) =>
        [pr.name, pr.repository, pr.identifier].some((v) =>
          v.toLowerCase().includes(query.trim().toLowerCase()),
        ),
      )
    : [];
  return (
    <Toaster toastManager={warnings}>
      <BrowseProjectsDialog
        open
        onOpenChange={(v) => {
          if (!v && !deleting) p.dismissDialog?.();
        }}
        section={section}
        onSectionChange={(next) => {
          join.reset();
          setSection(next);
        }}
        query={query}
        onQueryChange={(value) => {
          join.reset();
          setQuery(value);
        }}
        projects={results}
        status={q.isError ? "error" : q.isPending ? "loading" : "ready"}
        actionError={
          section === "archived" ? unarchive.error?.message : undefined
        }
        retrying={q.isFetching}
        onRetry={() => void q.refetch({ cancelRefetch: false })}
        onOpenProject={(id) => {
          const project = results.find((pr) => pr.id === id);
          if (!project || !canOpenBrowseProject(project, project.archived))
            return;
          join.reset();
          p.navigate(projectDestination(project));
        }}
        onJoin={(id) => {
          const project = results.find((pr) => pr.id === id);
          if (!project || project.role || project.archived || input.archived)
            return;
          join.run(id);
        }}
        isJoining={join.isPending}
        onUnarchive={unarchive.run}
        isUnarchiving={unarchive.isPending}
        onDelete={(id) => {
          setDeleting(results.find((pr) => pr.id === id) ?? null);
          setConfirmation("");
        }}
        onNewProject={() => {
          join.reset();
          p.navigate({ kind: "project-create", title: "New project" });
        }}
      />
      {deleting && (
        <AlertDialog
          open
          onOpenChange={(v) => {
            if (!v) setDeleting(null);
          }}
        >
          <DeleteProjectDialogContent
            projectName={deleting.name}
            confirmName={confirmation}
            onConfirmNameChange={setConfirmation}
            onConfirm={() =>
              action.mutate(async () => {
                const deletedId = deleting.id;
                await p.command(manage.delete, {
                  projectId: deletedId,
                  confirmName: confirmation,
                });
                if (hasProjectRuntime())
                  await localCommand("local.disconnectFolder", {
                    projectId: deletedId,
                  }).catch(() => {});
                setDeleting(null);
              })
            }
          />
        </AlertDialog>
      )}
    </Toaster>
  );
}

type Confirmation =
  | "archive"
  | "leave"
  | "delete"
  | { visibility: Project["visibility"] }
  | { removeAgent: string }
  | { remove: string };
const permission = z.enum(["read", "triage", "write", "maintain", "admin"]);
function projectReadDenied(error: unknown) {
  return (
    error instanceof CommandError && [401, 403, 404].includes(error.status)
  );
}

type AgentChange = {
  cloudAgentId: string;
  role: "member" | "admin" | null;
};

function useProjectAgents(
  p: ScreenProps,
  projectId: string,
  project?: Project,
) {
  const client = useQueryClient();
  const queries = projectKey(p);
  const list = useQuery<z.output<
    typeof projectAgentCommands.list.output
  > | null>({
    queryKey: [
      ...queries,
      projectAgentCommands.list.name,
      { projectId },
      project?.role,
      project?.archived,
    ],
    enabled: (query) => !!project?.role && query.state.data !== null,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      try {
        return await p.command(
          projectAgentCommands.list,
          { projectId },
          signal,
        );
      } catch (error) {
        // Servers without project agent support still manage people normally.
        if (
          error instanceof CommandError &&
          (error.status === 404 ||
            error.code === "unknown_command" ||
            error.code === "command_not_found")
        )
          return null;
        throw error;
      }
    },
  });
  const change = useMutation({
    mutationFn: ({ cloudAgentId, role }: AgentChange) =>
      role === null
        ? p.command(projectAgentCommands.remove, { projectId, cloudAgentId })
        : p.command(projectAgentCommands.setRole, {
            projectId,
            cloudAgentId,
            role,
          }),
    onSettled: () => client.invalidateQueries({ queryKey: queries }),
  });
  const members: ProjectSettingsAgent[] = [];
  const candidates: ProjectMemberOption[] = [];
  if (project?.role && list.isSuccess && !isRereading(list)) {
    for (const { id, alias, role } of list.data?.agents ?? []) {
      if (role) members.push({ kind: "agent", id, alias, role });
      else if (project.role !== "member" && !project.archived)
        candidates.push({ kind: "agent", id, alias });
    }
  }
  return {
    candidates,
    change,
    settings: {
      members,
      canInvite: candidates.length > 0,
      pendingId: change.isPending ? change.variables.cloudAgentId : undefined,
      roleError:
        change.isError && change.variables.role
          ? { id: change.variables.cloudAgentId, message: change.error.message }
          : undefined,
      loadError: list.isError
        ? {
            retrying: list.isFetching,
            onRetry: () => void list.refetch({ cancelRefetch: false }),
          }
        : undefined,
    },
  };
}

function ProjectInvitations({
  connection,
  projectId,
  projectName,
  options,
  onClose,
}: {
  connection: ScreenProps;
  projectId: string;
  projectName: string;
  options: ProjectMemberOption[];
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  // The picker keys are local to this dialog. Never infer a user ID from an
  // agent ID or fall back to a person if an agent is no longer available.
  const choices = new Map(
    options.map((option) => [
      `${option.kind ?? "person"}:${option.id}`,
      option,
    ]),
  );
  const value = selected.filter((key) => {
    const option = choices.get(key);
    return option && option.unavailable === undefined;
  });
  const invite = useMutation({
    mutationFn: async () => {
      const memberIds: string[] = [];
      const agentIds: string[] = [];
      for (const key of value) {
        const option = choices.get(key);
        if (option?.kind === "agent") agentIds.push(option.id);
        else if (option) memberIds.push(option.id);
      }
      if (memberIds.length)
        await connection.command(manage.addMembers, { projectId, memberIds });
      for (const cloudAgentId of agentIds)
        await connection.command(projectAgentCommands.invite, {
          projectId,
          cloudAgentId,
        });
    },
    // Separate commands can partially succeed. Refresh before enabling retry
    // so only the remaining candidates can be submitted again.
    onSettled: () =>
      client.invalidateQueries({ queryKey: projectKey(connection) }),
  });
  return (
    <AddMembersDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      projectName={projectName}
      options={Array.from(choices, ([id, option]) => ({ ...option, id }))}
      value={value}
      onValueChange={(keys) => {
        invite.reset();
        setSelected(keys);
      }}
      adding={invite.isPending}
      error={invite.error?.message}
      onCancel={onClose}
      onAdd={() => invite.mutate(undefined, { onSuccess: onClose })}
    />
  );
}

export function ProjectDetail(p: ScreenProps) {
  const layout = frameLayouts(useFramePlacement());
  const client = useQueryClient();
  const projectId = p.location.id ?? "",
    q = useData(p, projects.get, { projectId }),
    action = useAction(p),
    pr = q.isSuccess && !isRereading(q) ? q.data : undefined;
  const join = useProjectAction(p, "join");
  const unarchive = useProjectAction(p, "unarchive");
  const membershipError =
    (join.projectId === projectId && join.error) ||
    (unarchive.projectId === projectId && unarchive.error);
  const admin = pr?.role === "owner" || pr?.role === "admin";
  const roster = useData(
      p,
      accountCommands.listMembers,
      { includeDeactivated: true },
      !!pr,
    ),
    linked = useData(p, manage.accounts, {}, !!pr && admin);
  const grants = useData(p, grantCommands.list, { projectId }, admin),
    repo = useData(p, grantCommands.repository, { projectId }, !!pr);
  const noAccess = projectReadDenied(q.error) || projectReadDenied(repo.error);
  const agents = useProjectAgents(p, projectId, noAccess ? undefined : pr);
  const githubUnavailable =
    repo.error instanceof CommandError &&
    repo.error.code === "github_unreachable";
  const repositoryAccessible =
    repo.error instanceof CommandError &&
    repo.error.code === "github_app_missing"
      ? false
      : repo.isSuccess && !isRereading(repo)
        ? repo.data.accessible
        : null;
  const canUseFolder =
    !!pr?.role &&
    pr.access === "granted" &&
    !noAccess &&
    (repo.isFetchedAfterMount || repositoryAccessible === true) &&
    (!repo.isError || githubUnavailable) &&
    repositoryAccessible !== false &&
    repo.data?.accessible !== false;
  const desktop = hasProjectRuntime();
  const folder = useQuery({
    queryKey: [...projectKey(p), "settings-folder", projectId],
    enabled: desktop && canUseFolder,
    retry: false,
    refetchInterval: 15000,
    queryFn: async ({ signal }): Promise<ProjectLocalFolder> => {
      try {
        const info = z
          .object({ branch: z.string(), folderPath: z.string().min(1) })
          .parse(await localCommand("local.getStatus", { projectId }, signal));
        return {
          state: "linked",
          path: info.folderPath,
          branch: info.branch || "Detached HEAD",
        };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof LocalCommandError) {
          if (error.code === "not_connected") return { state: "unlinked" };
          if (error.code === "folder_missing")
            return { state: "not-found", path: error.folderPath ?? "" };
          if (error.code === "runtime_unavailable")
            return { state: "runtime-disconnected" };
        }
        return { state: "error" };
      }
    },
  });
  const [draftName, setName] = useState<{
      projectId: string;
      name: string;
    } | null>(null),
    [confirmation, setConfirmation] = useState<Confirmation | null>(null),
    [confirmName, setConfirmName] = useState(""),
    [adding, setAdding] = useState(false);
  const folderPicker = useRef<AbortController>(null);
  useLayoutEffect(
    () => () => folderPicker.current?.abort(),
    [projectId, canUseFolder],
  );
  const projectQueries = projectKey(p);
  const renameKey = [...projectQueries, "settings-name", projectId];
  const accessKey = [
    ...projectQueries,
    "settings-repository-access",
    projectId,
  ];
  const pendingNames = useMutationState({
    filters: { mutationKey: renameKey, exact: true, status: "pending" },
    select: ({ state }) => state.variables,
  });
  const pendingMembers = useMutationState({
    filters: { mutationKey: accessKey, exact: true, status: "pending" },
    select: ({ state }) => state.variables,
  });
  const activeDraft = draftName?.projectId === projectId ? draftName : null;
  const rename = useMutation({
    mutationKey: renameKey,
    mutationFn: (draft: { projectId: string; name: string }) =>
      p.command(manage.update, draft),
    onSuccess: async (_, draft) => {
      await client.invalidateQueries({ queryKey: projectQueries });
      setName((current) => (current === draft ? null : current));
    },
  });
  const retryAccess = useMutation({
    mutationKey: accessKey,
    mutationFn: (userId: string) =>
      p.command(grantCommands.retry, { projectId, userId }),
    onSuccess: () => client.invalidateQueries({ queryKey: projectQueries }),
  });
  const connected = useGitHubConnected();
  const deactivated = new Set(
    roster.data?.members.filter((m) => !m.active).map((m) => m.id),
  );
  const person = (id: string) => {
    const m = roster.data?.members.find((m) => m.id === id);
    return { name: m?.name ?? id, avatarSrc: m?.avatar ?? undefined };
  };
  const remaining: ProjectRemainingAccess[] = [];
  for (const g of grants.data?.grants ?? []) {
    if (pr?.members.some((m) => m.userId === g.memberId)) continue;
    const direct = permission.safeParse(g.directPermission),
      access = g.inherited
        ? "organization"
        : direct.success
          ? direct.data
          : null;
    if (access)
      remaining.push({ id: g.memberId, person: person(g.memberId), access });
  }
  function close() {
    setConfirmation(null);
    setConfirmName("");
  }
  const content: ProjectSettingsContent = noAccess
    ? { state: "no-access" }
    : q.isError ||
        (repo.isError &&
          !githubUnavailable &&
          repositoryAccessible !== false) ||
        roster.isError
      ? {
          state: "error",
          retrying: q.isFetching || repo.isFetching || roster.isFetching,
          onRetry: () => {
            void q.refetch();
            if (pr) void repo.refetch();
            void roster.refetch();
          },
        }
      : !pr || !roster.data
        ? { state: "loading" }
        : {
            state: "ready",
            project: { ...pr, repositoryAccessible },
            repositoryError: githubUnavailable
              ? {
                  retrying: repo.isFetching,
                  onRetry: () => void repo.refetch({ cancelRefetch: false }),
                }
              : undefined,
            repositoryNotice:
              repositoryAccessible === null && !githubUnavailable ? (
                <span role="status" className="text-sm text-muted-foreground">
                  Checking repository access…
                </span>
              ) : undefined,
            agents: agents.settings,
            members: pr.members.map((m) => ({
              id: m.userId,
              person: person(m.userId),
              deactivated: deactivated.has(m.userId),
              githubLogin: m.githubLogin ?? null,
              role: m.role,
              access: m.access,
              isViewer: m.userId === p.session.member.id,
              retryingAccess: pendingMembers.includes(m.userId),
              accessError:
                retryAccess.variables === m.userId
                  ? retryAccess.error?.message
                  : undefined,
            })),
            localFolder: canUseFolder
              ? desktop
                ? (folder.data ?? { state: "loading" })
                : { state: "runtime-disconnected" }
              : undefined,
            remainingAccess: remaining,
          };
  const { setTitle } = p;
  const tabTitle = noAccess
    ? "Project settings"
    : pr
      ? projectSettingsTitle(pr.name)
      : undefined;
  useLayoutEffect(() => {
    if (tabTitle && p.location.title !== tabTitle) setTitle(tabTitle);
  }, [p.location.title, setTitle, tabTitle]);
  const ready = content.state === "ready";
  const canManageMembers = ready && !!pr && admin && !pr.archived;
  const canAdd =
    canManageMembers &&
    (repositoryAccessible === true || agents.settings.canInvite);
  const removingAgent =
    confirmation &&
    typeof confirmation === "object" &&
    "removeAgent" in confirmation
      ? agents.settings.members.find(
          (agent) => agent.id === confirmation.removeAgent,
        )
      : undefined;
  const canConfirm =
    ready &&
    !!pr?.role &&
    (confirmation === "leave"
      ? pr.role !== "owner" && !pr.archived && repositoryAccessible === true
      : confirmation === "delete"
        ? pr.role === "owner" && pr.archived && repositoryAccessible === true
        : admin &&
          !pr.archived &&
          (confirmation === "archive" ||
            (confirmation &&
            typeof confirmation === "object" &&
            "removeAgent" in confirmation
              ? !!removingAgent &&
                (pr.role === "owner" || removingAgent.role === "member")
              : repositoryAccessible === true)));
  useEffect(() => {
    if (!canManageMembers) setAdding(false);
  }, [canManageMembers, projectId]);
  useEffect(() => {
    if (!canConfirm) {
      setConfirmation(null);
      setConfirmName("");
    }
  }, [canConfirm, projectId]);
  const changeRole = (userId: string, role: "admin" | "member" | null) =>
    p.command(manage.changeMember, { projectId, userId, role });
  const eligible =
    roster.data?.members.filter(
      (m) => m.active && !pr?.members.some((pm) => pm.userId === m.id),
    ) ?? [];
  const leave = () =>
    action.mutate(async () => {
      await p.command(manage.leave, { projectId });
      close();
      p.navigate({ kind: "projects" });
    });
  const link = () => {
    if (!pr || !canUseFolder || folderPicker.current) return;
    const picker = new AbortController();
    folderPicker.current = picker;
    action.mutate(async () => {
      try {
        await connectProjectFolder(
          pr,
          "existing",
          false,
          (run) =>
            connected(async () => {
              const current = await p.command(
                projects.get,
                { projectId },
                picker.signal,
              );
              if (!current.role || current.access !== "granted")
                throw new Error("You no longer have access to this project.");
              picker.signal.throwIfAborted();
              return run();
            }),
          {
            existingOnly: repositoryAccessible !== true,
            signal: picker.signal,
          },
        );
        if (!picker.signal.aborted) await folder.refetch();
      } finally {
        folderPicker.current = null;
      }
    });
  };
  return (
    <>
      <ProjectSettingsScreen
        layout={layout.body}
        header={
          <FrameHeader>
            <TabHeader
              layout={layout.header}
              path={!noAccess && pr ? [pr.name] : []}
              current={{ label: "Settings", icon: <SettingsIcon /> }}
            />
          </FrameHeader>
        }
        content={content}
        workspaceName={p.session.workspace.name}
        nameDraft={activeDraft?.name ?? pr?.name ?? ""}
        onNameDraftChange={(name) => {
          rename.reset();
          setName({ projectId, name });
        }}
        savingName={pendingNames.length > 0}
        nameError={
          rename.variables?.projectId === projectId
            ? rename.error?.message
            : undefined
        }
        onSaveName={() => {
          const name = activeDraft?.name.trim();
          if (
            activeDraft &&
            name &&
            name !== pr?.name &&
            !client.isMutating({ mutationKey: renameKey, exact: true })
          )
            rename.mutate(activeDraft);
        }}
        onOpenRepository={() => {
          if (pr)
            window.open(
              `https://github.com/${pr.repository}`,
              "_blank",
              "noopener,noreferrer",
            );
        }}
        onOpenWorkspaceSettings={() =>
          window.dispatchEvent(
            new CustomEvent("work-system:open-settings", {
              detail: { section: "workspace-github" },
            }),
          )
        }
        onJoin={() => join.run(projectId)}
        joining={join.isPending(projectId)}
        onVisibilityChange={(visibility) => setConfirmation({ visibility })}
        onAddMembers={() => setAdding(true)}
        onRoleChange={(member, role) => {
          if (member.kind === "agent")
            agents.change.mutate({ cloudAgentId: member.id, role });
          else action.mutate(() => changeRole(member.id, role));
        }}
        onRemoveMember={(member) => {
          if (member.kind === "agent") {
            agents.change.reset();
            setConfirmation({ removeAgent: member.id });
          } else setConfirmation({ remove: member.id });
        }}
        onRetryAccess={(userId) => {
          const waiting = client.isMutating({
            mutationKey: accessKey,
            exact: true,
            predicate: ({ state }) => state.variables === userId,
          });
          if (!waiting) retryAccess.mutate(userId);
        }}
        onAcceptInvitation={() => {
          if (pr?.invitationUrl)
            window.open(pr.invitationUrl, "_blank", "noopener,noreferrer");
          else
            action.mutate(() => p.command(grantCommands.accept, { projectId }));
        }}
        retryingFolder={folder.isFetching}
        onRetryFolder={() => {
          if (desktop && canUseFolder)
            void folder.refetch({ cancelRefetch: false });
        }}
        onLinkFolder={link}
        onChangeFolder={link}
        onUnlinkFolder={() =>
          action.mutate(async () => {
            await localCommand("local.disconnectFolder", { projectId });
            await folder.refetch();
          })
        }
        onRevealFolder={() =>
          action.mutate(() => localCommand("local.revealFolder", { projectId }))
        }
        onLeave={() => {
          if (pr?.visibility === "private") setConfirmation("leave");
          else leave();
        }}
        onArchive={() => setConfirmation("archive")}
        onUnarchive={() => unarchive.run(projectId)}
        unarchiving={unarchive.isPending(projectId)}
        onDelete={() => {
          setConfirmName("");
          setConfirmation("delete");
        }}
      />
      {action.error && ready && <p role="alert">{action.error.message}</p>}
      {membershipError && ready && (
        <p role="alert">{membershipError.message}</p>
      )}
      {pr && adding && canAdd && (
        <ProjectInvitations
          key={projectId}
          connection={p}
          projectId={projectId}
          projectName={pr.name}
          onClose={() => setAdding(false)}
          options={[
            ...(repositoryAccessible === true ? eligible : []).map((m) => ({
              id: m.id,
              person: person(m.id),
              // Members stay unselectable without a label until GitHub links are read (P-301).
              unavailable:
                linked.isPending || isRereading(linked)
                  ? ""
                  : linked.isSuccess && linked.data.memberIds.includes(m.id)
                    ? undefined
                    : "GitHub not connected",
            })),
            ...agents.candidates,
          ]}
        />
      )}
      {pr && confirmation && canConfirm && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !(removingAgent && agents.change.isPending)) close();
          }}
        >
          {removingAgent && (
            <RemoveAgentDialogContent
              alias={removingAgent.alias}
              projectName={pr.name}
              removing={agents.change.isPending}
              error={agents.change.error?.message}
              onConfirm={() =>
                agents.change.mutate(
                  { cloudAgentId: removingAgent.id, role: null },
                  { onSuccess: close },
                )
              }
            />
          )}
          {typeof confirmation === "object" && "visibility" in confirmation && (
            <ChangeVisibilityDialogContent
              projectName={pr.name}
              workspaceName={p.session.workspace.name}
              visibility={confirmation.visibility}
              membersLosingAccess={eligible.length}
              onConfirm={() =>
                action.mutate(async () => {
                  await p.command(manage.update, {
                    projectId,
                    visibility: confirmation.visibility,
                  });
                  close();
                })
              }
            />
          )}
          {typeof confirmation === "object" && "remove" in confirmation && (
            <RemoveMemberDialogContent
              memberName={person(confirmation.remove).name}
              projectName={pr.name}
              visibility={pr.visibility}
              onConfirm={() =>
                action.mutate(async () => {
                  await changeRole(confirmation.remove, null);
                  close();
                })
              }
            />
          )}
          {confirmation === "leave" && (
            <LeaveProjectDialogContent
              projectName={pr.name}
              onConfirm={leave}
            />
          )}
          {confirmation === "archive" && (
            <ArchiveProjectDialogContent
              projectName={pr.name}
              onConfirm={() =>
                action.mutate(async () => {
                  await p.command(manage.archive, {
                    projectId,
                    archived: true,
                  });
                  close();
                })
              }
            />
          )}
          {confirmation === "delete" && (
            <DeleteProjectDialogContent
              projectName={pr.name}
              confirmName={confirmName}
              onConfirmNameChange={setConfirmName}
              onConfirm={() =>
                action.mutate(async () => {
                  await p.command(manage.delete, { projectId, confirmName });
                  if (hasProjectRuntime())
                    await localCommand("local.disconnectFolder", {
                      projectId,
                    }).catch(() => {});
                  close();
                  p.navigate({ kind: "projects" });
                })
              }
            />
          )}
        </AlertDialog>
      )}
    </>
  );
}
