import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { type Project, projectCommands } from "@work-system/protocol/projects";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BellIcon,
  BellOffIcon,
  BookmarkIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  CircleAlertIcon,
  CopyIcon,
  EllipsisVerticalIcon,
  FileTextIcon,
  FolderClosedIcon,
  HashIcon,
  InfoIcon,
  LinkIcon,
  ListIcon,
  ListTodoIcon,
  ListTreeIcon,
  LoaderCircleIcon,
  LockKeyholeIcon,
  LogOutIcon,
  type LucideIcon,
  MailOpenIcon,
  MessageSquareOffIcon,
  MessageSquareShareIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PencilLineIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SendIcon,
  SquarePenIcon,
  Table2Icon,
  UserPlusIcon,
  UserRoundXIcon,
  UsersRoundIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Channel,
  type CommandOutput,
  messageOf,
  RequestError,
  refreshChat,
} from "./api";
import {
  canAdd,
  canLeave,
  canUnarchive,
  channelNameError,
  channelReference,
  onlyArchived,
  ordinary,
} from "./channel-details";
import { Composer } from "./composer";
import { draftKey, loadDraft } from "./drafts";
import {
  EmptyList,
  HeldRow,
  LoadError,
  MenuRow,
  Skeleton,
  Unread,
} from "./foundation-list";
import {
  channelUnread,
  recentFirst,
  supportsSubChannels,
} from "./foundation-state";
import {
  finishMessageField,
  GroupMessage,
  useGroupMatches,
} from "./group-message";
import { homeCounts, placeholderRows, rememberHomeCounts } from "./home-counts";
import { type MenuEntry, useAppleContext } from "./ios";
import { appleUI, isForeground, observe } from "./native";
import { firstLine, isDirect, nameOf, relativeTime } from "./navigation";
import { useHold } from "./press";
import { canBrowseProjects } from "./project-directory";
import {
  Avatar,
  BrowsePage,
  Confirm,
  Filter,
  Group,
  Header,
  IconButton,
  Page,
  Problem,
  State,
} from "./ui";
import {
  useApp,
  useChannels,
  useCommand,
  useCopy,
  useDirects,
  usePeople,
  useProjects,
  useRead,
  useScreenState,
  useSummary,
  useSystemDecision,
  useTask,
} from "./workspace";
import "./channels.css";

function channelContext(channel: Channel, projects: Project[] | undefined) {
  return [
    projects?.find((p) => p.id === channel.projectId)?.name,
    channel.folderPath,
  ]
    .filter(Boolean)
    .join(" / ");
}

