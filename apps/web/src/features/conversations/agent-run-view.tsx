import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownView } from "@work-system/markdown";
import { relativeFilePath } from "@work-system/protocol/projects";
import {
  formatExactDateTime,
  formatTime,
} from "@work-system/ui/lib/date-time.ts";
import {
  formatRunDuration,
  PlanRequestCard,
  type PlanRequestDecision,
} from "@work-system/ui/patterns/agent/index";
import type { ComposerAgentRun } from "@work-system/ui/patterns/composer/composer-agent-run";
import { AgentReply } from "@work-system/ui/patterns/thread/index";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { createUuid } from "../../uuid";
import { useDiffView } from "../account/diff-view";
import { localCommand } from "../local/client";
import { fileLoc } from "../local/file-data";
import { harnessNames } from "../local/harness";
import { InstalledAppIcon } from "../plugins/installed-app-icon";
import { useRunRowLog } from "./agent-row-log";
import {
  changedFile,
  compactionLogItems,
  isInput,
  nativeResult,
  type RequestSender,
  RunRequestCard,
  workLogItems,
} from "./agent-run-cards";
import { AgentRunContext, type ContextReader } from "./agent-run-context-entry";
import {
  agentActive,
  type LocalAgentDetail,
  type LocalCompaction,
  type LocalFileRestore,
  localFileRestore,
  type NativeRequest,
  type RunJournal,
  type RunRecord,
  type RunSnapshot,
  requestFileChanges,
} from "./agent-run-data";
import { runSummaryFiles } from "./agent-run-files";
import { useRunImages } from "./agent-run-images";
import {
  fileRestoreLogItems,
  RunFileRestoreDialog,
  restorePreview as restorePreviewResult,
} from "./agent-run-restore";
import { runTodos } from "./agent-run-todos";
import { useChannels, usePeople } from "./data";

export type AgentRunView = {
  run: RunSnapshot;
  items: readonly RunRecord[];
  own: boolean;
  contextOnOtherDevice?: boolean;
  local?: {
    contextOwner?: {
      memberId: string;
      channelId: string;
      connectionId: string;
    };
    send: (
      requestId: NativeRequest["requestId"],
      responseId: string,
      result: Record<string, unknown>,
      feedback?: string,
    ) => ReturnType<RequestSender>;
    pending: readonly NativeRequest[];
    retryFeedback: (responseId: string) => ReturnType<RequestSender>;
    stop?: () => void;
    retry?: (requestId: string) => Promise<void>;
    /** Compact context requests made after this run on this device. */
    compactions: readonly LocalCompaction[];
    /** Undo file changes results for this run on this device (04 4-14). */
    fileRestores: readonly LocalFileRestore[];
  };
};
type ViewProps = Pick<
  ScreenProps,
  "session" | "command" | "navigate" | "focused"
>;

