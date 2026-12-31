import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  grantCommands,
  managementCommands,
  type Project,
  type PullReplySummary,
  projectCommands,
} from "@work-system/protocol/projects";
import type {
  searchCommands,
  ThreadSearchResult,
} from "@work-system/protocol/search";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { ReviewSummary } from "@work-system/ui/patterns/pr/review-summary";
import {
  SearchChannelResult,
  SearchPersonResult,
  SearchProjectResult,
  SearchThreadResult,
} from "@work-system/ui/patterns/search/search-results";
import { RowThreadLabel } from "@work-system/ui/patterns/structured-data/data-channel";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import type { OpenMenuTarget } from "@work-system/ui/shell/open-menu-items";
import { GitPullRequest, ListTodo } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { notifyFailure } from "../../action-failure";
import { copyText } from "../../clipboard";
import type { ElementKind, ScreenLocation, ScreenProps } from "../../feature";
import { useFramePlacement } from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { LoadErrorLine } from "../../load-error";
import { locationUrl } from "../../location-link";
import { AgentRootBodySkeleton } from "../conversations/agent-root-body";
import { canLeaveChannel } from "../conversations/channel-actions";
import { key as conversationKey, usePeople } from "../conversations/data";
import { screenLocationForTarget } from "../conversations/location-target";
import { postAuthor } from "../conversations/post-author";
import { singleKeyRowAction } from "../conversations/row-shortcuts";
import {
  useDisplayedThreadPreferences,
  useThreadPreference,
} from "../conversations/thread-preferences";
import { projectKey } from "../projects/data";
import { projectDestination } from "../projects/project-destination";
import { tableLocation } from "../structured-data/location";
import { formatRowAnchorKey } from "../structured-data/row-anchor";
import {
  jumpToTableRow,
  rememberTableRowHighlight,
  tableRowCommentScope,
} from "../structured-data/table-row-comments-state";
import { postTimestamp } from "../timestamps";
import { searchReplyLocation } from "./reply";

type RowProps = { access: ScreenProps; remember: () => void };
type Refresh = { refresh: () => void };

function useRowActions(
  { access, remember }: RowProps,
  element: ElementKind = "button",
) {
  const placement = useFramePlacement();
  const frame = placement === "split" ? "main" : placement;
  const toast = useFrameToastManager();

  function open(
    location: ScreenLocation,
    target: OpenMenuTarget | "current" = "default",
    kind = element,
  ) {
    remember();
    access.navigate(location, {
      element: kind,
      target: target === "default" ? undefined : target,
    });
  }

  function copy(value: string) {
    void copyText(value).catch((error) =>
      notifyFailure(toast, "Couldn't copy the link.", error, () => copy(value)),
    );
  }
  return { frame, open, copy, toast };
}

function channelLocation(id: string, title?: string): ScreenLocation {
  return { kind: "channel", id, title };
}

function projectLocation(
  project: Pick<Project, "id" | "name">,
): ScreenLocation {
  return { kind: "project", id: project.id, title: project.name };
}

function ResultProgress({ children }: { children: string }) {
  return (
    <p
      role="status"
      className="flex items-center gap-2 px-4 text-xs text-muted-foreground"
    >
      <Spinner aria-hidden />
      {children}
    </p>
  );
}

function ThreadAttachment({
  issue,
  pull,
  summary,
}: Pick<ThreadSearchResult, "issue" | "pull"> & {
  summary?: PullReplySummary;
}) {
  return (
    <div className="flex min-w-0 flex-wrap gap-1">
      {issue && (
        <Badge variant="outline" className="max-w-full">
          <ListTodo />
          <span className="truncate">
            {issue.identifier} {issue.title}
          </span>
        </Badge>
      )}
      {pull && (
        <Badge variant="outline" className="max-w-full">
          <GitPullRequest />
          <span className="truncate">{pull.title}</span>
          {!summary && <span className="capitalize">{pull.state}</span>}
        </Badge>
      )}
      {summary && (
        <ReviewSummary
          size="sm"
          state={summary.state}
          baseBranch={summary.baseBranch}
          reviewers={summary.reviewers}
        />
      )}
    </div>
  );
}