function ChannelRow({
  channel,
  child = false,
  preview = false,
  project,
}: {
  channel: Channel;
  child?: boolean;
  preview?: boolean;
  project?: Project;
}) {
  const ui = useApp();
  const label =
    channel.type === "self"
      ? ui.me.member.name
      : nameOf(channel, ui.me.member.id);
  const menu = useChannelMenu(channel, true);
  const source = useRef<HTMLButtonElement>(null);
  const context = useAppleContext(label, menu);
  const hold = useHold(() =>
    ui.show(
      roomName(channel, ui.me.member.id),
      <HeldRow source={source} titled>
        <ChannelActions channel={channel} quick />
      </HeldRow>,
      project ? { subtitle: channelContext(channel, [project]) } : undefined,
    ),
  );
  const muted = channel.notificationLevel === "muted";
  const mentions = channel.unreadNotifications;
  const count = mentions || channel.unreadCount;
  const unread = channelUnread(channel);
  const badge = unread && (!muted || mentions > 0);
  const props = {
    ref: source,
    ...(appleUI ? {} : hold),
    "data-apple-menu": context.token,
    onClick: () => ui.go({ kind: "channel", id: channel.id }),
  };
  const status = muted && !badge ? " muted" : badge ? " unread" : "";
  const spoken =
    (muted ? ", muted" : "") +
    (unread && (preview || badge)
      ? preview
        ? mentions
          ? `, ${mentions} unread notification${mentions === 1 ? "" : "s"}`
          : ", unread"
        : `, ${count || ""} ${mentions ? (mentions === 1 ? "mention" : "mentions") : "unread"}`
      : "");
  const draft = useMemo(
    () =>
      preview ? loadDraft(draftKey(ui.api.origin, ui.me, channel.id)) : null,
    [preview, ui.api.origin, ui.me, channel.id],
  );
  if (preview) {
    const latest = channel.latestPost;
    const person =
      channel.type === "self"
        ? ui.me.member
        : channel.participants.find((p) => p.id !== ui.me.member.id);
    const author =
      latest?.authorCloudAgent && latest.authorAgent
        ? `@${latest.authorAgent}: `
        : latest?.mine
          ? "You: "
          : channel.type === "group_dm" && latest?.authorName
            ? `${latest.authorName}: `
            : "";
    const saved =
      !unread && draft && (draft.body.trim() || draft.files.length)
        ? firstLine(draft.body)
        : "";
    const message = latest ? author + latest.preview : "";
    const time = latest ? relativeTime(latest.postedAt) : "";
    return (
      <button
        type="button"
        className={`f-row2${status}`}
        {...props}
        aria-label={`${label}${channel.type === "self" ? ", you" : ""}${spoken}, ${saved ? `Draft: ${saved}` : message} ${time}`}
      >
        {channel.type === "group_dm" ? (
          <span className="f-avatar group">
            <UsersRoundIcon size={20} strokeWidth={1.75} aria-hidden />
          </span>
        ) : (
          <Avatar name={label} size={40} url={person?.avatar} />
        )}
        <span className="text">
          <span className="l1">
            <b>
              {label}
              {channel.type === "self" && <span className="you"> (you)</span>}
            </b>
            {muted && <BellOffIcon size={14} aria-hidden />}
            {time && <time dateTime={latest?.postedAt}>{time}</time>}
          </span>
          <span className="l2">
            <span>
              {saved ? (
                <>
                  <em className="draft">
                    <PencilLineIcon size={14} aria-hidden /> Draft
                  </em>{" "}
                  {saved}
                </>
              ) : (
                message
              )}
            </span>
            {unread &&
              (mentions > 0 ? (
                <Unread value={mentions} badge />
              ) : (
                <i className="f-dot" aria-hidden />
              ))}
          </span>
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      className={`f-row${child ? " child" : ""}${status}`}
      {...props}
      aria-label={`# ${channel.folderPath ? `${channel.folderPath} / ` : ""}${label}${spoken}`}
    >
      <span className="slot">
        <HashIcon size={20} strokeWidth={1.75} aria-hidden />
      </span>
      <span className="label">
        {channel.folderPath && (
          <span className="dim">{channel.folderPath} / </span>
        )}
        {label}
      </span>
      {muted && (
        <span className="trail">
          <BellOffIcon size={16} strokeWidth={1.75} aria-hidden />
        </span>
      )}
      {badge && <Unread value={count} badge={mentions > 0} />}
    </button>
  );
}

function ChannelOptions({ project }: { project?: Project }) {
  const { go, show } = useApp();
  const source = useRef<HTMLButtonElement>(null);
  const projectId = project?.id;
  const title = project?.name ?? "Workspace channels";
  const groups = [
    [
      {
        title: "Create a channel",
        icon: PlusIcon,
        image: "plus",
        run: () => go({ kind: "newChannel", projectId }),
      },
      {
        title: "Browse channels",
        icon: ListIcon,
        image: "list.bullet",
        run: () => go({ kind: "channels", projectId }),
      },
    ],
    ...(projectId
      ? [
          [
            {
              title: "Issues",
              icon: ListTodoIcon,
              image: "checklist",
              run: () => go({ kind: "issues", projectId }),
            },
            {
              title: "Project files",
              icon: FolderClosedIcon,
              image: "folder",
              run: () => go({ kind: "folder", projectId, folder: "" }),
            },
          ],
        ]
      : []),
  ];
  const menu = useAppleContext(title, groups);
  const Icon = !project
    ? PlusIcon
    : appleUI
      ? MoreHorizontalIcon
      : EllipsisVerticalIcon;
  return (
    <button
      type="button"
      className={project ? "f-iconbtn" : "f-iconbtn workspace-add"}
      ref={source}
      aria-label={
        project ? `More for ${project.name}` : "Add a workspace channel"
      }
      data-apple-trigger={menu.token}
      onClick={(event) => {
        if (menu.token) return menu.present(event.currentTarget);
        const entries = groups.map((items, index) => (
          <Fragment key={items[0]?.title}>
            {index > 0 && <div className="f-menu-sep" />}
            {items.map((item) => (
              <MenuRow
                key={item.title}
                icon={item.icon}
                label={item.title}
                action={item.run}
              />
            ))}
          </Fragment>
        ));
        show(
          title,
          project ? (
            entries
          ) : (
            <HeldRow source={source} titled>
              {entries}
            </HeldRow>
          ),
        );
      }}
    >
      <Icon size={20} strokeWidth={1.75} aria-hidden />
    </button>
  );
}
function ProjectGroup({
  project,
  rows,
  collapsed,
  toggle,
}: {
  project: Project;
  rows: Channel[];
  collapsed: boolean;
  toggle: () => void;
}) {
  const { go } = useApp();
  const active = rows.filter((ch) => ch.notificationLevel !== "muted");
  const mentions = rows.reduce((sum, ch) => sum + ch.unreadNotifications, 0);
  const count = mentions || active.reduce((sum, ch) => sum + ch.unreadCount, 0);
  const Expand = collapsed ? ChevronRightIcon : ChevronDownIcon;
  const ordered = [
    ...rows.filter((c) => !c.folderPath),
    ...rows
      .filter((c) => c.folderPath)
      .sort((a, b) =>
        (a.folderPath + a.name).localeCompare(b.folderPath + b.name),
      ),
  ];
  return (
    <section className="proj" aria-label={project.name}>
      <div className="proj-head">
        <button
          type="button"
          className="f-row"
          aria-expanded={!collapsed}
          onClick={toggle}
        >
          <span className="slot">
            <Expand size={20} aria-hidden />
          </span>
          <span className="label f-flex">
            <span>{project.name}</span>
            {project.visibility === "private" && (
              <LockKeyholeIcon aria-label="Private project" size={14} />
            )}
          </span>
          {collapsed && <Unread value={count} badge={mentions > 0} />}
        </button>
        <ChannelOptions project={project} />
      </div>
      {!collapsed && (
        <>
          <button
            className="f-row child"
            type="button"
            onClick={() => go({ kind: "issues", projectId: project.id })}
          >
            <span className="slot">
              <ListTodoIcon size={20} aria-hidden strokeWidth={1.75} />
            </span>
            <span className="label">Issues</span>
          </button>
          {ordered.map((channel) => (
            <ChannelRow
              channel={channel}
              child
              key={channel.id}
              project={project}
            />
          ))}
        </>
      )}
    </section>
  );
}
const views = [
  ["Threads", MessageSquareTextIcon],
  ["Sent", MessageSquareShareIcon],
  ["Later", BookmarkIcon],
  ["My issues", ListTodoIcon],
] as const;
function HomePlaceholders({
  label,
  rows,
}: {
  label: string;
  rows: ReturnType<typeof placeholderRows>["workspace"];
}) {
  return (
    <div role="status" aria-busy="true">
      <span className="f-sr">{label}</span>
      {rows.map(({ position, width, child }) => (
        <div
          key={position}
          aria-hidden
          className={child ? "f-row child" : "f-row"}
        >
          <span className="slot">
            <i className="f-skel icon" />
          </span>
          <i className="f-skel" style={{ width }} />
        </div>
      ))}
    </div>
  );
}

function DiscoverChannels() {
  const { go, me } = useApp();
  // Only fetch the directory for an empty membership list. Browse reuses it.
  const directory = useRead(c.listChannels, { archived: true });
  return (
    <button
      type="button"
      className="f-row discover"
      aria-labelledby="browse-name"
      aria-describedby="ws-note"
      onClick={() => go({ kind: "channels" })}
    >
      <span id="ws-note">
        {directory.isSuccess && onlyArchived(directory.data, "workspace")
          ? `No active channels in ${me.workspace.name}.`
          : "No channels joined."}
      </span>
      <span className="next" id="browse-name">
        Browse channels
        <ChevronRightIcon size={16} strokeWidth={2} aria-hidden />
      </span>
    </button>
  );
}

export function Home() {
  const ui = useApp(),
    channels = useChannels(),
    projects = useProjects(),
    summary = useSummary();
  const [closed, setClosed] = useScreenState(
    "closedProjects",
    new Set<string>(),
  );
  const { api } = ui;
  const pending = projects.isPending || channels.isPending;
  // Swap the two sections together even if one request returns early.
  // Failed reads keep their own recovery paths.
  const loading = pending && !channels.isError && !projects.isError;
  const known = loading ? homeCounts(api) : undefined;
  const placeholders = useMemo(
    () => (loading ? placeholderRows(known) : undefined),
    [loading, known],
  );
  const { workspace, byProject, others } = useMemo(() => {
    const workspace: Channel[] = [];
    const others: Channel[] = [];
    const byProject = new Map<string, Channel[]>();
    for (const row of channels.data ?? []) {
      if (!row.joined || row.archived || isDirect(row)) continue;
      if (row.type === "workspace") workspace.push(row);
      else if (row.type === "project") {
        if (!row.projectId) continue;
        const list = byProject.get(row.projectId) ?? [];
        list.push(row);
        byProject.set(row.projectId, list);
      } else others.push(row);
    }
    return { workspace, byProject, others };
  }, [channels.data]);
  // Back from Browse can mount Home while the first join is being refreshed.
  // Hold the row on entry without removing a focused control on live updates.
  const [refreshOnEntry] = useState(channels.isRefetching);
  const checkingMembership =
    refreshOnEntry &&
    !workspace.length &&
    channels.isRefetching &&
    !channels.isFetchedAfterMount;
  useEffect(() => {
    if (!channels.isSuccess || !projects.isSuccess || checkingMembership)
      return;
    rememberHomeCounts(api, {
      workspace: workspace.length,
      projects: projects.data.projects.map(({ id }) =>
        closed.has(id) ? null : 1 + (byProject.get(id)?.length ?? 0),
      ),
    });
  }, [
    api,
    channels.isSuccess,
    checkingMembership,
    projects.isSuccess,
    projects.data,
    closed,
    workspace.length,
    byProject,
  ]);
  return (
    <Page>
      <nav className="home-views" aria-label="Views">
        {views.map(([name, Icon]) => {
          const n =
            !loading && name === "Threads" ? (summary.data?.threads ?? 0) : 0;
          return (
            <button
              type="button"
              className={`f-row${n ? " unread" : ""}`}
              aria-label={n ? `${name}, ${n} unread` : name}
              key={name}
              onClick={() =>
                ui.go(
                  name === "My issues"
                    ? { kind: "issues" }
                    : { kind: "feed", feed: name },
                )
              }
            >
              <span className="slot">
                <Icon size={20} strokeWidth={1.75} aria-hidden />
              </span>
              <span className="label">{name}</span>
              <Unread value={n} />
            </button>
          );
        })}
      </nav>
      <div className="f-sep" />
      <section
        aria-label="Workspace channels"
        aria-busy={loading || channels.isPending || checkingMembership}
      >
        <div className="f-section">
          <h2>Workspace</h2>
          <ChannelOptions />
        </div>
        {placeholders ? (
          <HomePlaceholders
            rows={placeholders.workspace}
            label="Loading channels"
          />
        ) : channels.isPending ? (
          <Skeleton single widths={[64, 118, 56]} label="Loading channels" />
        ) : channels.isError && !workspace.length ? (
          <Problem
            error={channels.error}
            retry={() => void channels.refetch()}
          />
        ) : workspace.length ? (
          workspace.map((ch) => <ChannelRow key={ch.id} channel={ch} />)
        ) : checkingMembership ? (
          <Skeleton single widths={[64]} label="Loading channels" />
        ) : (
          <DiscoverChannels />
        )}
      </section>
      {(!loading || known) && (
        <>
          <div className="f-sep" />
          <section aria-label="Projects" aria-busy={pending}>
            <div className="f-section">
              <h2>Projects</h2>
              {canBrowseProjects(ui.me.member) && (
                <button
                  type="button"
                  className="f-iconbtn directory-action"
                  aria-label="Browse projects"
                  onClick={() => ui.go({ kind: "projectDirectory" })}
                >
                  <ListIcon size={20} strokeWidth={1.75} aria-hidden />
                </button>
              )}
            </div>
            {placeholders ? (
              <HomePlaceholders
                rows={placeholders.projects}
                label="Loading projects"
              />
            ) : pending ? (
              <Skeleton
                single
                child
                label="Loading projects"
                widths={[92, 52, 64, 86]}
              />
            ) : projects.isError && !projects.data?.projects.length ? (
              <Problem
                error={projects.error}
                retry={() => void projects.refetch()}
              />
            ) : !projects.data?.projects.length ? (
              <p className="f-note project">
                Projects you’re added to show up here.
              </p>
            ) : (
              projects.data.projects.map((project) => (
                <ProjectGroup
                  key={project.id}
                  project={project}
                  rows={byProject.get(project.id) ?? []}
                  collapsed={closed.has(project.id)}
                  toggle={() =>
                    setClosed((previous) => {
                      const next = new Set(previous);
                      if (!next.delete(project.id)) next.add(project.id);
                      return next;
                    })
                  }
                />
              ))
            )}
          </section>
        </>
      )}
      {!loading && others.length > 0 && (
        <>
          <div className="f-sep" />
          <section aria-label="Discussions">
            <div className="f-section">
              <h2>Discussions</h2>
            </div>
            {others.map((ch) => {
              const Icon = ch.type === "file" ? FileTextIcon : Table2Icon;
              return (
                <button
                  className={ch.unread ? "f-row2 unread" : "f-row2"}
                  key={ch.id}
                  type="button"
                  onClick={() => ui.go({ kind: "channel", id: ch.id })}
                >
                  <span className="slot">
                    <Icon size={20} aria-hidden strokeWidth={1.75} />
                  </span>
                  <span className="text">
                    <span className="l1">
                      <b>{ch.name}</b>
                    </span>
                    <span className="l2">
                      <span>
                        {channelContext(ch, projects.data?.projects) ||
                          ch.description}
                      </span>
                    </span>
                  </span>
                  <Unread value={ch.unreadCount} />
                </button>
              );
            })}
          </section>
        </>
      )}
    </Page>
  );
}

// Channel details on older servers can include inactive participants. The
// directory only supplies a count, and DMs retain their original participants.
function channelMemberCount(channel: Channel) {
  if (ordinary(channel) && channel.participants.length)
    return channel.participants.filter((person) => person.active).length;
  return channel.memberCount;
}

function memberCountLabel(count: number) {
  return `${count} ${count === 1 ? "member" : "members"}`;
}
const archiveDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
function BrowseRow({ channel }: { channel: Channel }) {
  const ui = useApp(),
    action = useCommand();
  const { id, joined, name, archived } = channel;
  const Icon = archived ? ArchiveIcon : HashIcon;
  const open = () => ui.go({ kind: "channel", id });
  const count = memberCountLabel(channelMemberCount(channel));
  const detail = archived
    ? channel.archivedAt
      ? `Archived on ${archiveDate.format(new Date(channel.archivedAt))}`
      : "Archived"
    : [count, channel.description].filter(Boolean).join(" · ");
  return (
    <div className={archived ? "browse-row archived" : "browse-row"}>
      <button
        type="button"
        className="f-row2"
        aria-label={`# ${name}, ${archived ? "archived" : joined ? "joined" : "not joined"}, ${count}${archived && channel.archivedAt ? `, ${detail}` : ""}`}
        onClick={open}
      >
        <span className="slot">
          <Icon size={20} aria-hidden strokeWidth={1.75} />
        </span>
        <span className="text">
          <span className="l1">
            <b>{name}</b>
          </span>
          <span className="l2">
            <span>{detail}</span>
          </span>
        </span>
        {joined && !archived && (
          <span className="trail joined">
            <CheckIcon size={16} aria-hidden />
            Joined
          </span>
        )}
      </button>
      {!joined && !archived && (
        <button
          type="button"
          className="f-btn outlined sm join"
          disabled={action.pending}
          aria-busy={action.pending}
          aria-label={`Join # ${name}`}
          onClick={() =>
            action.send(c.joinChannel, { channelId: id }, () =>
              ui.toast(`Joined ${channelReference(name)}`, {
                label: "Open",
                run: open,
              }),
            )
          }
        >
          {action.pending ? (
            <LoaderCircleIcon className="spin" size={16} aria-hidden />
          ) : (
            "Join"
          )}
        </button>
      )}
      {action.error && (
        <ChannelFailure
          action="join"
          channel={channel}
          retry={() =>
            action.send(c.joinChannel, { channelId: id }, () =>
              ui.toast(`Joined ${channelReference(name)}`, {
                label: "Open",
                run: open,
              }),
            )
          }
          error={action.error}
        />
      )}
    </div>
  );
}
function ChannelFailure({
  channel,
  action,
  error,
  retry,
}: {
  channel: Channel;
  action: "join" | RoomMode;
  error: unknown;
  retry: () => void;
}) {
  const [visible, set] = useState(true);
  useEffect(() => {
    const id = setTimeout(() => set(false), 6000);
    return () => clearTimeout(id);
  }, []);
  return visible ? (
    <div
      className={
        action === "join" ? "f-toast in" : "f-toast in channel-failure"
      }
      role="alert"
    >
      <span>
        Couldn’t {action} {channelReference(channel.name)}.
        <small>{messageOf(error)}</small>
      </span>
      <button type="button" onClick={retry}>
        Try again
      </button>
    </div>
  ) : null;
}
export function BrowseChannels({ projectId }: { projectId?: string }) {
  const [archived, archive] = useScreenState("archived", false);
  const [filter, set] = useScreenState("channel-filter", "");
  const { go } = useApp();
  const query = useRead(c.listChannels, { archived: true });
  const projects = useProjects();
  const q = filter.trim().toLowerCase();
  const groups = useMemo(() => {
    const byScope = new Map<string | null, Channel[]>();
    for (const row of query.data ?? []) {
      // The server's archived flag expands the active set.
      if (
        row.archived !== archived ||
        (row.type !== "workspace" && row.type !== "project") ||
        (projectId && row.projectId !== projectId)
      )
        continue;
      if (
        q &&
        ![row.name, row.description].some((text) =>
          text.toLowerCase().includes(q),
        )
      )
        continue;
      const list = byScope.get(row.projectId) ?? [];
      list.push(row);
      byScope.set(row.projectId, list);
    }
    const scopes = [
      { id: null, name: "Workspace" },
      ...(projects.data?.projects ?? []),
    ];
    return scopes.flatMap((scope) => {
      const rows = byScope.get(scope.id);
      return rows
        ? [
            {
              ...scope,
              rows: rows.sort(
                (a, b) =>
                  Number(b.joined) - Number(a.joined) ||
                  a.name.localeCompare(b.name),
              ),
            },
          ]
        : [];
    });
  }, [query.data, projects.data, archived, q, projectId]);
  const loading = query.isPending || projects.isPending;
  return (
    <BrowsePage
      kind="channel"
      filter={filter}
      onFilter={set}
      archived={archived}
      onArchive={archive}
      context={projects.data?.projects.find((p) => p.id === projectId)?.name}
      action={
        <IconButton
          label="Create a channel"
          icon={PlusIcon}
          onClick={() => go({ kind: "newChannel", projectId })}
        />
      }
    >
      {loading ? (
        <Skeleton label="Loading channels" widths={[130, 90, 160, 110]} />
      ) : query.isError || projects.isError ? (
        <LoadError
          fill
          title="Couldn’t load channels."
          error={query.error ?? projects.error}
          retry={() => {
            if (query.isError) void query.refetch();
            if (projects.isError) void projects.refetch();
          }}
        />
      ) : groups.length ? (
        groups.map((group) => (
          <section key={group.id ?? "workspace"} aria-label={group.name}>
            {!projectId &&
              !(archived && groups.length === 1 && group.id === null) && (
                <div className="f-section">
                  <h2>{group.name}</h2>
                </div>
              )}
            {group.rows.map((row) => (
              <BrowseRow key={row.id} channel={row} />
            ))}
          </section>
        ))
      ) : q ? (
        <EmptyList
          fill
          title={`No channels match “${filter.trim()}”`}
          icon={SearchIcon}
        >
          {archived
            ? "Archived channels only. Switch to Active to search the rest."
            : "Try another word from the name or description."}
        </EmptyList>
      ) : archived ? (
        <EmptyList fill icon={ArchiveIcon} title="No archived channels">
          Channels you archive stay readable here.
        </EmptyList>
      ) : onlyArchived(query.data, projectId ? { projectId } : "all") ? (
        <EmptyList fill icon={ArchiveIcon} title="No active channels">
          You can still read archived channels.
        </EmptyList>
      ) : (
        <EmptyList fill icon={HashIcon} title="No matching channels." />
      )}
    </BrowsePage>
  );
}

export function Directs() {
  const { go, me } = useApp(),
    directs = useDirects();
  const [filter, set] = useScreenState("dm-filter", "");
  const list = useMemo(
    () => [...(directs.data ?? [])].sort(recentFirst),
    [directs.data],
  );
  const people = usePeople();
  const term = filter.trim().toLowerCase();
  const rows = list.filter(
    (d) =>
      !term ||
      nameOf(d, me.member.id).toLowerCase().includes(term) ||
      d.participants.some(
        (p) =>
          (p.id !== me.member.id || d.type === "self") &&
          [p.name, people.people.get(p.id)?.email].some((v) =>
            v?.toLowerCase().includes(term),
          ),
      ),
  );
  return (
    <Page>
      <div className="f-title">
        <h1>Direct messages</h1>
      </div>
      {(list.length > 6 || filter) && (
        <div className="f-searchbar">
          <Filter
            value={filter}
            placeholder="Find a conversation"
            onChange={set}
          />
        </div>
      )}
      <section aria-label="Conversations">
        <State fill query={directs}>
          {rows.map((d) => (
            <ChannelRow key={d.id} channel={d} preview />
          ))}
          {!rows.length &&
            (term ? (
              <EmptyList
                fill
                icon={SearchIcon}
                title={`No conversations match “${filter.trim()}”`}
              >
                Try a first name or an email address.
              </EmptyList>
            ) : (
              <EmptyList
                fill
                icon={MessagesSquareIcon}
                title="No direct messages yet"
                action={
                  <button
                    type="button"
                    className="f-btn outlined"
                    onClick={() => go({ kind: "newDM" })}
                  >
                    <SquarePenIcon size={16} aria-hidden />
                    New message
                  </button>
                }
              >
                Message anyone in {me.workspace.name}. Only the people in a
                conversation can see it.
              </EmptyList>
            ))}
        </State>
      </section>
    </Page>
  );
}

export function NewDM() {
  return <PeoplePicker />;
}

// UIKit reports the new viewport when New message hides the root tabs.
// Focus in that WKWebView callback, before another task loses the gesture.
function focusNewMessage(field: HTMLInputElement) {
  const events = new AbortController();
  const detach = observe(({ event }) => {
    if (event === "insets") focus();
    if (event === "pause") cancel();
  });
  // Keep keyboard navigation available even if the host sends no layout event.
  const fallback = window.setTimeout(focus, 250);
  function cancel() {
    detach();
    window.clearTimeout(fallback);
    events.abort();
  }
  function focus() {
    cancel();
    if (
      field.isConnected &&
      isForeground() &&
      document.activeElement === document.body
    )
      field.focus({ preventScroll: true });
  }
  for (const type of ["focusin", "pointerdown", "keydown"])
    document.addEventListener(type, cancel, {
      capture: true,
      signal: events.signal,
    });
  return cancel;
}

function PeoplePicker({ channel }: { channel?: Channel }) {
  const { me, api, root, popRoute, toast, entryId, screens } = useApp();
  const task = useTask(),
    cache = useQueryClient(),
    people = usePeople();
  const existing = useRead(
    c.listMembers,
    { channelId: channel?.id ?? "" },
    !!channel,
  );
  const project = useRead(
    projectCommands.get,
    { projectId: channel?.projectId ?? "" },
    !!channel?.projectId,
    "files",
  );
  const ready =
    !channel ||
    (existing.isSuccess && (!channel.projectId || project.isSuccess));
  const [ids, setIds] = useScreenState<string[]>("recipients", []);
  const [filter, set] = useScreenState("recipient-query", "");
  const [reviewing, setReviewing] = useScreenState("group-step", false);
  const latestPick = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const nativeDM = appleUI && !channel;
  const adding = !!channel && ordinary(channel);
  const [firstVisit] = useState(
    () => !screens.get(entryId)?.has("recipient-query"),
  );
  const returning = useRef(false);
  useLayoutEffect(() => {
    if (reviewing) {
      returning.current = true;
      return;
    }
    if (returning.current) {
      returning.current = false;
      input.current?.focus({ preventScroll: true });
      return;
    }
    if (nativeDM && firstVisit && input.current)
      return focusNewMessage(input.current);
  }, [nativeDM, firstVisit, reviewing]);
  const group = !channel && ids.length > 1;
  const self = me.member.id;
  const lookup = useGroupMatches(ids, group, reviewing);
  const term = filter.trim();
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(term);
  const available = useMemo(() => {
    const members = new Set(existing.data?.map((person) => person.id));
    const eligible = new Set(
      project.data?.members
        .filter((member) => member.access === "granted")
        .map((member) => member.userId),
    );
    return Array.from(people.people.values())
      .filter(
        (member) =>
          member.active &&
          (!channel?.projectId || eligible.has(member.id)) &&
          (!channel || (member.id !== self && !members.has(member.id))),
      )
      .sort(
        (a, b) =>
          Number(a.id === self) - Number(b.id === self) ||
          a.name.localeCompare(b.name),
      );
  }, [people.people, channel, existing.data, self, project.data]);
  const canPick =
    !adding || (ready && people.isSuccess && available.length > 0);
  useEffect(() => {
    if (
      !reviewing &&
      !nativeDM &&
      canPick &&
      (!adding || document.activeElement === document.body)
    )
      input.current?.focus({ preventScroll: true });
  }, [nativeDM, adding, canPick, reviewing]);
  useLayoutEffect(() => {
    const field = input.current;
    if (
      reviewing ||
      (channel && !adding) ||
      !ids.length ||
      !field ||
      field !== document.activeElement
    )
      return;
    // Once chips wrap, move only the token strip. Keep the list in place.
    const strip = field.parentElement;
    if (strip) strip.scrollTop = strip.scrollHeight;
  }, [adding, channel, ids, reviewing]);
  useLayoutEffect(() => {
    if (channel || reviewing || term || !ids.length || !people.isSuccess)
      return;
    const row = latestPick.current;
    const viewport = list.current;
    if (!row || !viewport) return;
    // Scroll the candidates only. The token strip and action stay in place
    // while the keyboard changes the usable height.
    const reveal = () => {
      const view = viewport.getBoundingClientRect();
      const picked = row.getBoundingClientRect();
      const next = row.nextElementSibling;
      const end = next?.matches(".f-row2")
        ? next.getBoundingClientRect().bottom
        : picked.bottom;
      // Include the next identity when both rows fit above the action.
      const last = end - picked.top <= view.height ? end : picked.bottom;
      const inset = Math.max(
        0,
        Math.min(12, (view.height - (last - picked.top)) / 2),
      );
      if (picked.top < view.top + inset || picked.height > view.height)
        viewport.scrollTop += picked.top - view.top - inset;
      else if (last > view.bottom - inset)
        viewport.scrollTop += last - view.bottom + inset;
    };
    reveal();
    const size = new ResizeObserver(reveal);
    size.observe(viewport);
    return () => size.disconnect();
  }, [channel, reviewing, term, ids, people.isSuccess]);
  function keepCaret(event: React.MouseEvent<HTMLButtonElement>) {
    if ((adding || !channel) && input.current === document.activeElement)
      event.preventDefault();
  }
  const needle = term.toLowerCase();
  const visible = needle
    ? available.filter((person) =>
        `${person.name} ${person.email}`.toLowerCase().includes(needle),
      )
    : available;
  const selected = new Set(ids);
  const availableIds = useMemo(
    () => new Set(available.map((p) => p.id)),
    [available],
  );
  const unavailable = ids.some((id) => !availableIds.has(id));
  const deactivated =
    !channel && term && !visible.length
      ? people.data?.members.filter(
          (p) =>
            !p.active && `${p.name} ${p.email}`.toLowerCase().includes(needle),
        )
      : undefined;
  const recipient = people.people.get(ids[0] ?? "");
  const first = recipient?.name.trim().split(/\s+/)[0];
  const openFailure = !channel && !group && task.error ? recipient : undefined;
  const disabled =
    task.pending || !ids.length || unavailable || !people.isSuccess || !ready;
  if (group && reviewing) {
    return (
      <GroupMessage
        ids={ids}
        names={ids.map((id) => people.people.get(id)?.name ?? "Unavailable")}
        lookup={lookup}
        unavailable={unavailable || !people.isSuccess}
        onEdit={() => setReviewing(false)}
      />
    );
  }
  const context = channel && roomName(channel, self);
  const header = (
    <Header title={channel ? "Add people" : "New message"} context={context} />
  );
  if (
    adding &&
    ready &&
    people.isSuccess &&
    !available.length &&
    !task.pending &&
    !task.error &&
    !ids.length
  ) {
    return (
      <Page header={header}>
        <EmptyList
          fill
          icon={UsersRoundIcon}
          title={`Everyone in ${project.data?.name ?? me.workspace.name} is already in ${context}`}
        />
      </Page>
    );
  }
  const toggle = (id: string) => {
    if (task.pending) return;
    task.reset();
    setIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
    set("");
    input.current?.focus({ preventScroll: true });
  };
  async function start() {
    if (disabled || group) return;
    if (channel) {
      await api.call(c.addMembers, { channelId: channel.id, memberIds: ids });
      void refreshChat(cache);
      popRoute();
      toast(
        `Added ${ids.length > 1 ? `${ids.length} people` : people.people.get(ids[0] ?? "")?.name} to ${context}`,
      );
      return;
    }
    const direct = await api.call(c.openDirect, { memberId: ids[0] });
    void refreshChat(cache);
    if (input.current?.isConnected)
      root("dm", { kind: "channel", id: direct.id });
  }
  const recipientField = (
    <div
      className={channel ? "f-sticky f-recipient-field" : "f-recipient-field"}
    >
      <div className="f-tokens m-focus-field flush">
        {adding ? (
          <label className="to" htmlFor="channel-recipient">
            Add:
          </label>
        ) : channel ? (
          <span className="to">Add:</span>
        ) : (
          <label className="to" htmlFor="dm-recipient">
            To:
          </label>
        )}
        {ids.map((id) => {
          const person = people.people.get(id);
          return (
            <button
              key={id}
              type="button"
              className="f-token"
              aria-label={
                person
                  ? channel
                    ? `Remove ${person.name}`
                    : `Remove ${person.name}, ${person.email}`
                  : "Remove unavailable recipient"
              }
              disabled={task.pending}
              onMouseDown={keepCaret}
              onClick={() => toggle(id)}
            >
              {person && channel && !adding && (
                <Avatar name={person.name} url={person.avatar} size={24} />
              )}
              <span className="m-ellipsis">
                {person?.name.trim().split(/\s+/)[0] ?? "Unavailable"}
              </span>
              <span className="x">
                <XIcon size={14} strokeWidth={2.2} aria-hidden />
              </span>
            </button>
          );
        })}
        <input
          ref={input}
          id={
            adding ? "channel-recipient" : channel ? undefined : "dm-recipient"
          }
          aria-label={channel ? "Add people" : "To"}
          value={filter}
          placeholder={ids.length ? "Add more" : "Name or email"}
          autoComplete="off"
          autoCapitalize="none"
          enterKeyHint="done"
          onKeyDown={finishMessageField}
          autoCorrect="off"
          disabled={task.pending}
          onChange={(event) => {
            set(event.target.value);
            if (!channel && list.current) list.current.scrollTop = 0;
          }}
        />
      </div>
    </div>
  );
  return (
    <Page
      className={!channel ? "dm-picker" : adding ? "channel-people" : undefined}
      scrollRef={list}
      header={
        <>
          {header}
          {!channel && recipientField}
        </>
      }
      footer={
        !ids.length && (adding || !channel) ? null : (
          <div className="dock-bar">
            {openFailure && (
              <div
                className="dm-open-error f-error"
                role="alert"
                id="dm-open-error"
              >
                <CircleAlertIcon aria-hidden size={16} />
                <div>
                  Couldn’t open the chat with {openFailure.name}.
                  <p className="f-help">
                    {task.error instanceof RequestError
                      ? messageOf(task.error)
                      : "Can’t reach the server."}
                  </p>
                </div>
              </div>
            )}
            <button
              type="button"
              className="f-btn filled wide"
              disabled={disabled}
              aria-busy={task.pending}
              aria-describedby={openFailure ? "dm-open-error" : undefined}
              onClick={() => {
                if (disabled) return;
                if (group) setReviewing(true);
                else {
                  if (!channel) input.current?.blur();
                  task.run(start);
                }
              }}
            >
              {channel ? (
                ids.length > 1 ? (
                  `Add ${ids.length} people`
                ) : adding ? (
                  "Add 1 person"
                ) : (
                  "Add people"
                )
              ) : group ? (
                "Next"
              ) : task.pending ? (
                <>
                  <LoaderCircleIcon className="spin" size={18} aria-hidden />{" "}
                  Opening…
                </>
              ) : openFailure ? (
                <>
                  <RotateCwIcon size={18} aria-hidden /> Try again
                </>
              ) : ids[0] === self || !first ? (
                "Message"
              ) : (
                `Message ${first}`
              )}
            </button>
          </div>
        )
      }
    >
      {channel && recipientField}
      {!openFailure && <Problem error={task.error} />}
      {channel && (
        <Problem error={existing.error} retry={() => void existing.refetch()} />
      )}
      {channel?.projectId && (
        <Problem error={project.error} retry={() => void project.refetch()} />
      )}
      <span className="sr-only" role="status">
        {term && ready && people.isSuccess
          ? `${visible.length} ${visible.length === 1 ? "match" : "matches"}`
          : ""}
      </span>
      {!channel && people.isPending ? (
        <>
          <div className="f-section">
            <h2>People</h2>
          </div>
          <Skeleton
            lead="avatar"
            label="Loading people"
            widths={[128, 96, 150, 112, 88]}
          />
        </>
      ) : !channel && people.isError ? (
        <EmptyList
          fill={!task.error}
          icon={CircleAlertIcon}
          title="Couldn’t load people"
          action={
            <button
              type="button"
              className="f-btn outlined"
              onClick={() => void people.refetch()}
            >
              <RotateCwIcon size={16} aria-hidden /> Try again
            </button>
          }
        >
          {messageOf(people.error)}
        </EmptyList>
      ) : (
        <State query={people}>
          {ready &&
            (visible.length ? (
              <>
                <div className="f-section">
                  <h2>
                    {term
                      ? channel
                        ? "Matches"
                        : `Matches for “${term}”`
                      : channel
                        ? "People not in this channel"
                        : "People"}
                  </h2>
                </div>
                {visible.map((person) => {
                  const chosen = selected.has(person.id);
                  return (
                    <button
                      key={person.id}
                      ref={
                        !channel && person.id === ids.at(-1)
                          ? latestPick
                          : undefined
                      }
                      className="f-row2 a32"
                      type="button"
                      aria-pressed={chosen}
                      onMouseDown={keepCaret}
                      disabled={
                        task.pending ||
                        (person.id === self && ids.length > 0 && !chosen) ||
                        (selected.has(self) && person.id !== self)
                      }
                      onClick={() => toggle(person.id)}
                    >
                      <Avatar name={person.name} url={person.avatar} />
                      <span className="text">
                        <span className="l1">
                          <b>
                            {person.name}
                            {person.id === self && (
                              <span className="you"> (you)</span>
                            )}
                          </b>
                        </span>
                        <span className="l2">
                          <span>{person.email}</span>
                        </span>
                      </span>
                      <span className="f-pick" aria-hidden>
                        {chosen && <CheckIcon size={14} strokeWidth={3} />}
                      </span>
                    </button>
                  );
                })}
              </>
            ) : term && !channel ? (
              deactivated?.length === 1 && deactivated[0] ? (
                <EmptyList
                  fill={!task.error}
                  icon={UserRoundXIcon}
                  title={`${deactivated[0].name} is deactivated`}
                >
                  Deactivated members can’t get new messages.
                </EmptyList>
              ) : isEmail ? (
                <EmptyList
                  fill={!task.error}
                  icon={UserRoundXIcon}
                  title={`No one in ${me.workspace.name} uses ${term}`}
                >
                  Direct messages are for people in {me.workspace.name}.
                </EmptyList>
              ) : (
                <EmptyList
                  fill={!task.error}
                  icon={SearchIcon}
                  title={`No one matches “${term}”`}
                >
                  Check the spelling or try an email address.
                </EmptyList>
              )
            ) : (
              <Group title="People">No matches.</Group>
            ))}
        </State>
      )}
    </Page>
  );
}

type Room = CommandOutput<typeof c.getChannel>;
function roomName(ch: Channel, me: string) {
  return isDirect(ch) ? nameOf(ch, me) : channelReference(ch.name);
}

export function ChannelPage({
  id,
  view,
}: {
  id: string;
  view: "channelDetails" | "editChannel" | "members" | "addPeople";
}) {
  const query = useRead(c.getChannel, { channelId: id });
  const { me } = useApp();
  const ch = query.data;
  const title =
    view === "members"
      ? "Members"
      : view === "addPeople"
        ? "Add people"
        : view === "editChannel"
          ? "Edit details"
          : ch && isDirect(ch)
            ? "Details"
            : "Channel details";
  if (!ch || query.isError)
    return (
      <Page header={<Header title={title} />}>
        <State fill query={query} />
      </Page>
    );
  if (view === "editChannel" && ch.canManage && !ch.archived)
    return <ChannelForm channel={ch} />;
  if (view === "addPeople" && canAdd(ch)) return <PeoplePicker channel={ch} />;
  return (
    <Page
      className={
        view === "members" && ordinary(ch) ? "channel-people" : undefined
      }
      header={
        <Header
          title={
            view === "members"
              ? title
              : isDirect(ch)
                ? "Details"
                : "Channel details"
          }
          context={view === "members" ? roomName(ch, me.member.id) : undefined}
        />
      }
    >
      {view === "members" ? <Members channel={ch} /> : <Details channel={ch} />}
    </Page>
  );
}

export function ChannelForm({
  projectId,
  channel,
}: {
  projectId?: string;
  channel?: Channel;
}) {
  const ui = useApp(),
    cache = useQueryClient(),
    task = useTask();
  const project = useProjects().data?.projects.find(
    (p) => p.id === (channel?.projectId ?? projectId),
  );
  const group = channel?.type === "group_dm";
  const existing = group ? (channel.groupName ?? "") : (channel?.name ?? "");
  // An untouched field follows live updates and is never sent back as an edit.
  const [editedName, setName] = useScreenState<string | undefined>(
    "name",
    undefined,
  );
  const [editedDescription, setDescription] = useScreenState<
    string | undefined
  >("description", undefined);
  const name = editedName ?? existing;
  const description = editedDescription ?? channel?.description ?? "";
  const [folder, setFolder] = useScreenState("folder", "");
  const where =
    channel?.projectId || projectId ? project?.name : ui.me.workspace.name;
  const invalid = (!group && !name.trim()) || name.includes("#");
  const disabled =
    task.pending ||
    invalid ||
    !!(
      channel &&
      name.trim() === existing &&
      description.trim() === channel.description
    );
  const taken =
    !group &&
    task.error instanceof RequestError &&
    task.error.code === "name_taken";
  const fieldError = channelNameError(!channel ? name : "", taken);
  const ref = useRef<HTMLInputElement>(null);
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (taken)
      ref.current?.closest(".f-field")?.scrollIntoView({ block: "nearest" });
  }, [taken]);
  useEffect(() => {
    if (
      channel ||
      ui.api.platform !== "android" ||
      (!name && !description && !folder)
    )
      return;
    function discard(event: Event) {
      event.preventDefault();
      if (task.pending) return;
      ui.show(
        "Discard this channel?",
        <div className="f-confirm">
          <p>The name and details you typed won’t be saved.</p>
          <div className="dlg-actions">
            <button type="button" onClick={ui.close}>
              Keep editing
            </button>
            <button type="button" data-danger onClick={ui.popRoute}>
              Discard
            </button>
          </div>
        </div>,
        { dialog: true },
      );
    }
    window.addEventListener("reader-back", discard);
    return () => window.removeEventListener("reader-back", discard);
  }, [channel, ui, name, description, folder, task.pending]);
  useEffect(() => {
    if (!channel) ref.current?.focus();
  }, [channel]);
  async function save() {
    if (disabled) return;
    if (channel) {
      await ui.api.call(c.updateChannel, {
        channelId: channel.id,
        ...(editedName !== undefined && name.trim() !== existing
          ? { name }
          : {}),
        ...(!group &&
        editedDescription !== undefined &&
        description.trim() !== channel.description
          ? { description }
          : {}),
      });
      ui.popRoute();
    } else {
      const result = await ui.api.call(c.createChannel, {
        name,
        description,
        projectId,
        folderPath: folder.trim(),
      });
      ui.go({ kind: "channel", id: result.id }, true);
    }
    void refreshChat(cache);
  }
  return (
    <Page
      header={
        <Header
          title={channel ? "Edit details" : "New channel"}
          context={channel ? roomName(channel, ui.me.member.id) : where}
          action={
            <button
              className="ab-text"
              type="button"
              disabled={disabled}
              data-busy={task.pending || undefined}
              aria-busy={task.pending}
              onClick={() => task.run(save)}
            >
              {channel ? "Save" : "Create"}
            </button>
          }
        />
      }
    >
      <form
        className={channel ? "form-page" : "form-page new-channel"}
        onSubmit={(e) => {
          e.preventDefault();
          task.run(save);
        }}
      >
        {task.error && !fieldError && (
          <p className="auth-note bad" role="alert">
            <CircleAlertIcon size={16} aria-hidden />
            {messageOf(task.error)}
          </p>
        )}
        {!channel && where && (
          <p className="f-help">
            {projectId ? "Members of" : "Everyone in"} {where} can find and join
            it.
          </p>
        )}
        <div className="f-field">
          <label htmlFor="room-name">
            {group ? "Group name" : "Name"}
            {group && <span>Optional</span>}
          </label>
          <div
            className="f-input m-focus-field"
            data-invalid={!!fieldError || undefined}
          >
            {!group && <span className="prefix">#</span>}
            <input
              id="room-name"
              ref={ref}
              maxLength={80}
              autoCapitalize="none"
              autoCorrect="off"
              value={name}
              aria-label={group ? "Group name" : "Channel name"}
              aria-invalid={!!fieldError}
              aria-describedby={fieldError ? "name-error" : undefined}
              disabled={task.pending}
              onChange={(e) => {
                setName(
                  e.target.value === existing ? undefined : e.target.value,
                );
                if (task.error) task.reset();
              }}
              placeholder={
                group
                  ? nameOf({ ...channel, groupName: "" }, ui.me.member.id)
                  : "e.g. launch-plan"
              }
              onKeyDown={(event) => {
                if (
                  !channel &&
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault();
                  descriptionField.current?.focus();
                }
              }}
              enterKeyHint={group ? "done" : "next"}
            />
          </div>
          {fieldError && (
            <p className="f-error" id="name-error" role="alert">
              <CircleAlertIcon size={16} aria-hidden />
              {fieldError}
            </p>
          )}
        </div>
        {!group && (
          <div className="f-field">
            <label htmlFor="room-description">
              Description<span aria-hidden>{description.length}/250</span>
            </label>
            <div className="f-input area m-focus-field">
              <textarea
                id="room-description"
                ref={descriptionField}
                rows={3}
                disabled={task.pending}
                maxLength={250}
                value={description}
                onChange={(e) =>
                  setDescription(
                    e.target.value === channel?.description
                      ? undefined
                      : e.target.value,
                  )
                }
                placeholder="What is this channel for?"
              />
            </div>
          </div>
        )}
        {!channel && projectId && (
          <div className="f-field">
            <label htmlFor="room-folder">
              Folder<span>Optional</span>
            </label>
            <div className="f-input m-focus-field">
              <input
                id="room-folder"
                value={folder}
                disabled={task.pending}
                autoCapitalize="none"
                placeholder="e.g. docs"
                onChange={(e) => setFolder(e.target.value)}
              />
            </div>
            <p className="f-help">
              Groups the channel under a folder in {where}.
            </p>
          </div>
        )}
        <button type="submit" hidden tabIndex={-1} disabled={disabled}>
          {channel ? "Save" : "Create"}
        </button>
      </form>
    </Page>
  );
}

