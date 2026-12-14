const locale = "en-US";
const ordinal = new Intl.PluralRules(locale, { type: "ordinal" });
const ordinalSuffixes: Record<Intl.LDMLPluralRule, string> = {
  zero: "th",
  one: "st",
  two: "nd",
  few: "rd",
  many: "th",
  other: "th",
};

/** An instant as a Date or an ISO timestamp with a UTC offset. */
export type DateTimeInput = Date | string;

function toDate(value: DateTimeInput) {
  return typeof value === "string" ? new Date(value) : value;
}

/** The local date of a post, such as January 9, 2024. */
export function formatPostDate(value: DateTimeInput, compact = false): string {
  return toDate(value).toLocaleDateString(locale, {
    month: compact ? "short" : "long",
    day: "numeric",
    year: compact ? "2-digit" : "numeric",
  });
}

/** A local date separator, such as Tuesday, November 10th. */
export function formatDateSeparator(value: DateTimeInput): string {
  const date = toDate(value);
  const label = date.toLocaleDateString(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return `${label}${ordinalSuffixes[ordinal.select(date.getDate())]}`;
}

/** An ISO calendar date (YYYY-MM-DD), such as Nov 27. */
export function formatDueDate(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** A local clock time, such as 3:42 PM. */
export function formatTime(value: DateTimeInput): string {
  return toDate(value).toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/** The local date and time for a tooltip, such as January 9, 2024 at 3:42 PM. */
export function formatExactDateTime(value: DateTimeInput): string {
  const date = toDate(value);
  return `${formatPostDate(date)} at ${formatTime(date)}`;
}

/** Elapsed time for notifications, activity, and reviews, such as 1 day ago. */
export function relativeTime(value: DateTimeInput, now = new Date()): string {
  const minutes = Math.floor(
    (now.getTime() - toDate(value).getTime()) / 60_000,
  );
  if (minutes < 1) return "Just now";
  if (minutes < 60)
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

const dayMilliseconds = 86_400_000;

/**
 * Short elapsed time for the sidebar lists (DM rows and notifications), such as 5m, 3h,
 * Yesterday, Mon, Nov 12, or Nov 12, 2025 (디자인 06 표기 표). Pair it with formatExactDateTime.
 */
export function shortRelativeTime(
  value: DateTimeInput,
  now = new Date(),
): string {
  const date = toDate(value);
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return "Now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  // Calendar days between the local dates. Rounding absorbs a daylight saving hour.
  const startOfDay = (day: Date) =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round(
    (startOfDay(now) - startOfDay(date)) / dayMilliseconds,
  );
  if (days === 1) return "Yesterday";
  if (days < 7) return date.toLocaleDateString(locale, { weekday: "short" });
  return date.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}
