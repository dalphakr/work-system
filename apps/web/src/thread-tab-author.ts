import { z } from "zod";
import type { ScreenLocation, Session, ThreadTabIcon } from "./feature.ts";
import { type HistoryAccess, historyAccessOf } from "./history-access.ts";
import type { Frame } from "./layout.ts";

const replyDestination = z.object({
  parentId: z.string().min(1).max(180),
  replyId: z.string().min(1).max(180),
});

export function searchReplyThread(value: string) {
  try {
    return replyDestination.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}

export function tabThread(location?: ScreenLocation) {
  if (!location?.id) return;
  if (location.kind === "thread" || location.kind === "local-agent-thread")
    return location.id;
  if (location.kind === "search-reply")
    return searchReplyThread(location.id)?.parentId;
}

export function acceptsThreadTabIcon(
  location: ScreenLocation,
  memberId: string,
  icon: ThreadTabIcon,
) {
  if (icon.threadId !== tabThread(location)) return false;
  if (location.kind !== "local-agent-thread") return true;
  return "memberId" in icon && icon.memberId === memberId;
}

export function threadTabVisit(
  session: Session,
  frame?: Frame,
  access?: HistoryAccess,
) {
  if (!frame) return;
  const location = frame.entries[frame.index];
  if (!location || !tabThread(location) || historyAccessOf(access, location))
    return;
  return JSON.stringify([
    session.workspace.id,
    session.member.id,
    frame.id,
    frame.index,
    location.kind,
    location.id,
    location.replyId,
    access?.epoch ?? 0,
  ]);
}

export function updateThreadTabIcon(
  previous: Map<string, ThreadTabIcon>,
  visit: string,
  icon: ThreadTabIcon | null,
) {
  const old = previous.get(visit);
  if (!icon && !old) return previous;
  if (icon && old?.threadId === icon.threadId) {
    if ("icon" in icon && "icon" in old && old.icon === icon.icon)
      return previous;
    if (
      "memberId" in icon &&
      "memberId" in old &&
      old.memberId === icon.memberId &&
      old.name === icon.name &&
      old.avatarName === icon.avatarName &&
      old.avatarSrc === icon.avatarSrc
    )
      return previous;
  }
  const next = new Map(previous);
  if (icon) next.set(visit, icon);
  else next.delete(visit);
  return next;
}
