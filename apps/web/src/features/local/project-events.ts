import { useQueryClient } from "@tanstack/react-query";
import { localRepoEvents } from "@work-system/protocol/local-repo-events";
import { useEffect } from "react";
import { z } from "zod";
import type { Session } from "../../feature";
import { hasProjectRuntime, LocalCommandError, localCommand } from "./client";

export const localFileSourceChanged = "work-system:local-file-source-changed";
export const localFileSourceChange = z.object({
  workspaceId: z.string(),
  memberId: z.string(),
  projectIds: z.set(z.string()),
  reset: z.boolean(),
});

const checkoutKeys = new Set(["project-checkout", "composer-checkout"]);
const projectCheckoutKeys = new Set([
  "home-folder",
  "home-checkout",
  "local-status",
  "conflict-local-status",
  "pull-base-comparison",
  "pr-tree",
]);

export function useLocalProjectEvents(session: Session) {
  const client = useQueryClient();
  const workspaceId = session.workspace.id;
  const memberId = session.member.id;
  useEffect(() => {
    if (!hasProjectRuntime()) return;
    const lifetime = new AbortController();
    let retry: number | undefined;
    let after: number | null = null;
    const receive = async () => {
      try {
        const batch = localRepoEvents.output.parse(
          await localCommand(
            localRepoEvents.name,
            {
              expectedWorkspaceId: workspaceId,
              expectedMemberId: memberId,
              after,
            },
            lifetime.signal,
          ),
        );
        if (lifetime.signal.aborted) return;
        after = batch.cursor;
        const folders = new Set(
          batch.events
            .filter((event) => event.type === "local.repo.folderChanged")
            .map((event) => event.projectId),
        );
        const status = new Set(
          batch.events
            .filter(
              (event) =>
                event.type === "local.repo.statusChanged" ||
                event.type === "local.repo.folderChanged",
            )
            .map((event) => event.projectId),
        );
        const files = new Set(
          batch.events
            .filter((event) => event.type === "local.repo.filesChanged")
            .map((event) => event.projectId),
        );
        const harness = batch.events.some(
          (event) =>
            event.type === "local.agent.projectStatusChanged" ||
            event.type === "local.repo.folderChanged",
        );
        if (batch.reset || harness)
          void client.invalidateQueries({
            queryKey: ["harness-project-status", workspaceId, memberId],
          });
        if (batch.reset || status.size || files.size) {
          // Installed File views recheck their source through the existing
          // revision and access gate. The event carries no local paths or content.
          window.dispatchEvent(
            new CustomEvent(localFileSourceChanged, {
              detail: {
                workspaceId,
                memberId,
                projectIds: new Set([...status, ...files]),
                reset: batch.reset,
              },
            }),
          );
          if (folders.size)
            void client.resetQueries({
              predicate: ({ queryKey: [kind, workspace, member, project] }) =>
                workspace === workspaceId &&
                member === memberId &&
                checkoutKeys.has(String(kind)) &&
                typeof project === "string" &&
                folders.has(project),
            });
          void client.invalidateQueries({
            predicate: ({
              queryKey: [kind, workspace, member, project, detail],
            }) => {
              if (workspace !== workspaceId || member !== memberId)
                return false;
              const statusChanged = (id: unknown) =>
                batch.reset || (typeof id === "string" && status.has(id));
              const filesChanged = (id: unknown) =>
                batch.reset ||
                (typeof id === "string" && (files.has(id) || status.has(id)));
              if (kind === "file-contents")
                return project === true && filesChanged(detail);
              if (kind === "file-tree") return filesChanged(project);
              if (checkoutKeys.has(String(kind)))
                return (
                  typeof project === "string" &&
                  !folders.has(project) &&
                  statusChanged(project)
                );
              if (kind !== "projects") return false;
              if (project === "device-current-issues")
                return batch.reset || status.size > 0;
              if (projectCheckoutKeys.has(String(project)))
                return project === "pr-tree"
                  ? filesChanged(detail)
                  : statusChanged(detail);
              if (project === "change-diff")
                return batch.reset || status.size > 0 || files.size > 0;
              return false;
            },
          });
        }
        void receive();
      } catch (error) {
        if (lifetime.signal.aborted) return;
        if (error instanceof LocalCommandError && error.code === "not_found")
          return;
        after = null;
        retry = window.setTimeout(receive, 2000);
      }
    };
    void receive();
    return () => {
      lifetime.abort();
      window.clearTimeout(retry);
    };
  }, [client, memberId, workspaceId]);
}
