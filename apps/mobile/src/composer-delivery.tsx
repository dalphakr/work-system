import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { CircleAlertIcon, ListTodoIcon, RotateCwIcon } from "lucide-react";
import {
  createContext,
  Fragment,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { messageOf, refreshChat, type Thread } from "./api";
import { FileLabel } from "./composer-file-lines";
import { tokens } from "./composer-text";
import { failureReason } from "./composer-uploads-state";
import { commentDestination, type Discussion } from "./discussion";
import {
  type Attempt,
  type Delivery,
  enqueue,
  outbox,
  settle,
  subscribeOutbox,
} from "./drafts";
import { withFailureTitle } from "./failure-text";
import { observe } from "./native";
import { keepDraftFocus } from "./press";
import { PrivateBadge } from "./private-badge";
import { useLargeReaderText } from "./reader-text";
import { ReplyDay } from "./reply-day";
import { Avatar } from "./ui";
import { useApp } from "./workspace";

// A successful read of the exact post is authoritative even if the
// create response never arrives. Neither a text match nor a push alone is.
function confirmed(data: unknown, request: Delivery): Thread | undefined {
  if (!data || typeof data !== "object") return;
  if ("pages" in data && Array.isArray(data.pages))
    for (const page of data.pages) {
      const match = confirmed(page, request);
      if (match) return match;
    }
  if ("threads" in data && Array.isArray(data.threads))
    return data.threads.find(
      (row: Thread) =>
        row.id === request.id &&
        row.authorId === request.expectedMemberId &&
        row.isPrivate === (request.visibility === "private") &&
        (!request.channelId || row.channelId === request.channelId) &&
        (row.parentThreadId ?? undefined) === request.parentThreadId,
    );
}

// A channel projection can arrive while the reply is off the loaded page
// or has been temporarily removed. Only inspect the changed read on updates.
export function watchDeliveryReads(
  cache: QueryClient,
  receive: (data: unknown) => void,
) {
  const queries = cache.getQueryCache();
  const timeline = (key: readonly unknown[]) =>
    key[0] === "chat" &&
    (key[1] === c.listThreads.name || key[1] === c.listReplies.name);
  for (const query of queries.findAll({ queryKey: ["chat"] })) {
    if (timeline(query.queryKey)) receive(query.state.data);
  }
  return queries.subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "success" &&
      timeline(event.query.queryKey)
    )
      receive(event.query.state.data);
  });
}

export function useDelivery(
  key: string,
  discussion: Discussion | undefined,
  onSent: (thread: Thread) => void,
  visiblePosts?: readonly Thread[],
) {
  const { api, me } = useApp();
  const cache = useQueryClient();
  const items = useSyncExternalStore(subscribeOutbox, () => outbox(key));
  const mounted = useRef(false);
  const done = useRef(onSent);
  done.current = onSent;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!items.length) return;
    return watchDeliveryReads(cache, (data) => {
      for (const item of outbox(key)) {
        const row = confirmed(data, item.request);
        if (row && settle(key, item) && mounted.current) done.current(row);
      }
    });
  }, [items, key, cache]);
  useEffect(() => {
    if (!visiblePosts?.length) return;
    for (const item of items) {
      if (confirmed({ threads: visiblePosts }, item.request)) settle(key, item);
    }
  }, [items, key, visiblePosts]);

  async function send(item: Attempt) {
    const { request } = item;
    let result: Thread;
    try {
      if (
        request.expectedMemberId !== me.member.id ||
        request.expectedWorkspaceId !== me.workspace.id
      )
        return;
      const destination = discussion
        ? await commentDestination(api, discussion, api.lifetime.signal)
        : {};
      result = await api.call(c.createThread, { ...request, ...destination });
      if (!confirmed({ threads: [result] }, request))
        throw Error("Delivery wasn’t confirmed.");
    } catch (error) {
      if (!api.lifetime.signal.aborted)
        settle(key, item, {
          request,
          queuedAt: item.queuedAt,
          error: messageOf(error),
        });
      return;
    }
    if (api.lifetime.signal.aborted) return;
    const present = settle(key, item);
    void refreshChat(cache);
    if (discussion) {
      void cache.invalidateQueries({
        queryKey: [discussion.kind === "file" ? "files" : "data"],
      });
    }
    if (present && mounted.current) done.current(result);
  }
  function submit(request: Delivery) {
    const persisted = enqueue(key, request);
    const item = outbox(key).find((v) => v.request === request);
    if (item) void send(item);
    return persisted;
  }
  function retry(item: Attempt) {
    const next = { request: item.request, queuedAt: item.queuedAt };
    if (item.error && settle(key, item, next)) void send(next);
  }
  return {
    items:
      visiblePosts && items.length
        ? items.filter((v) => !confirmed({ threads: visiblePosts }, v.request))
        : items,
    submit,
    retry,
  };
}

