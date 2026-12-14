import type { ConversationNotification } from "@work-system/protocol/conversations";
import type { sessionRequestRef } from "@work-system/protocol/session-requests";
import type { z } from "zod";
import type { Session } from "../../feature";

export function sessionCardId({
  deviceId,
  sessionRef,
  requestId,
}: z.output<typeof sessionRequestRef>) {
  return `session-request:${JSON.stringify([deviceId, sessionRef, requestId])}`;
}

// A session request opens its card in the AI thread, as a reply of that thread.
export function targetFor(session: Session, n: ConversationNotification) {
  const request = n.event?.type === "agent_run" && n.event.sessionRequest;
  // 05 UR-03, 4.13: an edit-mention opens the edited post's own detail so its
  // detail notice is observed and cleared there.
  const editMention = n.event?.type === "mention" && n.event.origin === "edit";
  const card =
    request && request.aiThreadId === n.thread.id
      ? { threadId: sessionCardId(request), parentThreadId: request.aiThreadId }
      : {
          threadId: n.thread.id,
          parentThreadId: editMention ? null : n.thread.parentThreadId,
        };
  const activityId =
    n.type === "pr_activity" ? (n.activityId ?? undefined) : undefined;
  return {
    workspaceId: session.workspace.id,
    memberId: session.member.id,
    notificationId: n.id,
    ...card,
    type: n.type,
    ...(activityId && { activityId }),
  };
}
