import { conversationCommands as c } from "@work-system/protocol/conversations";
import { DatabaseIcon, HashIcon, UsersIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import {
  type CommandInput,
  messageOf,
  RequestError,
  type Thread,
  unavailable,
} from "./api";
import { IssueSettings } from "./composer";
import type { Draft } from "./drafts";
import { randomId } from "./native";
import { firstLine, isDirect, nameOf } from "./navigation";
import { Avatar, Filter, IconButton, State } from "./ui";
import {
  useApp,
  useCommand,
  usePeople,
  useProjects,
  useRead,
} from "./workspace";
import "./post-share.css";

type Destination = {
  id: string;
  name: string;
  group: "Channels" | "Direct messages" | "People" | "Data";
  icon: "channel" | "group" | "person" | "database";
  avatar?: string | null;
  detail?: string;
  projectId?: string;
  partial?: boolean;
  input: Pick<
    CommandInput<typeof c.shareThread>,
    "channelId" | "memberId" | "data_channel"
  >;
};

function DestinationLabel({ item }: { item: Destination }) {
  const Icon =
    item.icon === "group"
      ? UsersIcon
      : item.icon === "channel"
        ? HashIcon
        : DatabaseIcon;
  return (
    <>
      {item.icon === "person" ? (
        <Avatar name={item.name} url={item.avatar} />
      ) : (
        <span
          className="m-share-icon"
          data-group={item.icon === "group" || undefined}
        >
          <Icon size={item.icon === "group" ? 18 : 16} strokeWidth={1.75} />
        </span>
      )}
      <span className="m-share-caption">
        <span>{item.name}</span>
        {item.detail && <small>{item.detail}</small>}
      </span>
    </>
  );
}

export function Share({ post }: { post: Thread }) {
  const ui = useApp(),
    action = useCommand(),
    projects = useProjects(),
    { people } = usePeople();
  const targets = useRead(c.shareTargets, { threadId: post.id });
  const room = useRead(c.getChannel, { channelId: post.channelId });
  const [message, write] = useState("");
  const android = ui.api.platform === "android";
  const messageField = useRef<HTMLTextAreaElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [filter, search] = useState("");
  const [choice, pick] = useState<string>();
  const [shareId, identify] = useState(randomId);
  const [issue, setIssue] = useState<Draft["issue"]>();
  const me = ui.me.member.id;
  const channels = targets.isSuccess ? targets.data.channels : [];
  const directIds = new Set(
    channels
      .filter((ch) => ch.type === "dm")
      .flatMap((ch) => ch.participants.map((m) => m.id)),
  );
  const options: Destination[] = [
    ...channels.map((ch): Destination => {
      const dm = isDirect(ch);
      const self = ch.type === "self";
      const member = ch.participants.find((m) => m.id !== me);
      const project = projects.data?.projects.find(
        (p) => p.id === ch.projectId,
      );
      return {
        id: ch.id,
        group: dm ? "Direct messages" : "Channels",
        name: self ? ui.me.member.name : (dm ? "" : "# ") + nameOf(ch, me),
        icon: ch.type === "group_dm" ? "group" : dm ? "person" : "channel",
        avatar: self ? ui.me.member.avatar : member?.avatar,
        detail: self
          ? "You"
          : dm
            ? undefined
            : [
                ch.projectId ? project?.name : ui.me.workspace.name,
                ch.folderPath,
              ]
                .filter(Boolean)
                .join(" / "),
        partial: ch.has_viewers_without_access,
        projectId:
          ch.type === "project" ? (ch.projectId ?? undefined) : undefined,
        input: { channelId: ch.id },
      };
    }),
    ...(targets.isSuccess ? targets.data.people : [])
      .filter((person) => !directIds.has(person.id))
      .map(
        (person): Destination => ({
          id: person.id,
          group: "People",
          name: person.name,
          icon: "person",
          avatar: people.get(person.id)?.avatar,
          detail: "Starts a direct message",
          input: { memberId: person.id },
        }),
      ),
    ...(targets.isSuccess ? targets.data.rdbs : []).map(
      (db): Destination => ({
        id: db.id,
        name: db.display_name,
        group: "Data",
        icon: "database",
        detail: "Database comments",
        partial: db.has_viewers_without_access,
        input: { data_channel: { rdb: db.id } },
      }),
    ),
  ];
  const selected = options.find((item) => item.id === choice);
  const picked = selected?.id;
  useLayoutEffect(() => {
    if (android && picked) messageField.current?.focus({ preventScroll: true });
  }, [android, picked]);
  const source = room.isSuccess ? room.data : undefined;
  const author =
    post.authorAgent ||
    post.githubAuthor?.login ||
    (post.authorId && people.get(post.authorId)?.name) ||
    "Former member";
  const canCreate =
    !!selected?.projectId &&
    !!source &&
    ["schema", "rdb", "table", "metric_view"].includes(source.type);
  const term = filter.trim().toLowerCase();
  const matches = options.filter((item) =>
    [item.name, item.detail].some((value) =>
      value?.toLowerCase().includes(term),
    ),
  );
  function resetAttempt() {
    action.reset();
    identify(randomId());
  }
  function submit() {
    if (!selected || action.pending || (issue && !canCreate)) return;
    action.send(
      c.shareThread,
      { ...selected.input, threadId: post.id, shareId, body: message, issue },
      () => {
        if (!page.current?.isConnected) return;
        ui.close();
        ui.toast(`Shared with ${selected.name}`);
      },
    );
  }
  if (unavailable(targets.error) || unavailable(room.error))
    return <State query={targets.isError ? targets : room} />;
  return (
    <div className="m-share-page" ref={page}>
      <header>
        <IconButton label="Close" icon={XIcon} onClick={ui.close} />
        <h2>Share thread</h2>
        <button
          type="button"
          disabled={!selected || action.pending || (!!issue && !canCreate)}
          onClick={submit}
        >
          Share
        </button>
      </header>
      {!selected ? (
        <>
          <Filter
            placeholder={android ? "Search" : "Search channels and people"}
            label={android ? "Share to" : undefined}
            value={filter}
            onChange={search}
          />
          <div className="m-share-list">
            <State
              query={targets}
              empty={!matches.length && "No destinations found."}
            >
              {(["Channels", "Direct messages", "People", "Data"] as const).map(
                (group) => {
                  const list = matches.filter((v) => v.group === group);
                  return (
                    list.length > 0 && (
                      <section key={group}>
                        <h3>{group}</h3>
                        {list.map((item) => (
                          <button
                            key={item.id}
                            className="m-share-target"
                            type="button"
                            onClick={() => {
                              resetAttempt();
                              pick(item.id);
                              setIssue(undefined);
                            }}
                          >
                            <DestinationLabel item={item} />
                          </button>
                        ))}
                      </section>
                    )
                  );
                },
              )}
            </State>
          </div>
        </>
      ) : (
        <div className="m-share-review">
          <div>
            Share to
            <button
              className="m-share-target"
              type="button"
              disabled={action.pending}
              onClick={() => {
                pick(undefined);
                action.reset();
              }}
            >
              <DestinationLabel item={selected} />
              Change
            </button>
          </div>
          {selected.partial && (
            <p>
              Some people here do not have access to the original conversation.
            </p>
          )}
          <label>
            Message
            <span className="m-focus-field">
              <textarea
                rows={android ? 3 : 4}
                ref={messageField}
                placeholder={android ? "Add a message (optional)" : undefined}
                maxLength={100000}
                value={message}
                disabled={action.pending}
                onChange={(e) => {
                  if (android) {
                    e.target.style.height = "auto";
                    e.target.style.height = `${e.target.scrollHeight}px`;
                  }
                  write(e.target.value);
                  resetAttempt();
                }}
              />
            </span>
          </label>
          <div>
            Thread
            <div className="m-shared">
              <small>
                <Avatar
                  name={author}
                  size={20}
                  url={
                    !post.authorAgent && post.authorId
                      ? people.get(post.authorId)?.avatar
                      : null
                  }
                />
                <strong>{author}</strong>
                <span className="m-ellipsis">
                  {source &&
                    `${(isDirect(source) ? "" : "# ") + nameOf(source, me)} · `}
                  {new Date(post.createdAt).toLocaleTimeString("en-US", {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
              </small>
              <span className="m-share-snippet">{firstLine(post.body)}</span>
            </div>
          </div>
          {canCreate && (
            <button
              type="button"
              className="m-outline"
              disabled={action.pending}
              onClick={() =>
                ui.show(
                  "Create issue",
                  <IssueSettings
                    initial={issue}
                    projectId={selected.projectId}
                    apply={(value) => {
                      resetAttempt();
                      setIssue(value);
                      ui.back();
                    }}
                  />,
                  { nested: true },
                )
              }
            >
              {issue ? "Edit issue" : "Create issue"}
            </button>
          )}
          {action.error && (
            <div className="f-toast in" role="alert">
              <div>
                Couldn't share this thread.
                <small>
                  {action.error instanceof RequestError &&
                  action.error.status > 0
                    ? messageOf(action.error)
                    : "Can't reach the server."}
                </small>
              </div>
              <button type="button" onClick={submit}>
                Try again
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
