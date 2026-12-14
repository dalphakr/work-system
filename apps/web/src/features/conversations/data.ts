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

const connections = new Map<string, { count: number; close: () => void }>();
function connect(p: Access, client: QueryClient, stamp?: string) {
  const scope = accountKey(p.session);
  let connection = connections.get(scope);
  if (!connection) {
    let closed = false;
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
        if (awaitingStamp) void recoverPosts().catch(() => {});
        else {
          refresh();
          recover();
        }
        window.dispatchEvent(new Event(noticeRefresh));
      };
      ws.onmessage = (event) => {
        try {
          const msg: unknown = JSON.parse(event.data);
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
