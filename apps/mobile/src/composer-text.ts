import { fileMentionTokens } from "@work-system/markdown/file-mentions";
import type { Draft } from "./drafts";

export type Caret = { start: number; end: number };
export type Token = {
  start: number;
  end: number;
  label: string;
  kind: "person" | "file" | "attachment" | "link";
};

export function escapeText(label: string) {
  return label.replace(/[\\[\]]/g, "\\$&").replace(/[\r\n]+/g, " ");
}

// Offsets always count UTF-16 units in the original Markdown. The label is
// presentation only, even for two people with the same display name.
export function tokens(body: string, origin: string) {
  const parts: Token[] = [];
  if (!body.includes("[") && !body.includes("【")) return parts;
  const files = new Map(
    fileMentionTokens(body, origin).map((file) => [file.start, file]),
  );
  const links =
    /!?\[((?:\\.|[^\\\]\r\n])*)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)\)/gu;
  for (const match of body.matchAll(links)) {
    const start = match.index;
    const url = match[2] ?? "";
    const file = files.get(start);
    const kind = file
      ? "file"
      : /^(?:member|agent):\/\//i.test(url)
        ? "person"
        : /^attachment:\/\//i.test(url)
          ? "attachment"
          : "link";
    const label = (match[1] ?? "").replace(/\\([\\[\]])/g, "$1");
    parts.push({
      start,
      end: start + match[0].length,
      kind,
      label:
        label ||
        file?.path.split("/").at(-1) ||
        (kind === "link" ? url : "File"),
    });
    files.delete(start);
  }
  for (const file of files.values()) {
    parts.push({
      start: file.start,
      end: file.end,
      kind: "file",
      label: file.path.split("/").at(-1) ?? file.path,
    });
  }
  return parts.sort((a, b) => a.start - b.start || b.end - a.end);
}

export function visibleText(body: string, origin: string) {
  let text = "",
    at = 0;
  for (const token of tokens(body, origin)) {
    if (token.start < at) continue;
    text += body.slice(at, token.start) + token.label;
    at = token.end;
  }
  return text + body.slice(at);
}

export function messageBody(value: Draft) {
  // Issue creation omits the separate file_mentions field. Its Markdown
  // still carries the selected project and path for the server to resolve.
  return [
    value.body,
    ...value.files.map(
      (f) =>
        (f.image ? "!" : "") +
        "[" +
        escapeText(f.name) +
        "](attachment://" +
        f.id +
        ")",
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
}

// Freeze the routing choice on the submitted draft. A hidden checkbox
// can be restored when Issue is turned off but never broadcasts an issue.
export function messageRouting(value: Draft, canMirror: boolean) {
  return value.issue
    ? { issue: value.issue, sendToChannel: false }
    : {
        file_mentions: value.mentions,
        sendToChannel: canMirror && !value.isPrivate && value.mirror,
      };
}

export function triggerAt(body: string, { start, end }: Caret, inline = "") {
  if (start !== end) return;
  // A mark is part of the stored text, not a character before a typed @.
  const before = body.slice(0, start);
  const opening = inline ? before.lastIndexOf(inline) : -1;
  const text = opening < 0 ? before : before.slice(opening + inline.length);
  return /(?:^|\s)(@[^\s@]*|\[\[[^\]\n]*|\/[^\s/]*)$/u.exec(text)?.[1];
}

const block = /^(?:- \[[ xX]\] |- |\d+\. |> |## )/u;

export function linePrefix(body: string, at: number) {
  const start = at ? body.lastIndexOf("\n", at - 1) + 1 : 0;
  const prefix = block.exec(body.slice(start))?.[0] ?? "";
  return /^\d/u.test(prefix) ? "1. " : prefix.replace(/\[[xX]\]/u, "[ ]");
}

// Apply a block to whole lines. Keep the selection in source offsets so
// inline chips and their identities are never split by the prefix.
export function togglePrefix(
  body: string,
  { start, end }: Caret,
  mark: string,
) {
  const from = start ? body.lastIndexOf("\n", start - 1) + 1 : 0;
  const until = end > start && body[end - 1] === "\n" ? end - 1 : end;
  const stop = body.indexOf("\n", until);
  const to = stop < 0 ? body.length : stop;
  const remove = linePrefix(body, start) === mark;
  const previous =
    from > 0 && mark === "1. "
      ? /(?:^|\n)(\d+)\. [^\n]*$/u.exec(body.slice(0, from - 1))
      : null;
  let number = Number(previous?.[1] ?? 0);
  let first = start,
    last = end;
  const text = body
    .slice(from, to)
    .split("\n")
    .map((line, index) => {
      const prior = block.exec(line)?.[0] ?? "";
      const next = remove ? "" : mark === "1. " ? `${++number}. ` : mark;
      const delta = next.length - prior.length;
      if (!index) first = Math.max(from + next.length, start + delta);
      last += delta;
      return next + line.slice(prior.length);
    })
    .join("\n");
  return {
    body: body.slice(0, from) + text + body.slice(to),
    caret: { start: first, end: Math.max(first, last) },
  };
}

// The browser selection excludes the two outer delimiters. A marked
// multiline selection also contains one closing/opening pair per break.
export function toggleInline(
  body: string,
  { start, end }: Caret,
  mark: string,
) {
  const before = body.slice(0, start);
  const after = body.slice(end);
  const selected = body.slice(start, end);
  const remove = before.endsWith(mark) && after.startsWith(mark);
  if (remove) {
    const text = selected.replaceAll(`${mark}\n${mark}`, "\n");
    const left = start - mark.length;
    return {
      body: before.slice(0, left) + text + after.slice(mark.length),
      caret: { start: left, end: left + text.length },
    };
  }
  const text = selected.replace(/[^\n]+/gu, (line) => mark + line + mark);
  return {
    body: before + text + after,
    caret: {
      start: start + (selected.startsWith("\n") ? 0 : mark.length),
      end: start + text.length - (selected.endsWith("\n") ? 0 : mark.length),
    },
  };
}
