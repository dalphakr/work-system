import { Button } from "@work-system/ui/components/ui/button";
import {
  CodeBlock,
  CodeBlockContent,
} from "@work-system/ui/components/ui/code-block";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@work-system/ui/components/ui/trace";
import { cn } from "@work-system/ui/lib/utils";
import {
  type AgentChangedFile,
  AgentChangeSummary,
  type AgentDiffControls,
} from "@work-system/ui/patterns/agent/agent-file-diff";
import {
  AgentTodoList,
  type AgentTodoStep,
} from "@work-system/ui/patterns/agent/extended-work";
import {
  currentWorkLabel,
  WorkLog,
  type WorkLogItem,
} from "@work-system/ui/patterns/agent/work-log";
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  RotateCwIcon,
  SquareIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import * as React from "react";
import { DescribedTooltip } from "./described-tooltip";

import { ThreadBody } from "./thread-body";
import {
  NotSyncedMark,
  ThreadAvatar,
  type ThreadSize,
  ThreadStatusBadge,
  threadPaddingX,
} from "./thread-parts";

/** A step of the Agent's work, shown inside the collapsed trace. */
export type AgentStep =
  | {
      type: "command";
      /** For example `Ran node --version`. */
      title: string;
      /** Terminal output. Makes the step expandable. */
      output?: string;
      /** The output starts expanded. */
      defaultOpen?: boolean;
    }
  | {
      type: "source";
      /** For example `Read the installation guide`. */
      title: string;
      /** For example `1 source`. */
      description?: string;
      href?: string;
    };

/** States of an Agent run (v0.1 04 rule 3-4). */
export type AgentRunStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_input"
  | "completed"
  | "interrupted"
  | "failed";

export interface AgentReplyProps extends AgentDiffControls {
  size?: ThreadSize;
  status: AgentRunStatus;
  /** Elapsed time from formatRunDuration (patterns/agent), for example `1m 44s`. */
  duration: string;
  /**
   * The avatar's Tooltip, `{Agent name} · {owner name} · {finished time}` (04 3-3).
   * Leave the time out while the run is unfinished.
   */
  avatarTooltip?: string;
  /** Show on private replies inside a public thread (01 T-08). */
  showPrivateBadge?: boolean;
  /**
   * The reply is saved on this device only (04 13-4). The cloud-off mark
   * follows the status line, since the reply's time is in the avatar's Tooltip.
   */
  notSynced?: boolean;
  /** Stable ID of this run attempt. A retry can reuse the same thread reply. */
  runId?: string;
  /** Ordered snapshots keyed by stable item IDs. Include request items for pending cards and their records. */
  items?: readonly WorkLogItem[];
  /** Current activity when using a pre-rendered workLog. */
  activity?: string;
  /** Latest turn/plan/updated or TodoWrite snapshot. Stays visible when the live log is folded. */
  tasks?: readonly AgentTodoStep[];
  /** Latest completed Codex plan awaiting a new turn. For a blocking harness request, pass a request item instead. */
  planReview?: React.ReactNode;
  /** A queued run was removed before its process started (04 §3-4). */
  canceledBeforeStart?: boolean;
  /** Name of the device running this turn when viewed from another device. */
  deviceName?: string;
  /** Aggregate turn diff from the harness. Without it the latest available change for each path is shown. */
  changedFiles?: readonly AgentChangedFile[];
  /** File restore explanation supplied by the device that ran this turn (04 §4-14). */
  restoreUnavailableReason?: string;
  onOpenChanges?: () => void;
  /** Opens the restore preview of the run's files on the device that ran it (04 §4-14). */
  onUndoFileChanges?: () => void;
  /** When the run's files were restored, shown as Files restored · {time}. */
  restoredAt?: string;
  /** The WorkLog of the run (patterns/agent). Leave it and `steps` out when the log isn't shared, and the status line can't open. */
  workLog?: React.ReactNode;
  /** The trace lines of the reference screens. `workLog` takes their place when given. */
  steps?: AgentStep[];
  /** Override the automatic disclosure until the member chooses a state. */
  defaultOpen?: boolean;
  /** A controlled disclosure lets the composer reveal a request before scrolling to it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Legacy single request. It follows the latest work item while waiting. */
  approval?: React.ReactNode;
  /** The error sentence of a failed run, under the status line (04 rule 6-2). */
  error?: string;
  /**
   * Stop for a queued, running, or waiting run (04 rule 6-1). Leave it out on
   * the owner's other devices (04 rule 3-12).
   */
  onStop?: () => void;
  /** Retry for an interrupted or failed run (04 rule 6-3). Leave it out on other devices. */
  onRetry?: () => void;
  /** Rendered Markdown answer. Empty until the Agent writes. */
  children?: React.ReactNode;
  attachments?: React.ReactNode;
  /** Usually ThreadActions. Hidden until the run ends. */
  actions?: React.ReactNode;
  selected?: boolean;
  className?: string;
}

