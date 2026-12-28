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

const connections = new Map<
  string,
  { count: number; close: () => void; interrupted: () => boolean }
>();
function connect(p: Access, client: QueryClient, stamp?: string) {
  const scope = accountKey(p.session);
  let connection = connections.get(scope);
  if (!connection) {
    let closed = false;
    let interrupted = false;
    let first = true;
    const observed = stamp ? observeInitialReads(client) : undefined;

    let ws: WebSocket | undefined;
    let timer: number | undefined;
    let cursor = 0;
    let refreshTimer: number | undefined;
    let fullRefresh = false;
    const refresh = (reactionsOnly = false) => {
      if (!reactionsOnly) fullRefresh = true;
      if (refreshTimer !== undefined) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        if (fullRefresh) void client.invalidateQueries({ queryKey: key(p) });
        else void refreshReactions(client, p);
        fullRefresh = false;
      }, 32);
    };
    const onLocal = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === scope)
        void client.invalidateQueries({ queryKey: [...key(p), "local"] });
    };
    const recoverPosts = () =>
      recoverLocalPosts(p.session, p.command, () =>
        client.invalidateQueries({ queryKey: key(p) }),
      );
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
      ws = new WebSocket(url);
      ws.onopen = () => {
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
            typeof msg.type === "string" &&
            /^(notification|unread|read|preference)\./.test(msg.type)
          )
            window.dispatchEvent(new Event(noticeRefresh));
          if (awaitingStamp) {
            awaitingStamp = false;
            if (
              observed &&
              typeof msg === "object" &&
              msg !== null &&
              "type" in msg &&
              msg.type === "events.ready" &&
              "payload" in msg &&
              unchangedInitialRead(true, stamp, msg.payload)
            ) {
              // The conversation socket may become ready before the workspace
              // socket. Do not invalidate a freshly authorized root in between.
              void client.invalidateQueries({
                queryKey: key(p),
                predicate: (query) =>
                  !(
                    query.isActive() &&
                    observed.reads.has(query) &&
                    (query.queryKey[2] === "thread" ||
                      (query.queryKey[2] === "list" &&
                        query.queryKey[3] === true))
                  ),
              });
              observed.stopObserving();
              return;
            }
            observed?.stopObserving();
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
        observed?.stopObserving();
        if (!closed && event.code !== 4401)
          timer = window.setTimeout(start, 1500);
      };
    }
    window.addEventListener(postChanged, onLocal);
    window.addEventListener("online", recover);
    start();
    connection = {
      count: 0,
      interrupted: () => interrupted,
      close: () => {
        closed = true;
        observed?.stopObserving();

        window.clearTimeout(timer);
        window.clearTimeout(refreshTimer);
        ws?.close();
        window.removeEventListener(postChanged, onLocal);
        window.removeEventListener("online", recover);
      },
    };
    connections.set(scope, connection);
  }
  connection.count++;
  return () => {
    if (--connection.count === 0) {
      connection.close();
      connections.delete(scope);
    }
  };
}
export function useConversationEvents({ session, command }: Access) {
  const client = useQueryClient();
  const stamp = useContext(InitialReadStamp);
  useEffect(
    () => connect({ session, command }, client, stamp),
    [session, command, client, stamp],
  );
}