function Members({ channel }: { channel: Channel }) {
  const { show, me, go } = useApp();
  const query = useRead(c.listMembers, { channelId: channel.id });
  const agents = useRead(
    c.listAgents,
    { channelId: channel.id },
    ordinary(channel),
  );
  const [filter, set] = useScreenState("member-filter", "");
  const q = filter.trim().toLowerCase();
  const people = (query.data ?? []).filter(
    (person) => !ordinary(channel) || person.active,
  );
  const rows = [
    ...people.map((person) => ({ ...person, agent: false })),
    ...(agents.data ?? []).map((agent) => ({
      id: agent.id,
      name: `@${agent.alias}`,
      active: true,
      avatar: null,
      email: "Cloud agent",
      agent: true,
    })),
  ].sort(
    (a, b) =>
      Number(b.active) - Number(a.active) || a.name.localeCompare(b.name),
  );
  const matches = rows.filter((p) =>
    `${p.name} ${p.email}`.toLowerCase().includes(q),
  );
  const matchingAgents = q ? matches.filter((row) => row.agent).length : 0;
  return (
    <>
      {(rows.length > 8 || filter) && (
        <div className="f-searchbar f-sticky">
          <Filter value={filter} onChange={set} placeholder="Find a member" />
        </div>
      )}
      {canAdd(channel) && !q && (
        <>
          <button
            className="f-row ink"
            type="button"
            onClick={() => go({ kind: "addPeople", id: channel.id })}
          >
            <span className="slot">
              <UserPlusIcon size={20} aria-hidden strokeWidth={1.75} />
            </span>
            <span className="label">Add people</span>
          </button>
          <div className="f-sep" />
        </>
      )}
      <State fill={!!q || !canAdd(channel)} query={query}>
        <div className="f-section">
          <h2>
            {q
              ? `${matches.length - matchingAgents} of ${people.length}`
              : memberCountLabel(people.length)}
            {matchingAgents > 0 &&
              ` · ${matchingAgents} ${matchingAgents === 1 ? "agent" : "agents"}`}
          </h2>
        </div>
        {matches.map((p) => {
          const body = (
            <>
              {p.agent ? (
                <span className="f-avatar agent s32">
                  <BotIcon size={16} aria-hidden />
                </span>
              ) : (
                <Avatar name={p.name} url={p.avatar} />
              )}
              <span className="text" data-deactivated={!p.active || undefined}>
                <span className="l1">
                  <b>
                    {p.name}
                    {p.id === me.member.id && (
                      <span className="you"> (you)</span>
                    )}
                  </b>
                </span>
                <span className="l2">
                  <span>{p.active ? p.email : "Deactivated"}</span>
                </span>
              </span>
            </>
          );
          return p.agent || !p.active ? (
            <div className="f-row2 a32" key={p.id}>
              {body}
            </div>
          ) : (
            <button
              type="button"
              className="f-row2 a32"
              key={p.id}
              onClick={() =>
                p.id === me.member.id
                  ? go({ kind: "profile" })
                  : show(p.name, <MessagePerson id={p.id} />, {
                      subtitle: p.email,
                    })
              }
            >
              {body}
            </button>
          );
        })}
        {q && !matches.length && (
          <EmptyList
            fill
            icon={SearchIcon}
            title={`No members match “${filter.trim()}”`}
          />
        )}
      </State>
    </>
  );
}
export function MessagePerson({ id }: { id: string }) {
  const action = useCommand(),
    copy = useCopy(),
    { root, close, me, go } = useApp();
  const directory = usePeople();
  const member = directory.people.get(id);
  if (id === me.member.id)
    return (
      <MenuRow
        label="Edit profile"
        icon={PencilIcon}
        action={() => go({ kind: "profile" })}
      />
    );
  return (
    <>
      <Problem error={directory.error} retry={() => void directory.refetch()} />
      {directory.isSuccess && member?.active && (
        <MenuRow
          label="Send a message"
          icon={SendIcon}
          disabled={action.pending}
          action={() =>
            action.send(c.openDirect, { memberId: id }, (direct) =>
              root("dm", { kind: "channel", id: direct.id }),
            )
          }
        />
      )}
      {directory.isSuccess && member?.active && member.email && (
        <MenuRow
          label="Copy email"
          icon={CopyIcon}
          action={() => {
            copy(member.email);
            close();
          }}
        />
      )}
      <Problem error={action.error} />
    </>
  );
}
type Mode = "leave" | "archive" | "unarchive" | "hide";
const levels = { all: "All messages", mentions: "Mentions", muted: "Mute" };
const subModes = {
  events: "Show as events",
  threads: "Show threads",
  hidden: "Hide",
};
type RoomMode = Exclude<Mode, "hide">;

