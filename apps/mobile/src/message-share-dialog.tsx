import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  CircleAlertIcon,
  DatabaseIcon,
  HashIcon,
  LockIcon,
  UsersRoundIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type CommandInput,
  messageOf,
  RequestError,
  type Thread,
  unavailable,
} from "./api";
import { IssueSettings } from "./composer";
import type { Draft } from "./drafts";
import { withFailureTitle } from "./failure-text";
import { messageExcerpt } from "./message-menu";
import { randomId } from "./native";
import { isDirect, nameOf } from "./navigation";
import { Avatar, Filter, IconButton, State } from "./ui";
import {
  useApp,
  useCommand,
  usePeople,
  useProjects,
  useRead,
} from "./workspace";
import "./post-share.css";
import "./message-share-dialog.css";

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
      ? UsersRoundIcon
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

function fitMessage(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

function watchShareReview(
  page: HTMLElement,
  review: HTMLElement,
  input: HTMLTextAreaElement,
) {
  const field = input.parentElement;
  if (!field) return;
  // UIKit has already shortened the WebView by the keyboard and accessory.
  // Select the compact layout using the screen, then measure only the form.
  const layout = () => {
    page.toggleAttribute("data-compact", window.screen.height <= 700);
    if (!CSS.supports("field-sizing", "content")) fitMessage(input);
  };
  const edge = () => {
    review.toggleAttribute(
      "data-more-below",
      review.scrollHeight - review.clientHeight - review.scrollTop > 2,
    );
  };
  let frame = 0;
  const reveal = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (document.activeElement === input) {
        const port = review.getBoundingClientRect();
        const box = field.getBoundingClientRect();
        const top = port.top + 4;
        const bottom = port.bottom - 16;
        if (box.bottom > bottom)
          review.scrollTop += Math.ceil(box.bottom - bottom);
        else if (box.top < top && box.height <= bottom - top)
          review.scrollTop -= Math.ceil(top - box.top);
      }
      edge();
    });
  };
  layout();
  window.addEventListener("resize", layout);
  const resize = new ResizeObserver(reveal);
  resize.observe(review);
  for (const section of review.children) resize.observe(section);
  input.addEventListener("focus", reveal);
  input.addEventListener("input", reveal);
  // Reading the thread while the note still has focus must not pull it back.
  review.addEventListener("scroll", edge, { passive: true });
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    window.removeEventListener("resize", layout);
    input.removeEventListener("focus", reveal);
    input.removeEventListener("input", reveal);
    review.removeEventListener("scroll", edge);
    page.removeAttribute("data-compact");
  };
}

