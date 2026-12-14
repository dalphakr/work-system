import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands } from "@work-system/protocol/conversations";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { Toaster, toast } from "@work-system/ui/components/ui/toast";
import {
  type MemberAction,
  memberPermissions,
  type WorkspaceMember,
} from "@work-system/ui/patterns/member/member-types";
import {
  DeactivateMemberDialogContent,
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
import { useEffect, useState } from "react";
import { notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { key as conversationKey } from "../conversations/data";
import { messageError } from "./access-form";
import { accountKey, commands, isErrorCode } from "./api";
import { copyAccountText, InviteDialog } from "./invitations";
import { useAccountEvents } from "./live";

type Task = {
  action: "deactivate" | "transfer-ownership" | "create-reset-link";
  id: string;
};
type Change = {
  id: string;
  label: string;
  targetRole?: "admin" | "member";
  work: () => Promise<unknown>;
};
export function MembersScreen(props: ScreenProps) {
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
  const me = current ?? session.member;
  const admin =
    members.isSuccess && !!current?.active && current.role !== "member";
  const invites = useQuery({
    queryKey: [...key, "invites"],
    enabled: admin,
    queryFn: ({ signal }) => command(commands.listInvites, {}, signal),
  });
  useEffect(() => {
    if (members.isPending || admin) return;
    setInviting(false);
    setSection("members");
    setTask(null);
    setPassword("");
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
  const target = rows.find((member) => member.id === task?.id);
  const change = useMutation({
    mutationKey: changeKey,
    mutationFn: ({ work }: Change) => work(),
    onSuccess: refresh,
    onError: (error, pending) => {
      notifyFailure(toast, "Couldn't save this setting.", error, () => {
        changeDirectory(pending);
      });
    },
  });
  function changeDirectory(pending: Change) {
    if (
      !client.isMutating({
        mutationKey: changeKey,
        exact: true,
        predicate: ({ state }) => {
          const input = state.variables;
          return (
            !!input &&
            typeof input === "object" &&
            "id" in input &&
            input.id === pending.id
          );
        },
      })
    )
      change.mutate(pending);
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
      if (!target || !task) throw new Error("Select a member.");
      if (task.action === "deactivate")
        await command(settingsCommands.deactivate, { memberId: target.id });
      else if (task.action === "transfer-ownership")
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
  function onMember(member: WorkspaceMember, action: MemberAction) {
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
        if (allowed.changeStatus)
          changeDirectory({
            id: memberId,
            label: "Reactivating…",
            work: () => command(settingsCommands.reactivate, { memberId }),
          });
        return;
      case "deactivate":
        if (!allowed.changeStatus) return;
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
    setTask({ action, id: memberId });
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
      {target && task?.action === "deactivate" && permissions?.changeStatus && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !confirm.isPending) close();
          }}
        >
          <DeactivateMemberDialogContent
            name={target.name}
            pending={confirm.isPending}
            error={confirm.error?.message}
            onDeactivate={() => {
              if (!confirm.isPending) confirm.mutate();
            }}
          />
        </AlertDialog>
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