function useChannelDecision(channel: Channel) {
  const ask = useSystemDecision(
    JSON.stringify([
      channel.id,
      channel.name,
      channel.joined,
      channel.archived,
      "canManage" in channel && channel.canManage,
    ]),
  );
  return (mode: RoomMode, accept: () => void) =>
    ask(
      {
        key: "channelAction",
        name: channel.name,
        archived: channel.archived,
        mode,
      },
      accept,
    );
}

function runChannelDecision(
  ui: ReturnType<typeof useApp>,
  task: ReturnType<typeof useCommand>,
  channel: Channel,
  mode: Mode,
) {
  const input = { channelId: channel.id };
  const room = ordinary(channel);
  const done = () => {
    ui.root(isDirect(channel) ? "dm" : "home");
    if (room)
      ui.toast(
        `${mode === "leave" ? "You left" : "Archived"} ${channelReference(channel.name)}`,
      );
  };
  if (mode === "archive") task.send(c.archiveChannel, input, done);
  if (mode === "unarchive")
    task.send(c.unarchiveChannel, input, () => {
      ui.close();
      ui.toast(`Unarchived ${channelReference(channel.name)}`);
    });
  if (mode === "leave") task.send(c.leaveChannel, input, done);
  if (mode === "hide") task.send(c.closeDirect, input, done);
}