export function localAgentRuns(
  detail: LocalAgentDetail,
  journals: readonly {
    data?: RunJournal;
    isSuccess?: boolean;
    refetch: () => Promise<unknown>;
  }[],
  refresh: () => Promise<unknown>,
  session: ScreenProps["session"],
  reportError: (message: string) => void,
): AgentRunView[] {
  const current = detail.runs.at(-1);
  return journals.flatMap((query) => {
    const run = query.data?.run;
    if (
      !run ||
      run.threadId !== detail.thread.id ||
      !detail.runs.some(
        (row) => row.id === run.runId && row.answerId === run.answerId,
      )
    )
      return [];
    const commandContext = {
      threadId: detail.thread.id,
      runId: run.runId,
      expectedMemberId: session.member.id,
    };
    async function update(
      operation: Promise<unknown>,
    ): ReturnType<RequestSender> {
      const result = await operation;
      void Promise.allSettled([refresh(), query.refetch()]);
      if (
        typeof result === "object" &&
        result &&
        "feedback" in result &&
        (result.feedback === "failed" || result.feedback === "sent")
      )
        return { feedbackDelivery: result.feedback };
    }
    return [
      {
        run,
        items: query.data?.items ?? [],
        own: true,
        local: {
          contextOwner:
            query.isSuccess &&
            detail.ownerId === session.member.id &&
            detail.sync?.state !== "rejected"
              ? {
                  memberId: detail.ownerId,
                  channelId: detail.thread.channelId,
                  connectionId: detail.thread.connectionId,
                }
              : undefined,
          compactions: detail.compactions.filter((c) => c.runId === run.runId),
          fileRestores: detail.fileRestores.filter(
            (r) => r.runId === run.runId,
          ),
          stop:
            agentActive(run.state) && run.state !== "queued"
              ? () =>
                  void update(
                    localCommand("local.agent.stop", commandContext),
                  ).catch((error: unknown) =>
                    reportError(
                      error instanceof Error
                        ? error.message
                        : "Couldn't stop this run.",
                    ),
                  )
              : undefined,
          retry:
            current?.id === run.runId &&
            current.settings &&
            (run.state === "failed" || run.state === "interrupted")
              ? async (requestId) => {
                  const result = z
                    .object({
                      threadId: z.literal(run.threadId),
                      runId: z.uuid(),
                      answerId: z.literal(run.answerId),
                      requestId: z.literal(requestId),
                    })
                    .parse(
                      await localCommand("local.agent.retry", {
                        ...commandContext,
                        answerId: run.answerId,
                        requestId,
                        expectedWorkspaceId: session.workspace.id,
                      }),
                    );
                  if (result.runId === run.runId)
                    throw Error("The Agent did not start a new run.");
                  await refresh();
                }
              : undefined,
          pending: detail.requests,
          send: (requestId, responseId, result, feedback) =>
            update(
              localCommand("local.agent.respond", {
                ...commandContext,
                requestId,
                responseId,
                result,
                feedback,
              }),
            ),
          retryFeedback: (responseId) =>
            update(
              localCommand("local.agent.retryFeedback", {
                ...commandContext,
                responseId,
              }),
            ),
        },
      },
    ];
  });
}

type CardLocation = {
  runId: string;
  requestId: string;
  kind: "approval" | "question";
};
const cardKey = ({ runId, requestId }: CardLocation) =>
  JSON.stringify([runId, requestId]);
function cardElement(root: HTMLElement, target: CardLocation) {
  return root.querySelector<HTMLElement>(
    `[data-agent-run="${CSS.escape(target.runId)}"] [data-request-id="${CSS.escape(target.requestId)}"]`,
  );
}