export function ThreadRow({
  row,
  size,
  summary,
  ...props
}: RowProps & {
  row: ThreadSearchResult;
  size: ThreadSize;
  summary?: PullReplySummary;
}) {
  const { access } = props;
  const { frame, open, copy } = useRowActions(props, "thread");
  const key = conversationKey(access);
  const input = { threadId: row.id };
  const people = usePeople(access);
  const author = people.data?.members.find(({ id }) => id === row.authorId);
  const details = useQuery({
    queryKey: [...key, "thread", row.id],
    queryFn: ({ signal }) => access.command(c.getThread, input, signal),
    staleTime: 30_000,
  });
  const displayPreferences = useDisplayedThreadPreferences(access, row.id);
  const updatePreference = useThreadPreference(access);
  const status = details.data
    ? displayPreferences(details.data.thread)
    : undefined;

  // Results can be used before the current member's thread preferences arrive.
  // A menu item names an explicit destination. Only the keyboard toggles it.
  type Kind = "follow" | "save";
  type Intent = boolean | "toggle";
  const scope = JSON.stringify([key, row.id]);
  const [waiting, setWaiting] = useState<
    { scope: string } & Partial<Record<Kind, Intent>>
  >();

  function change(kind: Kind, intent: Intent) {
    if (details.isError || status?.deletedAt) return;
    if (!status) {
      setWaiting((old) => ({
        ...(old?.scope === scope ? old : { scope }),
        [kind]: intent,
      }));
      return;
    }
    const current = kind === "save" ? !!status.savedState : status.isFollowing;
    const value = intent === "toggle" ? !current : intent;
    if (value !== current) updatePreference({ threadId: row.id, kind, value });
  }

  useEffect(() => {
    if (!waiting || (waiting.scope === scope && details.isPending)) return;
    setWaiting(undefined);
    if (waiting.scope !== scope || !status || details.isError) return;
    for (const kind of ["save", "follow"] as const) {
      const intent = waiting[kind];
      if (intent !== undefined) change(kind, intent);
    }
  }, [waiting, scope, details.isPending, details.isError, status, change]);

  const parent = row.parent;
  const location =
    row.pull && !row.isPrivate
      ? { kind: "pull-request", id: row.id }
      : parent
        ? searchReplyLocation(parent.id, row.id)
        : { kind: "thread", id: row.id };
  const tableTarget =
    row.locationTarget?.kind === "table" ? row.locationTarget : undefined;
  const rowAnchor = row.row_anchor;
  const rowDeleted = row.row_deleted === true || tableTarget?.exists === false;
  const rowLabel =
    rowAnchor && tableTarget ? (
      <div className="relative z-10">
        <RowThreadLabel
          table={tableTarget.table}
          primaryKey={formatRowAnchorKey(rowAnchor)}
          rowDeleted={rowDeleted}
          onOpenRow={
            !rowDeleted
              ? () => {
                  const scope = tableRowCommentScope(
                    access.session,
                    tableTarget.databaseSlug,
                    tableTarget.schema,
                    tableTarget.table,
                  );
                  if (!jumpToTableRow(scope, rowAnchor)) {
                    rememberTableRowHighlight(scope, rowAnchor);
                    open(
                      tableLocation(
                        tableTarget.databaseSlug,
                        tableTarget.schema,
                        tableTarget.table,
                      ),
                      "default",
                      "button",
                    );
                  }
                }
              : undefined
          }
        />
      </div>
    ) : null;
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = rowRef.current;
    if (!element) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = singleKeyRowAction(event);
      if (!shortcut) return;
      if (shortcut === "follow") {
        event.preventDefault();
        change("follow", "toggle");
      } else if (shortcut === "later") {
        event.preventDefault();
        change("save", "toggle");
      }
    };
    element.addEventListener("keydown", onKeyDown);
    return () => element.removeEventListener("keydown", onKeyDown);
  }, [change, status]);
  return (
    <div ref={rowRef}>
      <SearchThreadResult
        size={size}
        frame={frame}
        location={row.location}
        onOpenLocation={() =>
          open(
            screenLocationForTarget(
              row.channelId,
              row.location,
              row.locationTarget,
            ),
            "default",
            "button",
          )
        }
        repliedTo={
          parent?.bodyPending ? (
            <AgentRootBodySkeleton compact />
          ) : (
            parent?.firstLine
          )
        }
        onOpenParent={
          parent ? () => open({ kind: "thread", id: parent.id }) : undefined
        }
        author={
          row.transcription?.turn
            ? {
                ...postAuthor(row, people.data?.members, access.session.member),
                name: `${row.transcription.turn.speaker.name} (transcribed)`,
              }
            : row.authorCloudAgent
              ? postAuthor(row, [
                  author ?? {
                    id: row.authorId ?? "",
                    name: row.authorName,
                    active: true,
                  },
                ])
              : {
                  name: row.authorAgent ?? row.authorName,
                  isAgent: Boolean(row.authorAgent),
                  avatarSrc: row.authorAgent
                    ? undefined
                    : (author?.avatar ?? undefined),
                }
        }
        withAgent={!row.authorCloudAgent && (row.authorAgent?.trim() || false)}
        {...postTimestamp(
          row.createdAt.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"),
        )}
        isPrivate={row.isPrivate}
        excerpt={row.snippet}
        excerptPlaceholder={
          row.bodyPending ? <AgentRootBodySkeleton /> : undefined
        }
        highlights={row.highlights}
        attachment={
          rowLabel || row.issue || row.pull ? (
            <div className="flex flex-col gap-1">
              {rowLabel}
              {(row.issue || row.pull) && (
                <ThreadAttachment
                  issue={row.issue}
                  pull={row.pull}
                  summary={summary}
                />
              )}
            </div>
          ) : undefined
        }
        followed={status?.isFollowing}
        saved={Boolean(status?.savedState)}
        onOpen={(target) => open(location, target)}
        onCopyLink={() => copy(locationUrl(location).href)}
        onFollowedChange={(followed) => change("follow", followed)}
        onSavedChange={(saved) => change("save", saved)}
      />
      {waiting?.scope === scope && details.isPending && (
        <ResultProgress>Checking saved and followed status…</ResultProgress>
      )}
      {details.isError && (
        <LoadErrorLine
          message="Couldn't check whether you saved or followed this thread."
          error={details.error}
          onRetry={() => void details.refetch()}
          className="px-4"
        />
      )}
    </div>
  );
}