function ChannelConfirmation({
  channel,
  mode,
  onAccept,
}: {
  channel: Channel;
  mode: Mode;
  onAccept?: () => void;
}) {
  const ui = useApp(),
    task = useCommand();
  const message = {
    leave: !ordinary(channel)
      ? "You’ll stop receiving messages from this channel."
      : channel.archived
        ? "You won’t be in it when it’s unarchived. You can join again then."
        : "You’ll stop getting its messages. You can join again from Browse channels.",
    archive:
      "Members can still read it. Nobody can post or reply until it’s unarchived.",
    unarchive: "Members can post in it again.",
    hide: "This will hide the conversation until the next message.",
  };
  return (
    <Confirm
      description={message[mode]}
      action={
        {
          leave: ordinary(channel) ? "Leave channel" : "Leave",
          archive: "Archive",
          unarchive: "Unarchive",
          hide: "Close conversation",
        }[mode]
      }
      danger={mode !== "unarchive"}
      error={task.error}
      pending={task.pending}
      onAccept={() => {
        if (onAccept) return onAccept();
        runChannelDecision(ui, task, channel, mode);
      }}
    />
  );
}
type Choice = MenuEntry & {
  icon: LucideIcon;
  value?: string;
  page?: boolean;
  mode?: RoomMode;
  busy?: boolean;
};
function useChannelChoices(
  ch: Channel | Room,
  where: "quick" | "menu" | "details",
) {
  const ui = useApp(),
    copy = useCopy(),
    task = useCommand();
  const id = ch.id,
    direct = isDirect(ch),
    quick = where === "quick",
    detail = where === "details",
    regular = ordinary(ch);
  const canManage = "canManage" in ch && ch.canManage;
  const room = roomName(ch, ui.me.member.id);
  const ask = useChannelDecision(ch);
  const confirm = (mode: Mode) => {
    if (regular && appleUI && mode !== "hide") {
      if (!task.pending)
        ask(mode, () => runChannelDecision(ui, task, ch, mode));
      return;
    }
    ui.show(
      {
        leave: "Leave",
        archive: "Archive",
        unarchive: "Unarchive",
        hide: "Close",
      }[mode] +
        " " +
        room +
        "?",
      <ChannelConfirmation channel={ch} mode={mode} />,
      { dialog: true },
    );
  };
  const go = (kind: "members" | "editChannel" | "channelDetails") => () =>
    ui.go({ kind, id });
  const nav: Choice[] = [],
    settings: Choice[] = [],
    manage: Choice[] = [],
    exit: Choice[] = [];
  const unread: Choice = {
    title: "Mark as read",
    image: "envelope.open",
    icon: MailOpenIcon,
    run: () => task.send(c.markRead, { channelId: id }),
  };
  const copyLink: Choice = {
    title: "Copy link",
    image: "link",
    icon: LinkIcon,
    run: () => {
      copy(`${ui.api.origin}/#/channel/${id}`);
      ui.close();
    },
  };
  const open: Choice = {
    title: direct ? "Conversation details" : "Channel details",
    image: "info.circle",
    icon: InfoIcon,
    run: go("channelDetails"),
    page: true,
  };
  if (!quick) {
    if (!detail && (direct || regular)) nav.push(open);
    if (regular || ch.type === "group_dm") {
      const count = channelMemberCount(ch);
      nav.push({
        title: "Members",
        image: "person.2",
        icon: UsersRoundIcon,
        value: detail ? String(count) : memberCountLabel(count),
        run: go("members"),
        page: true,
      });
    }
    nav.push({
      title:
        appleUI && ch.type === "dm"
          ? "Search this chat"
          : direct
            ? "Search in conversation"
            : "Search in channel",
      image: "magnifyingglass",
      icon: SearchIcon,
      run: () => ui.go({ kind: "search", channel: id }),
    });
    if (detail) nav.push(copyLink);
  }
  const hasUnread = channelUnread(ch);
  if (quick && hasUnread) nav.push(unread);
  if (ch.joined && ch.type !== "self" && (regular || direct)) {
    const options = direct
      ? (["all", "muted"] as const)
      : (["all", "mentions", "muted"] as const);
    (quick ? nav : settings).push({
      title: "Notifications",
      image: "bell",
      icon: BellIcon,
      value: levels[ch.notificationLevel],
      children: [
        options.map((level) => ({
          title: levels[level],
          selected: level === ch.notificationLevel,
          run: () => task.send(c.setLevel, { channelId: id, level }),
        })),
      ],
    });
  }
  if (!quick && supportsSubChannels(ch)) {
    settings.push({
      title: "Sub-channel activity",
      image: "list.bullet.indent",
      icon: ListTreeIcon,
      value: subModes[ch.subChannelDisplay ?? "events"],
      children: [
        (["events", "threads", "hidden"] as const).map((mode) => ({
          title: subModes[mode],
          selected: mode === (ch.subChannelDisplay ?? "events"),
          run: () => task.send(c.setSubChannelDisplay, { channelId: id, mode }),
        })),
      ],
    });
  }
  if (!quick && hasUnread) settings.push(unread);
  if (quick) {
    nav.push(copyLink);
    settings.push(open);
  } else if (!detail) settings.push(copyLink);
  if (!quick && canManage && (regular || ch.type === "group_dm")) {
    if (!ch.archived)
      manage.push({
        title: "Edit details",
        icon: PencilIcon,
        image: "pencil",
        run: go("editChannel"),
        page: true,
      });
    if (regular)
      manage.push({
        title: ch.archived ? "Unarchive channel" : "Archive channel",
        mode: ch.archived ? "unarchive" : "archive",
        icon: detail && ch.archived ? ArchiveRestoreIcon : ArchiveIcon,
        image: "archivebox",
        destructive: !ch.archived,
        run: () => confirm(ch.archived ? "unarchive" : "archive"),
      });
  }
  if (direct && ch.joined && ch.type !== "self")
    exit.push({
      title: "Close conversation",
      icon: XIcon,
      image: "xmark",
      run: () => confirm("hide"),
    });
  if (canLeave(ch))
    exit.push({
      title: direct ? "Leave conversation" : "Leave channel",
      mode: "leave",
      icon: LogOutIcon,
      image: "rectangle.portrait.and.arrow.right",
      destructive: true,
      run: () => confirm("leave"),
    });
  return {
    groups: [nav, settings, manage, exit].filter((group) => group.length),
    task,
  };
}
export function useChannelMenu(channel: Channel | Room, quick = false) {
  const { groups, task } = useChannelChoices(channel, quick ? "quick" : "menu");
  const { toast } = useApp();
  useEffect(() => {
    if (appleUI && task.error) toast(messageOf(task.error));
  }, [toast, task.error]);
  if (!appleUI || quick) return groups;
  return groups.map((group) =>
    group.map((item) =>
      item.value ? { ...item, subtitle: item.value } : item,
    ),
  );
}
function ChoiceRow({
  item,
  detail,
  channel,
  busy,
}: {
  item: Choice;
  detail: boolean;
  channel: Channel;
  busy: boolean;
}) {
  const ui = useApp();
  const { title, icon: Icon, value, children, run, page, destructive } = item;
  const apple = useAppleContext(title, children);
  const source = useRef<HTMLButtonElement>(null);
  const open = (button: HTMLButtonElement) => {
    if (!children) {
      run?.();
      return;
    }
    if (appleUI) {
      apple.present(button);
      return;
    }
    ui.show(
      title,
      <HeldRow source={source} titled>
        <ChannelOptionsList
          channel={channel}
          sub={title === "Sub-channel activity"}
        />
      </HeldRow>,
      detail
        ? undefined
        : { nested: true, subtitle: roomName(channel, ui.me.member.id) },
    );
  };
  const Chevron = detail && children ? ChevronsUpDownIcon : ChevronRightIcon;
  const setting = detail && ordinary(channel) && !!children;
  const archiveNote = detail && ordinary(channel) && item.mode === "archive";
  const hint = setting && channel.archived && title === "Notifications";
  const progress =
    item.mode && item.busy
      ? {
          leave: "Leaving…",
          archive: "Archiving…",
          unarchive: "Unarchiving…",
        }[item.mode]
      : undefined;
  const label = progress ? (
    <span className="channel-action-label">
      <span aria-hidden>{title}</span>
      <span>{progress}</span>
    </span>
  ) : (
    title
  );
  return (
    <button
      type="button"
      ref={source}
      className={
        detail
          ? "f-row ink" +
            (value ? " setting" : "") +
            (destructive ? " danger" : "")
          : "f-menu-row"
      }
      disabled={busy || item.busy}
      aria-busy={item.busy || undefined}
      aria-haspopup={children ? (appleUI ? "menu" : "dialog") : undefined}
      data-danger={destructive || undefined}
      data-apple-trigger={apple.token}
      onClick={(event) => open(event.currentTarget)}
    >
      {detail ? (
        <span className="slot">
          {item.busy ? (
            <LoaderCircleIcon
              className="spin"
              aria-hidden
              size={20}
              strokeWidth={1.75}
            />
          ) : (
            <Icon aria-hidden size={20} strokeWidth={1.75} />
          )}
        </span>
      ) : (
        <Icon aria-hidden size={20} strokeWidth={1.75} />
      )}
      {setting ? (
        <span className="channel-setting">
          <span className="setting-pair">
            <span>{title}</span>
            <span className="setting-value">
              {value}
              {ui.api.platform === "ios" && (
                <ChevronsUpDownIcon aria-hidden size={16} />
              )}
            </span>
          </span>
          {hint && (
            <span className="setting-hint">Applies when it’s unarchived.</span>
          )}
        </span>
      ) : archiveNote ? (
        <span className="channel-support">
          <span>{label}</span>
          <span>Read-only for everyone until it’s unarchived.</span>
        </span>
      ) : value && detail ? (
        <span className="lv">
          <span className="label">{title}</span>
          <span className="value">{value}</span>
        </span>
      ) : (
        <span className="label">{label}</span>
      )}
      {!detail && value && <em>{value}</em>}
      {!setting && (children || (page && detail)) && (
        <span className="chev">
          <Chevron aria-hidden size={16} />
        </span>
      )}
    </button>
  );
}
function ChannelOptionsList({
  channel,
  sub,
}: {
  channel: Channel;
  sub: boolean;
}) {
  const { groups, task } = useChannelChoices(channel, "menu");
  const rows = groups
    .flat()
    .find(
      (item) => item.title === (sub ? "Sub-channel activity" : "Notifications"),
    )?.children?.[0];
  return (
    <>
      {rows?.map((item) => (
        <button
          key={item.title}
          type="button"
          className="f-menu-row"
          aria-pressed={!!item.selected}
          disabled={task.pending}
          onClick={item.run}
        >
          <span>{item.title}</span>
          {item.selected && (
            <CheckIcon size={20} strokeWidth={1.75} aria-hidden />
          )}
        </button>
      ))}
      <Problem error={task.error} />
    </>
  );
}

