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
import {
  bannersPaused,
  browserSupportsNotificationSound,
  notificationPreferences,
} from "./notification-preferences";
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
  previews?: boolean;
  sound?: boolean;
}
interface NativeNotifications {
  start(accountId: string): Promise<string>;
  permissionStatus?(): Promise<string>;
  requestPermission?(): Promise<string>;
  openSettings?(): Promise<void>;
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

function browserBannersAllowed() {
  try {
    return (
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    );
  } catch {
    return false;
  }
}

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

// Older Mac bridges build the title from actorName and use sentence as
// the fallback body. Redact before crossing either bridge, including those
// legacy fields, and keep only the opaque ID for native activation.
function bannerContent(
  note: Notice,
  previews: boolean,
  direct: boolean,
  memberName?: string | null,
) {
  if (!previews)
    return {
      actorName: "Work System",
      direct: true,
      location: "",
      plainText: null,
      sentence: "You have a new notification.",
    };
  const actorName = bannerActorName(note, memberName);
  return {
    actorName,
    direct,
    location: note.location,
    ...bannerBody(note, actorName),
  };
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
  const origin = workspaceOrigin();
  const queryKey = summaryKey(origin, workspaceId, memberId);
  const summary = useQuery({
    queryKey,
    queryFn: ({ signal }) => callCommand(c.summary, {}, signal),
  });
  useEffect(() => {
    const native = window.workSystemNotifications;
    const device = notificationPreferences(origin, workspaceId, memberId);
    const key = summaryKey(origin, workspaceId, memberId);
    const abort = new AbortController();
    const signal = abort.signal;
    const browserNotes = new Map<string, Notification>();
    const shown = new Set<string>();
    let previous: Set<string> | undefined;
    let busy = false;
    let started = false;
    let pending: "refresh" | "paused" | "deliver" | undefined;
    let lastSettings = device.getSnapshot();
    let pausedThrough = 0;
    function syncBadge() {
      if (!native || !started || signal.aborted) return;
      const count = device.read().preferences.dockBadge
        ? client.getQueryData<{ dock: number }>(key)?.dock
        : 0;
      if (count === undefined) return;
      void native.badge(count).catch(() => {
        // A Dock failure must not block banners or in-app unread counts.
      });
    }
    const unsubscribeDevice = device.subscribe(() => {
      const next = device.getSnapshot();
      if (bannersPaused(lastSettings) && !bannersPaused(next))
        pausedThrough = Date.now();
      else if (lastSettings.pauseUntil && !next.pauseUntil)
        pausedThrough = Math.min(lastSettings.pauseUntil, Date.now());
      if (next.dockBadge !== lastSettings.dockBadge) syncBadge();
      lastSettings = next;
    });
    function activate(note: Notice) {
      if (signal.aborted) return;
      dispatchNotificationOpen(targetFor(latest.current.session, note));
    }
    async function banner(note: Notice) {
      const before = device.read().preferences;
      const createdAt = new Date(note.createdAt);
      if (
        signal.aborted ||
        quiet.has(note.type) ||
        bannersPaused(before) ||
        createdAt.getTime() < pausedThrough ||
        (before.quietHours && bannersPaused(before, createdAt))
      )
        return;
      const actorId = note.actorId;
      const [channel, actor, prefs] = await Promise.all([
        callCommand(c.getChannel, { channelId: note.thread.channelId }, signal),
        actorId && before.previews
          ? client
              .fetchQuery({
                queryKey: [
                  "notification-actor",
                  origin,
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
      const { preferences, savedSound } = device.read();
      if (
        signal.aborted ||
        bannersPaused(preferences) ||
        createdAt.getTime() < pausedThrough ||
        !enabled ||
        visible ||
        (muted && !["mention", "agent_run"].includes(note.type))
      )
        return;
      const previews = before.previews && preferences.previews;
      const content = bannerContent(
        note,
        previews,
        channel.type === "dm",
        actor?.name,
      );
      if (native) {
        await native.deliver({
          id: note.id,
          kind: note.type,
          ...content,
          visible,
          enabled,
          muted,
          previews,
          sound: preferences.sound,
        });
      } else if (browserBannersAllowed()) {
        const { actorName, location, direct, plainText, sentence } = content;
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
          direct ? actorName : `${actorName} in ${location}`,
          {
            body,
            tag: previews ? `${workspaceId}/${memberId}/${note.id}` : note.id,
            ...(savedSound !== undefined && browserSupportsNotificationSound()
              ? { silent: !savedSound }
              : {}),
          },
        );
        const target = targetFor(latest.current.session, note);
        n.onclick = () => {
          if (signal.aborted) return;
          window.focus();
          dispatchNotificationOpen(target);
          n.close();
        };
        browserNotes.set(note.id, n);
      }
      shown.add(note.id);
    }
    async function update(deliver: boolean) {
      if (deliver)
        pending = bannersPaused(device.read().preferences)
          ? "paused"
          : "deliver";
      else pending ??= "refresh";
      if (busy || !started) return;
      busy = true;
      try {
        while (pending && !signal.aborted) {
          const action = pending;
          pending = undefined;
          await client.fetchQuery({
            queryKey: key,
            queryFn: () => callCommand(c.summary, {}, signal),
            staleTime: 0,
          });
          if (signal.aborted) return;
          syncBadge();
          if (!native && !browserBannersAllowed()) {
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
          // A list fetched during a pause can already include a new event
          // queued after resume. Let the queued delivery apply the cutoff.
          if (action === "paused" && pending === "deliver") continue;
          const baseline = previous;
          if (
            !previous ||
            action !== "refresh" ||
            bannersPaused(device.read().preferences)
          )
            previous = new Set(unread.keys());
          if (baseline && action === "deliver") {
            for (const [id, note] of unread) {
              if (!baseline.has(id) && !shown.has(id)) await banner(note);
            }
          }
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
    // Establish the unread baseline when banners become available. Waiting
    // for notification.created would consume the first new banner as history.
    let permissionStatus: PermissionStatus | undefined;
    function permissionChanged() {
      if (!browserBannersAllowed()) previous = undefined;
      else if (!previous) void update(false);
    }
    async function watchPermission() {
      try {
        const status = await window.navigator.permissions?.query({
          name: "notifications",
        });
        if (!status || signal.aborted) return;
        permissionStatus = status;
        status.addEventListener("change", permissionChanged);
      } catch {
        // Browsers without notification permission events refresh on focus.
      }
    }
    if (!native) {
      window.addEventListener("focus", permissionChanged);
      void watchPermission();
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
          syncBadge();
          void update(false);
        }
      },
      (e) => {
        if (!signal.aborted) latest.current.onError(e);
      },
    );
    return () => {
      abort.abort();
      window.removeEventListener("focus", permissionChanged);
      permissionStatus?.removeEventListener("change", permissionChanged);
      window.removeEventListener(noticeRefresh, changed);
      unsubscribeDevice();
      unsubscribe?.();
      for (const n of browserNotes.values()) n.close();
      void native?.stop().catch(() => {});
    };
  }, [origin, workspaceId, memberId, client]);
  return summary.data;
}
