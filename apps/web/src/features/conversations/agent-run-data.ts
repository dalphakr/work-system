import { useQueries, useQuery } from "@tanstack/react-query";
import {
  agentRunCommands,
  localRunJournal,
  promptSettings,
  runState,
} from "@work-system/protocol/agent-runs";
import { conversationChannel } from "@work-system/protocol/conversations";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { hasLocalRuntime, localCommand } from "../local/client";
import { harness } from "../local/harness";
import {
  passiveJournal,
  type RunJournal,
  type RunRecord,
} from "./agent-run-context";
import { key } from "./data";

export type { RunJournal, RunRecord, RunSnapshot } from "./agent-run-context";

type Access = Pick<ScreenProps, "command" | "session">;
export type RunFileChange = Extract<
  RunRecord["entry"],
  { kind: "file_change" }
>;

export function requestFileChanges(items: readonly RunRecord[]) {
  const revisions = new Map<string, { entry: RunFileChange; cursor: number }>();
  const keyFor = ({ nativeTurnId, itemId }: RunRecord["entry"]) =>
    nativeTurnId && itemId ? JSON.stringify([nativeTurnId, itemId]) : null;
  for (const { entry, cursor } of items) {
    if (entry.kind !== "file_change" || entry.method === "turn/diff/updated")
      continue;
    const key = keyFor(entry);
    if (key && cursor >= (revisions.get(key)?.cursor ?? -1))
      revisions.set(key, { entry, cursor });
  }
  return (request: RunRecord["entry"]) => {
    if (request.kind !== "request" || request.request.kind !== "file_change")
      return undefined;
    const key = keyFor(request);
    const entry = key ? revisions.get(key)?.entry : undefined;
    return entry?.detail.files.filter((file) => file.path.length > 0);
  };
}

export const agentActive = (state: unknown) =>
  state === "queued" ||
  state === "running" ||
  state === "waiting_approval" ||
  state === "waiting_input";

const tokenCount = z.int().nonnegative();
const runContext = z.object({
  last: z.object({ totalTokens: tokenCount.nullish() }).nullish(),
  modelContextWindow: tokenCount.nullish(),
});

const accountLimitWindow = z.object({
  limitId: z.string(),
  limitName: z.string().nullish(),
  window: z.enum(["primary", "secondary"]),
  usedPercent: z.number().nonnegative(),
  resetsAt: tokenCount.nullish(),
  windowDurationMins: tokenCount.nullish(),
  observedAt: z.string().optional(),
});

const runInputs = z.object({
  id: z.string(),
  agentName: z.string().optional(),
  threadId: z.uuid().optional(),
  parentThreadId: z.uuid().optional(),
  answerId: z.uuid().optional(),
  promptId: z.string().optional(),
  createdAt: z.string().optional(),
  postCreatedAt: z.string().optional(),
  endedAt: z.string().nullish(),
  settings: promptSettings.optional(),
  contextUsage: runContext.nullish(),
  accountLimits: z.array(accountLimitWindow).optional(),
  prompt: z.string(),
  state: runState,
  answer: z.string(),
  summary: z.string(),
  error: z.string().nullable(),
});
const nativeRequest = z.object({
  requestId: z.union([z.string(), z.int()]),
  method: z.string(),
  params: z.record(z.string(), z.unknown()),
  choices: z.array(z.unknown()),
});
export type NativeRequest = z.output<typeof nativeRequest>;
const compaction = z.object({
  id: z.string(),
  runId: z.string().nullish(),
  state: z.enum(["running", "completed", "failed"]),
  error: z.string().nullish(),
  startedAt: z.string(),
  finishedAt: z.string().nullish(),
});
export type LocalCompaction = z.output<typeof compaction>;
export const localFileRestore = z.object({
  id: z.string(),
  runId: z.string(),
  state: z.enum(["completed", "failed"]),
  files: z.array(z.string()),
  insertions: z.number().nullable(),
  deletions: z.number().nullable(),
  error: z.string().nullable(),
  finishedAt: z.string(),
});
export type LocalFileRestore = z.output<typeof localFileRestore>;
export const localAgentDetail = z.object({
  canSteer: z.boolean().default(false),
  /** The thread has a harness session that Compact context can summarize (04 4-16). */
  canCompact: z.boolean().default(false),
  /** Counts Codex skills/changed notifications on this device (04 4-15). */
  skillsRevision: z.number().int().nonnegative().default(0),
  compactions: z.array(compaction).default([]),
  /** Undo file changes results on this device (04 4-14). */
  fileRestores: z.array(localFileRestore).default([]),
  ownerId: z.string().optional(),
  rootSynced: z.boolean().optional(),
  pendingReplyIds: z.array(z.string()).default([]),
  sync: z
    .object({ state: z.string(), reason: z.string().optional() })
    .optional(),
  thread: z.object({
    id: z.string(),
    imported: z.boolean().optional(),
    kind: z.enum(["main", "side"]).optional(),
    body: z.string(),
    harness,
    connectionId: z.string(),
    channelId: z.string(),
    createdAt: z.string().optional(),
    parentThreadId: z.string().nullish(),
    channelDisplay: conversationChannel
      .pick({ name: true, type: true, folderPath: true })
      .optional(),
    model: z.string().nullable(),
    projectId: z.string().nullish(),
    visibility: z.enum(["private", "public"]).optional(),
  }),
  approvals: z
    .array(
      z.object({
        id: z.string(),
        target: z.string(),
        decisions: z.array(z.enum(["allow", "deny", "session"])).optional(),
        turnScoped: z.boolean().optional(),
      }),
    )
    .default([]),
  history: z
    .array(
      z.object({
        role: z.string(),
        metadata: z.object({
          thread_id: z.string(),
          parent_id: z.string().nullish(),
          author: z.string().optional(),
          agent: z.string().nullish(),
          kind: z.string().optional(),
          posted_at: z.string().optional(),
          visibility: z.enum(["private", "public"]).optional(),
        }),
        content: z.array(z.object({ text: z.string() })),
      }),
    )
    .default([]),
  runs: z.array(runInputs),
  requests: z.array(nativeRequest).default([]),
});
export type LocalAgentDetail = z.output<typeof localAgentDetail>;

