import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ConversationChannel,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { formatPostDate } from "@work-system/ui/lib/date-time";
import {
  AddPeopleDialog,
  ConversationDetailsDialog,
  LeaveConversationDialog,
} from "@work-system/ui/patterns/dm/group-dm-dialogs";
import type { PickablePeople } from "@work-system/ui/patterns/dm/people-picker";
import { MembersDialog } from "@work-system/ui/screens/channel/members-dialog";
import { useState } from "react";
import { failureText } from "../../action-failure";
import { CommandError } from "../../api";
import type { SidebarProps } from "../../feature";
import { key, usePeople } from "./data";
import { postAuthor } from "./post-author";

type Access = Pick<SidebarProps, "session" | "command">;
type People = ReturnType<typeof usePeople>;

/** The Dialogs a group DM opens from its tab header and sidebar menu (05 DM-15~DM-17). */
export type GroupDmDialog = "details" | "leave" | "members" | "add-people";

export function GroupDmDialogs({
  channelId,
  dialog,
  onDialogChange,
  ...p
}: Access & {
  channelId: string;
  dialog: GroupDmDialog;
  onDialogChange: (dialog: GroupDmDialog | undefined) => void;
}) {
  const client = useQueryClient();
  const channel = useQuery({
    queryKey: [...key(p), "channel", channelId],
    queryFn: ({ signal }) => p.command(c.getChannel, { channelId }, signal),
  });
  const people = usePeople(p);
  const leave = useMutation({
    mutationFn: () => p.command(c.leaveChannel, { channelId }),
    onSuccess: () => {
      onDialogChange(undefined);
      // The open frame turns into the no-access screen (05 DM-17, 02 P-09).
      return client.invalidateQueries({ queryKey: key(p) });
    },
  });
  const room = channel.data;
  const close = (open: boolean) => {
    if (!open) onDialogChange(undefined);
  };
  if (dialog === "leave")
    return (
      <LeaveConversationDialog
        open
        onOpenChange={close}
        onLeave={() => leave.mutate()}
        leaving={leave.isPending}
        leaveFailed={
          leave.isError &&
          failureText("Couldn't leave the conversation.", leave.error)
        }
      />
    );
  if (!room) return null;
  if (dialog === "details")
    return (
      <ConversationDetails
        {...p}
        room={room}
        createdBy={
          postAuthor(
            { authorId: room.creatorId },
            people.data?.members,
            p.session.member,
          ).name
        }
        createdAt={formatPostDate(room.createdAt)}
        onOpenChange={close}
        onLeave={() => onDialogChange("leave")}
      />
    );
  if (dialog === "members")
    return (
      <GroupMembers
        room={room}
        people={people}
        onOpenChange={close}
        onAddPeople={() => onDialogChange("add-people")}
      />
    );
  return (
    <AddPeople
      {...p}
      room={room}
      people={people}
      onOpenChange={close}
      onDone={() => onDialogChange(undefined)}
      onCancel={() => onDialogChange("members")}
    />
  );
}

function ConversationDetails({
  room,
  createdBy,
  createdAt,
  onOpenChange,
  onLeave,
  ...p
}: Access & {
  room: ConversationChannel;
  createdBy: string;
  createdAt: string;
  onOpenChange: (open: boolean) => void;
  onLeave: () => void;
}) {
  const client = useQueryClient();
  const [name, setName] = useState(room.groupName ?? "");
  const [description, setDescription] = useState(room.description);
  const save = useMutation({
    mutationFn: () =>
      p.command(c.updateChannel, { channelId: room.id, name, description }),
    onSuccess: (saved) => {
      setName(saved.groupName ?? "");
      setDescription(saved.description);
      return client.invalidateQueries({ queryKey: key(p) });
    },
  });
  const participantNames = room.participants
    .filter((person) => person.id !== p.session.member.id)
    .map((person) => person.name)
    .sort((a, b) => a.localeCompare(b))
    .join(", ");
  return (
    <ConversationDetailsDialog
      open
      onOpenChange={onOpenChange}
      displayName={room.name}
      name={name}
      onNameChange={setName}
      participantNames={participantNames}
      description={description}
      onDescriptionChange={setDescription}
      saving={save.isPending}
      saveFailed={
        save.isError && failureText("Couldn't save changes.", save.error)
      }
      onSave={() => save.mutate()}
      createdBy={createdBy}
      createdAt={createdAt}
      onLeave={onLeave}
    />
  );
}

