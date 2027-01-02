import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  projectAgentCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { useEffect } from "react";
import { z } from "zod";
import type { Session } from "../../feature";
import { workspaceSocket } from "../../ipad/native.ts";
import { isIPad } from "../../ipad/platform.ts";
import { hasProjectRuntime, localCommand } from "../local/client";

const envelope = z.object({
  sequence: z.number(),
  type: z.string(),
  payload: z.unknown(),
});
const clients = new WeakMap<
  QueryClient,
  Map<string, { users: number; close: () => void }>
>();
// One data PR write can emit several of these events on either side of
// its HTTP response. Access, membership and deletion events stay immediate.
const contentEvents = new Set([
  "data.changed",
  "projects.issue.updated",
  "projects.pull.updated",
  "pullRequest.updated",
  "pullRequest.summaryUpdated",
  "thread.created",
  "thread.updated",
]);
type Refresh = { queued: boolean; done: Promise<void> };
const refreshes = new WeakMap<QueryClient, Map<string, Refresh>>();

/** Do not cancel a whole batch of tablet reads on every notification. A
 * cancelled WebKit fetch can still occupy a native connection. Events seen
 * during an active batch need one fresh read after it, not its older result.
 * The caller of a completed write waits for that fresh read as well. */
export function refreshProjectChanges(
  client: QueryClient,
  queryKey: readonly string[],
) {
  const read = () => client.invalidateQueries({ queryKey });
  if (!isIPad()) return read();
  const id = JSON.stringify(queryKey);
  let accounts = refreshes.get(client);
  if (!accounts) {
    accounts = new Map();
    refreshes.set(client, accounts);
  }
  const previous = accounts.get(id);
  if (previous?.queued) return previous.done;
  const batch: Refresh = { queued: true, done: Promise.resolve() };
  const run = () => {
    batch.queued = false;
    return read();
  };
  batch.done = Promise.resolve(previous?.done)
    .then(run, run)
    .finally(() => {
      if (accounts.get(id) === batch) accounts.delete(id);
    });
  accounts.set(id, batch);
  return batch.done;
}

export function useProjectEvents(session: Session) {
  const client = useQueryClient(),
    workspace = session.workspace.id,
    member = session.member.id;
  useEffect(() => {
    let subscriptions = clients.get(client);
    if (!subscriptions) {
      subscriptions = new Map();
      clients.set(client, subscriptions);
    }
    const id = JSON.stringify([workspace, member]);
    let subscription = subscriptions.get(id);
    if (!subscription) {
      let socket: ReturnType<typeof workspaceSocket> | undefined,
        stopped = false,
        timer: number | undefined,
        cursor = 0,
        retry = 500;
      const refresh = () =>
        void client.invalidateQueries({
          queryKey: ["projects", workspace, member],
        });
      const refreshFileTypes = () =>
        void client.invalidateQueries({
          queryKey: ["local-project-file-types", workspace, member],
        });
      const open = () => {
        if (stopped) return;
        const url = new URL("/ws", location.origin);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.searchParams.set("after", String(cursor));
        if (cursor === 0) url.searchParams.set("from", "latest");
        socket = workspaceSocket(url);
        socket.onopen = () => {
          retry = 500;
          refresh();
          refreshFileTypes();
        };
        socket.onmessage = ({ data }) => {
          if (typeof data !== "string") return;
          let input: unknown;
          try {
            input = JSON.parse(data);
          } catch {
            return;
          }
          const event = envelope.safeParse(input);
          if (!event.success || event.data.sequence <= cursor) return;
          cursor = event.data.sequence;
          if (event.data.type === "cloudAgent.changed") {
            // A rename, connection or disconnect can change the picker without
            // a project membership write. Only refresh the settings roster.
            void client.invalidateQueries({
              queryKey: [
                "projects",
                workspace,
                member,
                projectAgentCommands.list.name,
              ],
            });
          }
          if (event.data.type === "member.updated") {
            const update = z
              .object({ id: z.string(), role: z.string() })
              .safeParse(event.data.payload);
            if (
              update.success &&
              update.data.id === member &&
              update.data.role !== "owner"
            ) {
              // Hide directory-only rows immediately, even while session refresh is pending.
              void client.resetQueries({
                queryKey: [
                  "projects",
                  workspace,
                  member,
                  projectCommands.directory.name,
                ],
              });
            }
          }
          if (event.data.type === "projects.memberAdded") {
            // Home and the open directory refresh below. Files keeps a separate joined list.
            void client.invalidateQueries({
              queryKey: ["local-projects", workspace, member],
            });
          }
          if (
            event.data.type === "plugin.changed" ||
            event.data.type === "plugin.removed"
          )
            refreshFileTypes();
          if (
            event.data.type === "channel.memberJoined" ||
            event.data.type === "channel.memberLeft" ||
            event.data.type === "channel.updated"
          ) {
            const channel = conversationCommands.getChannel.input.safeParse(
              event.data.payload,
            );
            if (channel.success)
              void client.invalidateQueries({
                queryKey: [
                  "projects",
                  workspace,
                  member,
                  conversationCommands.getChannel.name,
                  channel.data,
                ],
              });
          }
          if (event.data.type === "projects.deleted" && hasProjectRuntime()) {
            const deleted = z
              .object({ projectId: z.string().min(1) })
              .safeParse(event.data.payload);
            if (deleted.success) {
              // 03 PJ-17: remove local folder link on project deletion while keeping disk files.
              void localCommand("local.disconnectFolder", {
                projectId: deleted.data.projectId,
              }).catch(() => {});
            }
          }
          if (event.data.type === "reaction.changed") {
            const scope = ["projects", workspace, member];
            for (const command of [
              conversationCommands.getThread,
              conversationCommands.listReplies,
            ])
              void client.invalidateQueries({
                queryKey: [...scope, command.name],
              });
          }
          if (contentEvents.has(event.data.type)) {
            void refreshProjectChanges(client, ["projects", workspace, member]);
          } else if (
            /^(projects\.|thread\.|member\.|pullRequest\.(updated|summaryUpdated)$|rdb\.(memberChanged|accessRevoked|updated|removed)$|data\.changed$)/.test(
              event.data.type,
            )
          )
            refresh();
        };
        socket.onclose = ({ code }) => {
          if (stopped) return;
          // An expired session can't reconnect; the session screen takes over.
          if (code === 4401) {
            window.dispatchEvent(new Event("work-system:unauthenticated"));
            return;
          }
          timer = window.setTimeout(open, retry);
          retry = Math.min(15000, retry * 2);
        };
      };
      open();
      subscription = {
        users: 0,
        close: () => {
          stopped = true;
          clearTimeout(timer);
          socket?.close();
        },
      };
      subscriptions.set(id, subscription);
    }
    subscription.users++;
    return () => {
      if (--subscription.users === 0) {
        subscription.close();
        subscriptions.delete(id);
      }
    };
  }, [client, workspace, member]);
}
