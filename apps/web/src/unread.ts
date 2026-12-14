import type { ConversationChannel } from "@work-system/protocol/conversations";
import { z } from "zod";
import { activeTab, current, type Layout } from "./layout.ts";

export interface UnreadSummary {
  home: number;
  dm: number;
  threads: number;
  notifications: number;
  dock: number;
  channels: readonly { channelId: string; count: number }[];
  unreadChannelIds?: readonly string[];
  unreadThreadIds?: readonly string[];
}
export function summaryKey(
  origin: string,
  workspaceId: string,
  memberId: string,
) {
  return [
    "conversations",
    JSON.stringify([workspaceId, memberId]),
    "unread-summary",
    origin,
  ] as const;
}
export function appUnread(
  summary: UnreadSummary | undefined,
  channels: readonly ConversationChannel[],
) {
  const homeUnread = new Set(
    summary?.unreadChannelIds ??
      summary?.channels.filter((c) => c.count > 0).map((c) => c.channelId),
  );
  return {
    home: {
      count: summary?.home ?? 0,
      unread: channels.some(
        (c) =>
          c.joined &&
          !["dm", "self", "group_dm"].includes(c.type) &&
          homeUnread.has(c.id),
      ),
    },
    dm: { count: summary?.dm ?? 0 },
  };
}
export function visibleFrames(s: Layout) {
  const ids = new Set(activeTab(s).panes);
  if (s.dialog) ids.add(s.dialog);
  for (const id of Array.from(ids)) {
    const drawer = s.drawers[id];
    if (drawer) ids.add(drawer);
  }
  return ids;
}
export function unreadFrames(s: Layout, summary?: UnreadSummary) {
  const marks = new Set<string>();
  if (!summary) return marks;
  const visible = visibleFrames(s),
    channels = new Set(
      summary.unreadChannelIds ??
        summary.channels
          .filter((row) => row.count > 0)
          .map((row) => row.channelId),
    );
  const threads = new Set(summary.unreadThreadIds);
  for (const frame of Object.values(s.frames)) {
    if (visible.has(frame.id)) continue;
    const { id, kind } = current(frame);
    if (!id) continue;
    if (
      kind === "channel"
        ? channels.has(id)
        : ["thread", "issue", "pull-request"].includes(kind) && threads.has(id)
    )
      marks.add(frame.id);
  }
  return marks;
}
const origin = z
  .url({ protocol: /^https?$/ })
  .transform((value) => new URL(value).origin);
const identity = z.object({
  origin,
  workspaceId: z.string().min(1),
  memberId: z.string().min(1),
});
const registration = identity.extend({
  notifications: z.number().int().nonnegative(),
  workspaceName: z.string().optional(),
  memberEmail: z.string().optional(),
  signedIn: z.boolean().optional(),
  verifiedOrigins: z.array(origin).optional(),
  hasServerIdentity: z.boolean().optional(),
});
export type Registration = z.output<typeof registration>;
export const registrationSnapshot = z.object({
  active: identity,
  registrations: z.array(registration),
});
export type RegistrationId = z.output<typeof identity>;
export function sameRegistration(a: RegistrationId, b: RegistrationId) {
  return (
    a.origin === b.origin &&
    a.workspaceId === b.workspaceId &&
    a.memberId === b.memberId
  );
}
/** Every registration of the snapshot in the order the app stores them, or undefined for another active registration. */
export function snapshotRegistrations(value: unknown, active: RegistrationId) {
  const snapshot = registrationSnapshot.safeParse(value);
  if (!snapshot.success || !sameRegistration(snapshot.data.active, active))
    return;
  return snapshot.data.registrations;
}
/**
 * The workspace menu's order: stored order, with the current registration in
 * its stored place, so ⌃⇧1~⌃⇧9 keep pointing at the same rows after a switch (02 S-81).
 */
export function registrationsInOrder(
  current: Registration,
  rows: Registration[],
) {
  return rows.some((row) => sameRegistration(row, current))
    ? rows.map((row) => (sameRegistration(row, current) ? current : row))
    : [current, ...rows];
}