/** The status line by run state (04 rule 3-4). */
function statusLine(status: AgentRunStatus, duration: string) {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return `Working for ${duration}`;
    case "waiting_approval":
      return "Waiting for approval";
    case "waiting_input":
      return "Waiting for your answer";
    case "completed":
      return `Worked for ${duration}`;
    case "interrupted":
      return `Stopped after ${duration}`;
    case "failed":
      return `Failed after ${duration}`;
  }
}

const unfinished: ReadonlyArray<AgentRunStatus> = [
  "queued",
  "running",
  "waiting_approval",
  "waiting_input",
];

const agent = { name: "Agent", isAgent: true };

/**
 * The local Agent's answer in a thread (04 AI 스레드와 Agent 답글). The work
 * log is folded into the status line, such as `Worked for 1m 44s`, followed
 * by the approval card or error and the answer.
 */
export function AgentReply(props: AgentReplyProps) {
  return <AgentReplyContent key={props.runId} {...props} />;
}

function AgentReplyContent({
  size = "standard",
  status,
  duration,
  avatarTooltip,
  showPrivateBadge,
  notSynced = false,
  items,
  activity,
  canceledBeforeStart,
  tasks,
  planReview,
  changedFiles,
  restoreUnavailableReason,
  view,
  onViewChange,
  onOpenFile,
  onOpenChanges,
  onUndoFileChanges,
  restoredAt,
  deviceName,
  workLog,
  steps = [],
  defaultOpen,
  open,
  onOpenChange,
  approval,
  error,
  onStop,
  onRetry,
  children,
  attachments,
  actions,
  selected = false,
  className,
}: AgentReplyProps) {
  const isUnfinished = unfinished.includes(status);
  const waiting = status === "waiting_approval" || status === "waiting_input";
  const [userOpen, setUserOpen] = React.useState<boolean | undefined>(
    defaultOpen,
  );
  const expanded = open ?? userOpen ?? (status === "running" || waiting);
  const liveLabel =
    status === "running"
      ? (activity ?? (items && currentWorkLabel(items, expanded)))
      : undefined;
  const label =
    status === "interrupted" && canceledBeforeStart
      ? "Canceled before start"
      : statusLine(status, duration);
  const summaryFiles = React.useMemo(() => {
    if (isUnfinished) return [];
    if (changedFiles) return changedFiles;
    const files = new Map<string, AgentChangedFile>();
    for (const item of items ?? []) {
      if (item.type === "file-change")
        for (const file of item.files) files.set(file.path, file);
    }
    return Array.from(files.values());
  }, [isUnfinished, changedFiles, items]);
  const taskList = tasks?.length ? <AgentTodoList steps={tasks} /> : null;
  const canRetry = status === "interrupted" || status === "failed";
  const title = (
    <TraceLine className={cn((waiting || canRetry) && "text-foreground")}>
      {status === "running" ? (
        <TraceIcon>
          <Spinner />
        </TraceIcon>
      ) : null}
      <TraceTitle className="max-w-full shrink-0">{label}</TraceTitle>
      {showPrivateBadge && <ThreadStatusBadge status="private" />}
      {notSynced && <NotSyncedMark />}
      {liveLabel && (
        <TraceDescription
          title={liveLabel}
          className="min-w-0 shrink truncate text-muted-foreground"
        >
          {liveLabel}
        </TraceDescription>
      )}
      {deviceName && isUnfinished && (
        <TraceDescription className="min-w-0 shrink truncate text-muted-foreground">
          on {deviceName}
        </TraceDescription>
      )}
    </TraceLine>
  );
  let log: React.ReactNode = null;
  if (items && (items.length > 0 || isUnfinished)) {
    log = (
      <WorkLog
        items={items}
        view={view}
        onViewChange={onViewChange}
        onOpenFile={onOpenFile}
      />
    );
  } else if (workLog) {
    log = workLog;
  } else if (steps.length > 0) {
    // Figma draws the nested Trace - Nova 500 wide (319:23024).
    log = (
      <Trace className="max-w-125">
        {steps.map((step) => (
          <AgentStepLine key={step.title} step={step} />
        ))}
      </Trace>
    );
  }

  return (
    <article
      data-slot="agent-reply"
      data-status={status}
      data-selected={selected || undefined}
      className={cn(
        "flex items-start gap-2.5 py-4",
        threadPaddingX[size],
        selected && "bg-muted/50",
        className,
      )}
    >
      <DescribedTooltip title={avatarTooltip}>
        <ThreadAvatar person={agent} size={size} />
      </DescribedTooltip>
      <div
        data-slot="agent-reply-content"
        className="flex max-w-300 min-w-0 flex-1 flex-col"
      >
        <div
          data-slot="agent-reply-body"
          className="flex flex-col gap-3 pt-1.5"
        >
          <div
            data-slot="agent-reply-status"
            className="flex min-w-0 items-start gap-2"
          >
            <Trace className="min-w-0 flex-1">
              {log || (!isUnfinished && taskList) || (waiting && approval) ? (
                <TraceCollapsible
                  open={expanded}
                  onOpenChange={(next) => {
                    setUserOpen(next);
                    onOpenChange?.(next);
                  }}
                >
                  <TraceCollapsibleTrigger>{title}</TraceCollapsibleTrigger>
                  {isUnfinished && taskList && (
                    <div className="mt-2">{taskList}</div>
                  )}
                  <TraceCollapsibleContent keepMounted>
                    {!isUnfinished && taskList && (
                      <div className="mb-2">{taskList}</div>
                    )}
                    {log}
                    {waiting && approval && (
                      <div className={log ? "mt-2" : undefined}>{approval}</div>
                    )}
                  </TraceCollapsibleContent>
                </TraceCollapsible>
              ) : (
                <>
                  {title}
                  {isUnfinished && taskList}
                </>
              )}
            </Trace>
            {isUnfinished && onStop ? (
              <Button variant="outline" size="xs" onClick={onStop}>
                {status === "queued" ? (
                  <XIcon aria-hidden />
                ) : (
                  <SquareIcon aria-hidden />
                )}
                {status === "queued" ? "Remove from queue" : "Stop"}
              </Button>
            ) : null}
            {canRetry && onRetry ? (
              <Button variant="outline" size="xs" onClick={onRetry}>
                <RotateCwIcon />
                Retry
              </Button>
            ) : null}
          </div>
          {status === "failed" && error ? (
            <p
              data-slot="agent-reply-error"
              role="alert"
              className="text-paragraph-small text-destructive"
            >
              {error}
            </p>
          ) : null}
          {children ? <ThreadBody>{children}</ThreadBody> : null}
          {status === "completed" && planReview}
          {!isUnfinished && (
            <AgentChangeSummary
              files={summaryFiles}
              restoreUnavailableReason={restoreUnavailableReason}
              onOpenFile={onOpenFile}
              onOpenChanges={onOpenChanges}
              onUndoFileChanges={onUndoFileChanges}
              restoredAt={restoredAt}
            />
          )}
        </div>
        {attachments ? (
          <div
            data-slot="agent-reply-attachments"
            className="flex flex-col pt-4"
          >
            {attachments}
          </div>
        ) : null}
        {actions && !isUnfinished ? (
          <div data-slot="agent-reply-actions" className="pt-4">
            {actions}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function AgentStepLine({ step }: { step: AgentStep }) {
  if (step.type === "source") {
    const line = (
      <TraceLine>
        <TraceIcon>
          <BookOpenIcon />
        </TraceIcon>
        <TraceTitle>{step.title}</TraceTitle>
        {step.description ? (
          <TraceDescription>{step.description}</TraceDescription>
        ) : null}
        <TraceIcon>
          <ArrowUpRightIcon />
        </TraceIcon>
      </TraceLine>
    );
    return step.href ? (
      <a href={step.href} target="_blank" rel="noreferrer">
        {line}
      </a>
    ) : (
      line
    );
  }

  const line = (
    <TraceLine>
      <TraceIcon>
        <TerminalIcon />
      </TraceIcon>
      <TraceTitle>{step.title}</TraceTitle>
    </TraceLine>
  );

  if (!step.output) {
    return line;
  }

  return (
    <TraceCollapsible defaultOpen={step.defaultOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <CodeBlock size="sm" className="text-muted-foreground">
          <CodeBlockContent>{step.output}</CodeBlockContent>
        </CodeBlock>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}