function useRoomAction(channel: Channel, mode: RoomMode, busy: boolean) {
  const ui = useApp();
  const task = useCommand();
  const ask = useChannelDecision(channel);
  function confirm() {
    if (busy || task.pending) return;
    task.reset();
    const accept = () => runChannelDecision(ui, task, channel, mode);
    if (appleUI) return ask(mode, accept);
    ui.show(
      `${{ archive: "Archive", unarchive: "Unarchive", leave: "Leave" }[mode]} ${channelReference(channel.name)}?`,
      <ChannelConfirmation
        channel={channel}
        mode={mode}
        onAccept={() => {
          ui.close();
          accept();
        }}
      />,
      { dialog: true },
    );
  }
  return { task, confirm };
}

function ChannelAction({
  channel,
  item,
  mode,
  busy,
}: {
  channel: Channel;
  item: Choice;
  mode: RoomMode;
  busy: boolean;
}) {
  const { task, confirm } = useRoomAction(channel, mode, busy);
  return (
    <>
      <ChoiceRow
        channel={channel}
        item={{ ...item, run: confirm, busy: task.pending }}
        detail
        busy={busy}
      />
      {task.error && (
        <ChannelFailure
          channel={channel}
          action={mode}
          error={task.error}
          retry={confirm}
        />
      )}
    </>
  );
}