function GroupMembers({
  room,
  people,
  onOpenChange,
  onAddPeople,
}: {
  room: ConversationChannel;
  people: People;
  onOpenChange: (open: boolean) => void;
  onAddPeople: () => void;
}) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const members = room.participants
    .map((person) => ({
      id: person.id,
      name: person.name + (person.active ? "" : " (deactivated)"),
      email:
        people.data?.members.find((member) => member.id === person.id)?.email ??
        "",
      avatarSrc: person.avatar ?? undefined,
    }))
    .filter(
      (member) =>
        member.name.toLowerCase().includes(search) ||
        member.email.toLowerCase().includes(search),
    );
  return (
    <MembersDialog
      open
      onOpenChange={onOpenChange}
      memberCount={room.memberCount}
      members={members}
      query={query}
      onQueryChange={setQuery}
      onAddPeople={onAddPeople}
    />
  );
}

function AddPeople({
  room,
  people,
  onOpenChange,
  onDone,
  onCancel,
  ...p
}: Access & {
  room: ConversationChannel;
  people: People;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const client = useQueryClient();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [unavailableIds, setUnavailableIds] = useState<string[]>([]);
  const joined = new Set(room.participants.map((person) => person.id));
  const add = useMutation({
    mutationFn: (memberIds: string[]) =>
      p.command(c.addMembers, {
        channelId: room.id,
        memberIds,
        // Older servers require this field for group DMs.
        share_history: true,
      }),
    onMutate: () => setUnavailableIds([]),
    onSuccess: () => {
      onDone();
      return client.invalidateQueries({ queryKey: key(p) });
    },
    onError: async (error, memberIds) => {
      if (
        !(error instanceof CommandError && error.code === "member_unavailable")
      )
        return;
      // The server turns the whole request away without naming anyone, so
      // mark the picked people who joined or were deactivated meanwhile.
      const [members, channel] = await Promise.all([
        people.refetch(),
        p.command(c.getChannel, { channelId: room.id }),
      ]);
      const participants = new Set(channel.participants.map(({ id }) => id));
      setUnavailableIds(
        memberIds.filter(
          (id) =>
            participants.has(id) ||
            !members.data?.members.some(
              (member) => member.id === id && member.active,
            ),
        ),
      );
      void client.invalidateQueries({ queryKey: key(p) });
    },
  });
  const candidates: PickablePeople = people.isError
    ? { state: "error", onRetry: () => void people.refetch() }
    : !people.data
      ? { state: "loading" }
      : {
          state: "ready",
          people: people.data.members
            .filter(
              (member) =>
                // Picked people stay listed when they turn out unavailable.
                (member.active && !joined.has(member.id)) ||
                selectedIds.includes(member.id),
            )
            .map((member) => ({
              id: member.id,
              name: member.name,
              email: member.email,
              avatarSrc: member.avatar ?? undefined,
            })),
        };
  const unavailable = unavailableIds.filter((id) => selectedIds.includes(id));
  // Unavailable people are marked on their own rows, so the general failure
  // line stays hidden after they are removed from the selection.
  const markedUnavailable =
    add.error instanceof CommandError &&
    add.error.code === "member_unavailable" &&
    unavailableIds.length > 0;
  return (
    <AddPeopleDialog
      open
      onOpenChange={onOpenChange}
      conversationName={room.name}
      people={candidates}
      selectedIds={selectedIds}
      onSelectedIdsChange={setSelectedIds}
      onAdd={() => add.mutate(selectedIds)}
      adding={add.isPending}
      unavailableIds={unavailable}
      addFailed={
        add.isError &&
        !markedUnavailable &&
        failureText("Couldn't add people.", add.error)
      }
      onCancel={onCancel}
    />
  );
}
