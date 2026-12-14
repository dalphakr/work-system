import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { type RdbSummary, rdbCommands } from "@work-system/protocol/rdb";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { DatabaseMembersDialogContent } from "@work-system/ui/screens/structured-data/database-dialogs";
import {
  ItemListSkeleton,
  LoadErrorAlert,
} from "@work-system/ui/screens/structured-data/structured-data-states";
import { useEffect, useRef, useState } from "react";
import { notifyFailure } from "../../action-failure";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { applyStructureEvent } from "./structure-events";

export function useDatabaseMembersDialog(
  p: ScreenProps,
  database?: RdbSummary,
) {
  const [opened, setOpened] = useState<string>();
  const scope = JSON.stringify([
    p.session.workspace.id,
    p.session.member.id,
    database?.id,
  ]);

  useEffect(() => {
    setOpened((current) => (current === scope ? current : undefined));
  }, [scope]);

  return {
    open: () => setOpened(scope),
    dialog: database && opened === scope && (
      <DatabaseMembersDialog
        key={scope}
        p={p}
        database={database}
        onClose={() => setOpened(undefined)}
      />
    ),
  };
}

function DatabaseMembersDialog({
  p,
  database,
  onClose,
}: {
  p: ScreenProps;
  database: RdbSummary;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const [workspace, member] = [p.session.workspace.id, p.session.member.id];
  const scope = ["rdb", workspace, member];
  const canManage =
    database.kind === "builtin" &&
    (database.my_role === "owner" || database.my_role === "admin");
  const submitting = useRef(false);
  const roster = useQuery({
    queryKey: [...scope, "members", database.id],
    queryFn: ({ signal }) =>
      p.command(rdbCommands.listMembers, { rdbId: database.id }, signal),
    retry: false,
  });
  const people = useQuery({
    queryKey: [...scope, "member-candidates", database.id],
    queryFn: ({ signal }) =>
      p.command(accountCommands.listMembers, { status: "active" }, signal),
    enabled: canManage,
    retry: false,
  });
  const manage = useMutation({
    mutationFn: ({ memberId, add }: { memberId: string; add: boolean }) => {
      const rdbId = database.id;
      return add
        ? p.command(rdbCommands.addMembers, { rdbId, memberIds: [memberId] })
        : p.command(rdbCommands.removeMember, { rdbId, memberId });
    },
    onError: (error, change) => {
      notifyFailure(toast, "Couldn't update database members.", error, () => {
        submitting.current = true;
        manage.mutate(change);
      });
    },
    onSettled: refreshRoster,
  });
  const refreshAccess = () =>
    applyStructureEvent(
      { type: "rdb.accessRevoked", payload: { rdbId: database.id } },
      client,
      workspace,
      member,
      window,
    );
  const leave = useMutation({
    mutationFn: () => p.command(rdbCommands.leave, { rdbId: database.id }),
    onSuccess: (result) => {
      if (database.visibility === "private" && result.my_role === null) {
        refreshAccess();
        onClose();
      }
    },
    onError: (error) => {
      if (error instanceof CommandError && error.status === 404) {
        refreshAccess();
        onClose();
        return;
      }
      notifyFailure(toast, "Couldn't leave the database.", error, () => {
        submitting.current = true;
        leave.mutate();
      });
    },
    onSettled: refreshRoster,
  });
  async function refreshRoster() {
    try {
      await client.invalidateQueries({ queryKey: scope });
    } finally {
      submitting.current = false;
    }
  }
  const members = roster.isSuccess ? roster.data.members : [];
  const self = members.find((row) => row.id === member);
  const listed = new Set(members.map(({ id }) => id));
  function updateMember(memberId: string, add: boolean) {
    if (!canManage || !roster.isSuccess || submitting.current) return;
    if (
      add
        ? listed.has(memberId) ||
          !people.data?.members.some(
            ({ id, active }) => id === memberId && active,
          )
        : !members.some(
            ({ id, role }) =>
              id === memberId && id !== member && role !== "owner",
          )
    )
      return;
    submitting.current = true;
    manage.mutate({ memberId, add });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DatabaseMembersDialogContent
        databaseName={database.display_name}
        members={members.map(({ avatar, ...row }) => ({
          ...row,
          avatarSrc: avatar ?? undefined,
        }))}
        canManage={canManage && roster.isSuccess}
        canAssignAdmin={false}
        candidates={
          canManage && roster.isSuccess && people.data
            ? people.data.members
                .filter(({ id, active }) => active && !listed.has(id))
                .map(({ avatar, ...person }) => ({
                  ...person,
                  avatarSrc: avatar ?? undefined,
                }))
            : []
        }
        onAddPerson={(id) => updateMember(id, true)}
        onRemove={(id) => updateMember(id, false)}
        leave={
          self && self.role !== "owner" && database.my_role
            ? {
                memberId: member,
                pending: leave.isPending,
                onClick: () => {
                  if (submitting.current) return;
                  submitting.current = true;
                  leave.mutate();
                },
              }
            : undefined
        }
        status={
          roster.isPending ? (
            <ItemListSkeleton />
          ) : roster.isError ? (
            <LoadErrorAlert
              message="Couldn't load database members"
              onRetry={() => void roster.refetch()}
            />
          ) : canManage && people.isError ? (
            <LoadErrorAlert
              message="Couldn't load people to add"
              onRetry={() => void people.refetch()}
            />
          ) : undefined
        }
      />
    </Dialog>
  );
}