export function useLocalAgentDetail(p: Access, threadId?: string) {
  return useQuery({
    queryKey: [...key(p), "agent-detail", threadId],
    queryFn: async ({ client, queryKey }) => {
      const detail = localAgentDetail.parse(
        await localCommand("local.agent.read", {
          threadId,
          expectedMemberId: p.session.member.id,
          expectedWorkspaceId: p.session.workspace.id,
        }),
      );
      const threadKey = [...key(p), "thread", threadId];
      if (
        detail.rootSynced &&
        detail.ownerId === p.session.member.id &&
        detail.thread.id === threadId &&
        detail.sync?.state !== "rejected" &&
        client.getQueryData<LocalAgentDetail>(queryKey)?.rootSynced === false &&
        !client.getQueryData(threadKey)
      ) {
        // Resolve the pre-sync lookup before retiring the local root and its composer.
        await client.refetchQueries(
          { queryKey: threadKey, exact: true, type: "active" },
          { cancelRefetch: false },
        );
      }
      return detail;
    },
    enabled: !!threadId && hasLocalRuntime(),
    networkMode: "always",
    retry: false,
    refetchInterval: (query) => (query.state.error ? false : 900),
  });
}

async function readJournal(
  read: (after: number) => Promise<z.output<typeof localRunJournal>>,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let page = passiveJournal(await read(0));
    const runId = page.run?.runId;
    const items = new Map(page.items.map((row) => [row.entry.seq, row]));
    while (page.run && page.hasMore) {
      const after = page.nextCursor;
      page = passiveJournal(await read(after));
      if (page.run?.runId !== runId) break;
      for (const row of page.items) items.set(row.entry.seq, row);
      if (page.hasMore && page.nextCursor <= after)
        throw Error("The work log could not be loaded.");
    }
    if (page.run?.runId === runId)
      return {
        ...page,
        items: page.run?.logsVisible
          ? [...items.values()].sort((a, b) => a.entry.seq - b.entry.seq)
          : [],
      };
  }
  throw Error("The work log could not be loaded.");
}

export function useLocalAgentJournals(p: Access, detail?: LocalAgentDetail) {
  const runs = detail?.runs ?? [];
  const threadId = detail?.thread.id;
  return useQueries({
    queries: runs.flatMap((row) => {
      const answerId = row.answerId;
      if (!threadId || !answerId) return [];
      return [
        {
          queryKey: [
            ...key(p),
            "local-agent-run",
            threadId,
            answerId,
            row.id,
            detail?.thread.connectionId,
          ],
          queryFn: () =>
            readJournal(async (after) =>
              localRunJournal.parse(
                await localCommand("local.agent.getRun", {
                  threadId,
                  answerId,
                  after,
                  expectedWorkspaceId: p.session.workspace.id,
                  expectedMemberId: p.session.member.id,
                }),
              ),
            ),
          retry: false,
          networkMode: "always",
          refetchInterval: (query: { state: { data?: RunJournal } }) =>
            agentActive(row.state) || agentActive(query.state.data?.run?.state)
              ? 900
              : false,
        },
      ];
    }),
  });
}

export function useAgentJournals(p: Access, answerIds: readonly string[]) {
  return useQueries({
    queries: answerIds.map((answerId) => ({
      queryKey: [...key(p), "agent-run", answerId],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        readJournal((after) =>
          p.command(agentRunCommands.get, { answerId, after }, signal),
        ),
      retry: false,
    })),
  });
}
