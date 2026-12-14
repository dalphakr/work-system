import { useQuery, useQueryClient } from "@tanstack/react-query";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { notificationSentence } from "@work-system/ui/patterns/notifications/notification-item";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as markdownText } from "mdast-util-to-string";
import { useEffect, useRef } from "react";
import { callCommand } from "./api";
import type { Session } from "./feature";
import { targetFor } from "./features/conversations/notice-target";
import { current, type Layout } from "./layout";
import { dispatchNotificationOpen } from "./notification-target";
import { workspaceOrigin } from "./registered-workspaces";
import { summaryKey, visibleFrames } from "./unread";

type Notice = ReturnType<typeof c.getNotice.output.parse>;
interface Banner {
  id: string;
  kind: string;
  actorName: string;
  location: string;
  direct: boolean;
  plainText: string | null;
  sentence: string;
  enabled: boolean;
  muted: boolean;
  visible: boolean;
}
interface NativeNotifications {
  start(accountId: string): Promise<string>;
  onActivate(handler: (id: string) => Promise<void>): () => void;
  badge(count: number): Promise<void>;
  remove(ids: string[]): Promise<void>;
  deliver(note: Banner): Promise<void> | void;
  stop(): Promise<void>;
}
declare global {
  interface Window {
    workSystemNotifications?: NativeNotifications;
  }
}
export const noticeRefresh = "work-system:notifications-changed";
export function showingThread(s: Layout, post: Notice["thread"]) {
  const visible = Array.from(visibleFrames(s));
  return visible.some((id) => {
    const f = s.frames[id];
    if (!f) return false;
    const loc = current(f);
    if (
      loc.kind === "thread" ||
      loc.kind === "issue" ||
      loc.kind === "pull-request"
    )
      return loc.id === post.id || loc.id === post.parentThreadId;
    return (
      !post.parentThreadId &&
      loc.kind === "channel" &&
      loc.id === post.channelId
    );
  });
}
const priority = new Set([
  "mention",
  "dm",
  "pr_reviewed",
  "reply",
  "thread_activity",
  "agent_run",
]);
const quiet = new Set(["reaction", "share"]);
const sentences: Record<string, string> = {
  mention: "mentioned you",
  dm: "sent you a message",
  reply: "replied to your thread",
  thread_activity: "replied in a thread you follow",
  channel_thread: "posted a thread",
  issue_assigned: "assigned you an issue",
  issue_status_changed: "updated an issue",
  review_requested: "requested your review",
  pr_activity: "updated a pull request",
  pr_reviewed: "reviewed a pull request",
  agent_run: "updated an Agent run",
};

const eventOnlyTypes = new Set([
  "pr_activity",
  "review_requested",
  "issue_assigned",
  "issue_status_changed",
]);
export function bannerActorName(
  note: Pick<Notice, "type" | "actor" | "thread">,
  memberName?: string | null,
) {
  if (note.type === "agent_run")
    return note.actor.agent ?? note.thread.authorAgent ?? memberName ?? "Agent";
  return (
    (note.actor.cloudAgent ? note.actor.agent : null) ??
    memberName ??
    note.actor.github?.login ??
    note.thread.authorAgent ??
    "Member"
  );
}
export function bannerBody(
  note: Pick<Notice, "type" | "detail" | "event" | "thread"> & {
    excerpt?: string;
  },
  actorName: string,
) {
  const sentence = note.event
    ? `${actorName} ${notificationSentence(note.event)}`
    : [actorName, sentences[note.type] ?? "updated a thread", note.detail]
        .filter(Boolean)
        .join(" ");
  const eventOnlyRun =
    note.type === "agent_run" &&
    note.event?.type === "agent_run" &&
    note.event.state !== "completed";
  const plainText =
    eventOnlyTypes.has(note.type) || eventOnlyRun
      ? null
      : note.excerpt !== undefined
        ? note.excerpt.trim() || null
        : fromMarkdown(note.thread.body)
            .children.map((node) => markdownText(node, { includeHtml: false }))
            .join(" ")
            .trim() || null;
  return { sentence, plainText };
}

