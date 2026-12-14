import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { DmIcon } from "@work-system/ui/patterns/dm/dm-conversation";
import {
  NewMessageDialog,
  type NewMessagePeople,
} from "@work-system/ui/patterns/dm/new-message-dialog";
import { Tab, type TabProps } from "@work-system/ui/shell/tab";
import { Hash } from "lucide-react";
import { useRef, useState } from "react";
import { failureText } from "./action-failure";
import { callCommand } from "./api";
import { channelTabTitle } from "./channel-tab-title";
import type { ScreenLocation, Session } from "./feature";
import { key, usePeople } from "./features/conversations/data";
import { dmView } from "./features/conversations/direct";
import { createUuid } from "./uuid";

export const newMessageEvent = "work-system:new-message";
export function ChannelTab({
  id,
  session,
  ...tab
}: Omit<TabProps, "icon"> & {
  id: string | undefined;
  session: Session;
}) {
  const channel = useQuery({
    queryKey: [...key({ session }), "channel", id],
    queryFn: ({ signal }) =>
      callCommand(c.getChannel, { channelId: id ?? "" }, signal),
    enabled: !!id,
    staleTime: 30000,
  });
  const row = channel.isSuccess ? channel.data : undefined;
  const dm =
    row && ["self", "dm", "group_dm"].includes(row.type)
      ? dmView(row, session.member.id)
      : undefined;
  return (
    <Tab
      {...tab}
      title={channelTabTitle(tab.title, row, session.workspace.name)}
      icon={
        dm ? (
          <span aria-hidden="true" data-dm-kind={dm.kind}>
            <DmIcon size="tab" conversation={dm} />
          </span>
        ) : (
          <Hash size={16} aria-hidden="true" />
        )
      }
    />
  );
}
export function NewMessage({
  session,
  onClose,
  onOpen,
}: {
  session: Session;
  onClose: () => void;
  onOpen: (location: ScreenLocation) => void;
}) {
  const access = { session, command: callCommand };
  const members = usePeople(access);
  const [chosen, setChosen] = useState<string[]>([]);
  const [name, setName] = useState("");
  // dm.createGroup returns the same group DM for a retried channelId, so a
  // new choice of people or name gets a new one.
  const [channelId, setChannelId] = useState(createUuid);
  const submitting = useRef(false);
  const requestSettled = () => {
    submitting.current = false;
  };
  const client = useQueryClient();
  const existing = useQuery({
    queryKey: [...key({ session }), "dm", "existing", ...[...chosen].sort()],
    queryFn: ({ signal }) =>
      callCommand(c.listDirect, { memberIds: chosen }, signal),
    enabled: chosen.length > 1,
    retry: false,
  });
  const existingPending =
    chosen.length > 1 && (existing.isPending || existing.isFetching);
  const start = useMutation({
    mutationFn: async (ids: string[]) => {
      const first = ids[0];
      if (!first) throw new Error("Choose a member.");
      return ids.length === 1
        ? callCommand(c.openDirect, { memberId: first })
        : callCommand(c.createGroup, { channelId, memberIds: ids, name });
    },
    onSettled: requestSettled,
  });
  // 06 DM: a group DM I closed is hidden only from my list, so opening it from
  // Existing conversations reopens it there first (dm.open by channelId).
  const reopen = useMutation({
    mutationFn: (id: string) => callCommand(c.openDirect, { channelId: id }),
    onSettled: requestSettled,
  });
  function opened(room: { id: string; name: string }) {
    void client.invalidateQueries({ queryKey: key({ session }) });
    onOpen({ kind: "channel", id: room.id, title: room.name });
  }
  const people: NewMessagePeople = members.isError
    ? { state: "error", onRetry: () => void members.refetch() }
    : !members.data
      ? { state: "loading" }
      : {
          state: "ready",
          people: members.data.members
            .filter((m) => m.active && m.id !== session.member.id)
            .map((m) => ({
              id: m.id,
              name: m.name,
              email: m.email,
              avatarSrc: m.avatar ?? undefined,
            })),
        };
  return (
    <NewMessageDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      people={people}
      selectedIds={chosen}
      onSelectedIdsChange={(ids) => {
        if (submitting.current) return;
        setChosen(ids);
        setChannelId(createUuid());
      }}
      name={name}
      onNameChange={(value) => {
        if (submitting.current) return;
        setName(value);
        setChannelId(createUuid());
      }}
      existingConversations={
        chosen.length > 1 && !existingPending && existing.isSuccess
          ? existing.data.map((row) => {
              const conversation = dmView(row, session.member.id);
              return {
                ...conversation,
                participantNames: row.participants
                  .map(({ name }) => name)
                  .join(", "),
                timestamp: conversation.lastPost?.timestamp,
                timestampTitle: conversation.lastPost?.timestampTitle,
              };
            })
          : undefined
      }
      existingPending={existingPending}
      retryExisting={
        chosen.length > 1 && existing.isError && !existingPending
          ? () => void existing.refetch()
          : undefined
      }
      onOpenExisting={(id) => {
        if (submitting.current || start.isPending || reopen.isPending) return;
        submitting.current = true;
        start.reset();
        reopen.mutate(id, { onSuccess: opened });
      }}
      starting={start.isPending || reopen.isPending}
      openingExistingId={reopen.isPending ? reopen.variables : undefined}
      startFailed={
        (start.isError || reopen.isError) &&
        failureText(
          "Couldn't start the conversation.",
          start.error ?? reopen.error,
        )
      }
      onStart={() => {
        if (
          existingPending ||
          submitting.current ||
          start.isPending ||
          reopen.isPending
        )
          return;
        submitting.current = true;
        reopen.reset();
        start.mutate(chosen, { onSuccess: opened });
      }}
    />
  );
}
