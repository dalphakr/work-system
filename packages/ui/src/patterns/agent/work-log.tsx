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
import { DescribedTooltip } from "@work-system/ui/patterns/thread/described-tooltip";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import {
  ArrowRightLeftIcon,
  BookOpenIcon,
  BrainIcon,
  CircleAlertIcon,
  ClockIcon,
  EllipsisIcon,
  FileDiffIcon,
  FolderSearchIcon,
  InfoIcon,
  ListCollapseIcon,
  PlugIcon,
  RotateCwIcon,
  ScanEyeIcon,
  ShieldCheckIcon,
  TerminalIcon,
  TriangleAlertIcon,
  WrenchIcon,
} from "lucide-react";
import * as React from "react";
import {
  type AgentChangedFile,
  type AgentDiffControls,
  AgentFileDiff,
  AgentLineChanges,
} from "./agent-file-diff";
import {
  AgentImageEntry,
  type AgentImageEntryProps,
  AgentSearchEntry,
  type AgentSearchEntryProps,
  AgentSubagentEntry,
  type AgentSubagentEntryProps,
} from "./extended-work";
import type { RequestStatus } from "./request-frame";
import {
  CommandDetails,
  DetailList,
  ToolCallDetails,
  WorkLogPayload,
} from "./work-log-details";

/** Supplied with a partial transcript, using the counts reported by the run device (04 §3-16). */
export interface WorkLogTruncation {
  device: string;
  originalLength: number;
  omittedLength: number;
  unit: "characters" | "lines" | "items";
}

interface WorkLogItemBase {
  /** Stable harness item ID, also used when a streamed item completes. */
  id: string;
  /** Formatted with `formatRunDuration`, for example `2s`. */
  duration?: string;
  defaultOpen?: boolean;
  /** The item is still receiving user-visible updates. */
  streaming?: boolean;
  truncated?: WorkLogTruncation;
}

export interface WorkLogContextItem extends WorkLogItemBase {
  type: "context";
  characters: number;
  channelContextUpdatedAt?: string;
  eventCount?: number;
  postIds: ReadonlyArray<string>;
  omitted?: ReadonlyArray<string>;
  /** The text handed over. Only the device that ran the Agent has it. */
  text?: string;
  /**
   * The server couldn't be reached, so the device built the Context from its local
   * conversation store and session cache (04 13-5). Shows `Offline` after the size.
   */
  offline?: boolean;
}

export interface WorkLogMessageItem extends WorkLogItemBase {
  type: "message";
  /** One intermediate message, already rendered as Markdown. The final answer goes in AgentReply. */
  content: React.ReactNode;
}

export interface WorkLogReasoningItem extends WorkLogItemBase {
  type: "reasoning";
  hidden?: false;
  /** Only the public summary emitted for the user. */
  summary: string;
  title?: string;
  /** Additional displayable text supplied by the harness. */
  details?: React.ReactNode;
}

export interface WorkLogHiddenReasoningItem extends WorkLogItemBase {
  type: "reasoning";
  hidden: true;
  title?: never;
  summary?: never;
  details?: never;
}

export interface WorkLogCommandItem extends WorkLogItemBase {
  type: "command";
  command: string;
  cwd?: string;
  /** Only set when the harness classifies the complete command as one of these operations. */
  action?: "read" | "search" | "list";
  /** Allows terminal states without an exit code. Legacy items run until an exit code arrives. */
  status?: "running" | "completed" | "failed" | "declined" | "interrupted";
  exitCode?: number;
  /** Accumulated output in arrival order, including the latest delta. */
  output?: string;
}

export interface WorkLogFileChangeItem extends WorkLogItemBase {
  type: "file-change";
  files: ReadonlyArray<AgentChangedFile>;
}

/** Display-safe text or JSON supplied by the harness adapter. */
export type WorkLogValue =
  | string
  | number
  | boolean
  | null
  | readonly WorkLogValue[]
  | { readonly [key: string]: WorkLogValue | undefined };