type Channel = z.output<
  typeof searchCommands.channels.output
>["results"][number];

export function ChannelRow({
  row,
  refresh,
  ...props
}: RowProps & Refresh & { row: Channel }) {
  const { access } = props;
  const { frame, open, copy, toast } = useRowActions(props);
  const client = useQueryClient();
  const channelId = row.id;
  const project = row.project;
  const requested = useRef(false);
  const membership = useMutation({
    onError: (error, operation) =>
      notifyFailure(
        toast,
        operation === "join-project"
          ? `Couldn't join ${project?.name ?? "the project"}.`
          : `Couldn't ${operation} # ${row.name}.`,
        error,
        () => changeMembership(operation),
      ),
    mutationFn: async (operation: "join" | "leave" | "join-project") => {
      if (operation === "join-project" && project) {
        const updated = await access.command(managementCommands.join, {
          projectId: project.id,
        });
        return { projectId: project.id, projectJoined: Boolean(updated.role) };
      }
      if (operation === "join") {
        if (project) {
          const grant = await access.command(grantCommands.get, {
            projectId: project.id,
          });
          if (grant.state === "pending")
            return { pendingProject: projectLocation(project) };
        }
        const updated = await access.command(c.joinChannel, { channelId });
        return { joined: updated.joined, memberCount: updated.memberCount };
      }
      await access.command(c.leaveChannel, { channelId });
      return { joined: false };
    },
    onSuccess: (update) => {
      if (update.pendingProject) return;
      if (update.projectId)
        void client.invalidateQueries({ queryKey: projectKey(access) });
      void client.invalidateQueries({ queryKey: conversationKey(access) });
      refresh();
    },
    onSettled: () => {
      requested.current = false;
    },
  });
  function changeMembership(
    operation: NonNullable<typeof membership.variables>,
  ) {
    if (requested.current || (operation === "join-project" && !project)) return;
    requested.current = true;
    membership.mutate(operation, {
      onSuccess: (update) => {
        if (update.pendingProject) open(update.pendingProject, "current");
      },
    });
  }
  const joined = membership.data?.joined ?? row.joined;
  const requiresProject =
    project && !(membership.data?.projectJoined ?? project.joined);
  const location = channelLocation(channelId, `# ${row.name}`);

  return (
    <SearchChannelResult
      frame={frame}
      channel={{
        id: channelId,
        name: row.name,
        folder: row.folderPath,
        location: [project?.name, row.folderPath].filter(Boolean).join(" · "),
        description: row.description,
        memberCount: membership.data?.memberCount ?? row.memberCount,
        membership: joined
          ? "joined"
          : requiresProject
            ? "join-project"
            : "can-join",
        membershipPending: membership.isPending
          ? membership.variables
          : undefined,
      }}
      onOpen={(target) => open(location, target)}
      onCopyLink={() => copy(locationUrl(location).href)}
      onJoin={() => changeMembership("join")}
      onJoinProject={() => changeMembership("join-project")}
      onLeave={
        canLeaveChannel({ joined, type: row.type }) && !membership.isPending
          ? () => changeMembership("leave")
          : undefined
      }
    />
  );
}

