import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import {
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { useContext, useEffect } from "react";
import type { ScreenLocation, SidebarProps } from "../../feature";
import {
  InitialReadStamp,
  observeInitialReads,
  unchangedInitialRead,
} from "../../initial-workspace-read";
import { workspaceSocket } from "../../ipad/native.ts";
import { noticeRefresh } from "../../notification-delivery";
import { threadFirstLine } from "./conversation-link-resolver";
import {
  accountKey,
  localPosts,
  postChanged,
  recoverLocalPosts,
} from "./local-posts";

export { threadFirstLine };

export const key = (p: Pick<SidebarProps, "session">) =>
  ["conversations", accountKey(p.session)] as const;

export const attachmentMetaKey = (
  p: Pick<SidebarProps, "session">,
  id: string,
  preferLocal: boolean,
) => [...key(p), "attachment", id, preferLocal];

export function threadLocation(row: ConversationThread): ScreenLocation {
  const isPull = row.type === "pr" && !row.isPrivate && !row.deletedAt;
  return {
    kind: isPull ? "pull-request" : "thread",
    id: row.id,
    title: threadFirstLine(row) || (isPull ? "Pull request" : "Thread"),
  };
}

type Access = Pick<SidebarProps, "session" | "command">;
export function useChannels(p: Access) {
  return useQuery({
    queryKey: [...key(p), "channels"],
    queryFn: ({ signal }) => p.command(c.listChannels, {}, signal),
  });
}
export function usePeople(p: Access) {
  // Historical authors and DM peers stay identifiable. Pickers filter active
  // people separately from this shared directory.
  return useQuery({
    queryKey: [...key(p), "members"],
    queryFn: ({ signal }) =>
      p.command(
        accountCommands.listMembers,
        { includeDeactivated: true },
        signal,
      ),
  });
}
export function usePending(p: Access) {
  return useQuery({
    queryKey: [...key(p), "local"],
    queryFn: () => localPosts(p.session),
  });
}
// Reaction writes return the viewer's confirmed state. Other participants and
// feeds still re-read their own projections when the reaction event arrives.
export function refreshReactions(client: QueryClient, p: Access) {
  return client.invalidateQueries({
    queryKey: key(p),
    predicate: ({ queryKey }) =>
      ["thread", "list", "home-feed", "shares"].includes(String(queryKey[2])),
  });
}

type InvalidationListener = (event: {
  type: string;
  threadId?: string;
  channelId?: string;
  memberId?: string;
}) => void;

const listeners = new Map<string, Set<InvalidationListener>>();

/** Observe the existing reader's socket. Never open a connection or retain event data. */
export function subscribeConversationInvalidation(
  session: Access["session"],
  listener: InvalidationListener,
): () => void {
  const scope = accountKey(session);
  if (connections.get(scope)?.interrupted()) {
    listener({ type: "connection.closed" });
    return () => {};
  }
  const current = listeners.get(scope) ?? new Set<InvalidationListener>();
  listeners.set(scope, current);
  current.add(listener);
  return () => {
    current.delete(listener);
    if (!current.size) listeners.delete(scope);
  };
}

const materialChanges = new Set([
  "connection.closed",
  "thread.updated",
  "thread.deleted",
  "thread.published",
  "context.threadUpdated",
  "context.channelUpdated",
  "channel.updated",
  "channel.memberLeft",
  "member.updated",
  "rdb.memberChanged",
  "rdb.accessRevoked",
  "rdb.updated",
  "projects.issue.updated",
  "projects.issue.removed",
  "projects.pull.updated",
  "projects.membershipChanged",
  "projects.visibilityChanged",
  "projects.repositoryAccessChanged",
  "projects.deleted",
  "fileChannel.pathChanged",
  "dataChannel.pathChanged",
]);

function notifyReaders(scope: string, message: unknown) {
  const current = listeners.get(scope);
  if (
    !current ||
    !message ||
    typeof message !== "object" ||
    !("type" in message)
  )
    return;
  const { type } = message;
  if (typeof type !== "string" || !materialChanges.has(type)) return;
  const data = "payload" in message ? message.payload : null;
  const field = (name: string) => {
    if (!data || typeof data !== "object") return;
    const value = Reflect.get(data, name);
    return typeof value === "string" ? value : undefined;
  };
  if (
    type.startsWith("context.") &&
    ["failed", "unavailable"].includes(field("state") ?? "")
  )
    return;
  const event = {
    type,
    threadId: field("threadId"),
    channelId: field("channelId"),
    memberId:
      field("memberId") ??
      (type === "member.updated" ? field("id") : undefined),
  };
  for (const listener of current) listener(event);
}

type Subscriber = Access & { client: QueryClient; stamp?: string };
const rosterReads = new Set([
  "members",
  "channel",
  "channel-members",
  "channel-agents",
  "mention-agents",
  "channels",
  "dm",
  "mentions",
  "share-targets",
]);

const connections = new Map<
  string,
  { subscribe: (reader: Subscriber) => () => void; interrupted: () => boolean }
>();
function connect(subscriber: Subscriber) {
  const scope = accountKey(subscriber.session);
  let connection = connections.get(scope);
  if (!connection) {
    let closed = false;
    let interrupted = false;
    let first = true;
    const { stamp } = subscriber;
    const readers = new Set<Subscriber>();
    const current = () => readers.values().next().value;
    let observed = stamp ? observeInitialReads(subscriber.client) : undefined;
    const stopObserving = () => {
      observed?.stopObserving();
      observed = undefined;
    };

    let ws: ReturnType<typeof workspaceSocket> | undefined;
    let timer: number | undefined;
    let cursor = 0;
    let refreshTimer: number | undefined;
    let fullRefresh = false;
    const invalidate = async (reactionsOnly = false) => {
      const reader = current();
      if (!reader) return;
      if (reactionsOnly) await refreshReactions(reader.client, reader);
      else await reader.client.invalidateQueries({ queryKey: key(reader) });
    };
    const refresh = (reactionsOnly = false) => {
      if (closed) return;
      if (!reactionsOnly) fullRefresh = true;
      if (refreshTimer !== undefined) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        void invalidate(!fullRefresh);
        fullRefresh = false;
      }, 32);
    };
    const onLocal = (event: Event) => {
      const reader = current();
      if (reader && event instanceof CustomEvent && event.detail === scope)
        void reader.client.invalidateQueries({
          queryKey: [...key(reader), "local"],
        });
    };
    const recoverPosts = () => recoverLocalPosts(current, invalidate);
    const recover = () =>
      void recoverPosts()
        .then(() => refresh())
        .catch(() => {});
    function start() {
      if (closed) return;
      const url = new URL("/api/events", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("after", String(cursor));
      if (cursor === 0) url.searchParams.set("from", "latest");
      let awaitingStamp = first && !!stamp && cursor === 0;
      first = false;
      ws = workspaceSocket(url);
      ws.onopen = () => {
        if (closed) return;
        interrupted = false;
        if (awaitingStamp) void recoverPosts().catch(() => {});
        else {
          refresh();
          recover();
        }
        window.dispatchEvent(new Event(noticeRefresh));
      };
      ws.onmessage = (event) => {
        try {
          if (closed) return;
          const msg: unknown = JSON.parse(event.data);
          notifyReaders(scope, msg);
          if (
            typeof msg === "object" &&
            msg &&
            "sequence" in msg &&
            typeof msg.sequence === "number"
          )
            cursor = Math.max(cursor, msg.sequence);
          if (
            typeof msg === "object" &&
            msg &&
            "type" in msg &&
            typeof msg.type === "string"
          ) {
            if (/^(notification|unread|read|preference)\./.test(msg.type))
              window.dispatchEvent(new Event(noticeRefresh));
            const reader = current();
            if (
              reader &&
              (msg.type === "member.updated" ||
                msg.type === "projects.membershipChanged" ||
                msg.type === "cloudAgent.changed")
            ) {
              // Invalidation reuses an in-flight first read. Discard it so the
              // batched refresh below sees deactivations and reactivations.
              void reader.client.cancelQueries({
                queryKey: key(reader),
                fetchStatus: "fetching",
                predicate: ({ queryKey, state }) =>
                  state.data === undefined &&
                  rosterReads.has(String(queryKey[2])),
              });
            }
          }
          if (awaitingStamp) {
            awaitingStamp = false;
            const reader = current();
            const reads = observed?.reads;
            stopObserving();
            if (
              reader &&
              reads &&
              typeof msg === "object" &&
              msg !== null &&
              "type" in msg &&
              msg.type === "events.ready" &&
              "payload" in msg &&
              unchangedInitialRead(true, stamp, msg.payload)
            ) {
              // The conversation socket may become ready before the workspace
              // socket. Do not invalidate a freshly authorized root in between.
              void reader.client.invalidateQueries({
                queryKey: key(reader),
                predicate: (query) =>
                  !(
                    query.isActive() &&
                    reads.has(query) &&
                    (query.queryKey[2] === "thread" ||
                      (query.queryKey[2] === "list" &&
                        query.queryKey[3] === true))
                  ),
              });
              return;
            }
          }
          refresh(
            typeof msg === "object" &&
              msg !== null &&
              "type" in msg &&
              msg.type === "reaction.changed",
          );
        } catch {
          refresh();
        }
      };
      ws.onclose = (event) => {
        interrupted = true;
        if (!closed) notifyReaders(scope, { type: "connection.closed" });
        if (awaitingStamp && !closed) refresh();
        stopObserving();
        if (!closed && event.code !== 4401)
          timer = window.setTimeout(start, 1500);
      };
    }
    window.addEventListener(postChanged, onLocal);
    window.addEventListener("online", recover);
    start();
    connection = {
      interrupted: () => interrupted,
      subscribe(reader) {
        readers.add(reader);
        return () => {
          const primary = reader === current();
          readers.delete(reader);
          // A different cache or login cannot inherit the initial read proof.
          const next = current();
          if (
            primary &&
            (next?.client !== reader.client || next.stamp !== stamp)
          )
            stopObserving();
          if (readers.size) return;
          closed = true;
          window.clearTimeout(timer);
          window.clearTimeout(refreshTimer);
          ws?.close();
          window.removeEventListener(postChanged, onLocal);
          window.removeEventListener("online", recover);
          connections.delete(scope);
        };
      },
    };
    connections.set(scope, connection);
  }
  return connection.subscribe(subscriber);
}
export function useConversationEvents({ session, command }: Access) {
  const client = useQueryClient();
  const stamp = useContext(InitialReadStamp);
  useEffect(
    () => connect({ session, command, client, stamp }),
    [session, command, client, stamp],
  );
}
