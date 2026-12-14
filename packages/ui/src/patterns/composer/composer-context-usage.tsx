import { Button } from "@work-system/ui/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import { Separator } from "@work-system/ui/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { TriangleAlertIcon } from "lucide-react";
import { useId } from "react";
import type { ComposerToolbarDensity } from "./composer-prompt-settings";

export interface ComposerUsageLimitWindow {
  id: string;
  label: string;
  usedPercent?: number | null;
  exhausted?: boolean;
  resetsAtUnixSeconds?: number | null;
}

export interface ComposerUsageWarning {
  id: string;
  message: string;
  retryAtUnixSeconds?: number | null;
}

export interface ComposerContextUsageProps {
  /** Codex last.totalTokens for this thread, not its cumulative total. */
  lastTotalTokens?: number | null;
  modelContextWindow?: number | null;
  /** The owner's reported windows after merging provider updates by ID. */
  limits?: readonly ComposerUsageLimitWindow[];
  /** Current official warnings, including a retry time only when the harness supplies one. */
  warnings?: readonly ComposerUsageWarning[];
  /** Includes a running compaction. An active run must finish before compaction starts. */
  runActive?: boolean;
  /** Supply only on the owner's execution device when the harness supports compaction. */
  onCompact?: () => void;
}

const unavailable = "Not available";
const tokenFormat = new Intl.NumberFormat("en-US");
const timeFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "medium",
});

function tokenCount(value: number | null | undefined, minimum: number) {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum
    ? value
    : null;
}

function formatTokens(count: number | null) {
  if (count === null) return unavailable;
  return `${tokenFormat.format(count)} ${count === 1 ? "token" : "tokens"}`;
}

function reportedTime(seconds: number | null | undefined) {
  if (
    typeof seconds !== "number" ||
    !Number.isSafeInteger(seconds) ||
    seconds <= 0
  ) {
    return null;
  }
  const date = new Date(seconds * 1000);
  return date.getUTCFullYear() <= 9999 ? timeFormat.format(date) : null;
}

function usageWindow(window: ComposerUsageLimitWindow) {
  const value = window.usedPercent;
  const percent =
    typeof value === "number" && value >= 0 && value <= 100 ? value : null;
  let advisory: string | null = null;
  if (window.exhausted === true || percent === 100) {
    advisory = "Usage limit reached";
  } else if (percent !== null && percent >= 80) {
    advisory = `${percent}% of usage limit used`;
  }
  return {
    id: window.id,
    label: window.label.trim() || "Usage limit",
    percent,
    reset: reportedTime(window.resetsAtUnixSeconds),
    advisory,
  };
}

/** The share of the context window already used, drawn like Codex's context ring. */
function ContextRing({ usedPercent }: { usedPercent: number | null }) {
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const used = usedPercent === null ? 0 : usedPercent / 100;
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4 -rotate-90">
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        strokeWidth="2"
        className="stroke-border"
      />
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - used)}
        className="stroke-muted-foreground"
      />
    </svg>
  );
}

/** `full` shows the remaining share in words, `condensed` and `icons` the percentage, and narrower densities only the ring. */
export function ComposerContextUsage({
  density,
  lastTotalTokens,
  modelContextWindow,
  limits = [],
  runActive = false,
  onCompact,
}: ComposerContextUsageProps & { density: ComposerToolbarDensity }) {
  const compactReasonId = useId();
  const used = tokenCount(lastTotalTokens, 0);
  const capacity = tokenCount(modelContextWindow, 1);
  const remaining =
    capacity !== null && used !== null
      ? Math.round((Math.max(0, capacity - used) / capacity) * 100)
      : null;
  const summary =
    remaining === null
      ? "Context size unavailable"
      : `About ${remaining}% context left`;
  let label: string | null = null;
  if (density === "full") {
    label = remaining === null ? summary : `${remaining}% context left`;
  } else if (
    (density === "condensed" || density === "icons") &&
    remaining !== null
  ) {
    label = `${remaining}%`;
  }
  const windows = limits.map(usageWindow);

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size={label ? "sm" : "icon-sm"}
                  variant="ghost"
                  aria-label={`Context, ${summary}`}
                  className="text-muted-foreground tabular-nums"
                />
              }
            />
          }
        >
          <ContextRing
            usedPercent={remaining === null ? null : 100 - remaining}
          />
          {label}
        </TooltipTrigger>
        <TooltipContent>{summary}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={8}
        className="max-h-(--available-height) max-w-(--available-width) overflow-y-auto"
      >
        <PopoverTitle>Context</PopoverTitle>
        <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Model context window</dt>
          <dd className="text-end wrap-anywhere tabular-nums">
            {formatTokens(capacity)}
          </dd>
          <dt className="text-muted-foreground">Last turn usage</dt>
          <dd className="text-end wrap-anywhere tabular-nums">
            {formatTokens(used)}
          </dd>
        </dl>
        <Separator />
        <h3 className="text-sm font-medium">Account limits</h3>
        {windows.length === 0 && (
          <p className="text-xs text-muted-foreground">{unavailable}</p>
        )}
        {windows.map((window) => (
          <div key={window.id} className="flex min-w-0 flex-col gap-1 text-xs">
            <p className="font-medium wrap-anywhere">{window.label}</p>
            <dl
              aria-label={window.label}
              className="grid grid-cols-2 gap-x-2 gap-y-0.5"
            >
              <dt className="text-muted-foreground">Used</dt>
              <dd className="text-end tabular-nums">
                {window.percent === null ? unavailable : `${window.percent}%`}
              </dd>
              <dt className="text-muted-foreground">Resets</dt>
              <dd className="text-end tabular-nums">
                {window.reset ?? unavailable}
              </dd>
            </dl>
          </div>
        ))}
        {onCompact && (
          <>
            <Separator />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="self-start"
              disabled={runActive}
              aria-describedby={runActive ? compactReasonId : undefined}
              onClick={() => onCompact()}
            >
              Compact context
            </Button>
            {runActive && (
              <p id={compactReasonId} className="text-xs text-muted-foreground">
                Available when the agent is idle.
              </p>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Usage-limit advisories and harness warnings, shown above the editor. Renders nothing without one. */
export function ComposerUsageNotices({
  limits = [],
  warnings = [],
}: Pick<ComposerContextUsageProps, "limits" | "warnings">) {
  const limitNotices = limits
    .map(usageWindow)
    .flatMap(({ id, label, advisory, reset }) =>
      advisory
        ? [
            <UsageNotice
              key={`limit-${id}`}
              message={advisory}
              detail={reset ? `${label} · Resets ${reset}` : label}
            />,
          ]
        : [],
    );
  const warningNotices = warnings.flatMap(
    ({ id, message, retryAtUnixSeconds }) => {
      const warning = message.trim();
      const retry = reportedTime(retryAtUnixSeconds);
      if (!warning && !retry) return [];
      return [
        <UsageNotice
          key={`warning-${id}`}
          message={warning}
          detail={retry ? `Retry at ${retry}` : undefined}
        />,
      ];
    },
  );
  return (
    <>
      {limitNotices}
      {warningNotices}
    </>
  );
}

function UsageNotice({
  message,
  detail,
}: {
  message: string;
  detail?: string;
}) {
  return (
    <p className="flex min-w-0 items-start gap-1 text-xs text-badge-amber-foreground">
      <TriangleAlertIcon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        {message && <span>{message}</span>}
        {message && detail && " · "}
        {detail}
      </span>
    </p>
  );
}
