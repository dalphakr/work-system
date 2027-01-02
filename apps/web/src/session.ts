import { useQuery, useQueryClient } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { navigation } from "@work-system/protocol/account-settings";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { pluginFileType } from "@work-system/protocol/plugins";
import { createToastManager } from "@work-system/ui/components/ui/toast";
import { useEffect, useLayoutEffect, useState } from "react";
import { z } from "zod";
import { callCommand } from "./api";
import type { Session } from "./feature";
import {
  agentActivityKey,
  isFinishedRunUpdate,
} from "./features/local/agent-activity-query";
import { useLocalProjectEvents } from "./features/local/project-events";
import { syncLocalSqliteExcludes } from "./features/local/sqlite-exclude";
import {
  bindEditorSession,
  refreshHandlers,
} from "./features/plugins/editor-session";
import { savedWidgetReleaseChanged } from "./features/plugins/saved-widget";
import { observeMerge } from "./features/projects/merged-branch";
import { searchAccessChanged } from "./features/search/access";
import { applyStructureEvent } from "./features/structured-data/structure-events";
import { tableDataChannelEventAction } from "./features/structured-data/table-comments-draft";
import {
  HistoryContentEvent,
  historyAccessChanged,
  historyIssueChanged,
} from "./history-access";
import {
  UnchangedInitialReadEvent,
  unchangedInitialRead,
  WorkspaceReadyEvent,
} from "./initial-workspace-read";
import { workspaceSocket } from "./ipad/native.ts";
import { modelListKey, modelRecoveryQuery } from "./model-recovery";
import { meKey } from "./navigation-settings";
import { noticeRefresh } from "./notification-delivery";
import { releaseConnection } from "./release";
import { serverInfoQuery } from "./web-release";
import { workspaceEventStream } from "./workspace-events";