export function ChannelActions({
  channel,
  quick = false,
  detail = false,
}: {
  channel: Channel | Room;
  quick?: boolean;
  detail?: boolean;
}) {
  const { groups, task } = useChannelChoices(
    channel,
    quick ? "quick" : detail ? "details" : "menu",
  );
  return (
    <div
      className={
        detail && ordinary(channel)
          ? "channel-details"
          : !detail && !quick
            ? "f-context-actions f-channel-menu"
            : undefined
      }
    >
      {groups.map((group, index) => (
        <Fragment key={group[0]?.title}>
          {index > 0 && <div className={detail ? "f-sep" : "f-menu-sep"} />}
          {group.map((item) =>
            detail && ordinary(channel) && item.mode ? (
              <ChannelAction
                mode={item.mode}
                key={item.title}
                item={item}
                channel={channel}
                busy={task.pending}
              />
            ) : (
              <ChoiceRow
                key={item.title}
                item={item}
                detail={detail}
                channel={channel}
                busy={task.pending}
              />
            ),
          )}
        </Fragment>
      ))}
      <Problem error={task.error} />
    </div>
  );
}
function Details({ channel: ch }: { channel: Room }) {
  const { me } = useApp(),
    project = useProjects().data?.projects.find((p) => p.id === ch.projectId);
  const person =
    ch.participants.find((p) => p.id !== me.member.id) ?? me.member;
  const people = usePeople();
  return (
    <>
      <div className="details-head">
        {isDirect(ch) ? (
          <>
            {ch.type === "group_dm" ? (
              <span className="f-avatar group">
                <UsersRoundIcon size={20} aria-hidden />
              </span>
            ) : (
              <Avatar name={person.name} url={person.avatar} size={72} />
            )}
            <h1>{nameOf(ch, me.member.id)}</h1>
            {ch.type !== "group_dm" && (
              <div className="ctx">
                {ch.type === "self"
                  ? "Notes only you can see"
                  : people.people.get(person.id)?.email}
              </div>
            )}
          </>
        ) : (
          <>
            <h1>
              <HashIcon size="1.375rem" aria-hidden />
              <span>{ch.name}</span>
            </h1>
            <div className="ctx">
              {project ? channelContext(ch, [project]) : "Workspace channel"}
              {project?.visibility === "private" && (
                <>
                  {" "}
                  · <LockKeyholeIcon size={14} aria-hidden /> Private project
                </>
              )}
              {ch.archived && " · Archived"}
            </div>
            {ch.description && <p>{ch.description}</p>}
          </>
        )}
      </div>
      <ChannelActions channel={ch} detail />
    </>
  );
}
function ArchivedChannelBar({
  channel,
}: {
  channel: Channel & Pick<Room, "canManage">;
}) {
  const manager = canUnarchive(channel);
  const { task, confirm } = useRoomAction(channel, "unarchive", !manager);
  return (
    <div className="dock-bar archived-channel">
      <div>
        <ArchiveIcon size={14} strokeWidth={1.75} aria-hidden /> This channel is
        archived. You can still read it.
      </div>
      {manager && (
        <button
          type="button"
          className="f-btn outlined wide"
          aria-busy={task.pending}
          disabled={task.pending}
          onClick={confirm}
        >
          {task.pending ? (
            <>
              <LoaderCircleIcon size={18} className="spin" aria-hidden />
              Unarchiving…
            </>
          ) : (
            "Unarchive"
          )}
        </button>
      )}
      {manager && task.error && (
        <ChannelFailure
          channel={channel}
          action="unarchive"
          error={task.error}
          retry={confirm}
        />
      )}
    </div>
  );
}

