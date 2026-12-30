import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { useEffect, useRef } from "react";
import { z } from "zod";
import { refreshChat, unavailable } from "./api";
import { notificationEntry } from "./inbox";
import { isForeground, native, observe } from "./native";
import type { WorkspaceUI } from "./workspace";

const activation = z.object({ id: z.uuid() });
const delivered = z.array(z.uuid()).max(100);

// Only an authenticated native session can offer a tap. Resolve the opaque
// notice through the same access-controlled command used by the inbox.
export function usePushActivation(ui: WorkspaceUI, blocked: boolean) {
  const { api, me } = ui;
  const latest = useRef({ ui, blocked });
  latest.current = { ui, blocked };
  const cache = useQueryClient();
  const wake = useRef<() => void>(undefined);
  const workspaceId = me.workspace.id,
    memberId = me.member.id;
  const visible =
    !blocked && (ui.route.kind === "channel" || ui.route.kind === "thread")
      ? `${ui.route.kind}:${ui.route.id}`
      : "";
  useEffect(() => {
    if (ui.pushAlerts.state !== "active") return;
    void native(
      "pushVisible",
      { origin: api.origin, workspaceId, memberId, view: visible },
      api.lifetime.signal,
    ).catch(() => {});
  }, [api, workspaceId, memberId, visible, ui.pushAlerts.state]);
  useEffect(() => {
    const scopeArgs = { origin: api.origin, workspaceId, memberId };
    const controller = new AbortController();
    const stop = () => controller.abort();
    if (api.lifetime.signal.aborted) stop();
    else api.lifetime.signal.addEventListener("abort", stop, { once: true });
    const signal = controller.signal;
    let opening = false,
      requested = false,
      retries = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let removeTimer: ReturnType<typeof setTimeout> | undefined;
    let lastOpened: string | undefined;
    const ready = () =>
      !signal.aborted && isForeground() && !latest.current.blocked;
    async function drain() {
      if (!ready()) return;
      if (opening) {
        requested = true;
        return;
      }
      opening = true;
      requested = false;
      clearTimeout(retry);
      try {
        for (let i = 0; i < 32 && ready(); i++) {
          const incoming = activation.safeParse(
            await native("pushOpen", scopeArgs, signal),
          );
          if (!incoming.success || !ready()) break;
          const { id } = incoming.data;
          if (lastOpened !== id) {
            try {
              const item = await api.call(c.getNotice, { id }, signal);
              if (!ready()) return;
              if (
                item.id !== id ||
                item.type === "agent_run" ||
                item.thread.deletedAt
              ) {
                latest.current.ui.toast(
                  "This notification is no longer available.",
                );
              } else {
                const route = notificationEntry(item);
                const view = latest.current.ui;
                if (
                  view.route.kind !== "thread" ||
                  view.route.id !== route.id ||
                  view.route.target !== route.target
                )
                  view.go(route);
                if (!item.read) {
                  void api
                    .call(c.readNotes, { ids: [id] }, signal)
                    .then(() => refreshChat(cache))
                    .catch(() => {
                      if (!signal.aborted)
                        latest.current.ui.toast(
                          "Couldn’t mark the notification as read.",
                        );
                    });
                }
              }
            } catch (error) {
              if (!ready()) return;
              if (!unavailable(error)) {
                // Keep the native tap for a reconnect or explicit retry.
                latest.current.ui.toast("Couldn’t open the notification.", {
                  label: "Try again",
                  run: () => {
                    void drain();
                  },
                });
                const wait = [1500, 5000, 15000][retries++];
                if (wait) retry = setTimeout(() => void drain(), wait);
                return;
              }
              latest.current.ui.toast(
                "This notification is no longer available.",
              );
            }
            lastOpened = id;
          }
          retries = 0;
          if (
            (await native(
              "pushAck",
              { ...scopeArgs, noticeId: id },
              signal,
            )) !== true
          )
            break;
        }
      } catch {
        // Older native hosts cannot provide taps. Never interrupt login or chat.
      } finally {
        opening = false;
        if (requested && ready()) void drain();
      }
    }
    async function reconcile() {
      if (signal.aborted || !isForeground()) return;
      try {
        const ids = delivered.safeParse(
          await native("pushDelivered", scopeArgs, signal),
        );
        if (!ids.success || !ids.data.length || signal.aborted) return;
        const unread = await api.call(
          c.deliveredUnread,
          { ids: ids.data },
          signal,
        );
        const current = new Set(unread.ids);
        const remove = ids.data.filter((id) => !current.has(id));
        if (remove.length && !signal.aborted)
          await native("pushRemove", { ...scopeArgs, ids: remove }, signal);
      } catch {
        // A failed read is not evidence that a banner should be removed.
      }
    }
    function queueCheck() {
      clearTimeout(removeTimer);
      removeTimer = setTimeout(() => void reconcile(), 250);
    }
    function resume() {
      if (isForeground()) {
        void drain();
        queueCheck();
      }
    }
    wake.current = resume;
    const off = observe((e) => {
      if (
        e.event === "resume" ||
        e.event === "pushChanged" ||
        e.event === "online"
      )
        resume();
      else if (
        e.event === "push" &&
        e.data &&
        typeof e.data === "object" &&
        "type" in e.data &&
        typeof e.data.type === "string" &&
        /^(read|unread|notification|project|member|channel|rdb|thread\.deleted)\b/.test(
          e.data.type,
        )
      )
        queueCheck();
    });
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      off();
      stop();
      api.lifetime.signal.removeEventListener("abort", stop);
      wake.current = undefined;
      clearTimeout(removeTimer);
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [api, cache, memberId, workspaceId]);
  useEffect(() => {
    if (!blocked) wake.current?.();
  }, [blocked, api]);
}
