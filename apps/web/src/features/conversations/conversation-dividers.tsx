import { Separator } from "@work-system/ui/components/ui/separator";
import { formatDateSeparator } from "@work-system/ui/lib/date-time";
import { cn } from "@work-system/ui/lib/utils";
import { DateDivider } from "@work-system/ui/patterns/thread/date-divider";
import {
  postSeparators,
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import type { ReactNode, Ref } from "react";
import { DateJumpMenu } from "./date-jump-menu";

type Jump = (at: Date | null) => void;

/** Keep the original order and row keys when a page extends the first day. */
export function timelineDays<T>(
  items: Iterable<T>,
  options: {
    size: ThreadSize;
    date: (item: T) => Date;
    onJump?: Jump;
  },
  render: (item: T, index: number, startsDay: boolean) => ReactNode,
) {
  const groups: { day: string; date: Date; rows: ReactNode[] }[] = [];
  let index = 0;
  for (const item of items) {
    const date = options.date(item);
    const day = date.toDateString();
    const last = groups.at(-1);
    const row = render(item, index++, last?.day !== day);
    if (row == null) continue;
    if (last?.day === day) last.rows.push(row);
    else groups.push({ day, date, rows: [row] });
  }
  // An unsent post can reintroduce an earlier date after the server rows.
  const seen = new Set<string>();
  return groups.map(({ day, date, rows }, i) => {
    const key = seen.has(day) ? `${day}-${i}` : day;
    seen.add(day);
    const label = formatDateSeparator(date);
    return (
      <div
        key={key}
        className={cn(
          "relative min-w-0 [&_[data-thread-row-focus]]:scroll-mt-12",
          // An unavailable file activity can resolve to no row.
          "has-[>[data-slot=conversation-day]:only-child]:hidden",
          options.onJump
            ? postSeparators
            : "[&>:has(>[data-slot=feed-row])+:has(>[data-slot=feed-row])]:border-t",
        )}
      >
        <ConversationDay size={options.size} sticky>
          {options.onJump ? (
            <DateJumpMenu label={label} onJump={options.onJump} pillOnly />
          ) : (
            <DateDivider label={label} pillOnly />
          )}
        </ConversationDay>
        {rows}
      </div>
    );
  });
}

// DateDivider centers an absolute button on a one-pixel line. Give it its
// own space so the following unread boundary and touch targets stay clear.
export function ConversationDay({
  size,
  sticky,
  children,
}: {
  size: ThreadSize;
  sticky?: boolean;
  children: ReactNode;
}) {
  if (sticky) {
    return (
      <div data-slot="conversation-day" className={threadPaddingX[size]}>
        <div data-slot="date-divider" className="flex h-11 items-center">
          {/* On narrow panes, let bylines scroll behind a solid strip. The
              rule paints above it but stays in the document flow. */}
          <div className="@container/day pointer-events-none absolute inset-0 z-10">
            <div className="pointer-events-auto sticky top-0 hidden h-11 bg-background @max-[38rem]/day:block" />
          </div>
          <Separator className="relative z-10 bg-input" />
          {/* The next day pushes the pill and its popup anchors out together. */}
          <div className="pointer-events-none absolute inset-0">
            <div className="sticky top-0 z-20 flex h-11 flex-col justify-center [&_button]:pointer-events-auto">
              {children}
            </div>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div
      data-slot="conversation-day"
      className={cn(
        "flex min-h-10 shrink-0 flex-col justify-center [&_[data-slot=separator]]:bg-input dark:[&_button]:bg-background dark:[&_[data-slot=date-divider]>span]:bg-background",
        threadPaddingX[size],
      )}
    >
      {children}
    </div>
  );
}

export function UnreadBoundary({
  size,
  afterDay,
  grouped,
  detail,
  ref,
}: {
  size: ThreadSize;
  afterDay: boolean;
  grouped?: boolean;
  detail: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      data-slot="unread-boundary"
      className={cn(
        "pointer-events-none flex shrink-0 items-center gap-2 text-xs font-semibold text-badge-blue-foreground",
        "before:h-px before:flex-1 before:bg-[color-mix(in_srgb,var(--badge-blue)_42%,transparent)] after:h-px after:flex-1 after:bg-[color-mix(in_srgb,var(--badge-blue)_42%,transparent)]",
        threadPaddingX[size],
        afterDay ? "min-h-5 scroll-mt-12" : "min-h-6 scroll-mt-1",
        grouped && "scroll-mt-12",
        detail && "scroll-mt-[calc(var(--reply-tabs-height,0px)+4px)]",
      )}
    >
      <hr className="sr-only" aria-label="New" />
      <span aria-hidden>New</span>
    </div>
  );
}
