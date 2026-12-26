import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { Project } from "@work-system/protocol/projects";
import {
  ArchiveIcon,
  BellIcon,
  BellOffIcon,
  BookmarkIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CirclePlusIcon,
  FolderClosedIcon,
  HashIcon,
  InboxIcon,
  LinkIcon,
  ListTodoIcon,
  LockKeyholeIcon,
  LogOutIcon,
  MailIcon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SendIcon,
  UserPlusIcon,
  UsersRoundIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  type Channel,
  type CommandOutput,
  messageOf,
  refreshChat,
} from "./api";
import { type MenuEntry, useAppleContext } from "./ios";
import { appleUI } from "./native";
import { isDirect, nameOf, postDate } from "./navigation";
import { useHold } from "./press";
import {
  Avatar,
  Confirm,
  Count,
  Filter,
  Group,
  Header,
  IconButton,
  Page,
  Problem,
  Row,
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
  useSummary,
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

export function ChannelRow({
  channel,
  preview = false,
  detail = false,
}: {
  channel: Channel;
  preview?: boolean;
  detail?: boolean;
}) {
  const ui = useApp(),
    projects = useProjects().data?.projects;
  const label = nameOf(channel, ui.me.member.id);
  const open = () => ui.go({ kind: "channel", id: channel.id });
  const hold = useHold(() =>
    ui.show(label, <ChannelActions channel={channel} />),
  );
  const menu = useChannelMenu(channel);
  const context = useAppleContext(label, menu);
  const person =
    channel.type === "self"
      ? ui.me.member
      : channel.participants.find((p) => p.id !== ui.me.member.id);
  const latest = channel.latestPost;
  const unread =
    channel.unread ||
    channel.unreadCount > 0 ||
    channel.unreadNotifications > 0;
  const muted = channel.notificationLevel === "muted";
  const message = latest
    ? (latest.mine
        ? "You: "
        : latest.authorCloudAgent
          ? `@${latest.authorAgent}: `
          : "") + latest.preview
    : channel.description || "No messages yet";
  const classes =
    (unread && !muted ? "m-unread " : "") +
    (channel.unreadNotifications ? "mentions " : "") +
    (preview ? "m-preview" : "");
  return (
    <Row
      {...(appleUI ? {} : hold)}
      data-apple-menu={context.token}
      className={classes}
      label={label}
      detail={
        preview
          ? message
          : detail
            ? channelContext(channel, projects) ||
              channel.description ||
              undefined
            : undefined
      }
      prefix={
        preview ? (
          <Avatar
            size={34}
            name={label}
            url={channel.type === "group_dm" ? null : person?.avatar}
          />
        ) : (
          <HashIcon size={17} />
        )
      }
      trail={
        <>
          {preview && latest ? (
            <small>{postDate(latest.postedAt)}</small>
          ) : null}
          {muted ? <BellOffIcon size={14} className="dim" /> : null}
          <Count value={channel.unreadNotifications || channel.unreadCount} />
          {channel.archived && <ArchiveIcon className="dim" size={15} />}
        </>
      }
      onClick={open}
    />
  );
}

function ProjectGroup({
  project,
  rows,
}: {
  project: Project;
  rows: Channel[];
}) {
  const { go, show } = useApp();
  const [collapsed, setCollapsed] = useState(false);
  const folders = Array.from(new Set(rows.map((ch) => ch.folderPath))).sort(
    (a, b) => a.localeCompare(b),
  );
  return (
    <section className="m-project-menu">
      <div className="m-project-head">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? (
            <ChevronRightIcon size={16} />
          ) : (
            <ChevronDownIcon size={16} />
          )}
          <span className="m-ellipsis">{project.name}</span>
          {project.visibility === "private" && (
            <LockKeyholeIcon className="dim" size={14} />
          )}
          {collapsed && (
            <Count value={rows.reduce((n, ch) => n + ch.unreadCount, 0)} />
          )}
        </button>
        <IconButton
          icon={MoreHorizontalIcon}
          label={`More for ${project.name}`}
          onClick={() =>
            show(
              project.name,
              <Group>
                <Row
                  icon={FolderClosedIcon}
                  label="Project files"
                  onClick={() =>
                    go({ kind: "folder", projectId: project.id, folder: "" })
                  }
                />
                <Row
                  icon={CirclePlusIcon}
                  label="Create a channel"
                  onClick={() =>
                    show(
                      "Create a channel",
                      <ChannelForm projectId={project.id} />,
                      { nested: true },
                    )
                  }
                />
                <Row
                  icon={HashIcon}
                  label="Browse channels"
                  onClick={() => go({ kind: "channels" })}
                />
              </Group>,
            )
          }
        />
      </div>
      {!collapsed && (
        <>
          <Row
            label="Issues"
            icon={ListTodoIcon}
            onClick={() => go({ kind: "issues", projectId: project.id })}
          />
          {folders.map((folder) => (
            <div key={folder} className={folder ? "m-subchannels" : ""}>
              {folder && <div className="m-folder-label">{folder}</div>}
              {rows
                .filter((ch) => ch.folderPath === folder)
                .map((ch) => (
                  <ChannelRow key={ch.id} channel={ch} />
                ))}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

export function Home() {
  const ui = useApp(),
    channels = useChannels(),
    projects = useProjects(),
    summary = useSummary();
  const rows = channels.data ?? [];
  return (
    <Page className="menu">
      <Group>
        <Row
          icon={MessageSquareTextIcon}
          label="Threads"
          trail={<Count value={summary.data?.threads ?? 0} />}
          onClick={() => ui.go({ kind: "feed", feed: "Threads" })}
        />
        <Row
          icon={SendIcon}
          label="Sent"
          onClick={() => ui.go({ kind: "feed", feed: "Sent" })}
        />
        <Row
          icon={BookmarkIcon}
          label="Later"
          onClick={() => ui.go({ kind: "feed", feed: "Later" })}
        />
        <Row
          icon={ListTodoIcon}
          label="My issues"
          onClick={() => ui.go({ kind: "issues" })}
        />
      </Group>
      <Group
        title="Workspace"
        action={
          <IconButton
            label="Create a channel"
            icon={PlusIcon}
            onClick={() => ui.show("Create a channel", <ChannelForm />)}
          />
        }
      >
        <State query={channels}>
          {rows
            .filter((ch) => ch.type === "workspace")
            .map((ch) => (
              <ChannelRow channel={ch} key={ch.id} />
            ))}
        </State>
        <Row
          icon={SearchIcon}
          label="Browse channels"
          muted
          onClick={() => ui.go({ kind: "channels" })}
        />
      </Group>
      <Group
        title="Projects"
        action={
          <IconButton
            label="Browse project files"
            icon={FolderClosedIcon}
            onClick={() => ui.choose("files")}
          />
        }
      >
        <State
          query={projects}
          empty={!projects.data?.projects.length && "No joined projects yet."}
        >
          {projects.data?.projects.map((p) => (
            <ProjectGroup
              key={p.id}
              project={p}
              rows={rows.filter(
                (ch) => ch.projectId === p.id && ch.type === "project",
              )}
            />
          ))}
        </State>
      </Group>
      {rows.some(
        (ch) =>
          ch.type === "file" ||
          ["table", "schema", "rdb", "metric_view"].includes(ch.type),
      ) && (
        <Group title="Discussions">
          {rows
            .filter((ch) =>
              ["table", "schema", "rdb", "metric_view", "file"].includes(
                ch.type,
              ),
            )
            .map((ch) => (
              <ChannelRow channel={ch} key={ch.id} detail />
            ))}
        </Group>
      )}
    </Page>
  );
}

export function BrowseChannels() {
  const [archived, archive] = useState(false);
  const [filter, set] = useState("");
  const { show, go } = useApp();
  const query = useRead(c.listChannels, { archived });
  const projects = useProjects().data?.projects;
  const rows = query.data?.filter(
    (ch) =>
      ["workspace", "project"].includes(ch.type) &&
      [ch.name, channelContext(ch, projects), ch.description]
        .join(" ")
        .toLowerCase()
        .includes(filter.toLowerCase()),
  );
  return (
    <Page
      header={
        <Header
          title="Browse channels"
          action={
            <IconButton
              label="Create a channel"
              icon={PlusIcon}
              onClick={() => show("Create a channel", <ChannelForm />)}
            />
          }
        />
      }
    >
      <Filter value={filter} placeholder="Find a channel" onChange={set} />
      <div className="m-line-tabs">
        {["Active", "Archived"].map((s, i) => (
          <button
            type="button"
            key={s}
            aria-pressed={archived === !!i}
            onClick={() => archive(!!i)}
          >
            {s}
          </button>
        ))}
      </div>
      <State query={query} empty={!rows?.length && "No matching channels."}>
        <Group>
          {rows?.map((ch) => (
            <Row
              key={ch.id}
              label={ch.name}
              icon={HashIcon}
              detail={
                channelContext(ch, projects) ||
                ch.description ||
                `${ch.memberCount} members`
              }
              trail={
                ch.joined ? (
                  <CheckCheckIcon aria-label="Joined" size={16} />
                ) : (
                  <ChevronRightIcon className="dim" size={16} />
                )
              }
              onClick={() => go({ kind: "channel", id: ch.id })}
            />
          ))}
        </Group>
      </State>
    </Page>
  );
}

export function Directs() {
  const { go, me } = useApp(),
    directs = useDirects();
  const [filter, set] = useState("");
  const rows = directs.data?.filter((d) =>
    nameOf(d, me.member.id).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <Page className="menu">
      <Group
        title="Direct messages"
        action={
          <IconButton
            icon={PlusIcon}
            label="New message"
            onClick={() => go({ kind: "newDM" })}
          />
        }
      >
        {(directs.data?.length ?? 0) > 6 && (
          <Filter
            value={filter}
            placeholder="Find a conversation"
            onChange={set}
          />
        )}
        <State
          query={directs}
          empty={
            !rows?.length &&
            (filter ? "No matching conversations." : "No direct messages yet.")
          }
        >
          {rows?.map((d) => (
            <ChannelRow key={d.id} channel={d} preview />
          ))}
        </State>
        {!filter && !rows?.length && (
          <Row
            icon={PencilIcon}
            label="Start a conversation"
            onClick={() => go({ kind: "newDM" })}
          />
        )}
      </Group>
    </Page>
  );
}

export function NewDM() {
  return (
    <Page header={<Header title="New message" />}>
      <PeoplePicker />
    </Page>
  );
}

export function PeoplePicker({ channel }: { channel?: Channel }) {
  const { me, api, root, close, go } = useApp();
  const task = useTask(),
    cache = useQueryClient(),
    people = usePeople();
  const existing = useRead(
    c.listMembers,
    { channelId: channel?.id ?? "" },
    !!channel,
  );
  const [ids, setIds] = useState<string[]>([]);
  const [filter, set] = useState("");
  const [name, setName] = useState("");
  const groups = useRead(
    c.listDirect,
    { memberIds: ids },
    !channel && ids.length > 1,
  );
  const visible = useMemo(
    () =>
      Array.from(people.people.values()).filter(
        (member) =>
          member.active &&
          (!channel || !existing.data?.some((m) => m.id === member.id)) &&
          `${member.name} ${member.email}`
            .toLowerCase()
            .includes(filter.toLowerCase()),
      ),
    [people.people, channel, existing.data, filter],
  );
  async function start() {
    if (channel) {
      await api.call(c.addMembers, { channelId: channel.id, memberIds: ids });
      void refreshChat(cache);
      close();
      return;
    }
    const direct =
      ids.length === 1
        ? await api.call(c.openDirect, { memberId: ids[0] })
        : await api.call(c.createGroup, { memberIds: ids, name });
    void refreshChat(cache);
    root("dm", { kind: "channel", id: direct.id });
  }
  return (
    <div>
      <Filter value={filter} placeholder="Name or email" onChange={set} />
      {ids.length > 0 && (
        <div className="m-selected">
          {ids.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setIds(ids.filter((i) => i !== id))}
            >
              {people.people.get(id)?.name} ×
            </button>
          ))}
        </div>
      )}
      {ids.length > 1 && !channel && (
        <div className="m-form">
          <label>
            Group name (optional)
            <input
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        </div>
      )}
      <div className="m-picker-action">
        <button
          type="button"
          className="m-primary"
          disabled={task.pending || !ids.length}
          onClick={() => task.run(start)}
        >
          {channel ? "Add people" : ids.length > 1 ? "Create group" : "Message"}
        </button>
      </div>
      <Problem error={task.error ?? existing.error} />
      {!!groups.data?.length && ids.length > 1 && (
        <Group title="Existing conversations">
          {groups.data.map((d) => (
            <Row
              key={d.id}
              icon={UsersRoundIcon}
              label={nameOf(d, me.member.id)}
              onClick={() =>
                task.run(async () => {
                  const opened = await api.call(c.openDirect, {
                    channelId: d.id,
                  });
                  void refreshChat(cache);
                  go({ kind: "channel", id: opened.id }, true);
                })
              }
            />
          ))}
        </Group>
      )}
      <Group title="People">
        <State query={people} empty={!visible.length && "No matches."}>
          {visible.map((p) => (
            <Row
              key={p.id}
              label={p.name + (p.id === me.member.id ? " (you)" : "")}
              detail={p.email}
              prefix={<Avatar name={p.name} url={p.avatar} />}
              selected={ids.includes(p.id)}
              disabled={
                (channel && (!existing.data || p.id === me.member.id)) ||
                (p.id === me.member.id &&
                  ids.length > 0 &&
                  !ids.includes(p.id)) ||
                (ids.includes(me.member.id) && p.id !== me.member.id)
              }
              onClick={() => {
                setIds(
                  ids.includes(p.id)
                    ? ids.filter((k) => k !== p.id)
                    : [...ids, p.id],
                );
                set("");
              }}
            />
          ))}
        </State>
      </Group>
    </div>
  );
}

function ChannelForm({
  projectId,
  channel,
}: {
  projectId?: string;
  channel?: Channel;
}) {
  const { api, go, close } = useApp(),
    cache = useQueryClient(),
    task = useTask();
  const [name, setName] = useState(channel?.groupName ?? channel?.name ?? "");
  const [description, setDescription] = useState(channel?.description ?? "");
  const [folder, setFolder] = useState("");
  async function save() {
    if (channel) {
      await api.call(c.updateChannel, {
        channelId: channel.id,
        name,
        description,
      });
      close();
    } else {
      const result = await api.call(c.createChannel, {
        name,
        description,
        projectId,
        folderPath: folder,
      });
      go({ kind: "channel", id: result.id });
    }
    void refreshChat(cache);
  }
  return (
    <form
      className="m-form"
      onSubmit={(e) => {
        e.preventDefault();
        task.run(save);
      }}
    >
      <label>
        Name
        <input
          value={name}
          maxLength={80}
          placeholder="e.g. announcements"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        Description (optional)
        <textarea
          rows={3}
          value={description}
          maxLength={250}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      {projectId && !channel && (
        <label>
          Project folder (optional)
          <input
            placeholder="docs"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
        </label>
      )}
      <Problem error={task.error} />
      <button
        type="submit"
        className="m-primary"
        disabled={
          task.pending || (!name.trim() && channel?.type !== "group_dm")
        }
      >
        {channel ? "Save" : "Create channel"}
      </button>
    </form>
  );
}

const levels = {
  all: "All messages",
  mentions: "Mentions",
  muted: "Mute",
} as const;
function Notifications({ channel }: { channel: Channel }) {
  const action = useCommand();
  return (
    <Group>
      {(Object.keys(levels) as (keyof typeof levels)[]).map((level) => (
        <Row
          key={level}
          label={levels[level]}
          selected={channel.notificationLevel === level}
          onClick={() =>
            action.send(c.setLevel, { channelId: channel.id, level })
          }
          disabled={action.pending}
        />
      ))}
      <Problem error={action.error} />
    </Group>
  );
}

function Members({ channel }: { channel: Channel }) {
  const { show, me } = useApp();
  const query = useRead(c.listMembers, { channelId: channel.id });
  return (
    <Group>
      {channel.joined &&
        !channel.archived &&
        channel.type !== "dm" &&
        channel.type !== "self" && (
          <Row
            label="Add people"
            icon={UserPlusIcon}
            onClick={() =>
              show("Add people", <PeoplePicker channel={channel} />, {
                large: true,
                nested: true,
              })
            }
          />
        )}
      <State query={query}>
        {query.data?.map((p) => (
          <Row
            key={p.id}
            disabled={!p.active}
            label={p.name + (p.id === me.member.id ? " (you)" : "")}
            detail={p.email}
            prefix={<Avatar name={p.name} url={p.avatar} />}
            onClick={() =>
              show(p.name, <MessagePerson id={p.id} />, { nested: true })
            }
          />
        ))}
      </State>
    </Group>
  );
}

export function MessagePerson({ id }: { id: string }) {
  const action = useCommand(),
    { root } = useApp();
  return (
    <Group>
      <Row
        label="Send a message"
        icon={SendIcon}
        disabled={action.pending}
        onClick={() =>
          action.send(c.openDirect, { memberId: id }, (direct) =>
            root("dm", { kind: "channel", id: direct.id }),
          )
        }
      />
      <Problem error={action.error} />
    </Group>
  );
}
function ChannelConfirmation({
  channel,
  mode,
}: {
  channel: Channel;
  mode: "leave" | "archive" | "unarchive" | "hide";
}) {
  const ui = useApp(),
    action = useCommand();
  const title = {
    leave: "Leave channel",
    archive: "Archive channel",
    unarchive: "Unarchive channel",
    hide: "Close conversation",
  }[mode];
  const description = {
    leave: "You’ll stop receiving messages from this channel.",
    archive:
      "Members will still see previous messages. New posts and replies will be unavailable.",
    unarchive: "Members will be able to post again.",
    hide: "This will hide the conversation until the next message.",
  }[mode];
  return (
    <Confirm
      description={description}
      action={title}
      danger={mode !== "unarchive"}
      pending={action.pending}
      error={action.error}
      onAccept={() => {
        const input = { channelId: channel.id };
        const done = () => ui.root(isDirect(channel) ? "dm" : "home");
        if (mode === "leave") action.send(c.leaveChannel, input, done);
        if (mode === "archive") action.send(c.archiveChannel, input, done);
        if (mode === "unarchive") action.send(c.unarchiveChannel, input, done);
        if (mode === "hide") action.send(c.closeDirect, input, done);
      }}
    />
  );
}
export function ChannelActions({ channel }: { channel: Channel }) {
  const ui = useApp(),
    copy = useCopy(),
    action = useCommand();
  const { data } = useRead(c.getChannel, { channelId: channel.id });
  const channelId = channel.id,
    dm = isDirect(channel);
  const confirm = (
    mode: "leave" | "archive" | "unarchive" | "hide",
    title: string,
  ) =>
    ui.show(title, <ChannelConfirmation channel={channel} mode={mode} />, {
      nested: true,
    });
  return (
    <>
      {channel.description && (
        <p className="m-description">{channel.description}</p>
      )}
      <Problem error={action.error} />
      <Group>
        <Row
          label="Members"
          icon={UsersRoundIcon}
          trail={<Count value={channel.memberCount} />}
          arrow
          onClick={() =>
            ui.show("Members", <Members channel={channel} />, { nested: true })
          }
        />
        {channel.joined && (
          <Row
            label="Notifications"
            icon={BellIcon}
            arrow
            trail={<small>{levels[channel.notificationLevel]}</small>}
            onClick={() =>
              ui.show("Notifications", <Notifications channel={channel} />, {
                nested: true,
              })
            }
          />
        )}
        <Row
          label="Search this conversation"
          icon={SearchIcon}
          onClick={() => ui.go({ kind: "search", channel: channel.id })}
        />
        <Row
          label="Copy link"
          icon={LinkIcon}
          onClick={() => {
            copy(`${ui.api.origin}/#/channel/${channel.id}`);
            ui.close();
          }}
        />
        {channel.joined && channel.unread && (
          <Row
            label="Mark as read"
            icon={MailIcon}
            onClick={() => action.send(c.markRead, { channelId })}
          />
        )}
      </Group>
      {channel.type === "project" && channel.joined && (
        <Group title="Sub-channel activity">
          {(["events", "threads", "hidden"] as const).map((mode) => (
            <Row
              key={mode}
              label={
                {
                  events: "Show activity",
                  threads: "Show threads",
                  hidden: "Hide",
                }[mode]
              }
              selected={(channel.subChannelDisplay ?? "events") === mode}
              onClick={() =>
                action.send(c.setSubChannelDisplay, { channelId, mode })
              }
            />
          ))}
        </Group>
      )}
      {data?.canManage && !channel.archived && (
        <Group>
          <Row
            label="Edit details"
            icon={PencilIcon}
            onClick={() =>
              ui.show("Edit details", <ChannelForm channel={channel} />, {
                nested: true,
              })
            }
          />
        </Group>
      )}
      <Group>
        {!dm && data?.canManage && !channel.isDefault && (
          <Row
            icon={ArchiveIcon}
            label={channel.archived ? "Unarchive channel" : "Archive channel"}
            onClick={() =>
              channel.archived
                ? confirm("unarchive", "Unarchive channel?")
                : confirm("archive", "Archive channel?")
            }
          />
        )}
        {dm && channel.type !== "self" && (
          <Row
            label="Close conversation"
            icon={InboxIcon}
            onClick={() => confirm("hide", "Close conversation?")}
          />
        )}
        {channel.joined &&
          (!dm || channel.type === "group_dm") &&
          !channel.isDefault &&
          !channel.archived && (
            <Row
              danger
              icon={LogOutIcon}
              label={dm ? "Leave conversation" : "Leave channel"}
              onClick={() =>
                confirm("leave", dm ? "Leave conversation?" : "Leave channel?")
              }
            />
          )}
      </Group>
    </>
  );
}

export function Join({ channel }: { channel: Channel }) {
  const action = useCommand();
  return (
    <div className="m-join">
      {!channel.joined && !channel.archived && !isDirect(channel) ? (
        <>
          <button
            type="button"
            className="m-outline"
            disabled={action.pending}
            onClick={() =>
              action.send(c.joinChannel, { channelId: channel.id })
            }
          >
            Join channel
          </button>
          <Problem error={action.error} />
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

export function useChannelMenu(
  channel: Channel | CommandOutput<typeof c.getChannel>,
) {
  const ui = useApp(),
    copy = useCopy(),
    action = useCommand();
  const channelId = channel.id,
    dm = isDirect(channel);
  const toast = ui.toast;
  useEffect(() => {
    if (action.error && appleUI) toast(messageOf(action.error));
  }, [action.error, toast]);
  const menu: MenuEntry[] = [
    {
      title: "Members",
      image: "person.2",
      run: () => ui.show("Members", <Members channel={channel} />),
    },
    {
      title: "Search this conversation",
      image: "magnifyingglass",
      run: () => ui.go({ kind: "search", channel: channelId }),
    },
    {
      title: "Copy link",
      image: "link",
      run: () => copy(`${ui.api.origin}/#/channel/${channelId}`),
    },
  ];
  const settings: MenuEntry[] = [],
    leave: MenuEntry[] = [];
  if (channel.joined) {
    if (channel.unread)
      menu.push({
        title: "Mark as read",
        image: "envelope.open",
        run: () => action.send(c.markRead, { channelId }),
      });
    settings.push({
      title: "Notifications",
      image: "bell",
      children: [
        (Object.keys(levels) as (keyof typeof levels)[]).map((level) => ({
          title: levels[level],
          selected: channel.notificationLevel === level,
          run: () => action.send(c.setLevel, { channelId, level }),
        })),
      ],
    });
    if (channel.type === "project")
      settings.push({
        title: "Sub-channel activity",
        image: "rectangle.3.group.bubble.left",
        children: [
          (["events", "threads", "hidden"] as const).map((mode) => ({
            title: {
              events: "Show activity",
              threads: "Show threads",
              hidden: "Hide",
            }[mode],
            selected: (channel.subChannelDisplay ?? "events") === mode,
            run: () => action.send(c.setSubChannelDisplay, { channelId, mode }),
          })),
        ],
      });
  }
  const confirm = (
    mode: "leave" | "archive" | "unarchive" | "hide",
    title: string,
  ) => ui.show(title, <ChannelConfirmation channel={channel} mode={mode} />);
  if ("canManage" in channel && channel.canManage) {
    if (!channel.archived)
      settings.push({
        title: "Edit details",
        image: "pencil",
        run: () => ui.show("Edit details", <ChannelForm channel={channel} />),
      });
    if (!dm && !channel.isDefault)
      leave.push({
        title: channel.archived ? "Unarchive channel" : "Archive channel",
        image: "archivebox",
        run: () =>
          channel.archived
            ? confirm("unarchive", "Unarchive channel?")
            : confirm("archive", "Archive channel?"),
      });
  }
  if (dm && channel.type !== "self")
    leave.push({
      title: "Close conversation",
      image: "xmark",
      run: () => confirm("hide", "Close conversation?"),
    });
  if (
    channel.joined &&
    (!dm || channel.type === "group_dm") &&
    !channel.isDefault &&
    !channel.archived
  )
    leave.push({
      title: dm ? "Leave conversation" : "Leave channel",
      image: "rectangle.portrait.and.arrow.right",
      destructive: true,
      run: () =>
        confirm("leave", dm ? "Leave conversation?" : "Leave channel?"),
    });
  return [menu, settings, leave];
}