export function Join({ channel }: { channel: Channel }) {
  const ui = useApp();
  const task = useCommand();
  if (ui.route.kind === "channel" && channel.archived && ordinary(channel))
    return <ArchivedChannelBar channel={channel} />;
  if (ui.route.kind === "discussion" && channel.canPost && !channel.archived)
    return (
      <Composer
        channel={channel}
        discussion={ui.route.discussion}
        canPost={channel.canPost}
        onSent={() => {}}
      />
    );
  if (
    ui.route.kind === "thread" &&
    !channel.archived &&
    !channel.canPost &&
    (channel.type === "file" || isDataChannel(channel.type))
  )
    return (
      <div className="dock-bar m-join m-readonly-reply">
        <MessageSquareOffIcon size={16} strokeWidth={1.75} aria-hidden />
        <span>You can't reply to this thread.</span>
      </div>
    );
  return (
    <div className="dock-bar m-join">
      {!channel.joined && !channel.archived && ordinary(channel) ? (
        <>
          <p>
            You’re reading {channelReference(channel.name)}. Join to post and
            get notifications.
          </p>
          <button
            type="button"
            className="f-btn filled wide"
            disabled={task.pending}
            onClick={() => task.send(c.joinChannel, { channelId: channel.id })}
          >
            Join channel
          </button>
          <Problem error={task.error} />
        </>
      ) : (
        <small>
          {channel.archived
            ? "Archived channel"
            : "You can read this conversation."}
        </small>
      )}
    </div>
  );
}
