import type { contextCommands } from "@work-system/protocol/context";
import type { Channel, CommandOutput } from "./api";
import { type Caret, tokens } from "./composer-text";

type Context = CommandOutput<typeof contextCommands.getThread>;
export type SummaryPart = keyof Context["summaries"];

// Older servers answer the summary request with the Agent's envelope too.
// Their generated preceding summary can contain the same private routing
// metadata. Only show a member's own Markdown or the summary-only format.
export function contextPart(data: Context | undefined, part: SummaryPart) {
  const saved = data?.summaries[part];
  const unavailable =
    part === "preceding" && data?.preceding !== undefined && !saved?.editedBy;
  return { unavailable, saved: unavailable ? undefined : saved };
}

export function canEditSummary(
  channel: Pick<Channel, "joined" | "canPost" | "archived"> | undefined,
  data: Context | undefined,
  part: SummaryPart,
) {
  const { saved } = contextPart(data, part);
  return (
    !!channel?.joined &&
    !!channel.canPost &&
    !channel.archived &&
    !!saved &&
    (part === "preceding" || !!saved.summary)
  );
}

type Reference = Caret & { source: string };
export type SummaryDraft = { text: string; references: Reference[] };

// The editor uses displayed UTF-16 offsets. Two people with the same name
// (or filenames on different branches) must keep separate destinations.
export function summaryDraft(markdown: string, origin: string): SummaryDraft {
  const references: Reference[] = [];
  const source = markdown.replace(/\r\n?/gu, "\n");
  let text = "";
  let at = 0;
  for (const token of tokens(source, origin)) {
    if (token.start < at) continue;
    text += source.slice(at, token.start);
    const start = text.length;
    text += token.label;
    references.push({
      start,
      end: text.length,
      source: source.slice(token.start, token.end),
    });
    at = token.end;
  }
  return { text: text + source.slice(at), references };
}

export function changeSummary(
  draft: SummaryDraft,
  text: string,
  anchor?: Caret,
): SummaryDraft {
  const old = draft.text;
  if (text === old) return draft;
  const delta = text.length - old.length;
  // Limit the common prefix and suffix to the actual selection when it
  // changed. Otherwise deleting either occurrence of "@Alex @Alex" can
  // silently relink the surviving label to the wrong member.
  let left = 0;
  const prefix = Math.min(anchor?.start ?? old.length, text.length);
  while (left < prefix && old[left] === text[left]) left++;
  let right = old.length;
  const suffix = Math.max(left, anchor?.end ?? 0, left - delta);
  while (right > suffix && old[right - 1] === text[right - 1 + delta]) right--;
  const references: Reference[] = [];
  for (const ref of draft.references) {
    if (ref.end <= left) references.push(ref);
    else if (ref.start >= right)
      references.push({
        ...ref,
        start: ref.start + delta,
        end: ref.end + delta,
      });
  }
  return { text, references };
}

export function summaryMarkdown({ text, references }: SummaryDraft) {
  let at = 0;
  let source = "";
  for (const ref of references) {
    source += text.slice(at, ref.start) + ref.source;
    at = ref.end;
  }
  return source + text.slice(at);
}