export function useNotificationDelivery(
  session: Session,
  state: Layout,
  onError: (error: unknown) => void,
) {
  const client = useQueryClient();
  const latest = useRef({ session, state, onError });
  latest.current = { session, state, onError };
  const workspaceId = session.workspace.id,
    memberId = session.member.id;
  const queryKey = summaryKey(workspaceOrigin(), workspaceId, memberId);
  const summary = useQuery({
    queryKey,
    queryFn: ({ signal }) => callCommand(c.summary, {}, signal),
  });
  useEffect(() => {
    const native = window.workSystemNotifications;
    const abort = new AbortController();
    const signal = abort.signal;
    const browserNotes = new Map<string, Notification>();
    const shown = new Set<string>();
    let previous: Set<string> | undefined;
    let busy = false,
      dirty = false,
      allowNew = false,
      started = false;
    function activate(note: Notice) {
      if (signal.aborted) return;
      dispatchNotificationOpen(targetFor(latest.current.session, note));
    }
    async function banner(note: Notice) {
      if (quiet.has(note.type)) return;
      const actorId = note.actorId;
      const [channel, actor, prefs] = await Promise.all([
        callCommand(c.getChannel, { channelId: note.thread.channelId }, signal),
        actorId
          ? client
              .fetchQuery({
                queryKey: [
                  "notification-actor",
                  workspaceId,
                  memberId,
                  actorId,
                ],
                queryFn: () =>
                  callCommand(
                    settingsCommands.getMember,
                    { memberId: actorId },
                    signal,
                  ),
                staleTime: 60000,
              })
              .catch(() => null)
          : null,
        callCommand(c.preferences, {}, signal),
      ]);
      const visible =
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        showingThread(latest.current.state, note.thread);
      const enabled =
        prefs.banner === "all" ||
        (prefs.banner === "mentions_replies_dms" && priority.has(note.type));
      const muted = channel.notificationLevel === "muted";
      if (
        signal.aborted ||
        !enabled ||
        visible ||
        (muted && !["mention", "agent_run"].includes(note.type))
      )
        return;
      const actorName = bannerActorName(note, actor?.name);
      const { sentence, plainText } = bannerBody(note, actorName);
      const location = note.location;
      const payload = {
        id: note.id,
        kind: note.type,
        actorName,
        location,
        direct: channel.type === "dm",
        plainText,
        sentence,
        visible,
        enabled,
        muted,
      };
      if (native) {
        await native.deliver(payload);
      } else if (
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        const text = plainText ?? sentence;
        const body = Array.from(
          new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
            text,
          ),
          (part) => part.segment,
        )
          .slice(0, 140)
          .join("");
        const n = new Notification(
          payload.direct ? actorName : `${actorName} in ${location}`,
          { body, tag: `${workspaceId}/${memberId}/${note.id}` },
        );
        n.onclick = () => {
          window.focus();
          activate(note);
          n.close();
        };
        browserNotes.set(note.id, n);
      }
      shown.add(note.id);
    }
    async function update(deliver: boolean) {
      dirty = true;
      allowNew ||= deliver;
      if (busy || !started) return;
      busy = true;
      try {
        while (dirty && !signal.aborted) {
          dirty = false;
          const canDeliver = allowNew;
          allowNew = false;
          const count = await client.fetchQuery({
            queryKey: summaryKey(workspaceOrigin(), workspaceId, memberId),
            queryFn: () => callCommand(c.summary, {}, signal),
            staleTime: 0,
          });
          if (signal.aborted) return;
          await native?.badge(count.dock);
          if (
            !native &&
            (typeof Notification === "undefined" ||
              Notification.permission !== "granted")
          ) {
            previous = undefined;
            continue;
          }
          const unread = new Map<string, Notice>();
          for (let offset = 0; ; offset += 100) {
            const page = await callCommand(
              c.notifications,
              { filter: "unread", limit: 100, offset },
              signal,
            );
            for (const note of page) unread.set(note.id, note);
            if (page.length < 100) break;
          }
          if (signal.aborted) return;
          const removed = Array.from(shown).filter((id) => !unread.has(id));
          if (removed.length) {
            await native?.remove(removed);
            for (const id of removed) {
              browserNotes.get(id)?.close();
              browserNotes.delete(id);
              shown.delete(id);
            }
          }
          if (previous && canDeliver) {
            for (const [id, note] of unread) {
              if (!previous.has(id) && !shown.has(id)) await banner(note);
            }
          }
          if (!previous || canDeliver) previous = new Set(unread.keys());
        }
      } catch (error) {
        if (!signal.aborted && navigator.onLine)
          console.warn(
            "Notification synchronization failed",
            error instanceof Error ? error.message : "",
          );
      } finally {
        busy = false;
      }
    }
    function changed(e: Event) {
      void update(
        e instanceof CustomEvent && e.detail === "notification.created",
      );
    }
    const unsubscribe = native?.onActivate(async (id) => {
      try {
        const note = await callCommand(c.getNotice, { id }, signal);
        activate(note);
      } catch (e) {
        if (!signal.aborted) latest.current.onError(e);
      }
    });
    window.addEventListener(noticeRefresh, changed);
    Promise.resolve(native?.start(memberId)).then(
      () => {
        if (!signal.aborted) {
          started = true;
          void update(false);
        }
      },
      (e) => {
        if (!signal.aborted) latest.current.onError(e);
      },
    );
    return () => {
      abort.abort();
      window.removeEventListener(noticeRefresh, changed);
      unsubscribe?.();
      for (const n of browserNotes.values()) n.close();
      void native?.stop().catch(() => {});
    };
  }, [workspaceId, memberId, client]);
  return summary.data;
}