export function useAgentRunPane(
  root: RefObject<HTMLElement | null>,
  views: readonly AgentRunView[],
) {
  const contextReader = useRef<AbortController | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [inView, setInView] = useState<ReadonlySet<string>>(() => new Set());
  const [reveal, setReveal] = useState<CardLocation>();
  const pending = views.flatMap(({ run, items }) =>
    items.flatMap(({ entry, resolution }) => {
      if (entry.kind !== "request" || resolution?.status !== "pending")
        return [];
      const kind: CardLocation["kind"] = isInput(entry.request.kind)
        ? "question"
        : "approval";
      return [{ runId: run.runId, requestId: entry.request.id, kind }];
    }),
  );
  const pendingKey = JSON.stringify(pending);
  useEffect(() => {
    const pane = root.current;
    if (!pane || !("IntersectionObserver" in window)) return;
    const entries: CardLocation[] = JSON.parse(pendingKey);
    const found = new Map<HTMLElement, string>();
    const visible = new Set<string>();
    const update = () =>
      setInView((previous) =>
        previous.size === visible.size &&
        [...previous].every((id) => visible.has(id))
          ? previous
          : new Set(visible),
      );
    const observer = new IntersectionObserver(
      (records) => {
        for (const record of records) {
          if (!(record.target instanceof HTMLElement)) continue;
          const id = found.get(record.target);
          if (!id) continue;
          if (record.isIntersecting && record.intersectionRatio > 0)
            visible.add(id);
          else visible.delete(id);
        }
        update();
      },
      { root: pane },
    );
    function scan() {
      if (!pane) return;
      for (const [element, id] of found) {
        if (pane.contains(element)) continue;
        observer.unobserve(element);
        found.delete(element);
        visible.delete(id);
      }
      for (const target of entries) {
        const element = cardElement(pane, target);
        if (!element || found.has(element)) continue;
        found.set(element, cardKey(target));
        observer.observe(element);
      }
      update();
    }
    const changes = new MutationObserver(scan);
    changes.observe(pane, { childList: true, subtree: true });
    scan();
    return () => {
      observer.disconnect();
      changes.disconnect();
    };
  }, [root, pendingKey]);

  useEffect(() => {
    const pane = root.current;
    if (!reveal || !pane) return;
    const focus = () => {
      const card = cardElement(pane, reveal);
      if (!card) return false;
      card.scrollIntoView({ block: "nearest" });
      card.focus({ preventScroll: true });
      setReveal(undefined);
      return true;
    };
    const frame = requestAnimationFrame(focus);
    const changes = new MutationObserver(focus);
    changes.observe(pane, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      changes.disconnect();
    };
  }, [root, reveal]);

  const active = views.findLast(
    ({ run }) => run.state !== "queued" && agentActive(run.state),
  );
  const state = active?.run.state;
  const composer: ComposerAgentRun | undefined =
    active &&
    (state === "running" ||
      state === "queued" ||
      state === "waiting_approval" ||
      state === "waiting_input")
      ? {
          state: state === "queued" ? "running" : state,
          deviceName:
            active.own && !active.local ? active.run.deviceName : undefined,
          onStop: active.local?.stop,
          requests: {
            pending: pending.map((item) => ({
              requestId: item.requestId,
              kind: item.kind,
              inView: inView.has(cardKey(item)),
            })),
            onReveal: (requestId) => {
              const item =
                pending.find(
                  (r) => r.requestId === requestId && !inView.has(cardKey(r)),
                ) ??
                pending.find((r) => !inView.has(cardKey(r))) ??
                pending.find((r) => r.requestId === requestId);
              if (!item) return;
              setOpen((previous) => ({ ...previous, [item.runId]: true }));
              setReveal(item);
            },
          },
        }
      : undefined;
  return {
    composer,
    contextReader,
    open,
    onOpenChange: (runId: string, value: boolean) => {
      if (value) contextReader.current?.abort();
      setOpen((previous) => ({ ...previous, [runId]: value }));
    },
  };
}

/** Formats the Agent reply avatar Tooltip as `{Agent} · {Owner} · {Ended time}` (04 3-3). */
export function agentReplyAvatarTooltip({
  agentName,
  harness,
  ownerName,
  finishedAt,
}: {
  agentName?: string | null;
  harness: RunSnapshot["harness"];
  ownerName?: string | null;
  finishedAt?: string | null;
}): string {
  const agent =
    agentName?.trim() ||
    (harness === "claude" ? "Claude" : harnessNames[harness]);
  const owner = ownerName?.trim() || undefined;
  const ended = finishedAt ? formatExactDateTime(finishedAt) : undefined;
  return [agent, owner, ended].filter(Boolean).join(" · ");
}