export interface WorkLogToolCallItem extends WorkLogItemBase {
  type: "tool-call";
  tool: string;
  server?: string;
  target?: string;
  arguments?: WorkLogValue;
  progress?: string | readonly string[];
  result?: WorkLogValue;
  error?: WorkLogValue;
  status?: "running" | "completed" | "failed";
  failed?: boolean;
  /** A two-step action: its impact summary, the Agent's reason, and why it ran without asking again (04 rule 9-15). */
  confirmation?: {
    effect?: WorkLogValue;
    reason?: string;
    approval: "not-needed" | "allowed" | "allowed-for-run" | "always-allowed";
  };
}

export interface WorkLogApprovalItem extends WorkLogItemBase {
  type: "approval";
  decision: "allowed" | "denied";
  summary: string;
  request?: string;
}

export interface WorkLogRequestItem extends WorkLogItemBase {
  type: "request";
  card: React.ReactNode;
  /** Pending and other-device requests stay at the end. Omit for a historical record. */
  status?: RequestStatus;
}

export interface WorkLogNoticeItem extends WorkLogItemBase {
  type: "notice";
  category?:
    | "info"
    | "compaction"
    | "retry"
    | "model-switch"
    | "warning"
    | "error"
    | "waiting"
    | "review"
    | "hook";
  message: string;
  /** Relative event time shown in the log. */
  time?: string;
  /** Exact date and time in the viewer's time zone, shown on hover or focus. */
  timeTitle?: string;
}

export interface WorkLogUnknownItem extends WorkLogItemBase {
  type: "unknown";
  name: string;
  raw: WorkLogValue;
}

export type WorkLogWebSearchItem = WorkLogItemBase &
  AgentSearchEntryProps & { type: "web-search" };
export type WorkLogImageItem = WorkLogItemBase &
  AgentImageEntryProps & { type: "image" };
export type WorkLogSubagentItem = WorkLogItemBase &
  Omit<AgentSubagentEntryProps, "children"> & {
    type: "subagent";
    /** Only entries the current viewer can read. */
    items?: readonly WorkLogItem[];
  };
export interface WorkLogPlanItem extends WorkLogItemBase {
  type: "plan";
  /** Streaming or superseded plan text rendered by the Markdown presenter. */
  content: React.ReactNode;
}

type WorkLogTraceItem =
  | WorkLogContextItem
  | WorkLogReasoningItem
  | WorkLogHiddenReasoningItem
  | WorkLogCommandItem
  | WorkLogFileChangeItem
  | WorkLogToolCallItem
  | WorkLogApprovalItem
  | WorkLogNoticeItem
  | WorkLogUnknownItem;

export type WorkLogItem =
  | WorkLogTraceItem
  | WorkLogPlanItem
  | WorkLogMessageItem
  | WorkLogRequestItem
  | WorkLogWebSearchItem
  | WorkLogSubagentItem
  | WorkLogImageItem;

export interface WorkLogProps extends AgentDiffControls {
  /** Chronological records. Update the same ID as an item streams or a request resolves. */
  items: readonly WorkLogItem[];
  className?: string;
}

const foldEdge = 10;

function commandIsRunning(item: WorkLogCommandItem) {
  return (
    item.exitCode === undefined &&
    (item.status === undefined
      ? item.streaming !== false
      : item.status === "running")
  );
}

function toolFailed(item: WorkLogToolCallItem) {
  return item.failed || item.status === "failed" || item.error !== undefined;
}

function isActive(item: WorkLogItem) {
  if (item.type === "command") return commandIsRunning(item);
  if (item.type === "tool-call")
    return (
      item.result === undefined &&
      !toolFailed(item) &&
      (item.status === undefined
        ? item.streaming !== false
        : item.status === "running")
    );
  return item.streaming === true;
}

function reasoningTitle(
  item: WorkLogReasoningItem | WorkLogHiddenReasoningItem,
) {
  if (item.hidden) return "Thinking";
  const summary = item.summary.trim();
  const first = summary.match(/^.*?[.!?](?=\s)|^[^\n]+/u)?.[0];
  return item.title?.trim() || first || "Thinking";
}

