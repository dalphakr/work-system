import type { Route } from "./navigation";

export function internalLink(
  target: string,
  origin: string,
): Route | undefined {
  const direct = /^thread:\/\/([\w-]+)$/.exec(target);
  if (direct?.[1]) return { kind: "thread", id: direct[1] };
  try {
    const url = new URL(target, origin);
    if (url.origin !== origin || url.username || url.password) return;
    const match =
      /^\/(?:#\/)?(threads?|channels?|issue|pull-request)\/([\w-]+)\/?$/.exec(
        url.pathname + url.hash,
      );
    if (match?.[2])
      return match[1]?.startsWith("channel")
        ? { kind: "channel", id: match[2] }
        : { kind: "thread", id: match[2] };
    const attachment = /^\/attachments\/([\w-]+)$/.exec(url.pathname);
    if (attachment?.[1])
      return { kind: "attachment", id: attachment[1], name: "Attachment" };
  } catch {
    return;
  }
}
export const threadUrl = (origin: string, id: string) =>
  `${origin}/#/thread/${encodeURIComponent(id)}`;
