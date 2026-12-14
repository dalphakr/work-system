import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Toaster, toast } from "@work-system/ui/components/ui/toast";
import {
  InviteDialogContent,
  type InviteError,
  type InviteValues,
} from "@work-system/ui/screens/members/invite-dialog";
import { useEffect, useRef, useState } from "react";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { createUuid } from "../../uuid";
import { messageError } from "./access-form";
import { accountKey, commands, isErrorCode, type Member } from "./api";
import { ReadFailure, retryingRead } from "./fields";
import { useAccountEvents } from "./live";

export async function copyAccountText(text: string, title: string) {
  try {
    await copyText(text);
    toast.add({ title, type: "success" });
  } catch {
    toast.add({
      title: "Couldn't copy. Select the text and copy it.",
      type: "error",
    });
  }
}
export function InviteDialog({
  session,
  command,
  role,
  onClose,
}: Pick<ScreenProps, "session" | "command"> & {
  role: Member["role"];
  onClose: () => void;
}) {
  const [values, setValues] = useState<InviteValues>({
    email: "",
    role: "member",
  });
  const attempt = useRef<(InviteValues & { request_id: string }) | null>(null);
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: () => {
      const email = values.email.trim().toLowerCase();
      const inviteRole = role === "owner" ? values.role : "member";
      const previous = attempt.current;
      const request =
        previous?.email === email && previous.role === inviteRole
          ? previous
          : { email, role: inviteRole, request_id: createUuid() };
      attempt.current = request;
      return command(commands.createInvite, request);
    },
    onSuccess: () =>
      client.invalidateQueries({
        queryKey: [...accountKey(session), "invites"],
      }),
  });
  const invite = create.data;
  let error: InviteError | undefined = messageError(create.error);
  if (isErrorCode(create.error, "already_a_member")) error = "already_a_member";
  if (isErrorCode(create.error, "member_deactivated"))
    error = "member_deactivated";
  if (
    isErrorCode(create.error, "invalid_input") ||
    isErrorCode(create.error, "validation_failed")
  )
    error = "invalid_email";
  if (invite && !invite.link)
    error = { message: "This invitation no longer has an active link." };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <InviteDialogContent
        canInviteAdmin={role === "owner"}
        state={
          invite?.link
            ? {
                step: "created",
                link: invite.link,
                email: invite.email,
                emailStatus: invite.emailStatus,
              }
            : { step: "form", values, pending: create.isPending, error }
        }
        onValuesChange={(v) => {
          setValues(v);
          create.reset();
        }}
        onSubmit={() => {
          if (!create.isPending) create.mutate();
        }}
        onCancel={onClose}
        onDone={onClose}
        onInviteAnother={() => {
          attempt.current = null;
          setValues({ email: "", role: "member" });
          create.reset();
        }}
        onCopyLink={(url) => void copyAccountText(url, "Link copied")}
      />
    </Dialog>
  );
}

// The shell mounts this dialog over the current frame for the workspace menu action.
export function AccountInviteDialog({
  session,
  command,
  onClose,
}: Pick<ScreenProps, "session" | "command"> & { onClose: () => void }) {
  useAccountEvents({ session, command });
  const identity = useQuery({
    queryKey: [...accountKey(session), "me"],
    queryFn: ({ signal }) => command(commands.getSession, {}, signal),
    retry: false,
  });
  const member = identity.data?.member;
  const denied = !!member && (!member.active || member.role === "member");
  useEffect(() => {
    if (denied) onClose();
  }, [denied, onClose]);
  if (denied) return null;
  if (identity.isError || !member)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Invite people</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {identity.isError || retryingRead(identity) ? (
              <ReadFailure query={identity} />
            ) : (
              <Skeleton
                className="h-9 w-full"
                aria-label="Loading invitation permissions"
              />
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
    );
  return (
    <Toaster>
      <InviteDialog
        session={session}
        command={command}
        role={member.role}
        onClose={onClose}
      />
    </Toaster>
  );
}
