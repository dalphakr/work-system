import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ConversationChannel,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { fileCommands, projectCommands } from "@work-system/protocol/projects";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  type BrowseChannelGroup,
  BrowseChannelsDialog,
} from "@work-system/ui/screens/channel/browse-channels-dialog";
import {
  type ChannelFolders,
  CreateChannelDialog,
} from "@work-system/ui/screens/channel/create-channel-dialog";
import { Hash, Plus, Search } from "lucide-react";
import { useState } from "react";
import { failureText } from "../../action-failure";
import { CommandError } from "../../api";
import type { ScreenProps, SidebarProps } from "../../feature";
import { LoadErrorLine } from "../../load-error";
import { projectKey } from "../projects/data";
import { githubConnectionCancelled } from "../projects/github-gate";
import { joinActiveProject } from "../projects/join-project";
import { key, useChannels, useConversationEvents } from "./data";

function groupBy<T>(items: T[], select: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = select(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

export function ChannelSidebar(p: SidebarProps) {
  useConversationEvents(p);
  const channels = useChannels(p);
  const groups = groupBy(
    channels.data?.filter((row) => row.joined) ?? [],
    (c) => c.projectId ?? "",
  );
  const projects = useQuery({
    queryKey: [...key(p), "projects"],
    queryFn: () => p.command(projectCommands.list, {}),
  });
  return (
    <nav aria-label="Channel navigation" className="flex flex-col gap-1">
      {channels.error && (
        <LoadErrorLine
          message="Couldn't load channels."
          error={channels.error}
          onRetry={() => void channels.refetch()}
        />
      )}
      {[...groups].map(([projectId, rows]) => (
        <section key={projectId}>
          {projectId && (
            <h3 className="text-sm font-medium">
              {projects.data?.projects.find((row) => row.id === projectId)
                ?.name ?? "Project"}
            </h3>
          )}
          {[...groupBy(rows, (row) => row.folderPath)].map(
            ([folder, items]) => (
              <div key={folder}>
                {folder && (
                  <span className="text-xs text-muted-foreground">
                    {folder}
                  </span>
                )}
                {items.map((row) => (
                  <Button
                    key={row.id}
                    variant={
                      p.location.kind === "channel" && p.location.id === row.id
                        ? "secondary"
                        : "ghost"
                    }
                    className="w-full justify-start"
                    onClick={() =>
                      p.navigate({
                        kind: "channel",
                        id: row.id,
                        title: `# ${row.name}`,
                      })
                    }
                  >
                    <Hash />
                    {row.name}
                    {row.unreadCount > 0 && (
                      <Badge className="ml-auto">
                        {row.unreadCount > 99 ? "99+" : row.unreadCount}
                      </Badge>
                    )}
                  </Button>
                ))}
              </div>
            ),
          )}
        </section>
      ))}
      <Button
        variant="ghost"
        className="justify-start"
        onClick={() => p.navigate({ kind: "channels" })}
      >
        <Search />
        Browse channels
      </Button>
      <Button
        variant="ghost"
        className="justify-start"
        onClick={() => p.navigate({ kind: "create-channel" })}
      >
        <Plus />
        Create channel
      </Button>
    </nav>
  );
}
export function BrowseChannels(p: ScreenProps) {
  useConversationEvents(p);
  const client = useQueryClient();
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const channelsKey = [...key(p), "channels", "browse", showArchived];
  const membershipKey = [...key(p), "channels", "browse-membership"];
  const [pending] = useMutationState({
    filters: { mutationKey: membershipKey, exact: true, status: "pending" },
    select: ({ state }) => {
      const input = state.variables;
      return input && typeof input === "object" && "channelId" in input
        ? {
            channelId: input.channelId,
            operation:
              "projectId" in input && input.projectId
                ? ("join-project" as const)
                : ("join" as const),
          }
        : undefined;
    },
  });
  const channels = useQuery({
    queryKey: channelsKey,
    queryFn: ({ signal }) =>
      p.command(c.listChannels, { archived: showArchived }, signal),
  });
  // Project names label the groups, and an archived project's channels still
  // show while the Archived switch is on (01 C-10).
  const projects = useQuery({
    queryKey: [...key(p), "projects", "browse"],
    queryFn: async ({ signal }) => {
      const [active, archived] = await Promise.all([
        p.command(projectCommands.browse, { archived: false }, signal),
        p.command(projectCommands.browse, { archived: true }, signal),
      ]);
      return [...active.projects, ...archived.projects];
    },
  });
  const join = useMutation({
    mutationKey: membershipKey,
    mutationFn: ({
      channelId,
      projectId,
    }: {
      channelId: string;
      projectId?: string;
    }) => {
      if (projectId) return joinActiveProject(p, projectId).then(() => null);
      return p.command(c.joinChannel, { channelId });
    },
    onSuccess: async (joined) => {
      // Use the authoritative reply for joined channels that are already in either list.
      if (joined) {
        client.setQueriesData<ConversationChannel[]>(
          { queryKey: [...key(p), "channels", "browse"] },
          (rows) => rows?.map((row) => (row.id === joined.id ? joined : row)),
        );
        await client.invalidateQueries({ queryKey: key(p) });
      } else {
        await Promise.all([
          client.invalidateQueries({ queryKey: key(p) }),
          client.invalidateQueries({ queryKey: projectKey(p) }),
        ]);
      }
    },
  });
  function joinChannel(channelId: string, projectId?: string) {
    if (client.isMutating({ mutationKey: membershipKey, exact: true })) return;
    join.mutate({ channelId, projectId });
  }
  const needle = query.trim().toLocaleLowerCase();
  // A failed join names what it was for: the channel, or the project a
  // public project's channel joins first.
  const joinedChannel = channels.data?.find(
    ({ id }) => id === join.variables?.channelId,
  );
  const joinedProject = projects.data?.find(
    ({ id }) => id === join.variables?.projectId,
  );
  const joinTarget = join.variables?.projectId
    ? (joinedProject?.name ?? "the project")
    : joinedChannel
      ? `#${joinedChannel.name}`
      : "the channel";
  const matches = (channels.data ?? []).filter((row) =>
    row.name.toLocaleLowerCase().includes(needle),
  );
  // An archived project's channels are read-only and show only with the
  // Archived switch on, like archived channels (01 C-10).
  const archivedProjects = new Set(
    (projects.data ?? [])
      .filter((project) => project.archived)
      .map((project) => project.id),
  );
  const isArchived = (row: ConversationChannel) =>
    row.archived ||
    (row.projectId !== null && archivedProjects.has(row.projectId));
  const groups: BrowseChannelGroup[] = [
    { label: "Workspace", project: undefined },
    ...(projects.data ?? []).map((project) => ({
      label: project.name,
      project,
    })),
  ].map(({ label, project }) => ({
    label,
    channels: matches
      .filter(
        (row) =>
          row.projectId === (project?.id ?? null) &&
          (showArchived || !isArchived(row)),
      )
      .map((row) => ({
        id: row.id,
        name: row.name,
        folder: row.folderPath || undefined,
        description: row.description,
        memberCount: row.memberCount,
        membership: row.joined
          ? "joined"
          : project?.visibility === "public" && !project.role
            ? "join-project"
            : "can-join",
        membershipPending:
          pending?.channelId === row.id ? pending.operation : undefined,
        membershipDisabled: !!pending,
        archived: isArchived(row),
      })),
  }));
  return (
    <BrowseChannelsDialog
      open
      onOpenChange={(open) => {
        if (!open) p.dismissDialog?.();
      }}
      status={
        channels.isError || projects.isError
          ? "error"
          : channels.isPending || projects.isPending
            ? "loading"
            : "ready"
      }
      groups={groups}
      query={query}
      onQueryChange={setQuery}
      showArchived={showArchived}
      onShowArchivedChange={setShowArchived}
      onOpenChannel={(channelId) => {
        const row = channels.data?.find(({ id }) => id === channelId);
        p.navigate({
          kind: "channel",
          id: channelId,
          title: row ? `# ${row.name}` : undefined,
        });
      }}
      onJoin={joinChannel}
      onJoinProject={(channelId) => {
        const projectId = channels.data?.find(
          ({ id }) => id === channelId,
        )?.projectId;
        if (projectId) joinChannel(channelId, projectId);
      }}
      joinError={
        join.error && !githubConnectionCancelled(join.error)
          ? failureText(`Couldn't join ${joinTarget}.`, join.error)
          : undefined
      }
      onCreateChannel={() =>
        p.navigate({ kind: "create-channel", id: p.location.id })
      }
      onRetry={() => {
        if (channels.isError) void channels.refetch();
        if (projects.isError) void projects.refetch();
      }}
    />
  );
}

const workspaceLocation = "workspace";

/** The server keeps a folder as a repository-relative path, "" for the top level (01 C-20). */
export function folderPath(folder: string) {
  return folder.trim().replace(/^\/+|\/+$/g, "");
}

/** Folders of the default branch, the top-level folder `/` first (01 C-20). */
export function treeFolders(paths: string[]) {
  const folders = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let depth = 1; depth < parts.length; depth++)
      folders.add(parts.slice(0, depth).join("/"));
  }
  return ["/", ...[...folders].sort()];
}

