import type { Thread } from "./api";

export const postedAt = (thread: Pick<Thread, "publishedAt" | "createdAt">) =>
  thread.publishedAt ?? thread.createdAt;

export function replyDay(
  previous: number | string | undefined,
  current: number | string | undefined,
  now = new Date(),
) {
  if (previous === undefined || current === undefined) return;
  const before = new Date(previous);
  const date = new Date(current);
  if (
    !Number.isFinite(before.getTime()) ||
    !Number.isFinite(date.getTime()) ||
    before.toDateString() === date.toDateString()
  )
    return;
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

/** Replies have no channel date picker. This marker is informational. */
export function ReplyDay({
  previous,
  current,
}: {
  previous?: string | number;
  current?: string | number;
}) {
  const label = replyDay(previous, current);
  return label ? (
    <div className="m-day">
      <span className="m-date-label">{label}</span>
    </div>
  ) : null;
}