/** Most recent active reasoning title or command. Completed records never supply a status label. */
export function currentWorkLabel(
  items: readonly WorkLogItem[],
): string | undefined {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item?.type === "reasoning" && item.streaming)
      return reasoningTitle(item);
    if (
      item?.type === "command" &&
      commandIsRunning(item) &&
      item.command.trim()
    )
      return item.command;
  }
  return undefined;
}

function entry(item: WorkLogItem, diff: AgentDiffControls) {
  return <WorkLogEntry key={`item:${item.id}`} item={item} {...diff} />;
}

/** Group only consecutive, finished exploration commands. Live output stays in its own row. */
function logRows(items: readonly WorkLogItem[], diff: AgentDiffControls) {
  const rows: React.ReactElement[] = [];
  let commands: WorkLogCommandItem[] = [];
  function flushCommands() {
    const first = commands[0];
    if (!first) return;
    rows.push(
      commands.length === 1 ? (
        entry(first, diff)
      ) : (
        <CommandGroup key={`group:${first.id}`} commands={commands} />
      ),
    );
    commands = [];
  }
  for (const item of items) {
    if (item.type === "command" && item.action && !commandIsRunning(item)) {
      commands.push(item);
    } else {
      flushCommands();
      rows.push(entry(item, diff));
    }
  }
  flushCommands();
  return rows;
}

/** Inside AgentReply's status disclosure. Request cards and log rows share one keyed sibling list. */
export function WorkLog({ items, className, ...diff }: WorkLogProps) {
  const [showAll, setShowAll] = React.useState(false);
  const records: WorkLogItem[] = [];
  const pending: WorkLogRequestItem[] = [];
  for (const item of items) {
    if (
      item.type === "request" &&
      (item.status === "pending" || item.status === "other-device")
    )
      pending.push(item);
    else records.push(item);
  }
  const middle = records.slice(foldEdge, -foldEdge);
  const activeMiddle = middle.filter(isActive);
  const hiddenCount = middle.length - activeMiddle.length;
  const toggle = (
    <button
      key="fold"
      type="button"
      aria-expanded={showAll}
      onClick={() => setShowAll(!showAll)}
    >
      <TraceLine>
        <TraceIcon>
          <EllipsisIcon />
        </TraceIcon>
        <TraceTitle>
          {showAll ? "Show fewer" : `Show ${hiddenCount} more`}
        </TraceTitle>
      </TraceLine>
    </button>
  );
  const rows =
    !showAll && hiddenCount > 0
      ? [
          ...logRows(records.slice(0, foldEdge), diff),
          toggle,
          ...logRows([...activeMiddle, ...records.slice(-foldEdge)], diff),
        ]
      : logRows(records, diff);
  if (showAll && hiddenCount > 0) rows.push(toggle);
  for (const item of pending) rows.push(entry(item, diff));
  return (
    <Trace
      data-slot="work-log"
      role="log"
      aria-label="Work log"
      aria-relevant="additions"
      className={className}
    >
      {rows.length ? (
        rows
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          Waiting for activity…
        </p>
      )}
    </Trace>
  );
}

function CommandGroup({
  commands,
}: {
  commands: readonly WorkLogCommandItem[];
}) {
  const failures = commands.filter(commandFailed).length;
  return (
    <RowDisclosure
      initiallyOpen={commands.some((command) => command.defaultOpen)}
      line={
        <TraceLine>
          <TraceIcon>
            <FolderSearchIcon />
          </TraceIcon>
          <TraceTitle>Explored the workspace</TraceTitle>{" "}
          <Muted>{commands.length} commands</Muted>{" "}
          {failures > 0 && (
            <Muted className="text-destructive">{failures} failed</Muted>
          )}
        </TraceLine>
      }
    >
      <Trace>
        {commands.map((item) => (
          <WorkLogEntry key={item.id} item={item} />
        ))}
      </Trace>
    </RowDisclosure>
  );
}

