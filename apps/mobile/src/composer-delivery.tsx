import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { messageOf, refreshChat, type Thread } from "./api";
import { tokens } from "./composer-text";
import { commentDestination, type Discussion } from "./discussion";
import {
  type Attempt,
  type Delivery,
  enqueue,
  outbox,
  settle,
  subscribeOutbox,
} from "./drafts";
import { Avatar, Problem } from "./ui";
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
        !row.isPrivate &&
        (!request.channelId || row.channelId === request.channelId) &&
        (row.parentThreadId ?? undefined) === request.parentThreadId,
    );
}

export function useDelivery(
  key: string,
  discussion: Discussion | undefined,
  onSent: (thread: Thread) => void,
  visibleIds?: readonly string[],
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
    const queries = cache.getQueryCache();
    function reconcile() {
      const pending = outbox(key);
      if (!pending.length) return;
      const reads = queries
        .findAll({ queryKey: ["chat"] })
        .filter(
          (q) =>
            q.queryKey[1] === c.listThreads.name ||
            q.queryKey[1] === c.listReplies.name,
        );
      for (const item of pending) {
        for (const read of reads) {
          const row = confirmed(read.state.data, item.request);
          if (!row) continue;
          if (settle(key, item) && mounted.current) done.current(row);
          break;
        }
        if (visibleIds?.includes(item.request.id)) settle(key, item);
      }
    }
    reconcile();
    return queries.subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        (event.query.queryKey[1] === c.listThreads.name ||
          event.query.queryKey[1] === c.listReplies.name)
      )
        reconcile();
    });
  }, [items, key, visibleIds, cache]);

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
    } catch (error) {
      if (!api.lifetime.signal.aborted)
        settle(key, item, { request, error: messageOf(error) });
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
    const next = { request: item.request };
    if (item.error && settle(key, item, next)) void send(next);
  }
  return {
    items:
      visibleIds && items.length
        ? items.filter((v) => !visibleIds.includes(v.request.id))
        : items,
    submit,
    retry,
  };
}

function PendingBody({ body }: { body: string }) {
  const { api } = useApp();
  const parts = [];
  let at = 0;
  for (const t of tokens(body, api.origin)) {
    if (t.start < at) continue;
    parts.push(
      body.slice(at, t.start),
      <span data-kind={t.kind} key={t.start}>
        {t.label}
      </span>,
    );
    at = t.end;
  }
  return (
    <div className="m-pending-body">
      {parts}
      {body.slice(at)}
    </div>
  );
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
}: {
  items: readonly Attempt[];
  retry: (item: Attempt) => void;
  place: string;
}) {
  const { me } = useApp();
  const target = useContext(DeliveryHost);
  const [deleted, remember] = useState<Attempt>();
  useEffect(() => {
    if (!deleted) return;
    const timer = setTimeout(() => remember(undefined), 5000);
    return () => clearTimeout(timer);
  }, [deleted]);
  if (!items.length && !deleted) return null;
  const content = (
    <>
      {!!items.length && (
        <div className="m-compose-outbox" aria-live="polite">
          {items.map((item) => (
            <div key={item.request.id} data-pending-id={item.request.id}>
              <Avatar name={me.member.name} url={me.member.avatar} size={40} />
              <div>
                <strong>{me.member.name}</strong>{" "}
                {!item.error && <small>Sending…</small>}
                <PendingBody body={item.request.body} />
                {item.error && (
                  <>
                    <Problem
                      error={new Error(`Couldn't send. ${item.error}`)}
                      retry={() => retry(item)}
                    />
                    <button
                      className="m-ghost"
                      type="button"
                      onClick={() => {
                        if (settle(place, item)) remember(item);
                      }}
                    >
                      Delete
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {deleted && (
        <div role="status" className="m-status">
          Deleted the unsent message{" "}
          <button
            type="button"
            className="m-ghost"
            onClick={() => {
              enqueue(place, deleted.request, false);
              const restored = outbox(place).find(
                (item) => item.request === deleted.request,
              );
              if (restored) settle(place, restored, deleted);
              remember(undefined);
            }}
          >
            Undo
          </button>
        </div>
      )}
    </>
  );
  if (target === undefined) return content;
  return target ? createPortal(content, target) : null;
}
