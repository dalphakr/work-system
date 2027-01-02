import {
  type QueryClient,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands } from "@work-system/protocol/conversations";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { Toaster, toast } from "@work-system/ui/components/ui/toast";
import {
  type MemberAction,
  memberPermissions,
  type WorkspaceMember,
  type WorkspaceRole,
} from "@work-system/ui/patterns/member/member-types";
import {
  ResetLinkDialogContent,
  TransferOwnershipDialogContent,
} from "@work-system/ui/screens/members/member-dialogs";
import {
  MembersScreen as MemberDirectory,
  type MemberStatusFilter,
  type MembersContent,
  type MembersSection,
  MembersTabHeader,
} from "@work-system/ui/screens/members/members-screen";
import {
  type OwnershipPlan,
  type ProjectOwner,
  ProjectOwnersDialog,
} from "@work-system/ui/screens/members/project-owners-dialog";
import { useEffect, useId, useState } from "react";
import { notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { key as conversationKey } from "../conversations/data";
import { projectKey } from "../projects/data";
import { messageError } from "./access-form";
import { accountKey, commands, isErrorCode } from "./api";
import { copyAccountText, InviteDialog } from "./invitations";
import { useAccountEvents } from "./live";

type Task = {
  action:
    | "deactivate"
    | "reassign"
    | "transfer-ownership"
    | "create-reset-link";
  id: string;
  active: boolean;
  role: WorkspaceRole;
  focusTarget: () => HTMLElement | null;
};
type Change = {
  id: string;
  label: string;
  reactivateFocus?: () => HTMLElement | null;
  targetRole?: "admin" | "member";
  work: () => Promise<unknown>;
};
export function MembersScreen(props: ScreenProps) {
  const { session } = props;
  const identity = [
    ...accountKey(session),
    session.member.role,
    session.member.active,
  ];
  return <WorkspaceMembers key={JSON.stringify(identity)} {...props} />;
}

function changingMember(
  client: QueryClient,
  key: readonly string[],
  id: string,
) {
  return client.isMutating({
    mutationKey: [...key, "directory-change"],
    exact: true,
    predicate: ({ state: { variables } }) =>
      !!variables &&
      typeof variables === "object" &&
      "id" in variables &&
      variables.id === id,
  });
}

function WorkspaceMembers(props: ScreenProps) {
  const size =
    props.placement === "floating"
      ? "floating"
      : props.placement === "drawer"
        ? "compact"
        : "standard";
  const { session, command, navigate } = props,
    client = useQueryClient(),
    key = accountKey(session);
  const [section, setSection] = useState<MembersSection>("members"),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState<MemberStatusFilter>("active");
  const [inviting, setInviting] = useState(props.location.id === "invite"),
    [task, setTask] = useState<Task | null>(null),
    [password, setPassword] = useState("");
  useAccountEvents(props);
  const members = useQuery({
    queryKey: [...key, "members", true],
    queryFn: ({ signal }) =>
      command(commands.listMembers, { includeDeactivated: true }, signal),
  });
  const current = members.data?.members.find(
    (member) => member.id === session.member.id,
  );
  const admin =
    members.isSuccess &&
    !!current?.active &&
    session.member.active &&
    current.role === session.member.role &&
    current.role !== "member";
  const me = admin
    ? current
    : { id: session.member.id, role: "member" as const };
  const invites = useQuery({
    queryKey: [...key, "invites"],
    enabled: admin,
    queryFn: ({ signal }) => command(commands.listInvites, {}, signal),
  });
  useEffect(() => {
    if (members.isPending || admin) return;
    setInviting(false);
    setSection("members");
    client.removeQueries({
      queryKey: [...accountKey(session), "invites"],
      exact: true,
    });
  }, [admin, members.isPending, client, session]);
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const changeKey = [...key, "directory-change"];
  const directKey = [...key, "directory-message"];
  const history = useMutationState({
    filters: { mutationKey: changeKey, exact: true },
    select: ({ state }) => {
      const input = state.variables;
      if (
        !input ||
        typeof input !== "object" ||
        !("id" in input) ||
        !("label" in input) ||
        typeof input.id !== "string" ||
        typeof input.label !== "string"
      )
        return;
      const role = "targetRole" in input ? input.targetRole : undefined;
      return {
        id: input.id,
        label: input.label,
        pending: state.status === "pending",
        roleChange:
          (role === "admin" || role === "member") &&
          (state.status === "pending" || state.status === "error")
            ? ({ target: role, status: state.status } as const)
            : undefined,
      };
    },
  });
  // The latest attempt supersedes errors from earlier requests, including on retry.
  const latest = new Map(
    history.filter((item) => !!item).map((item) => [item.id, item]),
  );
  const rows =
    members.data?.members.map((member) => {
      const roleChange = latest.get(member.id)?.roleChange;
      return {
        ...member,
        avatarUrl: member.avatar ?? undefined,
        roleChange: roleChange?.target === member.role ? undefined : roleChange,
      };
    }) ?? [];
  const target =
    admin && task
      ? rows.find(
          (member) =>
            member.id === task.id &&
            member.role === task.role &&
            member.active === task.active &&
            (task.action !== "reassign" || member.needsOwnerTransfer === true),
        )
      : undefined;
  // Losing authority or switching the target's status ends this decision,
  // even if a later roster update restores the previous state.
  useEffect(() => {
    if (task && !target) {
      setTask(null);
      setPassword("");
    }
  }, [task, target]);
  const change = useMutation({
    mutationKey: changeKey,
    retry: false,
    networkMode: "always",
    mutationFn: ({ work }: Change) => work(),
    onSuccess: refresh,
    onSettled: (_, __, { reactivateFocus }) => {
      if (reactivateFocus)
        requestAnimationFrame(() => {
          if (document.activeElement === document.body)
            reactivateFocus()?.focus();
        });
    },
    onError: (error, pending) => {
      if (pending.reactivateFocus) {
        notifyFailure(toast, "Couldn't reactivate this member.", error);
        void refresh();
        return;
      }
      notifyFailure(toast, "Couldn't save this setting.", error, () => {
        changeDirectory(pending);
      });
    },
  });
  function changeDirectory(pending: Change) {
    if (!changingMember(client, key, pending.id)) change.mutate(pending);
  }
  const direct = useMutation({
    mutationKey: directKey,
    mutationFn: (memberId: string) =>
      command(conversationCommands.openDirect, { memberId }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: conversationKey(props) });
    },
    onError: (error) =>
      notifyFailure(toast, "Couldn't open the conversation.", error),
  });
  const reset = useMutation({
    mutationFn: (memberId: string) =>
      command(settingsCommands.createReset, { memberId }),
    gcTime: 0,
  });
  const close = () => {
    setTask(null);
    setPassword("");
    reset.reset();
    confirm.reset();
  };
  const confirm = useMutation({
    mutationFn: async () => {
      if (!target || task?.action !== "transfer-ownership")
        throw new Error("Select a member.");
      await command(settingsCommands.transfer, {
        memberId: target.id,
        password,
      });
    },
    onSuccess: () => {
      close();
      void refresh();
    },
    onError: (error) => {
      notifyFailure(
        toast,
        "Couldn't save this setting.",
        error,
        () => {
          confirm.mutate();
        },
        error.message,
      );
    },
  });
  const permissions = target ? memberPermissions(me, target) : null;
  function onMember(
    member: WorkspaceMember,
    action: MemberAction,
    focusTarget: () => HTMLElement | null,
  ) {
    const allowed = memberPermissions(me, member),
      memberId = member.id;
    switch (action) {
      case "view-profile":
        return;
      case "edit-profile":
        if (memberId === me.id)
          window.dispatchEvent(
            new CustomEvent("work-system:open-settings", {
              detail: { section: "profile" },
            }),
          );
        return;
      case "copy-email":
        void copyAccountText(member.email, "Email copied");
        return;
      case "message":
        if (
          allowed.message &&
          !client.isMutating({ mutationKey: directKey, exact: true })
        )
          direct.mutate(memberId, {
            onSuccess: (dm) =>
              navigate({ kind: "channel", id: dm.id, title: dm.name }),
          });
        return;
      case "set-role-admin":
      case "set-role-member": {
        const role = action === "set-role-admin" ? "admin" : "member";
        if (allowed.changeRole)
          changeDirectory({
            id: memberId,
            label: "Changing role…",
            targetRole: role,
            work: () => command(settingsCommands.setRole, { memberId, role }),
          });
        return;
      }
      case "reactivate":
        if (!member.active && allowed.changeStatus)
          changeDirectory({
            id: memberId,
            label: "Reactivating…",
            reactivateFocus: focusTarget,
            work: () => command(settingsCommands.reactivate, { memberId }),
          });
        return;
      case "deactivate":
        if (!member.active || !allowed.changeStatus) return;
        break;
      case "reassign":
        if (!allowed.reassign) return;
        break;
      case "transfer-ownership":
        if (!allowed.transferOwnership) return;
        break;
      case "create-reset-link":
        if (!allowed.resetLink) return;
        reset.reset();
        reset.mutate(memberId);
        break;
    }
    confirm.reset();
    setPassword("");
    setTask({
      action,
      id: memberId,
      role: member.role,
      active: member.active,
      focusTarget,
    });
  }
  let content: MembersContent;
  if (members.isError || (admin && invites.isError))
    content = {
      state: "error",
      onRetry: () => {
        void members.refetch();
        if (admin) void invites.refetch();
      },
    };
  else if (members.isPending || (admin && invites.isPending))
    content = { state: "loading" };
  else
    content = {
      state: "ready",
      members: rows,
      invitations: admin ? (invites.data?.invites ?? []) : [],
    };
  const openInvite = admin ? () => setInviting(true) : undefined;
  return (
    <Toaster>
      <MemberDirectory
        viewer={me}
        section={admin ? section : "members"}
        search={search}
        status={status}
        content={content}
        size={size}
        header={
          size === "standard" && <MembersTabHeader onInvite={openInvite} />
        }
        onInvite={openInvite}
        onSectionChange={setSection}
        onSearchChange={setSearch}
        onStatusChange={setStatus}
        onMemberAction={onMember}
        memberProgress={(memberId) => {
          if (direct.isPending && direct.variables === memberId)
            return "Opening conversation…";
          const change = latest.get(memberId);
          return change?.pending ? change.label : undefined;
        }}
        isRevokingInvitation={(id) => !!latest.get(id)?.pending}
        onInvitationAction={(invite, action) => {
          const saved = invites.data?.invites.find(
            (item) => item.id === invite.id,
          );
          if (!admin || !saved || saved.status !== "pending") return;
          if (action === "copy-link" && saved.link)
            void copyAccountText(saved.link, "Link copied");
          if (
            action === "revoke" &&
            (me.role === "owner" || saved.role === "member")
          )
            changeDirectory({
              id: saved.id,
              label: "Revoking…",
              work: () => command(commands.revokeInvite, { id: saved.id }),
            });
        }}
      />
      {admin && inviting && (
        <InviteDialog
          {...props}
          role={me.role}
          onClose={() => setInviting(false)}
        />
      )}
      {target &&
        (task?.action === "deactivate" || task?.action === "reassign") &&
        permissions?.changeStatus && (
          <MemberDeactivation
            key={target.id}
            command={command}
            session={session}
            member={target}
            finalFocus={task.focusTarget}
            checkingMembers={members.isFetching}
            onClose={close}
          />
        )}
      {target &&
        task?.action === "create-reset-link" &&
        permissions?.resetLink && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) close();
            }}
          >
            <ResetLinkDialogContent
              name={target.name}
              link={reset.data?.link}
              error={reset.error?.message}
              onCopyLink={(link) => void copyAccountText(link, "Link copied")}
              onDone={close}
            />
          </Dialog>
        )}
      {target &&
        task?.action === "transfer-ownership" &&
        permissions?.transferOwnership && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !confirm.isPending) close();
            }}
          >
            <TransferOwnershipDialogContent
              name={target.name}
              password={password}
              onPasswordChange={setPassword}
              onSubmit={() => {
                if (!confirm.isPending) confirm.mutate();
              }}
              onCancel={close}
              pending={confirm.isPending}
              error={
                isErrorCode(confirm.error, "invalid_credentials")
                  ? "invalid_credentials"
                  : messageError(confirm.error)
              }
            />
          </Dialog>
        )}
    </Toaster>
  );
}

