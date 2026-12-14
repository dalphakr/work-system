import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { formatExactDateTime, formatTime } from "@work-system/ui/lib/date-time";
import { cn } from "@work-system/ui/lib/utils";
import type { AgentRunStatus } from "@work-system/ui/patterns/thread/agent-reply";
import {
  AgentRunBadge,
  type PendingRequestCounts,
} from "@work-system/ui/patterns/thread/agent-run-badge";
import { DescribedTooltip } from "@work-system/ui/patterns/thread/described-tooltip";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { LoadErrorEmpty } from "@work-system/ui/screens/structured-data/structured-data-states";
import {
  ActivityIcon,
  CircleCheckIcon,
  CircleStopIcon,
  CircleXIcon,
  ClockIcon,
  MessageCircleQuestionMarkIcon,
  ShieldAlertIcon,
} from "lucide-react";
import type * as React from "react";
import {
  ItemSkeletons,
  RowList,
  ScreenBody,
  ScreenSection,
} from "./screen-parts";

/** The state of an Agent run (v0.1 04, rule 3-4). */
export type AgentRunState = AgentRunStatus;

export interface AgentRunRow {
  id: string;
  state: AgentRunState;
  /** The first line of the AI thread's body. */
  title: string;
  promptPreview?: string;
  startedAt?: string;
  /** The channel path, for example `Project A > # 잡담`. */
  location: string;
  agentName: string;
  /** Formatted with `formatRunDuration`, for example `1m 44s`. */
  duration: string;
  /** Outstanding approvals and questions, including nonblocking requests. */
  pendingRequests?: PendingRequestCounts;
  stopping?: boolean;
  /** Set only when another device owns the run. Omitted for this device. */
  otherDeviceName?: string;
}

export type AgentActivityContent =
  | { state: "loading" }
  | { state: "error"; onRetry: () => void }
  | {
      state: "ready";
      /** Queued, running, and waiting runs. */
      unfinished: ReadonlyArray<AgentRunRow>;
      /** The latest 50 finished runs, newest first. */
      recent: ReadonlyArray<AgentRunRow>;
    };

export interface AgentActivityScreenProps {
  size?: ThreadSize;
  /** Usually AgentsAppTabHeader. */
  header?: React.ReactNode;
  content: AgentActivityContent;
  /** Opens the AI thread of the run. */
  onOpenRun?: (runId: string) => void;
  onStop?: (runId: string) => void;
  className?: string;
}

const stateIcons: Record<AgentRunState, React.ReactNode> = {
  queued: <ClockIcon className="text-muted-foreground" />,
  running: <Spinner />,
  waiting_approval: <ShieldAlertIcon className="text-badge-amber-foreground" />,
  waiting_input: (
    <MessageCircleQuestionMarkIcon className="text-badge-blue-foreground" />
  ),
  completed: <CircleCheckIcon className="text-success-foreground" />,
  interrupted: <CircleStopIcon className="text-muted-foreground" />,
  failed: <CircleXIcon className="text-destructive" />,
};

const stateLabels: Record<AgentRunState, string> = {
  queued: "Queued",
  running: "Running",
  waiting_approval: "Waiting for approval",
  waiting_input: "Waiting for your answer",
  completed: "Completed",
  interrupted: "Stopped",
  failed: "Failed",
};

/**
 * The Activity screen of the AI Models & Agents app: the viewer's Agent runs, unfinished
 * ones first (v0.1 04, 화면). Figma has no design for it yet.
 */
export function AgentActivityScreen({
  size = "standard",
  header,
  content,
  onOpenRun,
  onStop,
  className,
}: AgentActivityScreenProps) {
  let body: React.ReactNode;
  if (content.state === "loading") {
    body = (
      <ScreenBody size={size}>
        <ItemSkeletons count={5} />
      </ScreenBody>
    );
  } else if (content.state === "error") {
    body = (
      <LoadErrorEmpty
        message="Couldn't load agent runs."
        onRetry={content.onRetry}
      />
    );
  } else if (content.unfinished.length + content.recent.length === 0) {
    body = (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ActivityIcon />
          </EmptyMedia>
          <EmptyTitle>No agent runs yet</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  } else {
    const rows = (runs: ReadonlyArray<AgentRunRow>) => (
      <RowList>
        {runs.map((run) => (
          <RunRow
            key={run.id}
            run={run}
            onOpen={() => onOpenRun?.(run.id)}
            onStop={() => onStop?.(run.id)}
          />
        ))}
      </RowList>
    );
    body = (
      <ScreenBody size={size}>
        {content.unfinished.length > 0 && (
          <ScreenSection title="In progress">
            {rows(content.unfinished)}
          </ScreenSection>
        )}
        {content.recent.length > 0 && (
          <ScreenSection title="Recent">{rows(content.recent)}</ScreenSection>
        )}
      </ScreenBody>
    );
  }

  return (
    <div
      data-slot="agent-activity-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      {body}
    </div>
  );
}

function RunRow({
  run,
  onOpen,
  onStop,
}: {
  run: AgentRunRow;
  onOpen: () => void;
  onStop: () => void;
}) {
  const finished =
    run.state === "completed" ||
    run.state === "interrupted" ||
    run.state === "failed";
  const otherDevice = !finished && run.otherDeviceName;
  const title = run.title || run.promptPreview || run.agentName;
  const started =
    !run.title && run.startedAt
      ? formatExactDateTime(run.startedAt)
      : undefined;
  return (
    <Item
      data-slot="agent-run"
      data-state={run.state}
      className="relative hover:bg-muted has-[button:focus-visible]:ring-3 has-[button:focus-visible]:ring-ring"
    >
      <ItemMedia variant="icon" role="img" aria-label={stateLabels[run.state]}>
        {stateIcons[run.state]}
      </ItemMedia>
      <ItemContent className="basis-48">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ItemTitle className="max-w-full line-clamp-none">
            <button
              type="button"
              className={cn(
                "min-w-0 text-left outline-none after:absolute after:inset-0",
                run.title ? "truncate" : "wrap-anywhere text-muted-foreground",
              )}
              onClick={onOpen}
            >
              {title}
            </button>
          </ItemTitle>
          <AgentRunBadge
            status={run.state}
            pending={run.pendingRequests}
            statusIconShown
          />
        </div>
        <ItemDescription
          className={
            otherDevice ? "line-clamp-none wrap-anywhere" : "line-clamp-1"
          }
        >
          {started && run.startedAt && (
            <>
              <DescribedTooltip title={started} focusable>
                <span className="relative">{formatTime(run.startedAt)}</span>
              </DescribedTooltip>
              {" · "}
            </>
          )}
          {run.state === "queued" && <>{stateLabels.queued} · </>}
          {run.location} · {run.agentName} · {run.duration}
          {otherDevice && ` on ${otherDevice}`}
        </ItemDescription>
      </ItemContent>
      {!finished && !otherDevice && (
        <ItemActions className="relative">
          <Button
            variant="outline"
            size="sm"
            aria-label={[run.stopping ? "Stopping…" : "Stop", title, started]
              .filter(Boolean)
              .join(" ")}
            onClick={onStop}
            aria-busy={run.stopping}
            disabled={run.stopping}
          >
            {run.stopping && <Spinner aria-hidden />}
            {run.stopping ? "Stopping…" : "Stop"}
          </Button>
        </ItemActions>
      )}
    </Item>
  );
}