export function MessageShareDialog({ post }: { post: Thread }) {
  const ui = useApp(),
    action = useCommand(),
    projects = useProjects(),
    { people } = usePeople();
  const targets = useRead(c.shareTargets, { threadId: post.id });
  const room = useRead(c.getChannel, { channelId: post.channelId });
  const [message, write] = useState("");
  const ios = ui.api.platform === "ios";
  const messageField = useRef<HTMLTextAreaElement>(null);
  const review = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [filter, search] = useState("");
  const [choice, pick] = useState<string>();
  const shareId = useRef<string | undefined>(undefined);
  const [issue, setIssue] = useState<Draft["issue"]>();
  const me = ui.me.member.id;
  const available = targets.isSuccess ? targets.data : undefined;
  const projectList = projects.data?.projects;
  const { member, workspace } = ui.me;
  const options = useMemo((): Destination[] => {
    if (!available) return [];
    const channels = available.channels;
    const projectNames = new Map(
      projectList?.map((project) => [project.id, project.name]),
    );
    const directIds = new Set(
      channels
        .filter((ch) => ch.type === "dm")
        .flatMap((ch) => ch.participants.map((m) => m.id)),
    );
    return [
      ...channels.map((ch): Destination => {
        const dm = isDirect(ch);
        const self = ch.type === "self";
        const peer = ch.participants.find((m) => m.id !== me);

        return {
          id: ch.id,
          group: dm ? "Direct messages" : "Channels",
          name: self ? member.name : (dm ? "" : "# ") + nameOf(ch, me),
          icon: ch.type === "group_dm" ? "group" : dm ? "person" : "channel",
          avatar: self ? member.avatar : peer?.avatar,
          detail: self
            ? "You"
            : dm
              ? undefined
              : [
                  ch.projectId
                    ? projectNames.get(ch.projectId)
                    : workspace.name,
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
      ...available.people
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
      ...available.rdbs.map(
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
  }, [available, projectList, me, member, workspace.name, people]);
  const selected = options.find((item) => item.id === choice);
  const picked = selected?.id;
  useLayoutEffect(() => {
    const input = messageField.current;
    if (!picked || !input) return;
    input.focus({ preventScroll: true });
    if (ios && page.current && review.current)
      return watchShareReview(page.current, review.current, input);
  }, [ios, picked]);
  const source = room.isSuccess ? room.data : undefined;
  const sourceTime = useMemo(() => {
    const date = new Date(
      ios ? (post.publishedAt ?? post.createdAt) : post.createdAt,
    );
    const day =
      ios && date.toDateString() !== new Date().toDateString()
        ? `${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, `
        : "";
    return (
      day +
      date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    );
  }, [ios, post.createdAt, post.publishedAt]);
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
  const matches =
    selected || !term
      ? options
      : options.filter((item) =>
          [item.name, item.detail].some((value) =>
            value?.toLowerCase().includes(term),
          ),
        );
  const excerpt = useMemo(
    () => messageExcerpt(post.body, ui.api.origin),
    [post.body, ui.api.origin],
  );
  function resetAttempt() {
    if (action.error) action.reset();
    shareId.current = undefined;
  }
  function submit() {
    if (!selected || action.pending || (issue && !canCreate)) return;
    // Retain the exact ID if a response was lost. A changed target, note or
    // issue starts another attempt only when the member submits it.
    shareId.current ??= randomId();
    action.send(
      c.shareThread,
      {
        ...selected.input,
        threadId: post.id,
        shareId: shareId.current,
        body: message,
        issue,
      },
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
    <div
      className="m-share-page m-message-share"
      ref={page}
      onInputCapture={(event) => {
        if (event.target instanceof HTMLElement)
          event.target
            .closest(".m-focus-field")
            ?.setAttribute("data-typing", "");
      }}
      onBlurCapture={(event) => {
        event.target.closest(".m-focus-field")?.removeAttribute("data-typing");
      }}
    >
      <header>
        <IconButton label="Close" icon={XIcon} onClick={ui.close} />
        <h2>Share thread</h2>
        <button
          type="button"
          disabled={!selected || action.pending || (!!issue && !canCreate)}
          onClick={submit}
        >
          {action.pending ? "Sharing…" : "Share"}
        </button>
      </header>
      {action.error && selected && (
        <p className="m-share-error" role="alert">
          <CircleAlertIcon aria-hidden size={14} strokeWidth={2} />
          <span>
            {withFailureTitle(
              "Couldn't share this thread.",
              action.error instanceof RequestError && action.error.status > 0
                ? messageOf(action.error)
                : "Can't reach the server.",
            )}
          </span>
        </p>
      )}
      {!selected ? (
        <>
          <Filter
            placeholder="Search"
            label="Share to"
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
                      <section key={group} aria-label={group}>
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
        <div className="m-share-review" ref={review}>
          <div>
            Share to
            <div className="m-share-target">
              <DestinationLabel item={selected} />
              <button
                type="button"
                disabled={action.pending}
                onClick={() => {
                  pick(undefined);
                  action.reset();
                }}
              >
                Change
              </button>
            </div>
            {selected.partial && (
              <p className="m-share-partial">
                <LockIcon size={14} strokeWidth={2} aria-hidden />
                <span>
                  Some people in {selected.name} can't view the original.
                  They'll see a locked card.
                </span>
              </p>
            )}
          </div>
          <label>
            Message
            <span className="m-focus-field">
              <textarea
                rows={ios ? 2 : 3}
                ref={messageField}
                placeholder="Add a message (optional)"
                maxLength={100000}
                value={message}
                disabled={action.pending}
                onChange={(e) => {
                  if (!ios || !CSS.supports("field-sizing", "content"))
                    fitMessage(e.target);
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
                  {sourceTime}
                </span>
              </small>
              <span className="m-share-snippet">{excerpt}</span>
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
        </div>
      )}
    </div>
  );
}
