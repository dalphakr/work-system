import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownView } from "@work-system/markdown";
import { contextCommands } from "@work-system/protocol/context";
import {
  type ConversationChannel,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { fileCommands } from "@work-system/protocol/projects";
import { Alert, AlertDescription } from "@work-system/ui/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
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
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { InputGroupAddon } from "@work-system/ui/components/ui/input-group";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { relativeTime } from "@work-system/ui/lib/date-time";
import { ChannelContextSection } from "@work-system/ui/patterns/agent/channel-context-section";
import {
  ChannelDetailsDialog,
  type ChannelDetailsDialogProps,
} from "@work-system/ui/screens/channel/channel-details-dialog";
import { MembersDialog } from "@work-system/ui/screens/channel/members-dialog";
import { RotateCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { failureText } from "../../action-failure";
import { CommandError } from "../../api";
import type { SidebarProps } from "../../feature";
import { folderPath, treeFolders } from "./channels";
import { key, useChannels, usePeople } from "./data";
import { cloudAgentServiceNames } from "./post-author";

type Access = Pick<SidebarProps, "session" | "command">;
type Room = ConversationChannel & { canManage?: boolean };

export function channelFamily(
  room: ConversationChannel &
    Pick<z.output<typeof c.getChannel.output>, "projectFamily">,
  channels: readonly ConversationChannel[],
) {
  if (room.projectFamily)
    return {
      isMain: room.isMain === true,
      parentChannels: room.projectFamily.parents.map((item) => item.name),
      subChannels: room.projectFamily.children.map((item) => item.name),
    };
  // Servers without the channel.get hierarchy only list messenger channels.
  const projectChannels = room.projectId
    ? channels.filter((c) => c.projectId === room.projectId)
    : [];
  const mainByFolder = new Map<string, ConversationChannel>();
  for (const channel of projectChannels)
    if (channel.isMain ?? (channel.folderPath === "" && channel.isDefault))
      mainByFolder.set(channel.folderPath, channel);
  function parents(path: string) {
    const result: ConversationChannel[] = [];
    const parts = path.split("/").filter(Boolean);
    while (parts.length) {
      parts.pop();
      const main = mainByFolder.get(parts.join("/"));
      if (main) result.push(main);
    }
    return result;
  }
  return {
    isMain: mainByFolder.get(room.folderPath)?.id === room.id,
    parentChannels: parents(room.folderPath).map((c) => c.name),
    subChannels: projectChannels
      .filter((c) =>
        parents(c.folderPath).some((parent) => parent.id === room.id),
      )
      .map((c) => c.name),
  };
}

/** Folders of a project's default branch, `/` first (01 C-20). */
function useProjectFolders(p: Access, projectId: string | null) {
  return useQuery({
    queryKey: [...key(p), "folders", projectId],
    queryFn: ({ signal }) =>
      p.command(fileCommands.listTree, { projectId: projectId ?? "" }, signal),
    enabled: !!projectId,
    select: (tree) => treeFolders(tree.paths),
  });
}

/**
 * Channel details (01 채널 정보 Dialog). A channel manager edits the name and
 * description in place (C-09); everyone else reads them.
 */
export function ChannelDetails({
  room,
  onOpenChange,
  defaultBranch,
  failure,
  info,
  ...p
}: Access & {
  room: Room;
  onOpenChange: (open: boolean) => void;
  /** The project's default branch, for a project channel (01 C-27). */
  defaultBranch?: string;
  /** Why an action from the Dialog's buttons failed, such as Set as main channel. */
  failure?: string;
  info: Omit<
    ChannelDetailsDialogProps,
    | "open"
    | "onOpenChange"
    | "name"
    | "description"
    | "edit"
    | "context"
    | "folderMissingFrom"
  >;
}) {
  const client = useQueryClient();
  const [name, setName] = useState(room.name);
  const [description, setDescription] = useState(room.description);
  const folders = useProjectFolders(
    p,
    room.type === "project" && defaultBranch ? room.projectId : null,
  );
  // A channel keeps working when its folder leaves the default branch, and
  // its details say so (C-27). The top-level folder is always there.
  const folderMissingFrom =
    defaultBranch &&
    room.folderPath &&
    folders.data &&
    !folders.data.includes(room.folderPath)
      ? defaultBranch
      : undefined;
  const save = useMutation({
    mutationFn: () =>
      p.command(c.updateChannel, {
        channelId: room.id,
        name: name.trim(),
        description,
      }),
    onSuccess: (saved) => {
      setName(saved.name);
      setDescription(saved.description);
      return client.invalidateQueries({ queryKey: key(p) });
    },
  });
  const nameTaken =
    save.error instanceof CommandError && save.error.code === "name_taken";
  // channel.update refuses an archived channel even for its manager (C-10).
  const manages =
    !!room.canManage &&
    !room.archived &&
    (room.type === "workspace" || room.type === "project");
  const saveFailed = manages && save.isError && !nameTaken;
  // 04 8-2 & 화면(채널 Context 보기): load, refresh, and edit channel Context.
  const contextKey = [...key(p), "channel-context", room.id];
  const channelContext = useQuery({
    queryKey: contextKey,
    queryFn: ({ signal }) =>
      p.command(contextCommands.getChannel, { channelId: room.id }, signal),
    retry: false,
    // A scheduled refresh that fails again sends no event, so poll while it runs.
    refetchInterval: (query) =>
      query.state.data?.state === "updating" ? 5000 : false,
  });
  const [editingContext, setEditingContext] = useState<string | null>(null);
  const refreshContext = useMutation({
    mutationFn: async () => {
      const result = await p.command(contextCommands.refresh, {
        channelId: room.id,
      });
      if (result.state === "unavailable")
        throw Error("Couldn't update the summary.");
      await channelContext.refetch();
    },
  });
  const saveContext = useMutation({
    mutationFn: (summary: string) =>
      p.command(contextCommands.editChannel, { channelId: room.id, summary }),
    onSuccess: (updated, submitted) => {
      client.setQueryData(contextKey, updated);
      setEditingContext((current) => (current === submitted ? null : current));
    },
  });
  const contextSummary = channelContext.data?.summary?.trim();
  const contextSection = (
    <div className="flex flex-col gap-3">
      {(saveFailed || failure) && (
        <Alert variant="destructive">
          <AlertDescription>
            {saveFailed
              ? failureText("Couldn't save changes.", save.error)
              : failure}
          </AlertDescription>
        </Alert>
      )}
      <ChannelContextSection
        summary={
          contextSummary ? <MarkdownView source={contextSummary} /> : undefined
        }
        updatedAt={
          channelContext.data?.updatedAt
            ? relativeTime(channelContext.data.updatedAt)
            : undefined
        }
        eventCount={channelContext.data?.events.length}
        updating={
          refreshContext.isPending || channelContext.data?.state === "updating"
        }
        failed={
          refreshContext.isError || channelContext.data?.state === "failed"
        }
        onRefresh={() => refreshContext.mutate()}
        onRetry={() => refreshContext.mutate()}
        onEdit={
          room.joined
            ? () => setEditingContext(channelContext.data?.summary ?? "")
            : undefined
        }
        editing={
          editingContext !== null
            ? {
                value: editingContext,
                onValueChange: setEditingContext,
                saving: saveContext.isPending,
                onSave: () => {
                  if (!saveContext.isPending)
                    saveContext.mutate(editingContext);
                },
                onCancel: () => {
                  saveContext.reset();
                  setEditingContext(null);
                },
              }
            : undefined
        }
      />
      {saveContext.isError && (
        <Alert variant="destructive">
          <AlertDescription>
            {failureText("Couldn't save the summary.", saveContext.error)}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
  return (
    <ChannelDetailsDialog
      open
      onOpenChange={onOpenChange}
      name={room.name}
      description={room.description}
      folderMissingFrom={folderMissingFrom}
      edit={
        manages
          ? {
              name,
              onNameChange: (next) => {
                // C-05: a channel name has no "#" or line break and is at
                // most 80 characters.
                setName(next.replace(/[#\r\n]/g, "").slice(0, 80));
                if (save.isError) save.reset();
              },
              description,
              onDescriptionChange: (next) => {
                setDescription(next.slice(0, 250));
                if (save.isError) save.reset();
              },
              nameTaken,
              saving: save.isPending,
              onSave: () => save.mutate(),
            }
          : undefined
      }
      context={contextSection}
      {...info}
    />
  );
}

/**
 * Move to folder (01 C-27). A channel manager moves a project channel to
 * another folder of its project. A folder without channels makes it the
 * folder's main channel (C-26).
 */
export function MoveChannel({
  room,
  projectName,
  onOpenChange,
  ...p
}: Access & {
  room: ConversationChannel;
  projectName: string;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const current = room.folderPath || "/";
  const [folder, setFolder] = useState(current);
  const folders = useProjectFolders(p, room.projectId);
  const channels = useChannels(p);
  const move = useMutation({
    mutationFn: () =>
      p.command(c.moveChannel, {
        channelId: room.id,
        folderPath: folderPath(folder),
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: key(p) });
      onOpenChange(false);
    },
  });
  // The command input refuses a path outside the repository before the
  // request leaves (callCommand), and the server refuses the same way. Both
  // arrive as invalid_input.
  const invalid =
    move.error instanceof CommandError && move.error.code === "invalid_input";
  const target = folderPath(folder);
  const same = target === room.folderPath;
  const validTarget = c.moveChannel.input.safeParse({
    channelId: room.id,
    folderPath: target,
  }).success;
  // The channel becomes main where no other channel is left (C-26). Until
  // the channels load, no folder claims it.
  const becomesMain =
    !same &&
    validTarget &&
    !!channels.data &&
    !channels.data.some(
      (row) =>
        row.id !== room.id &&
        row.projectId === room.projectId &&
        row.folderPath === target &&
        !row.archived,
    );
  // The current folder stays listed even after it left the default branch.
  const items = folders.data
    ? [...new Set([...folders.data, current])]
    : [current];
  const choose = (next: string) => {
    setFolder(next);
    if (move.isError) move.reset();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!move.isPending) onOpenChange(open);
      }}
    >
      <DialogContent data-slot="move-channel-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move to folder</DialogTitle>
          <DialogDescription>
            Choose a folder in {projectName} for # {room.name}.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <FieldGroup>
            <Field data-invalid={invalid || undefined}>
              <FieldLabel htmlFor="move-channel-folder">Folder</FieldLabel>
              {folders.isError ? (
                // The folder list didn't load, so the path is typed, as in
                // Create channel (01 채널 만들기 Dialog).
                <Input
                  id="move-channel-folder"
                  value={folder}
                  placeholder="docs/api"
                  aria-invalid={invalid || undefined}
                  onChange={(event) => choose(event.target.value)}
                />
              ) : (
                <Combobox
                  items={items}
                  value={folder}
                  onValueChange={(value) => {
                    if (value !== null) choose(value);
                  }}
                >
                  <ComboboxInput
                    id="move-channel-folder"
                    className="w-full"
                    showTrigger={folders.isSuccess}
                  >
                    {folders.isPending ? (
                      <InputGroupAddon align="inline-end">
                        <Spinner />
                      </InputGroupAddon>
                    ) : null}
                  </ComboboxInput>
                  <ComboboxContent>
                    <ComboboxEmpty>No folders found</ComboboxEmpty>
                    <ComboboxList>
                      {(path: string) => (
                        <ComboboxItem key={path} value={path}>
                          {path}
                          {path === current ? (
                            <span className="ms-auto text-muted-foreground">
                              Current
                            </span>
                          ) : null}
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>
              )}
              {folders.isError ? (
                <FieldDescription>
                  Couldn't load folders. Type the folder path.
                </FieldDescription>
              ) : null}
              {becomesMain && !invalid ? (
                <FieldDescription>
                  This will be the main channel of {target || "/"}.
                </FieldDescription>
              ) : null}
              {invalid ? (
                <FieldError>Enter a valid folder path.</FieldError>
              ) : null}
            </Field>
            {move.isError && !invalid ? (
              <FieldError>
                {failureText("Couldn't move the channel.", move.error)}
              </FieldError>
            ) : null}
          </FieldGroup>
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button
            disabled={same || move.isPending}
            onClick={() => move.mutate()}
          >
            {move.isPending ? <Spinner /> : null}
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirms Archive channel (01 C-10, P-206). Archiving is undone with
 * Unarchive, so the action is Primary like Archive project (03 PJ-16).
 */
export function ArchiveChannel({
  room,
  onOpenChange,
  ...p
}: Access & {
  room: ConversationChannel;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const archive = useMutation({
    mutationFn: () => p.command(c.archiveChannel, { channelId: room.id }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: key(p) });
      onOpenChange(false);
    },
  });
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!archive.isPending) onOpenChange(open);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Archive # {room.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            It will disappear from everyone's sidebar and become read-only.
            Existing threads are kept, and you can unarchive it later.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {archive.isError ? (
          <Alert variant="destructive">
            <AlertDescription>
              {failureText("Couldn't archive this channel.", archive.error)}
            </AlertDescription>
          </Alert>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={archive.isPending}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={archive.isPending}
            onClick={() => archive.mutate()}
          >
            {archive.isPending ? <Spinner /> : null}
            Archive
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ordinaryChannel(room: ConversationChannel) {
  return room.type === "workspace" || room.type === "project";
}

// Older servers include inactive accounts in both fields of channel.get.
// Directory rows only have a count. Direct conversations retain their peers.
export function channelMemberCount(room: ConversationChannel) {
  if (ordinaryChannel(room) && room.participants.length)
    return room.participants.filter((person) => person.active).length;
  return room.memberCount;
}

/**
 * Members of a channel (01 참여자 Dialog). Participants add people who may
 * join it and haven't (C-08).
 */
export function ChannelMembers({
  room,
  eligibleIds,
  onOpenChange,
  ...p
}: Access & {
  room: ConversationChannel;
  /**
   * Who may join a project channel, empty until the project loads. A
   * workspace channel leaves it out.
   */
  eligibleIds?: ReadonlySet<string>;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const people = usePeople(p);
  const [query, setQuery] = useState("");
  // Why adding a picked person failed, shown on their row (01 참여자 Dialog).
  const [notes, setNotes] = useState<Record<string, string>>({});
  const members = useQuery({
    queryKey: [...key(p), "channel-members", room.id],
    queryFn: ({ signal }) =>
      p.command(c.listMembers, { channelId: room.id }, signal),
  });
  // Cloud Agents that joined when mentioned show under the people. The member
  // count stays the number of people (P-249).
  const agents = useQuery({
    queryKey: [...key(p), "channel-agents", room.id],
    queryFn: ({ signal }) =>
      p.command(c.listAgents, { channelId: room.id }, signal),
  });
  // Losing access to the channel closes the Dialog, and the channel reloads
  // to show the frame's lost-access state (01 참여자 Dialog, 02 P-12).
  const lost =
    members.error instanceof CommandError &&
    (members.error.code === "forbidden" || members.error.code === "not_found");
  const session = p.session;
  useEffect(() => {
    if (!lost) return;
    onOpenChange(false);
    void client.invalidateQueries({ queryKey: key({ session }) });
  }, [lost, onOpenChange, client, session]);
  const add = useMutation({
    mutationFn: (memberId: string) =>
      p.command(c.addMembers, { channelId: room.id, memberIds: [memberId] }),
    onSuccess: (_, memberId) => {
      setNotes(({ [memberId]: _added, ...rest }) => rest);
      return client.invalidateQueries({ queryKey: key(p) });
    },
    onError: (error, memberId) => {
      const refused =
        error instanceof CommandError && error.code === "member_unavailable"
          ? (error.memberIds ?? [memberId])
          : undefined;
      const note = refused
        ? "Can't join this channel"
        : failureText("Couldn't add people.", error);
      setNotes((current) => ({
        ...current,
        ...Object.fromEntries((refused ?? [memberId]).map((id) => [id, note])),
      }));
    },
  });
  if (members.isError)
    return (
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent data-slot="members-dialog" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Members{" "}
              <span className="text-muted-foreground">
                {channelMemberCount(room)}
              </span>
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <Empty className="h-80">
              <EmptyHeader>
                <EmptyTitle>Couldn't load members.</EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  variant="outline"
                  onClick={() => void members.refetch()}
                >
                  <RotateCwIcon data-icon="inline-start" />
                  Try again
                </Button>
              </EmptyContent>
            </Empty>
          </DialogBody>
        </DialogContent>
      </Dialog>
    );
  const email = (id: string) =>
    people.data?.members.find((member) => member.id === id)?.email ?? "";
  // Until the list arrives, the participants the channel already knows show.
  const participants =
    members.data ??
    room.participants.map((person) => ({ ...person, email: email(person.id) }));
  const list = ordinaryChannel(room)
    ? participants.filter((person) => person.active)
    : participants;
  const joined = new Set(list.map((person) => person.id));
  const search = query.trim().toLowerCase();
  const shown = list
    .map((person) => ({
      id: person.id,
      name: person.name + (person.active ? "" : " (deactivated)"),
      email: person.email,
      avatarSrc: person.avatar ?? undefined,
    }))
    .filter(
      (person) =>
        person.name.toLowerCase().includes(search) ||
        person.email.toLowerCase().includes(search),
    );
  const shownAgents = (agents.data ?? [])
    .filter((agent) => agent.alias.toLowerCase().includes(search))
    .map((agent) => ({
      ...agent,
      service: cloudAgentServiceNames[agent.service],
    }));
  // canPost already folds in joining, archiving and project access, the same
  // checks channel.addMembers makes (C-08, C-10).
  const canAdd = room.canPost && ordinaryChannel(room);
  // A deactivation racing a selection leaves a disabled explanation for
  // this attempt only. It never contributes to the roster or its count.
  const candidates = canAdd
    ? (people.data?.members ?? [])
        .filter(
          (member) =>
            !joined.has(member.id) &&
            (member.id in notes ||
              (member.active && (eligibleIds?.has(member.id) ?? true))),
        )
        .map((member) => ({
          id: member.id,
          name: member.name,
          email: notes[member.id] ?? member.email,
          disabled:
            !member.active ||
            (eligibleIds !== undefined && !eligibleIds.has(member.id)),
          avatarSrc: member.avatar ?? undefined,
        }))
    : undefined;
  return (
    <MembersDialog
      open
      onOpenChange={onOpenChange}
      memberCount={members.data ? list.length : channelMemberCount(room)}
      members={shown}
      agents={shownAgents}
      query={query}
      onQueryChange={setQuery}
      candidates={candidates}
      onAddPerson={(memberId) => {
        if (!add.isPending) add.mutate(memberId);
      }}
    />
  );
}
