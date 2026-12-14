import { z } from "zod";
import type { ScreenLocation, Session } from "./feature";
import { activeTab, type Layout, navigate } from "./layout.ts";
import type { Action } from "./navigation.ts";

const id = z.string().min(1).max(200);
export const notificationTarget = z.object({
  workspaceId: id,
  memberId: id,
  notificationId: id,
  threadId: id,
  parentThreadId: id.nullable(),
  type: z.string().optional(),
  activityId: id.optional(),
});
export type NotificationTarget = z.output<typeof notificationTarget>;
const notificationOpen = notificationTarget.extend({
  openFrame: z.boolean().optional(),
  markRead: z.boolean().optional(),
});
type OpenOptions = Pick<
  z.output<typeof notificationOpen>,
  "openFrame" | "markRead"
>;
export function notificationLocation(
  target: NotificationTarget,
): ScreenLocation {
  if (target.type === "pr_activity")
    return {
      kind: "pull-request",
      id: target.threadId,
      ...(target.activityId && { activityId: target.activityId }),
    };
  if (target.type === "review_requested")
    return { kind: "pull-request", id: target.threadId };
  if (target.type === "pr_reviewed")
    return target.parentThreadId
      ? {
          kind: "pull-request",
          id: target.parentThreadId,
          replyId: target.threadId,
        }
      : { kind: "pull-request", id: target.threadId };
  if (
    target.type === "issue_assigned" ||
    target.type === "issue_status_changed"
  )
    return { kind: "issue", id: target.threadId };
  if (target.type === "share") return { kind: "thread", id: target.threadId };
  return target.parentThreadId
    ? { kind: "thread", id: target.parentThreadId, replyId: target.threadId }
    : { kind: "thread", id: target.threadId };
}
export function openNotificationFrame(
  s: Layout,
  location: ScreenLocation,
  preferences: Readonly<Record<string, Action>> = {},
) {
  // The banner and the sidebar list sit outside the tabs, so the thread opens
  // from the active main tab even when a Drawer has focus (02 S-61, 05 NT-19).
  navigate(
    s,
    activeTab(s).selected,
    location,
    { element: "thread" },
    preferences,
  );
}
export const notificationOpenEvent = "work-system:open-notification";
export function dispatchNotificationOpen(
  target: NotificationTarget,
  options?: OpenOptions,
) {
  window.dispatchEvent(
    new CustomEvent(notificationOpenEvent, {
      detail: { ...target, ...options },
    }),
  );
}
export function forSession(value: unknown, session: Session) {
  const parsed = notificationOpen.safeParse(value);
  return parsed.success &&
    parsed.data.workspaceId === session.workspace.id &&
    parsed.data.memberId === session.member.id
    ? parsed.data
    : undefined;
}
