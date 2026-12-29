import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ConversationChannel,
  conversationCommands,
} from "@work-system/protocol/conversations";
import {
  searchQueryLimit,
  searchSuggestionQuery,
} from "@work-system/protocol/search";
import { DmIcon } from "@work-system/ui/patterns/dm/dm-conversation";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import { ThreadStackAvatar } from "@work-system/ui/patterns/thread/thread-parts";
import {
  type NewTabGroup,
  type NewTabItem,
  NewTabScreen,
  type NewTabSuggestionState,
} from "@work-system/ui/shell/new-tab-screen";
import {
  File,
  FileDiff,
  FolderClosed,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Hash,
  ListTodo,
  MessageCircle,
  Shapes,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { failureText } from "./action-failure";
import { callCommand } from "./api";
import { channelTabTitle } from "./channel-tab-title";
import type { ScreenDefinition, ScreenLocation, Session } from "./feature";
import { key, usePeople } from "./features/conversations/data";
import { dmView } from "./features/conversations/direct";
import { postAuthor } from "./features/conversations/post-author";
import { InstalledAppIcon } from "./features/plugins/installed-app-icon";
import { installedAppVisitId } from "./features/plugins/location";
import { projectDestination } from "./features/projects/project-destination";
import { searchLocation, useSearchSuggestions } from "./features/search";
import { searchReadPending } from "./features/search/access";
import { type HistoryAccess, historyAccessOf } from "./history-access";
import { isIPad } from "./ipad/platform";
import { samePlace } from "./layout";
import { tabThread } from "./thread-tab-author";

export const dynamicTabIcons = {
  "git-pull-request-draft": GitPullRequestDraft,
  "git-pull-request": GitPullRequest,
  "git-merge": GitMerge,
  "git-pull-request-closed": GitPullRequestClosed,
  "message-circle": MessageCircle,
  "file-diff": FileDiff,
};

export function recentVisits<T extends { location: ScreenLocation }>(
  visits: readonly T[],
  limit: number,
  access?: HistoryAccess,
) {
  const result: T[] = [];
  for (const visit of visits) {
    const { location } = visit;
    if (
      !historyAccessOf(access, location) &&
      location.kind !== "new-tab" &&
      !result.some((x) => samePlace(x.location, location))
    )
      result.push(visit);
    if (result.length === limit) break;
  }
  return result;
}

export function RecentLocations(
  visits: readonly { location: ScreenLocation }[],
  limit: number,
  access?: HistoryAccess,
) {
  return recentVisits(visits, limit, access).map((visit) => visit.location);
}

export const placeId = (place: ScreenLocation) =>
  JSON.stringify([place.kind, place.id]);

function RecentThreadIcon({
  location,
  session,
  active,
}: {
  location: ScreenLocation;
  session: Session;
  active: boolean;
}) {
  const id = tabThread(location);
  const access = { session, command: callCommand };
  const local = location.kind === "local-agent-thread";
  const detail = useQuery({
    queryKey: [...key(access), "thread", id],
    queryFn: ({ signal }) =>
      callCommand(
        conversationCommands.getThread,
        { threadId: id ?? "" },
        signal,
      ),
    enabled: active && !!id && !local,
    refetchOnMount: "always",
  });
  const people = usePeople(access);
  if (local)
    return (
      <ThreadStackAvatar
        person={{
          name: session.member.name,
          avatarSrc: session.member.avatar ?? undefined,
        }}
        className="data-[size=xs]:size-4"
      />
    );
  const thread =
    detail.isSuccess && detail.isFetchedAfterMount
      ? detail.data.thread
      : undefined;
  if (thread?.id === id && thread?.type === "thread" && !thread.deletedAt) {
    if (thread.isIssue) return <ListTodo size={16} aria-hidden />;
    const member =
      people.data?.members.find(({ id }) => id === thread.authorId) ??
      (session.member.id === thread.authorId ? session.member : undefined);
    if (member)
      return (
        <ThreadStackAvatar
          person={postAuthor(thread, [member])}
          className="data-[size=xs]:size-4"
        />
      );
  }
  return <MessageCircle size={16} aria-hidden />;
}

export function NewTab({
  active,
  session,
  recent,
  screens,
  open,
}: {
  active: boolean;
  session: Session;
  recent: ScreenLocation[];
  screens: readonly ScreenDefinition[];
  open: (l: ScreenLocation) => void;
}) {
  const kinds = screens.map((x) => x.kind);
  const screen = useRef<HTMLDivElement>(null);
  // The first tablet Home frame is a reading surface after sign-in.
  // The keyboard New Tab command requests focus separately in Workspace.
  const autoFocus = active && !isIPad();
  useEffect(() => {
    if (autoFocus)
      screen.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [autoFocus]);
  const [input, setInput] = useState("");
  const channelsKey = [
    "conversations",
    JSON.stringify([session.workspace.id, session.member.id]),
    "channels",
  ];
  const channels = useQuery({
    queryKey: channelsKey,
    queryFn: ({ signal }) =>
      callCommand(conversationCommands.listChannels, {}, signal),
    enabled: kinds.includes("channel"),
  });
  useEffect(() => {
    if (channels.error) console.error("Couldn't load channels", channels.error);
  }, [channels.error]);
  const rooms = channels.data ?? [];
  const joined = rooms.filter((c) => c.joined && !c.archived);
  const matches = (title: string) =>
    title.toLowerCase().includes(input.toLowerCase());
  const term = input.trim();
  const [debounced, debounce] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => debounce(term), 200);
    return () => window.clearTimeout(t);
  }, [term]);
  const enabled =
    kinds.includes("search") && searchSuggestionQuery.safeParse(term).success;
  const suggestions = useSearchSuggestions(
    { session, command: callCommand },
    debounced,
    enabled && debounced === term,
  );
  const client = useQueryClient();
  const openingPerson = useRef<string | null>(null);
  const direct = useMutation({
    mutationFn: (memberId: string) =>
      callCommand(conversationCommands.openDirect, { memberId }),
    onError: (error) => console.error("Couldn't open the conversation", error),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: channelsKey });
    },
  });

  // Detach this tab from a pending DM when the user changes direction.
  // Its channel can still refresh the list, but must not navigate the tab.
  function dropPendingDestination() {
    openingPerson.current = null;
    direct.reset();
  }

  function go(location: ScreenLocation) {
    dropPendingDestination();
    open(location);
  }

  // The same icon as the tab of each place (02 S-70).
  function roomIcon(room: ConversationChannel | undefined) {
    if (room && ["self", "dm", "group_dm"].includes(room.type))
      return (
        <DmIcon size="tab" conversation={dmView(room, session.member.id)} />
      );
    return <Hash />;
  }
  function placeIcon(place: ScreenLocation) {
    if (place.kind === "channel")
      return roomIcon(rooms.find((room) => room.id === place.id));
    if (place.kind === "file" || place.tabIcon === "file")
      return place.title ? <FileIcon path={place.title} /> : <File size={16} />;
    if (tabThread(place))
      return (
        <RecentThreadIcon location={place} session={session} active={active} />
      );
    if (place.tabIcon) {
      const Icon = dynamicTabIcons[place.tabIcon];
      return (
        <Icon
          size={16}
          className={
            place.tabIcon === "git-pull-request"
              ? "text-success-foreground"
              : undefined
          }
        />
      );
    }
    const pluginId = installedAppVisitId(place);
    if (pluginId)
      return <InstalledAppIcon pluginId={pluginId} session={session} />;
    const Icon = screens.find((x) => x.kind === place.kind)?.icon ?? Shapes;
    return <Icon size={16} />;
  }

  // The title the tab of each place shows; older visits stored channels as "# name".
  function placeTitle(place: ScreenLocation) {
    const room =
      place.kind === "channel"
        ? rooms.find((x) => x.id === place.id)
        : undefined;
    if (room) return channelTabTitle(room.name, room, session.workspace.name);
    const title = place.title?.replace(/^#\s+/, "");
    return (
      title || screens.find((x) => x.kind === place.kind)?.title || place.kind
    );
  }

  const recentItems = recent.filter((place) => matches(placeTitle(place)));
  const channelRooms = joined
    .map((room) => ({
      room,
      title: channelTabTitle(room.name, room, session.workspace.name),
    }))
    .filter(({ title }) => matches(title));
  const canOpenProjects = kinds.includes("project");
  const projects = canOpenProjects ? suggestions.projects : [];
  function suggestionState(
    query: typeof suggestions.peopleQuery | typeof suggestions.projectsQuery,
  ): NewTabSuggestionState {
    if (debounced !== term || searchReadPending(query))
      return { state: "pending" };
    if (query.isError)
      return { state: "error", retry: () => void query.refetch() };
    return { state: "ready" };
  }

  function select(group: NewTabGroup, item: NewTabItem) {
    if (group === "people") {
      if (openingPerson.current === item.id) return;
      openingPerson.current = item.id;
      direct.mutate(item.id, {
        onSuccess: (room) =>
          open({ kind: "channel", id: room.id, title: room.name }),
        onSettled: () => {
          openingPerson.current = null;
        },
      });
      return;
    }
    if (group === "recent") {
      const place = recentItems.find((x) => placeId(x) === item.id);
      if (place) go(place);
    }
    if (group === "channels") {
      const room = joined.find((x) => x.id === item.id);
      go({ kind: "channel", id: item.id, title: room?.name ?? item.title });
    }
    if (group === "projects") {
      const project = projects.find((row) => row.id === item.id);
      if (project) go(projectDestination(project));
    }
  }

  return (
    <div ref={screen} className="h-full min-h-0 w-full">
      <NewTabScreen
        query={input}
        onQueryChange={(query) => {
          dropPendingDestination();
          setInput(query.slice(0, searchQueryLimit));
        }}
        autoFocus={autoFocus}
        recent={recentItems.map((place) => ({
          id: placeId(place),
          title: placeTitle(place),
          icon: placeIcon(place),
        }))}
        channels={channelRooms.map(({ room, title }) => ({
          id: room.id,
          title,
          icon: roomIcon(room),
        }))}
        noJoinedChannels={
          channels.isSuccess && joined.length === 0 && term === ""
        }
        channelsError={
          channels.isError
            ? { onTryAgain: () => void channels.refetch() }
            : undefined
        }
        search={
          enabled
            ? {
                peopleState: suggestionState(suggestions.peopleQuery),
                projectsState: canOpenProjects
                  ? suggestionState(suggestions.projectsQuery)
                  : undefined,
                people: suggestions.people.map((member) => ({
                  id: member.id,
                  title: member.name,
                  icon: (
                    // The 16px avatar of a DM tab (DmIcon size="tab").
                    <PersonAvatar
                      aria-hidden="true"
                      person={{ name: member.name }}
                      size="xs"
                      className="data-[size=xs]:size-4"
                    />
                  ),
                })),
                projects: projects.map((project) => ({
                  id: project.id,
                  title: project.name,
                  icon: <FolderClosed />,
                })),
              }
            : undefined
        }
        openError={
          direct.isError
            ? failureText("Couldn't open this conversation.", direct.error)
            : undefined
        }
        onSelectItem={select}
        onSearchThreads={() =>
          go(searchLocation({ query: term, target: "threads" }))
        }
        onBrowseChannels={
          kinds.includes("channels")
            ? () => go({ kind: "channels", title: "Browse channels" })
            : undefined
        }
        onBrowseProjects={
          kinds.includes("projects")
            ? () => go({ kind: "projects", title: "Browse projects" })
            : undefined
        }
      />
    </div>
  );
}