function RowDisclosure({
  initiallyOpen,
  line,
  children,
}: {
  initiallyOpen: boolean;
  line: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(initiallyOpen);
  return (
    <TraceCollapsible open={open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="text-sm">
        {children}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function TruncationNote({ truncated }: { truncated?: WorkLogTruncation }) {
  if (!truncated) return null;
  const { device, originalLength, omittedLength, unit } = truncated;
  return (
    <p className="text-xs text-muted-foreground wrap-anywhere">
      {originalLength.toLocaleString("en-US")}{" "}
      {originalLength === 1 ? unit.slice(0, -1) : unit} total ·{" "}
      {omittedLength.toLocaleString("en-US")} omitted. Full details on {device}.
    </p>
  );
}

/** One item, also usable independently of the long-log and command grouping. */
export function WorkLogEntry({
  item,
  ...diff
}: { item: WorkLogItem } & AgentDiffControls) {
  const row = renderEntry(item, diff);
  return (
    <>
      {row}
      {!(item.type === "reasoning" && item.hidden) && (
        <TruncationNote truncated={item.truncated} />
      )}
    </>
  );
}

function renderEntry(
  item: WorkLogItem,
  diff: AgentDiffControls,
): React.ReactNode {
  switch (item.type) {
    case "request":
      return item.card;
    case "message":
    case "plan":
      return <ThreadBody>{item.content}</ThreadBody>;
    case "web-search":
      return <AgentSearchEntry {...item} />;
    case "image":
      return <AgentImageEntry {...item} />;
    case "subagent":
      return (
        <AgentSubagentEntry {...item}>
          {item.items?.length ? (
            <WorkLog items={item.items} {...diff} />
          ) : undefined}
        </AgentSubagentEntry>
      );
    default:
      return traceEntry(item, diff);
  }
}

function traceEntry(item: WorkLogTraceItem, diff: AgentDiffControls) {
  const { icon, title, meta, detail } = describe(item, diff);
  const active = isActive(item);
  const line = (
    <TraceLine
      data-type={item.type}
      status={active ? "running" : undefined}
      className="text-foreground"
    >
      <TraceIcon>{active ? <Spinner /> : icon}</TraceIcon>
      <TraceTitle
        className={cn(
          (!detail || item.type === "notice") &&
            "whitespace-normal wrap-anywhere",
        )}
      >
        {active && <span className="sr-only">In progress. </span>}
        {title}
      </TraceTitle>{" "}
      {meta} {item.duration && <Muted>{item.duration}</Muted>}
    </TraceLine>
  );
  return detail == null ? (
    line
  ) : (
    <RowDisclosure initiallyOpen={item.defaultOpen ?? active} line={line}>
      {detail}
    </RowDisclosure>
  );
}

function Muted({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <TraceDescription className={cn("text-muted-foreground", className)}>
      {children}
    </TraceDescription>
  );
}

function commandFailed(item: WorkLogCommandItem) {
  return (
    item.status === "failed" ||
    (item.exitCode !== undefined && item.exitCode !== 0)
  );
}

const commandState = {
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  declined: "Declined",
  interrupted: "Stopped",
};
const noticeStyles = {
  info: { Icon: InfoIcon, label: "Information" },
  compaction: { Icon: ListCollapseIcon, label: "Context compaction" },
  retry: { Icon: RotateCwIcon, label: "Retrying" },
  "model-switch": { Icon: ArrowRightLeftIcon, label: "Model change" },
  warning: { Icon: TriangleAlertIcon, label: "Warning" },
  error: { Icon: CircleAlertIcon, label: "Error" },
  waiting: { Icon: ClockIcon, label: "Waiting" },
  review: { Icon: ScanEyeIcon, label: "Review mode" },
  hook: { Icon: PlugIcon, label: "Hook" },
};

function describe(
  item: WorkLogTraceItem,
  diff: AgentDiffControls,
): {
  icon: React.ReactNode;
  title: React.ReactNode;
  meta?: React.ReactNode;
  detail?: React.ReactNode;
} {
  switch (item.type) {
    case "context":
      return {
        icon: <BookOpenIcon />,
        title: "Context",
        meta: (
          <>
            <Muted>{item.characters.toLocaleString("en-US")} characters</Muted>
            {item.offline && <Muted>Offline</Muted>}
          </>
        ),
        detail: (
          <div className="flex flex-col gap-2">
            <DetailList
              rows={[
                {
                  label: "Channel context",
                  value:
                    item.channelContextUpdatedAt &&
                    `Updated ${item.channelContextUpdatedAt}`,
                },
                {
                  label: "Events since",
                  value: item.eventCount?.toLocaleString("en-US"),
                },
                { label: "Posts", value: item.postIds.join(", ") },
                { label: "Left out", value: item.omitted?.join(", ") },
              ]}
            />
            {item.text && <WorkLogPayload label="Context" value={item.text} />}
          </div>
        ),
      };
    case "reasoning": {
      const title = reasoningTitle(item);
      const hasDetail =
        !item.hidden &&
        (item.details != null ||
          (item.summary && item.summary.trim() !== title));
      return {
        icon: <BrainIcon />,
        title,
        meta: item.hidden && !item.streaming && <Muted>Completed</Muted>,
        detail: hasDetail ? (
          <div className="flex flex-col gap-2">
            {item.summary && (
              <p className="whitespace-pre-wrap text-foreground">
                {item.summary}
              </p>
            )}
            {item.details != null && (
              <ThreadBody className="whitespace-pre-wrap">
                {item.details}
              </ThreadBody>
            )}
          </div>
        ) : undefined,
      };
    }
    case "command": {
      const running = commandIsRunning(item);
      const status =
        item.exitCode === undefined
          ? item.status && commandState[item.status]
          : `Exit ${item.exitCode}`;
      return {
        icon: <TerminalIcon />,
        title: <span className="font-mono">{item.command}</span>,
        meta: !running && status && (
          <Muted className={cn(commandFailed(item) && "text-destructive")}>
            {status}
          </Muted>
        ),
        detail: <CommandDetails item={item} running={running} />,
      };
    }
    case "file-change": {
      return {
        icon: <FileDiffIcon />,
        title: `Edited ${item.files.length} ${item.files.length === 1 ? "file" : "files"}`,
        meta: <AgentLineChanges files={item.files} />,
        detail: <AgentFileDiff files={item.files} {...diff} />,
      };
    }
    case "tool-call":
      return {
        icon: <WrenchIcon />,
        title: (
          <span className="font-mono">
            {item.server && `${item.server} / `}
            {item.tool}
          </span>
        ),
        meta: (
          <>
            {item.target && (
              <Muted className="min-w-0 shrink truncate">{item.target}</Muted>
            )}
            {toolFailed(item) && (
              <Muted className="text-destructive">Failed</Muted>
            )}
          </>
        ),
        detail: <ToolCallDetails item={item} />,
      };
    case "approval":
      return {
        icon: <ShieldCheckIcon />,
        title: item.decision === "allowed" ? "Allowed" : "Denied",
        meta: (
          <span className="min-w-0 truncate text-muted-foreground">
            {item.summary}
          </span>
        ),
        detail: item.request ? (
          <WorkLogPayload label="Request" value={item.request} />
        ) : undefined,
      };
    case "notice": {
      const { Icon, label } = noticeStyles[item.category ?? "info"];
      const tone = cn(
        item.category === "error" && "text-destructive",
        item.category === "warning" && "text-badge-amber-foreground",
      );
      return {
        icon: <Icon className={tone} />,
        title: (
          <span className={tone}>
            {item.category && <span className="sr-only">{label}. </span>}
            {item.message}
          </span>
        ),
        meta: item.time && (
          <TraceDescription className="text-muted-foreground">
            <DescribedTooltip title={item.timeTitle} focusable>
              <span className="rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring">
                {item.time}
              </span>
            </DescribedTooltip>
          </TraceDescription>
        ),
      };
    }
    case "unknown":
      return {
        icon: <EllipsisIcon />,
        title: item.name,
        detail: <WorkLogPayload label="Raw event" value={item.raw} />,
      };
  }
}
