import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { useEffect, useRef } from "react";
import { callCommand } from "./api";
import type { Session } from "./feature";
import type { Edit } from "./frame";
import type { Preferences } from "./navigation-settings";
import {
  forSession,
  notificationLocation,
  notificationOpenEvent,
  openNotificationFrame,
} from "./notification-target";

export function useNotificationClick(
  session: Session,
  edit: Edit,
  preferences: Preferences,
  onError: (value: unknown) => void,
  onOpen: () => void,
) {
  const client = useQueryClient();
  const latest = useRef({ session, preferences, onError, onOpen });
  latest.current = { session, preferences, onError, onOpen };
  const workspaceId = session.workspace.id,
    memberId = session.member.id;
  useEffect(() => {
    const controller = new AbortController();
    const reading = new Set<string>();
    let newest: string | undefined;
    async function open(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const target = forSession(event.detail, latest.current.session);
      if (!target) return;
      newest = target.notificationId;
      if (target.openFrame !== false) {
        const location = notificationLocation(target);
        edit((s) =>
          openNotificationFrame(s, location, latest.current.preferences),
        );
        latest.current.onOpen();
        window.focus();
      }
      // The frame does its own access check. Marking the notification read
      // should neither delay that check nor navigate when the write settles.
      if (target.markRead === false || reading.has(target.notificationId))
        return;
      reading.add(target.notificationId);
      try {
        await callCommand(
          conversationCommands.readNotes,
          { ids: [target.notificationId] },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        void client.invalidateQueries({
          queryKey: ["conversations", JSON.stringify([workspaceId, memberId])],
        });
      } catch (e) {
        if (!controller.signal.aborted && newest === target.notificationId)
          latest.current.onError(e);
      } finally {
        reading.delete(target.notificationId);
      }
    }
    window.addEventListener(notificationOpenEvent, open);
    window.dispatchEvent(
      new CustomEvent("work-system:notification-ready", {
        detail: { workspaceId, memberId },
      }),
    );
    return () => {
      controller.abort();
      window.removeEventListener(notificationOpenEvent, open);
    };
  }, [client, edit, workspaceId, memberId]);
}
