import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import type { Session } from "../../feature";
import { historyAccessChanged } from "../../history-access";
import { listKey, readKey } from "./file-data";

export const fileEvent = "work-system:file-event";
const envelope = z.object({
  workspaceId: z.string(),
  memberId: z.string(),
  type: z.string(),
  payload: z.unknown(),
});
export function eventPayload(e: Event, session: Session, type: string) {
  if (!(e instanceof CustomEvent)) return;
  const detail = envelope.safeParse(e.detail).data;
  if (
    detail?.type === type &&
    detail.workspaceId === session.workspace.id &&
    detail.memberId === session.member.id
  )
    return detail.payload;
}

const treeChange = z.object({
  projectId: z.string(),
  commitSha: z.string(),
  paths: z.array(z.string()),
});
const handled = new WeakSet<Event>();

export function useRemoteFileEvents(session: Session, enabled = true) {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    function changed(e: Event) {
      if (handled.has(e)) return;
      const moved = z
        .object({ projectId: z.string() })
        .safeParse(eventPayload(e, session, "fileChannel.pathChanged")).data;
      if (moved) {
        handled.add(e);
        void client.invalidateQueries({
          queryKey: [
            "file-comment-address",
            session.workspace.id,
            session.member.id,
            moved.projectId,
          ],
        });
        return;
      }
      const change = treeChange.safeParse(
        eventPayload(e, session, "file.treeChanged"),
      ).data;
      if (!change) return;
      handled.add(e);
      void client.invalidateQueries({
        queryKey: [
          "file-comment-address",
          session.workspace.id,
          session.member.id,
          change.projectId,
        ],
      });
      void client.invalidateQueries({
        queryKey: [
          "plugins",
          session.workspace.id,
          session.member.id,
          "file-comment-presence",
          change.projectId,
        ],
      });
      const key = listKey(session, change.projectId);
      if (!client.getQueryData<{ local: boolean }>(key)?.local)
        void client.invalidateQueries({ queryKey: key, exact: true });
      for (const path of new Set(change.paths)) {
        void client.invalidateQueries({
          queryKey: readKey(session, false, change.projectId, path),
          exact: true,
        });
      }
    }
    function accessChanged(e: Event) {
      if (handled.has(e)) return;
      handled.add(e);
      void client.resetQueries({
        queryKey: ["file-at-ref", session.workspace.id, session.member.id],
      });
      void client.resetQueries({
        queryKey: [
          "plugins",
          session.workspace.id,
          session.member.id,
          "file-comment-presence",
        ],
      });
      for (const prefix of ["file-project", "local-projects"]) {
        const queryKey = [prefix, session.workspace.id, session.member.id];
        void client
          .cancelQueries({ queryKey })
          .then(() => client.invalidateQueries({ queryKey }));
      }
    }
    window.addEventListener(fileEvent, changed);
    window.addEventListener(historyAccessChanged, accessChanged);
    return () => {
      window.removeEventListener(fileEvent, changed);
      window.removeEventListener(historyAccessChanged, accessChanged);
    };
  }, [client, session, enabled]);
}