export function deliveryFailure(reason: string) {
  // Interrupted requests and unreachable hosts have the same recovery.
  // An unconfirmed receipt on restart is a different state.
  const detail =
    reason === "The connection was interrupted." ||
    reason === "Connection interrupted."
      ? "Can't reach the server."
      : failureReason(reason);
  return withFailureTitle("Couldn't send.", detail);
}

const PendingBody = memo(function PendingBody({
  body,
  origin,
  expand,
}: {
  expand?: () => void;
  body: string;
  origin: string;
}) {
  const parts = [];
  let at = 0;
  for (const t of tokens(body, origin)) {
    if (t.start < at) continue;
    parts.push(
      body.slice(at, t.start),
      <span data-kind={t.kind} key={t.start}>
        {t.kind === "file" || t.kind === "attachment" ? (
          <FileLabel name={t.label} />
        ) : (
          t.label
        )}
      </span>,
    );
    at = t.end;
  }
  parts.push(body.slice(at));
  if (!expand) return <div className="m-pending-body">{parts}</div>;
  return (
    <button
      type="button"
      className="m-pending-body"
      onPointerDown={keepDraftFocus}
      onMouseDown={keepDraftFocus}
      onClick={(event) => {
        const item = event.currentTarget.closest("[data-pending-id]");
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
        expand();
        // Closing the keyboard resizes the stream after this click. Keep the
        // retry controls together with the text as the viewport expands.
        requestAnimationFrame(() => item?.scrollIntoView({ block: "end" }));
      }}
    >
      {parts}
    </button>
  );
});

type Discard = { item: Attempt; until: number };

export function unconfirmedDiscards(removed: Discard[], data: unknown) {
  const remaining = removed.filter((row) => !confirmed(data, row.item.request));
  return remaining.length === removed.length ? removed : remaining;
}

// Keep only the IDs that establish order. A retry replaces its attempt,
// and an acknowledgement can remove a neighbour during the undo window.
export function deliveryRows(
  items: readonly Attempt[],
  removed: readonly Discard[],
  order: readonly string[],
) {
  const rows = new Map<string, { item: Attempt; until?: number }>();
  for (const row of removed) rows.set(row.item.request.id, row);
  for (const item of items) rows.set(item.request.id, { item });
  const ordered = [];
  for (const id of order) {
    const row = rows.get(id);
    if (row) ordered.push(row);
    rows.delete(id);
  }
  return [...ordered, ...rows.values()];
}

export function restoreDelivery(place: string, row: Discard) {
  const { item, until } = row;
  if (
    !item.error ||
    Date.now() >= until ||
    outbox(place).some((v) => v.request.id === item.request.id)
  )
    return false;
  // Restore the failed request without clearing the following draft or
  // submitting anything. Only the explicit retry may start another send.
  enqueue(place, item.request, false, item.queuedAt);
  const restored = outbox(place).find((v) => v.request === item.request);
  return !!restored && settle(place, restored, item);
}

// In a conversation the unsent copy belongs in the same scrolling stream
// as received posts. Outside a timeline (for example the first comment on
// a file) the composer still owns its retry controls.
export const DeliveryHost = createContext<HTMLDivElement | null | undefined>(
  undefined,
);

