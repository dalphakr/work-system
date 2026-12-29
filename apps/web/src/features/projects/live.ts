import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { useEffect } from "react";
import { z } from "zod";
import type { Session } from "../../feature";
import { workspaceSocket } from "../../ipad/native.ts";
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
          if (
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
