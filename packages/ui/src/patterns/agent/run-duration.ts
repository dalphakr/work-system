/**
 * Elapsed time of an Agent run or a work log item: `44s` under a minute,
 * `1m 44s` under an hour, and `1h 2m` from an hour (v0.1 04, rule 3-4).
 */
export function formatRunDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${total % 60}s`;
  }
  return `${total}s`;
}