export function CreateChannel(p: ScreenProps) {
  const client = useQueryClient();
  // A project's folder label opens the Dialog as "{projectId}/{folder}"
  // (01 사이드바의 채널 목록, Create channel in {폴더}).
  const [openedProject, ...openedFolder] = (p.location.id ?? "").split("/");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [picked, setPicked] = useState(openedProject || workspaceLocation);
  const [folder, setFolder] = useState(openedFolder.join("/") || "/");
  const projects = useQuery({
    queryKey: [...key(p), "projects"],
    queryFn: () => p.command(projectCommands.list, {}),
  });
  const locations = [
    { id: workspaceLocation, label: "Workspace" },
    ...(projects.data?.projects ?? []).map((project) => ({
      id: project.id,
      label: project.name,
    })),
  ];
  // The Dialog may open from a project the viewer hasn't joined. Until the
  // joined projects load, the location stays as opened.
  const locationId =
    !projects.isSuccess || locations.some(({ id }) => id === picked)
      ? picked
      : workspaceLocation;
  if (!locations.some(({ id }) => id === locationId))
    locations.push({ id: locationId, label: "" });
  const projectId = locationId === workspaceLocation ? undefined : locationId;
  const tree = useQuery({
    queryKey: [...key(p), "folders", projectId],
    queryFn: ({ signal }) =>
      p.command(fileCommands.listTree, { projectId: projectId ?? "" }, signal),
    enabled: !!projectId && projects.isSuccess,
  });
  const channels = useChannels(p);
  // Until the channels load, no folder claims the main channel (01 C-21).
  const hasChannels = (path: string) =>
    !channels.data ||
    channels.data.some(
      (row) =>
        row.projectId === projectId &&
        row.folderPath === folderPath(path) &&
        !row.archived,
    );
  const folders: ChannelFolders | undefined = !projectId
    ? undefined
    : tree.isError
      ? { status: "error" }
      : tree.data
        ? {
            status: "ready",
            items: treeFolders(tree.data.paths).map((path) => ({
              path,
              hasChannels: hasChannels(path),
            })),
          }
        : { status: "loading" };
  const create = useMutation({
    mutationFn: () =>
      p.command(c.createChannel, {
        name: name.trim(),
        description,
        projectId,
        folderPath: projectId ? folderPath(folder) : "",
      }),
    onSuccess: async (row) => {
      await client.invalidateQueries({ queryKey: key(p) });
      p.navigate({ kind: "channel", id: row.id, title: `# ${row.name}` });
    },
  });
  const nameTaken =
    create.error instanceof CommandError && create.error.code === "name_taken";
  const edited = () => {
    if (create.isError) create.reset();
  };
  return (
    <CreateChannelDialog
      open
      onOpenChange={(open) => {
        if (!open && !create.isPending) p.dismissDialog?.();
      }}
      locations={locations}
      locationId={locationId}
      onLocationChange={(next) => {
        setPicked(next);
        setFolder("/");
        edited();
      }}
      folders={folders}
      folder={folder}
      onFolderChange={(next) => {
        setFolder(next);
        edited();
      }}
      name={name}
      onNameChange={(next) => {
        // C-05: a channel name has no "#" or line break and is at most 80
        // characters.
        setName(next.replace(/[#\r\n]/g, "").slice(0, 80));
        edited();
      }}
      nameTaken={nameTaken}
      error={
        create.error && !nameTaken
          ? failureText("Couldn't create the channel.", create.error)
          : undefined
      }
      description={description}
      onDescriptionChange={(next) => {
        setDescription(next.slice(0, 250));
        edited();
      }}
      creating={create.isPending}
      onCreate={() => {
        if (name.trim() && !create.isPending) create.mutate();
      }}
    />
  );
}