export function AgentRunReply({
  p,
  view,
  contextReader,
  contextVisible,
  source,
  bodyLink,
  size,
  projectId,
  open,
  onOpenChange,
  children,
  actions,
  attachments,
  inline,
  showPrivateBadge,
  notSynced,
  agentName,
  ownerName,
}: {
  p: ViewProps;
  view: AgentRunView;
  contextReader: ContextReader;
  contextVisible: boolean;
  source: string;
  bodyLink?: ReactNode;
  size?: ThreadSize;
  projectId?: string | null;
  open?: boolean;
  onOpenChange: (open: boolean) => void;
  children?: ReactNode;
  actions?: ReactNode;
  attachments?: ReactNode;
  inline?: boolean;
  showPrivateBadge?: boolean;
  /** The answer is saved on this device only (04 13-4). */
  notSynced?: boolean;
  agentName?: string | null;
  ownerName?: string | null;
}) {
  const diff = useDiffView(p);
  const people = usePeople(p);
  const channels = useChannels(p);
  const client = useQueryClient();
  const { run, items, local } = view;
  const canceledBeforeStart =
    run.state === "interrupted" && run.durationMs === 0 && items.length === 0;
  // 04 3-4: update Working for {duration} every second while running.
  const [tick, setTick] = useState(0);
  const tickBase = useRef({
    runId: run.runId,
    durationMs: run.durationMs,
    at: Date.now(),
  });
  if (
    tickBase.current.runId !== run.runId ||
    tickBase.current.durationMs !== run.durationMs
  ) {
    tickBase.current = {
      runId: run.runId,
      durationMs: run.durationMs,
      at: Date.now(),
    };
  }
  useEffect(() => {
    if (run.state !== "running") return;
    const timer = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [run.state]);
  const liveDurationMs =
    run.state === "running"
      ? run.durationMs +
        Math.max(0, Date.now() - tickBase.current.at + tick * 0)
      : run.durationMs;
  const planState = useQuery({
    queryKey: [
      "local-agent-plan",
      p.session.workspace.id,
      p.session.member.id,
      run.threadId,
      run.runId,
    ],
    enabled: !!local && run.logsVisible && run.state === "completed",
    networkMode: "always",
    retry: false,
    queryFn: async () =>
      z
        .object({
          plan: z
            .object({
              itemId: z.string(),
              revision: z.number().int().positive(),
              text: z.string(),
              complete: z.boolean(),
              canReview: z.boolean(),
              decision: z
                .object({
                  action: z.enum(["implement", "continue"]),
                  feedback: z.string(),
                  nextRunId: z.string(),
                })
                .nullable(),
            })
            .nullable(),
        })
        .parse(
          await localCommand("local.agent.getPlan", {
            threadId: run.threadId,
            runId: run.runId,
            expectedMemberId: p.session.member.id,
          }),
        ),
  });
  const [planSubmitting, setPlanSubmitting] = useState(false);
  const [planError, setPlanError] = useState("");
  async function reviewPlan(decision: PlanRequestDecision) {
    const currentPlan = planState.data?.plan;
    if (!currentPlan || planSubmitting) return;
    setPlanSubmitting(true);
    setPlanError("");
    try {
      await localCommand("local.agent.reviewPlan", {
        threadId: run.threadId,
        runId: run.runId,
        itemId: currentPlan.itemId,
        revision: currentPlan.revision,
        requestId: createUuid(),
        action: decision.action === "start" ? "implement" : "continue",
        feedback: decision.action === "continue" ? decision.feedback : "",
        expectedMemberId: p.session.member.id,
        expectedWorkspaceId: p.session.workspace.id,
      });
      await Promise.allSettled([
        planState.refetch(),
        client.invalidateQueries({ queryKey: ["local-agent"] }),
      ]);
    } catch (error) {
      setPlanError(
        error instanceof Error ? error.message : "Couldn't send your response.",
      );
    } finally {
      setPlanSubmitting(false);
    }
  }
  const activePlan = planState.data?.plan;
  const planReviewNode = activePlan?.text.trim() ? (
    <PlanRequestCard
      id={`plan-${run.runId}-${activePlan.itemId}`}
      version={activePlan.revision}
      isLatest={activePlan.canReview}
      status={activePlan.decision ? "answered" : "pending"}
      resolution={activePlan.decision ? "Answered" : undefined}
      sending={planSubmitting}
      sendError={planError || undefined}
      record={
        activePlan.decision && (
          <div className="text-sm">
            <p className="font-medium">
              {activePlan.decision.action === "implement"
                ? "Started implementation"
                : "Continued planning"}
            </p>
            {activePlan.decision.action !== "implement" &&
              activePlan.decision.feedback && (
                <p className="whitespace-pre-wrap wrap-anywhere">
                  {activePlan.decision.feedback}
                </p>
              )}
          </div>
        )
      }
      onDecide={activePlan.canReview ? (d) => void reviewPlan(d) : undefined}
    >
      <MarkdownView source={activePlan.text} />
    </PlanRequestCard>
  ) : undefined;
  const summaryFiles = runSummaryFiles(items);
  // Claude Code and Work System runs keep file checkpoints without a project too (04 4-14).
  // A reply that changed no files has nothing to undo, so it skips the preview and its reason.
  const canPreviewRestore =
    !!local &&
    (!!projectId || run.harness !== "codex") &&
    run.logsVisible &&
    run.state === "completed" &&
    summaryFiles.length > 0;
  const restorePreview = useQuery({
    queryKey: [
      "local-agent-restore",
      p.session.workspace.id,
      p.session.member.id,
      run.threadId,
      run.runId,
      run.answerId,
    ],
    enabled: canPreviewRestore,
    networkMode: "always",
    retry: false,
    staleTime: Infinity,
    queryFn: async () =>
      restorePreviewResult.parse(
        await localCommand("local.agent.previewRestore", {
          threadId: run.threadId,
          runId: run.runId,
          answerId: run.answerId,
          expectedMemberId: p.session.member.id,
          expectedWorkspaceId: p.session.workspace.id,
        }),
      ),
  });
  const [restoreOpen, setRestoreOpen] = useState(false);
  async function restoreFiles(requestId: string, version: string) {
    try {
      return localFileRestore.parse(
        await localCommand("local.agent.restoreFiles", {
          threadId: run.threadId,
          runId: run.runId,
          answerId: run.answerId,
          requestId,
          version,
          expectedMemberId: p.session.member.id,
          expectedWorkspaceId: p.session.workspace.id,
        }),
      );
    } finally {
      await Promise.allSettled([
        restorePreview.refetch(),
        client.invalidateQueries({ queryKey: ["local-agent"] }),
      ]);
    }
  }
  const images = useRunImages(p, run.runId, items, !!local);
  const retryAttempt = useRef<{ id: string; pending: boolean } | null>(null);
  const [retryError, setRetryError] = useState("");
  async function retry() {
    if (!local?.retry || retryAttempt.current?.pending) return;
    const id = retryAttempt.current?.id ?? createUuid();
    retryAttempt.current = { id, pending: true };
    setRetryError("");
    try {
      await local.retry(id);
    } catch (error) {
      retryAttempt.current = { id, pending: false };
      setRetryError(
        error instanceof Error ? error.message : "Couldn't retry this run.",
      );
    }
  }
  const otherDevice = view.own && !local ? run.deviceName : undefined;
  const onOpenFile = projectId
    ? (path: string) => {
        const relative = relativeFilePath.safeParse(path);
        if (relative.success) {
          p.navigate(fileLoc(projectId, relative.data), { element: "file" });
        }
      }
    : undefined;
  const diffProps = { view: diff.view, onViewChange: diff.setView, onOpenFile };
  const filesFor = requestFileChanges(items);
  const work = workLogItems(
    items,
    (request) => {
      const native = local?.pending.find(
        (item) =>
          item.requestId === request.entry.nativeRequestId &&
          item.method === request.entry.method,
      );
      const send: RequestSender | undefined =
        local && native
          ? (_requestId, responseId, input) => {
              const result = nativeResult(request.entry.request, native, input);
              const feedback =
                input.type === "approval" ? input.decision.feedback : undefined;
              return local.send(native.requestId, responseId, result, feedback);
            }
          : undefined;
      return (
        <RunRequestCard
          {...diffProps}
          key={request.entry.request.id}
          id={request.entry.request.id}
          row={request}
          request={request.entry.request}
          files={filesFor(request.entry)}
          method={request.entry.method}
          deviceName={otherDevice}
          people={people.data?.members}
          channels={channels.data}
          send={send}
          retryFeedback={local?.retryFeedback}
          pluginIcon={(pluginId) => (
            <InstalledAppIcon pluginId={pluginId} session={p.session} />
          )}
        />
      );
    },
    run.deviceName,
    !!local,
    images,
    (row) => (
      <AgentRunContext
        p={p}
        row={row}
        run={run}
        reader={contextReader}
        visible={contextVisible && open === true}
        owner={view.own && contextVisible ? local?.contextOwner : undefined}
        elsewhere={view.contextOnOtherDevice ? otherDevice : undefined}
      />
    ),
  );
  const rowLog = useRunRowLog(p, run, view.own && !!local);
  const workLog = [
    ...work,
    ...rowLog,
    ...compactionLogItems(local?.compactions ?? []),
    ...fileRestoreLogItems(local?.fileRestores ?? []),
  ];
  const openChanges =
    local && projectId && run.logsVisible
      ? () =>
          p.navigate({
            kind: "project-change-diff",
            id: JSON.stringify({
              threadId: run.threadId,
              runId: run.runId,
              answerId: run.answerId,
            }),
            title: "Local changes",
          })
      : undefined;
  const restorable =
    canPreviewRestore && restorePreview.data?.status === "available"
      ? restorePreview.data
      : undefined;
  const restored = local?.fileRestores
    .filter((r) => r.state === "completed")
    .at(-1);
  return (
    <div
      className="[&_[data-slot=agent-reply-attachments]:empty]:hidden"
      data-agent-run={run.runId}
      data-agent-answer={run.answerId}
      data-thread-link={run.answerId}
    >
      <AgentReply
        {...diffProps}
        size={size}
        runId={run.runId}
        status={run.state}
        duration={formatRunDuration(liveDurationMs / 1000)}
        avatarTooltip={agentReplyAvatarTooltip({
          agentName,
          harness: run.harness,
          ownerName:
            ownerName ?? (view.own ? p.session.member.name : undefined),
          finishedAt: run.finishedAt,
        })}
        showPrivateBadge={showPrivateBadge}
        notSynced={notSynced}
        canceledBeforeStart={canceledBeforeStart}
        planReview={run.logsVisible ? planReviewNode : undefined}
        items={run.logsVisible ? workLog : undefined}
        tasks={run.logsVisible ? runTodos(items) : undefined}
        changedFiles={
          run.logsVisible
            ? summaryFiles.map((file) =>
                changedFile(file, agentActive(run.state)),
              )
            : undefined
        }
        restoreUnavailableReason={
          canPreviewRestore &&
          restorePreview.data?.status === "unavailable" &&
          restorePreview.data.reason !== "unsupported_harness" &&
          !restored
            ? restorePreview.data.message
            : undefined
        }
        onOpenChanges={openChanges}
        onUndoFileChanges={restorable ? () => setRestoreOpen(true) : undefined}
        restoredAt={restored ? formatTime(restored.finishedAt) : undefined}
        className={inline ? "p-0! [&>[data-slot=avatar]]:hidden" : undefined}
        open={open}
        onOpenChange={onOpenChange}
        deviceName={otherDevice}
        error={run.error ?? undefined}
        onStop={local?.stop}
        onRetry={local?.retry ? retry : undefined}
        actions={actions}
        attachments={attachments}
      >
        {/* Canceled queue entries persist the status as their answer. */}
        {canceledBeforeStart && source === "Canceled before start" ? (
          bodyLink
        ) : (
          <>
            {bodyLink}
            {children}
          </>
        )}
      </AgentReply>
      {restorable && (
        <RunFileRestoreDialog
          open={restoreOpen}
          onOpenChange={setRestoreOpen}
          preview={restorable}
          boundary={run.harness === "claude" ? "prompt" : "run"}
          restore={restoreFiles}
          onReviewAgain={() => restorePreview.refetch()}
          onViewChanges={openChanges}
        />
      )}
      {retryError && (
        <p role="alert" className="text-sm text-destructive">
          {retryError}
        </p>
      )}
    </div>
  );
}