export function Deliveries({
  items,
  retry,
  place,
  previousReplyAt,
  visiblePosts,
}: {
  previousReplyAt?: string;
  items: readonly Attempt[];
  retry: (item: Attempt) => void;
  place: string;
  visiblePosts?: readonly Thread[];
}) {
  const { me, api } = useApp();
  const cache = useQueryClient();
  const target = useContext(DeliveryHost);
  const large = useLargeReaderText(
    items.some((item) => item.request.visibility === "private"),
  );
  const [expanded, expand] = useState<string>();
  const [removed, setRemoved] = useState<Discard[]>([]);
  const [order, setOrder] = useState<string[]>([]);
  const [announcement, announce] = useState<{
    id: string;
    deleted: boolean;
    message: string;
  }>();
  // Listen before the first send. The keyboard can already be open when
  // the row appears, including in channels which have no section tabs.
  useLayoutEffect(() => {
    if (!target) return;
    const stop = observe((event) => {
      if (event.event === "insets" && typeof event.keyboard === "number")
        target.toggleAttribute("data-delivery-keyboard", event.keyboard > 0);
    });
    return () => {
      stop();
      target.removeAttribute("data-delivery-keyboard");
    };
  }, [target]);
  const next = removed[0]?.until;
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(
      () => {
        const now = Math.max(next, Date.now());
        setRemoved((prev) => prev.filter((row) => row.until > now));
      },
      Math.max(0, next - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [next]);
  // The server may confirm a lost acknowledgement after local deletion.
  // A confirmed post must never offer to restore a duplicate.
  useEffect(() => {
    if (visiblePosts?.length && removed.length)
      setRemoved((prev) =>
        unconfirmedDiscards(prev, { threads: visiblePosts }),
      );
  }, [removed, visiblePosts]);
  useEffect(() => {
    if (!removed.length) return;
    return watchDeliveryReads(cache, (data) => {
      const remaining = unconfirmedDiscards(removed, data);
      if (remaining !== removed)
        setRemoved((prev) =>
          prev === removed ? remaining : unconfirmedDiscards(prev, data),
        );
    });
  }, [cache, removed]);
  if (!items.length && !removed.length) return null;
  const rows = deliveryRows(items, removed, order);
  const currentAnnouncement =
    announcement &&
    rows.some(
      ({ item, until }) =>
        item.request.id === announcement.id &&
        item.error &&
        (until !== undefined) === announcement.deleted,
    )
      ? announcement
      : undefined;
  function discard(item: Attempt) {
    if (!item.error || !settle(place, item)) return;
    setOrder(rows.map((row) => row.item.request.id));
    const until = Date.now() + 5000;
    setRemoved((prev) => [...prev, { item, until }]);
    announce({
      id: item.request.id,
      deleted: true,
      message: "Unsent message deleted. Undo is available for 5 seconds.",
    });
  }
  function undo(row: Discard) {
    if (
      !api.lifetime.signal.aborted &&
      !confirmed({ threads: visiblePosts }, row.item.request) &&
      restoreDelivery(place, row)
    )
      announce({
        id: row.item.request.id,
        deleted: false,
        message: "Message restored. It is still unsent.",
      });
    setRemoved((prev) => prev.filter((v) => v.item !== row.item));
  }
  const content = (
    <div className="m-compose-outbox" data-large-private={large || undefined}>
      <span
        className="m-delivery-announcement"
        role="status"
        aria-atomic="true"
      >
        {currentAnnouncement && (
          <span key={currentAnnouncement.id}>
            {currentAnnouncement.message}
          </span>
        )}
      </span>
      {rows.map(({ item, until }, index) => {
        const { id, body, issue, parentThreadId } = item.request;
        const compact =
          large && item.request.visibility === "private" && expanded !== id;
        const reasonId = `delivery-error-${id}`;
        const issueId = `delivery-issue-${id}`;
        return (
          <Fragment key={id}>
            {previousReplyAt && (
              <ReplyDay
                previous={
                  index === 0 ? previousReplyAt : rows[index - 1]?.item.queuedAt
                }
                current={item.queuedAt}
              />
            )}
            {until !== undefined ? (
              <div className="m-delivery-undo" data-discarded-id={id}>
                <span>Unsent message deleted</span>
                <button
                  type="button"
                  onPointerDown={keepDraftFocus}
                  onMouseDown={keepDraftFocus}
                  onClick={() => undo({ item, until })}
                >
                  Undo
                </button>
              </div>
            ) : (
              <div
                data-pending-id={id}
                data-compact-private={compact || undefined}
                data-expanded-private={(large && expanded === id) || undefined}
                data-private={
                  item.request.visibility === "private" || undefined
                }
              >
                <Avatar
                  name={me.member.name}
                  url={me.member.avatar}
                  size={40}
                />
                <div>
                  <div className="m-delivery-head">
                    <strong>{me.member.name}</strong>
                    {item.request.visibility === "private" && <PrivateBadge />}
                    {!item.error && <small role="status">Sending…</small>}
                  </div>
                  <PendingBody
                    body={body}
                    origin={api.origin}
                    expand={
                      compact && item.error ? () => expand(id) : undefined
                    }
                  />
                  {item.error && issue && (
                    <div className="m-delivery-issue" id={issueId}>
                      <ListTodoIcon size={14} aria-hidden />
                      {parentThreadId
                        ? "New issue in this thread"
                        : "New issue"}
                    </div>
                  )}
                  {item.error && (
                    <div className="m-delivery-error">
                      <div role="status" id={reasonId}>
                        <CircleAlertIcon
                          aria-hidden
                          size={14}
                          strokeWidth={2}
                        />
                        <span>{deliveryFailure(item.error)}</span>
                      </div>
                      <div className="m-delivery-actions">
                        <button
                          type="button"
                          className="m-outline"
                          aria-label={
                            item.request.visibility === "private"
                              ? "Try again, private message"
                              : undefined
                          }
                          aria-describedby={
                            issue ? `${issueId} ${reasonId}` : reasonId
                          }
                          onPointerDown={keepDraftFocus}
                          onMouseDown={keepDraftFocus}
                          onClick={() => {
                            if (announcement?.id === id) announce(undefined);
                            retry(item);
                          }}
                        >
                          <RotateCwIcon
                            aria-hidden
                            size={16}
                            strokeWidth={1.75}
                          />
                          Try again
                        </button>
                        <button
                          type="button"
                          className="m-ghost"
                          onPointerDown={keepDraftFocus}
                          onMouseDown={keepDraftFocus}
                          onClick={() => discard(item)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
  if (target === undefined) return content;
  return target ? createPortal(content, target) : null;
}
