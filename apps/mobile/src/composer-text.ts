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

export function visibleText(body: string, origin: string, onlyFiles = false) {
  let text = "",
    at = 0;
  for (const token of tokens(body, origin)) {
    if (token.start < at || (onlyFiles && token.kind !== "file")) continue;
    text += body.slice(at, token.start) + token.label;
    at = token.end;
  }
  return text + body.slice(at);
}

export function messageBody(value: Draft, origin: string) {
  const text = value.issue ? visibleText(value.body, origin, true) : value.body;
  return [
    text,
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

export function triggerAt(body: string, { start, end }: Caret) {
  if (start !== end) return;
  return /(?:^|\s)(@[^\s@]*|\[\[[^\]\n]*|\/[^\s/]*)$/u.exec(
    body.slice(0, start),
  )?.[1];
}