const catalogOnlyChange = z.union([
  z.object({ pluginId: z.string().min(1), releaseId: z.string().min(1) }),
  z.object({
    pluginId: z.string().min(1),
    defaultForExtension: pluginFileType.pick({ extension: true, kind: true }),
  }),
]);
export function useWorkspaceSession(
  initial: Session,
  initialReadStamp?: string,
) {
  const client = useQueryClient();
  const [mergeNotices] = useState(() => createToastManager());
  const [disconnected, setDisconnected] = useState(false);
  const live = useQuery({
    queryKey: meKey(initial),
    // Entry just authenticated and seeded this query. The socket still refreshes it on open.
    refetchOnMount: false,
    queryFn: ({ signal }) =>
      callCommand(accountCommands.getSession, {}, signal),
  });
  const session = live.data ?? initial;
  useLocalProjectEvents(session);
  const server = useQuery(serverInfoQuery());
  const recovery = useQuery({
    ...modelRecoveryQuery(session, server.data?.setup_state),
    queryFn: ({ signal }) => callCommand(aiModelCommands.list, {}, signal),
  });
  const { workspace, member } = initial;
  useLayoutEffect(
    () => bindEditorSession(client, workspace.id, member.id),
    [client, workspace.id, member.id],
  );
  useEffect(() => {
    const key = ["account", workspace.id, member.id, "me"];
    const lifetime = new AbortController();
    const stream = workspaceEventStream(
      { workspaceId: workspace.id, memberId: member.id },
      window,
      lifetime.signal,
    );
    let delay = 500,
      socket: ReturnType<typeof workspaceSocket> | undefined;
    let retry: number | undefined, warn: number | undefined;
    const refreshModels = () => {
      void client.invalidateQueries({
        queryKey: modelListKey(workspace.id, member.id),
        exact: true,
      });
    };
    const resetTableRows = (event?: Event) => {
      void client.resetQueries({
        queryKey: ["projects", workspace.id, member.id],
        predicate: ({ queryKey }) =>
          [
            "device-changes",
            "issue-table-changes",
            "data-branch-issues",
            "device-current-issues",
            "projects.issue.get",
            "search.threads",
          ].includes(String(queryKey[3])),
      });
      void client.resetQueries({
        queryKey: ["table-history", workspace.id, member.id],
      });
      void client.resetQueries({
        queryKey: ["table-rows", workspace.id, member.id],
        predicate: (query) =>
          !(
            event instanceof UnchangedInitialReadEvent &&
            query.meta?.originalWorkspaceRows === true
          ),
      });
    };
    window.addEventListener(historyAccessChanged, resetTableRows);
    const release = releaseConnection(
      () => {
        void client.invalidateQueries({ queryKey: serverInfoQuery().queryKey });
      },
      () => {
        refreshModels();
        window.dispatchEvent(new Event("work-system:reconnected"));
      },
      window,
    );
    function refresh() {
      void client.invalidateQueries({ queryKey: key });
    }
    let firstConnection = true;
    function connect() {
      if (lifetime.signal.aborted) return;
      const url = new URL("/ws", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("after", String(stream.after));
      if (stream.after === 0) url.searchParams.set("from", "latest");
      const initialConnection = firstConnection;
      firstConnection = false;
      const current = workspaceSocket(url);
      socket = current;
      current.onopen = () => {
        release.open();
        window.clearTimeout(warn);
        warn = undefined;
        setDisconnected(false);
        delay = 500;
        refresh();
        window.dispatchEvent(new CustomEvent(noticeRefresh));
        // A failed sync during desktop bind keeps the old exclude block, so
        // every connection to the server tries it again.
        syncLocalSqliteExcludes(workspace.id, member.id);
      };
      current.onmessage = (e) => {
        if (current !== socket) return;
        try {
          const event = stream.receive(e.data);
          if (!event) return;
          if (
            event.type === "projects.pull.updated" ||
            event.type === "projects.pull.mergeFinished"
          ) {
            // Losing visibility or leaving the session cancels local cleanup.
            void observeMerge(
              client,
              mergeNotices,
              { workspaceId: workspace.id, memberId: member.id },
              event,
              lifetime.signal,
            ).catch(() => {});
          }
          const changedMember =
            event.type === "rdb.memberChanged"
              ? z.object({ memberId: z.string() }).safeParse(event.payload)
              : undefined;
          if (
            (changedMember &&
              (!changedMember.success ||
                changedMember.data.memberId === member.id)) ||
            [
              "channel.updated",
              "channel.memberUpdated",
              "thread.updated",
              "data.changed",
              "projects.pull.updated",
              "pullRequest.updated",
            ].includes(event.type)
          )
            resetTableRows();
          if (
            event.type === "projects.issue.updated" ||
            event.type === "projects.issue.removed"
          ) {
            const issue = z
              .object({ threadId: z.string() })
              .safeParse(event.payload);
            if (issue.success)
              window.dispatchEvent(
                new CustomEvent(historyIssueChanged, {
                  detail: issue.data.threadId,
                }),
              );
          }
          if (event.type === "events.ready") {
            // A first connection starts after the newest event. Listeners that
            // loaded before the socket opened read their state once more.
            const ReadyEvent = unchangedInitialRead(
              initialConnection,
              initialReadStamp,
              event.payload,
            )
              ? UnchangedInitialReadEvent
              : WorkspaceReadyEvent;
            window.dispatchEvent(new ReadyEvent(historyAccessChanged));
            window.dispatchEvent(new ReadyEvent("work-system:reconnected"));
          }
          // An agent joining or leaving a project changes the roster and
          // mention choices. It cannot change this member's access. Reopening
          // the current screen here would also drop focus from an active draft.
          const agentRosterChange =
            [
              "projects.membershipChanged",
              "channel.memberJoined",
              "channel.memberLeft",
            ].includes(event.type) &&
            z.object({ cloudAgentId: z.uuid() }).safeParse(event.payload)
              .success;
          if (
            [
              "entity.updated",
              "metricView.updated",
              "thread.published",
              "projects.pull.updated",
              "plugin.removed",
            ].includes(event.type)
          )
            window.dispatchEvent(new HistoryContentEvent(historyAccessChanged));
          else if (
            !agentRosterChange &&
            [
              "projects.membershipChanged",
              "projects.visibilityChanged",
              "projects.repositoryAccessChanged",
              "projects.deleted",
              "channel.memberLeft",
              "channel.memberJoined",
              "thread.deleted",
              "member.updated",
              "fileChannel.pathChanged",
              "dataChannel.pathChanged",
            ].includes(event.type)
          )
            window.dispatchEvent(new Event(historyAccessChanged));
          if (
            [
              "projects.membershipChanged",
              "projects.visibilityChanged",
              "projects.deleted",
              "rdb.accessRevoked",
              "rdb.memberChanged",
              "member.joined",
              "member.updated",
              "channel.memberJoined",
              "channel.memberLeft",
              "plugin.removed",
            ].includes(event.type)
          )
            window.dispatchEvent(new Event(searchAccessChanged));
          if (
            event.type === "metricView.updated" ||
            event.type === "rdb.memberChanged" ||
            event.type === "rdb.accessRevoked" ||
            event.type === "events.ready"
          ) {
            void client.invalidateQueries({
              queryKey: ["rdb", workspace.id, member.id],
            });
          }
          if (event.type === "cloudAgentRequest.changed")
            void client.invalidateQueries({
              queryKey: ["cloud-agent-request", workspace.id, member.id],
            });
          if (event.type === "cloudAgent.changed") {
            // A renamed or disconnected cloud Agent must not reappear from a
            // cached list while the new one loads (P-249). Lists of Agents
            // drop their cache, and author names and badges read again.
            const conversations = [
              "conversations",
              JSON.stringify([workspace.id, member.id]),
            ];
            void client.resetQueries({
              queryKey: conversations,
              predicate: ({ queryKey }) =>
                ["channel-agents", "mention-agents"].includes(
                  String(queryKey[2]),
                ),
            });
            void client.invalidateQueries({
              queryKey: conversations,
              refetchType: "active",
            });
            void client.invalidateQueries({
              queryKey: ["cloud-agents", workspace.id, member.id],
            });
          }
          if (
            event.type === "entity.updated" ||
            event.type === "rdb.schemaChanged"
          ) {
            void client.invalidateQueries({
              queryKey: ["rdb", workspace.id, member.id, "entities"],
            });
          }
          if (
            event.type === "rdb.accessRevoked" ||
            event.type === "projects.membershipChanged" ||
            event.type === "projects.visibilityChanged" ||
            event.type === "projects.deleted"
          ) {
            void client.invalidateQueries({
              queryKey: [
                "conversations",
                JSON.stringify([workspace.id, member.id]),
              ],
            });
          }
          if (
            event.type === "data.changed" ||
            event.type === "thread.deleted" ||
            event.type === "thread.published"
          ) {
            void client.invalidateQueries({
              queryKey: ["rdb", workspace.id, member.id, "entities", "row"],
            });
          }
          const dataChannelAction = tableDataChannelEventAction(event);
          if (dataChannelAction.kind === "reset") {
            void client.resetQueries({
              queryKey: dataChannelAction.rdbId
                ? [
                    "rdb",
                    workspace.id,
                    member.id,
                    "data-channel",
                    dataChannelAction.rdbId,
                  ]
                : ["rdb", workspace.id, member.id, "data-channel"],
            });
          } else if (dataChannelAction.kind === "invalidate") {
            void client.invalidateQueries({
              queryKey: ["rdb", workspace.id, member.id, "data-channel"],
            });
            void client.invalidateQueries({
              queryKey: ["rdb", workspace.id, member.id, "tables"],
            });
            void client.invalidateQueries({
              queryKey: ["table-rows", workspace.id, member.id],
              refetchType: "active",
            });
          }
          if (
            event.type === "data.changed" ||
            event.type === "rdb.schemaChanged"
          ) {
            void client.invalidateQueries({
              queryKey: [
                "conversations",
                JSON.stringify([workspace.id, member.id]),
              ],
              refetchType: "active",
            });
          }
          if (
            event.type === "rdb.schemaChanged" ||
            event.type === "rdb.updated" ||
            event.type === "rdb.created" ||
            event.type === "rdb.memberChanged" ||
            event.type === "rdb.accessRevoked"
          )
            applyStructureEvent(event, client, workspace.id, member.id, window);
          if (
            [
              "plugin.changed",
              "plugin.removed",
              "projects.membershipChanged",
              "projects.visibilityChanged",
              "projects.repositoryAccessChanged",
              "projects.deleted",
              "member.updated",
            ].includes(event.type)
          )
            refreshHandlers(
              client,
              workspace.id,
              member.id,
              event.type.startsWith("plugin."),
            );
          if (event.type === "plugin.changed") {
            const change = z
              .object({
                pluginId: z.string(),
                defaultForExtension: z.unknown().optional(),
              })
              .safeParse(event.payload);
            if (change.success && !change.data.defaultForExtension)
              window.dispatchEvent(
                new CustomEvent(savedWidgetReleaseChanged, {
                  detail: change.data.pluginId,
                }),
              );
          }
          // Personal models announce changes only as aiModel.updated. Agent names
          // and on/off follow the list (v0.1 04, rules 1-6, 12-9).
          if (
            event.type === "workspace_model.updated" ||
            event.type === "aiModel.updated"
          )
            refreshModels();
          if (
            event.type === "agentRun.updated" &&
            isFinishedRunUpdate(event.payload)
          ) {
            // The device acknowledgment can precede delivery of the finished run.
            void client.invalidateQueries({
              queryKey: agentActivityKey(workspace.id, member.id),
            });
          }
          if (event.type === "pluginConnection.changed") {
            const payload = z
              .union([
                z.object({ draft: z.literal(true) }),
                z.object({ pluginId: z.string() }),
              ])
              .safeParse(event.payload);
            if (payload.success) {
              const suffix =
                "pluginId" in payload.data
                  ? ["details", payload.data.pluginId]
                  : ["draft-connection"];
              void client.invalidateQueries({
                queryKey: ["plugins", workspace.id, member.id, ...suffix],
              });
            }
          }
          if (
            [
              "projects.membershipChanged",
              "plugin.changed",
              "plugin.removed",
            ].includes(event.type)
          ) {
            // A newly selected default or activated release applies to future opens.
            if (
              !(
                event.type === "plugin.changed" &&
                catalogOnlyChange.safeParse(event.payload).success
              )
            ) {
              window.dispatchEvent(
                new Event("work-system:plugin-access-changed"),
              );
              // History rechecks, open app pickers and catalog views listen for this.
              if (event.type === "plugin.changed") {
                const changed = z
                  .object({ pluginId: z.string() })
                  .safeParse(event.payload);
                window.dispatchEvent(
                  new CustomEvent("work-system:plugin-changed", {
                    detail: {
                      workspaceId: workspace.id,
                      memberId: member.id,
                      pluginId: changed.success
                        ? changed.data.pluginId
                        : undefined,
                    },
                  }),
                );
              }
            }
            if (event.type.startsWith("plugin.")) {
              void client.invalidateQueries({
                queryKey: ["plugins", workspace.id, member.id],
              });
              syncLocalSqliteExcludes(workspace.id, member.id);
            }
          }
          if (
            /^(channel|thread|notification|unread|read|preference)\./.test(
              event.type,
            ) ||
            event.type === "rdb.accessRevoked" ||
            event.type === "projects.membershipChanged" ||
            event.type === "projects.visibilityChanged" ||
            event.type === "projects.deleted"
          )
            window.dispatchEvent(
              new CustomEvent(noticeRefresh, { detail: event.type }),
            );
          if (
            [
              "member.updated",
              "workspace.updated",
              "preferences.updated",
            ].includes(event.type)
          )
            refresh();
        } catch {
          return;
        }
      };
      socket.onclose = ({ code }) => {
        release.close();
        if (lifetime.signal.aborted) return;
        if (code === 4401) {
          window.dispatchEvent(new Event("work-system:unauthenticated"));
          return;
        }
        if (warn === undefined)
          warn = window.setTimeout(() => setDisconnected(true), 5000);
        if (code === 1006) refresh();
        retry = window.setTimeout(connect, delay);
        delay = Math.min(30000, delay * 2);
      };
    }
    connect();
    return () => {
      window.removeEventListener(historyAccessChanged, resetTableRows);
      lifetime.abort();
      release.close();
      window.clearTimeout(retry);
      window.clearTimeout(warn);
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.close();
      }
    };
  }, [client, workspace.id, member.id, initialReadStamp, mergeNotices]);
  return {
    session,
    mergeNotices,
    modelNeedsAttention: recovery.data === true,
    preferences:
      navigation.safeParse(live.data?.preferences.navigation).data ?? {},
    sidebarMode: live.data?.preferences.sidebarOpenMode ?? "preview",
    floatingClickOutside:
      live.data?.preferences.floatingClickOutside ?? "keepOpen",
    disconnected,
  };
}
