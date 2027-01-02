import { Separator } from "@work-system/ui/components/ui/separator";
import { DateDivider } from "@work-system/ui/patterns/thread/date-divider";
import type { ReactNode } from "react";
import type { Thread } from "./api";

export const postedAt = (thread: Pick<Thread, "publishedAt" | "createdAt">) =>
  thread.publishedAt ?? thread.createdAt;

export function replyDay(
  previous: number | string | undefined,
  current: number | string | undefined,
  now = new Date(),
) {
  if (current === undefined) return;
  const date = new Date(current);
  if (!Number.isFinite(date.getTime())) return;
  if (previous !== undefined) {
    const before = new Date(previous);
    if (
      !Number.isFinite(before.getTime()) ||
      before.toDateString() === date.toDateString()
    )
      return;
  }
  return dayLabel(date, now);
}

export function dayLabel(date: Date, now = new Date()) {
  return date.toDateString() === now.toDateString()
    ? "Today"
    : date.toLocaleDateString("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
        ...(date.getFullYear() === now.getFullYear()
          ? {}
          : { year: "numeric" }),
      });
}

// Group adjacent rows without sorting them. A stable local-day key keeps
// mounted posts (including the reading anchor) when an earlier page arrives.
export function timelineDays<T>(
  items: readonly T[],
  posted: (item: T) => string | number,
  render: (item: T, startsDay?: Date) => ReactNode,
) {
  const groups: { key: string; rows: ReactNode[] }[] = [];
  const occurrences = new Map<string, number>();
  let previous: string | undefined;
  for (const item of items) {
    const date = new Date(posted(item));
    const day = date.toDateString();
    const last = groups.at(-1);
    if (last && day === previous) {
      last.rows.push(render(item));
    } else {
      const count = occurrences.get(day) ?? 0;
      occurrences.set(day, count + 1);
      groups.push({ key: `${day}-${count}`, rows: [render(item, date)] });
      previous = day;
    }
  }
  return groups.map(({ key, rows }) => (
    <div key={key} className="m-day-group">
      {rows}
    </div>
  ));
}

// Keep the rule and the jump anchor at the original boundary. The real
// button sticks to the reading edge only for the length of its own group.
export function TimelineDay({
  label,
  anchor,
  onClick,
}: {
  label: string;
  anchor?: boolean;
  onClick?: () => void;
}) {
  return (
    <>
      <div className="m-day-start" data-anchor={anchor ? "" : undefined}>
        <Separator />
      </div>
      <div className="m-day">
        <DateDivider
          label={label.replace(/ (?=\d)/g, "\u00a0")}
          onClick={onClick}
          pillOnly
        />
      </div>
    </>
  );
}

/** Replies have no channel date picker. This marker is informational. */
export function ReplyDay({
  previous,
  current,
}: {
  previous?: string | number;
  current?: string | number;
}) {
  const label = replyDay(previous, current);
  return label ? <TimelineDay label={label} /> : null;
}