type Person = z.output<typeof searchCommands.members.output>["members"][number];

export function PersonRow({ person, ...props }: RowProps & { person: Person }) {
  const { access } = props;
  const { frame, open, copy, toast } = useRowActions(props);
  const client = useQueryClient();
  const people = usePeople(access);
  const avatar = people.data?.members.find(
    ({ id }) => id === person.id,
  )?.avatar;
  const requested = useRef(false);
  const direct = useMutation({
    onError: (error, target) =>
      notifyFailure(
        toast,
        `Couldn't open the conversation with ${person.name}.`,
        error,
        () => resolveDirect(target),
      ),
    mutationFn: (_target: OpenMenuTarget | "copy") =>
      access.command(c.openDirect, { memberId: person.id }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: conversationKey(access) });
    },
    onSettled: () => {
      requested.current = false;
    },
  });
  function resolveDirect(target: NonNullable<typeof direct.variables>) {
    if (requested.current) return;
    requested.current = true;
    direct.mutate(target, {
      // Per-call navigation only runs while the originating result is mounted.
      onSuccess: (room) => {
        const location = channelLocation(room.id, room.name);
        if (target === "copy") copy(locationUrl(location).href);
        else open(location, target);
      },
    });
  }
  return (
    <>
      <SearchPersonResult
        kind="person"
        frame={frame}
        person={{ name: person.name, avatarSrc: avatar ?? undefined }}
        email={person.email}
        onOpen={resolveDirect}
        onCopyLink={() => resolveDirect("copy")}
        onCopyEmail={() => copy(person.email)}
      />
      {direct.isPending && (
        <ResultProgress>
          {direct.variables === "copy"
            ? "Preparing link…"
            : "Opening conversation…"}
        </ResultProgress>
      )}
    </>
  );
}

export function GroupRow({
  group,
  ...props
}: RowProps & { group: { id: string; name: string } }) {
  const { frame, open, copy } = useRowActions(props);
  const location = channelLocation(group.id, group.name);
  return (
    <SearchPersonResult
      kind="group-dm"
      frame={frame}
      name={group.name}
      onOpen={(target) => open(location, target)}
      onCopyLink={() => copy(locationUrl(location).href)}
    />
  );
}

export function ProjectRow({
  project,
  refresh,
  ...props
}: RowProps &
  Refresh & {
    project: z.output<typeof projectCommands.browse.output>["projects"][number];
  }) {
  const { access } = props;
  const { frame, open, copy, toast } = useRowActions(props);
  const client = useQueryClient();
  const input = { projectId: project.id };
  const key = projectKey(access);
  const detailsKey = [...key, projectCommands.get.name, input];
  const details = useQuery({
    queryKey: detailsKey,
    queryFn: ({ signal }) => access.command(projectCommands.get, input, signal),
    retry: false,
  });
  const membership = useMutation({
    mutationFn: () => access.command(managementCommands.join, input),
    onError: (error) =>
      notifyFailure(toast, `Couldn't join ${project.name}.`, error, () =>
        membership.mutate(),
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: conversationKey(access) });
      refresh();
    },
  });
  if (details.isError && !details.data)
    return (
      <LoadErrorLine
        message={`Couldn't load ${project.name}.`}
        error={details.error}
        onRetry={() => void details.refetch()}
        className="px-4"
      />
    );
  if (!details.data) return <Skeleton className="mx-4 h-12" />;
  const { name, identifier, repository, visibility, role, members } =
    details.data;
  const location = projectDestination(project);
  return (
    <>
      <SearchProjectResult
        frame={frame}
        name={name}
        identifier={identifier}
        repository={repository}
        memberCount={members.length}
        isPrivate={visibility === "private"}
        joined={Boolean(membership.data?.role ?? role)}
        onOpen={(target) => open(location, target)}
        onCopyLink={() => copy(locationUrl(location).href)}
        onJoin={() => {
          if (!membership.isPending) membership.mutate();
        }}
      />
      {membership.isPending && (
        <ResultProgress>Joining project…</ResultProgress>
      )}
    </>
  );
}