function MemberDeactivation({
  session,
  command,
  member,
  finalFocus,
  checkingMembers,
  onClose,
}: Pick<ScreenProps, "session" | "command"> & {
  member: WorkspaceMember;
  finalFocus: () => HTMLElement | null;
  checkingMembers: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const key = accountKey(session);
  const memberId = member.id;
  const refreshMembers = () =>
    client.invalidateQueries({ queryKey: [...key, "members"] });
  const save = useMutation({
    mutationKey: [...key, "directory-change"],
    retry: false,
    networkMode: "always",
    mutationFn: ({
      projectOwners,
    }: {
      id: string;
      label: string;
      projectOwners: ProjectOwner[];
    }) =>
      command(settingsCommands.deactivate, {
        memberId,
        expectedActive: member.active,
        projectOwners,
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: projectKey({ session }) });
    },
    onSettled: refreshMembers,
  });
  // Never reuse another dialog's roster, even when reopening the same member.
  const dialogId = useId();
  const [refreshing, setRefreshing] = useState(false);
  const queryKey = [...key, "deactivation-plan", memberId, dialogId];
  const plan = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      command(settingsCommands.deactivationPlan, { memberId }, signal),
    enabled: (query) => save.isIdle && query.state.status !== "error",
    retry: false,
    networkMode: "always",
    gcTime: 0,
    staleTime: Infinity,
  });
  const error = save.error ?? plan.error;
  let content: OwnershipPlan;
  if (
    (checkingMembers && !save.isPending) ||
    (plan.isFetching && !refreshing)
  ) {
    content = { state: "loading" };
  } else if (error) {
    if (isErrorCode(error, "forbidden")) {
      content = {
        state: "error",
        message:
          "A workspace manager with access to all affected projects must do this.",
      };
    } else if (
      isErrorCode(error, "conflict") ||
      isErrorCode(error, "not_found")
    ) {
      content = {
        state: "error",
        message: "Member status changed. Review the member again.",
      };
    } else if (save.isError) {
      const stale =
        isErrorCode(error, "invalid_project_owner") ||
        isErrorCode(error, "project_owners_required");
      content = {
        state: "error",
        message: stale
          ? "Project ownership or membership changed. Review the projects again."
          : "Couldn’t save changes. Refresh the list before trying again.",
        retry: "Refresh",
      };
    } else {
      content = {
        state: "error",
        message: "Couldn’t load projects.",
        retry: "Try again",
      };
    }
  } else if (plan.data) {
    content = { state: "ready", projects: plan.data.projects, refreshing };
  } else {
    content = { state: "loading" };
  }
  return (
    <ProjectOwnersDialog
      member={member}
      finalFocus={finalFocus}
      plan={content}
      pending={save.isPending}
      onClose={() => {
        if (!member.active && plan.data?.projects.length === 0)
          void refreshMembers();
        onClose();
      }}
      onRefresh={() => {
        if (content.state === "ready") setRefreshing(true);
        save.reset();
        void plan.refetch().finally(() => setRefreshing(false));
      }}
      onConfirm={(projectOwners) => {
        const current = client.getQueryState(queryKey);
        if (
          !save.isIdle ||
          changingMember(client, key, memberId) ||
          current?.fetchStatus !== "idle" ||
          current.isInvalidated ||
          current.data !== plan.data
        )
          return;
        save.mutate(
          {
            id: memberId,
            label: member.active ? "Deactivating…" : "Reassigning projects…",
            projectOwners,
          },
          { onSuccess: onClose },
        );
      }}
    />
  );
}
