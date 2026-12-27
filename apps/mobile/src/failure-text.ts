/** A server can provide the whole message or only the recovery detail.
 * Match only a complete leading sentence, leaving different causes intact. */
export function withFailureTitle(title: string, reason: string) {
  const detail = reason.trim();
  if (!detail) return title;
  const prefix = detail.slice(0, title.length);
  const same = prefix.replaceAll("’", "'") === title.replaceAll("’", "'");
  return same &&
    (detail.length === title.length || /\s/.test(detail[title.length] ?? ""))
    ? detail
    : `${title} ${detail}`;
}
