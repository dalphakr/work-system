import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { workspaceSocket } from "../../ipad/native.ts";
import { commands } from "./api";

const eventEnvelope = z.object({
  sequence: z.number().int(),
  type: z.string(),
  payload: z.unknown().optional(),
});
const modelEvent = z.object({ id: z.string() });
const usageThread = z.object({ threadId: z.string() });
const loginFinished = z.object({
  aiModelId: z.uuid().nullable(),
  loginId: z.uuid(),
  success: z.boolean(),
  message: z.string().nullable(),
});

export function useAccountEvents({
  session,
  command,
}: Pick<ScreenProps, "session" | "command">) {
  const client = useQueryClient();
  const notifications = useFrameToastManager();
  const { id: memberId } = session.member;
  const { id: workspaceId } = session.workspace;
  useEffect(() => {
    let disposed = false;
    let socket: ReturnType<typeof workspaceSocket>;
    let timer: number;
    let delay = 500;
    let cursor = 0;
    const prefix = ["account", workspaceId, memberId];
    function invalidate(...scope: string[]) {
      void client.invalidateQueries({
        queryKey: [...prefix, ...scope],
      });
    }
    function cancelOwnershipReads() {
      // Invalidation reuses a pending first read. Neither the directory hint
      // nor a candidate list from before the event may win that race.
      for (const scope of ["members", "deactivation-plan"]) {
        void client.cancelQueries({
          queryKey: [...prefix, scope],
          fetchStatus: "fetching",
        });
      }
    }
    function refreshOwnership() {
      cancelOwnershipReads();
      invalidate("deactivation-plan");
      invalidate("members");
    }
    function connect() {
      const url = new URL("/ws", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("after", String(cursor));
      if (cursor === 0) url.searchParams.set("from", "latest");
      socket = workspaceSocket(url);
      socket.onopen = () => {
        delay = 500;
        cancelOwnershipReads();
        invalidate();
      };
      socket.onmessage = ({ data }) => {
        if (typeof data !== "string") return;
        let message: unknown;
        try {
          message = JSON.parse(data);
        } catch {
          return;
        }
        const event = eventEnvelope.safeParse(message);
        if (!event.success || event.data.sequence <= cursor) return;
        cursor = event.data.sequence;
        switch (event.data.type) {
          case "member.joined":
          case "member.updated":
            refreshOwnership();
            invalidate("usage");
            invalidate("usage-target");
            invalidate("me");
            invalidate("github");
            break;
          case "thread.updated":
          case "thread.published":
          case "thread.deleted": {
            const thread = usageThread.safeParse(event.data.payload);
            if (thread.success)
              invalidate("usage-target", "thread", thread.data.threadId);
            break;
          }
          case "projects.ownerChanged":
          case "projects.memberAdded":
          case "projects.memberUpdated":
          case "projects.created":
          case "projects.updated":
            refreshOwnership();
            break;
          case "projects.membershipChanged":
          case "projects.visibilityChanged":
          case "projects.deleted":
            refreshOwnership();
            invalidate("usage-target");
            invalidate("usage");
            break;
          case "channel.memberLeft":
          case "channel.updated":
          case "projects.repositoryAccessChanged":
            invalidate("usage-target");
            invalidate("usage");
            break;
          case "invitation.updated":
            invalidate("invites");
            break;
          case "preference.updated":
            invalidate("conversation-prefs");
            break;
          case "workspace.updated":
            invalidate("me");
            break;
          case "projects.github.connected":
          case "projects.github.disconnected":
          case "projects.github.configured":
            invalidate("github");
            break;
          case "aiModel.serverLoginFinished": {
            const result = loginFinished.safeParse(event.data.payload);
            if (result.success) {
              const { aiModelId, loginId, success, message } = result.data;
              if (!success && message)
                client.setQueryData(
                  [...prefix, "server-login-error", loginId],
                  message,
                );
              if (aiModelId) invalidate("server-codex", aiModelId);
            }
            invalidate("models");
            break;
          }
          case "aiModel.updated":
            invalidate("usage");
            invalidate("models");
            break;
          case "aiModel.limitWarning":
            invalidate("usage");
            // 04 12-11: notify the owner when an AI Model reaches 80% of its monthly token limit.
            notifications?.add({
              title: "An AI model has reached 80% of its monthly token limit.",
              type: "warning",
            });
            break;
          case "workspace_model.updated": {
            const updated = modelEvent.safeParse(event.data.payload);
            if (updated.success) invalidate("server-codex", updated.data.id);
            invalidate("models");
            break;
          }
        }
      };
      socket.onclose = ({ code }) => {
        if (disposed) return;
        if (code === 4401) {
          window.dispatchEvent(new Event("work-system:unauthenticated"));
          return;
        }
        // A denied HTTP upgrade hides its status from the WebSocket API.
        if (code === 1006)
          void command(commands.getSession, {}).catch(() => {});
        timer = window.setTimeout(connect, delay);
        delay = Math.min(30000, delay * 2);
      };
    }
    connect();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
    };
  }, [client, command, memberId, notifications, workspaceId]);
}
