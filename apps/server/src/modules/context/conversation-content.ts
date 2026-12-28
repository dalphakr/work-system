import {
  type Conversation,
  conversationAddressHint,
  conversationSpans,
} from "../../conversation-link-spans.ts";

export type LinkRange = Conversation & {
  start: number;
  end: number;
  label?: string;
  definition?: boolean;
};
export type Projection = { text: string; links: LinkRange[] };

export const hasAddress = (text: string) =>
  conversationAddressHint.test(text) || /channel:\/\//i.test(text);

// Use the shared Markdown parser, including reference links whose definition
// follows the excerpt. The legacy channel scheme has the same UTF-16 width
// as its hash-route spelling. Offsets always refer to the original document.
export function linkedSpans(text: string): LinkRange[] {
  if (!hasAddress(text)) return [];
  const source = text
    .replace(/channel:\/\//gi, "#/channel/")
    .replace(/!(?=\[)/gu, " ");
  const found = new Map<string, Conversation>();
  const spans: LinkRange[] = [];
  for (const span of conversationSpans(source, found)) {
    const target =
      span.kind === "definition" ? span.target : found.get(span.key);
    if (!target) continue;
    spans.push({
      ...target,
      start: span.start,
      end: span.end,
      ...(span.kind === "definition"
        ? { definition: true }
        : {
            label:
              span.labelStart !== undefined && span.labelEnd !== undefined
                ? text.slice(span.labelStart, span.labelEnd)
                : "",
          }),
    });
  }
  spans.sort((a, b) => a.start - b.start);
  // An address pasted without a Markdown label still identifies the
  // destination to a model. Resolve uncovered addresses through the same
  // parser in one batch, including autolinks and desktop deep links.
  const offsets = new Map<number, { start: number; end: number }>();
  let probes = "",
    index = 0;
  const candidate =
    /(?:https?:\/\/|worksystem:\/\/|thread:\/\/|\/?#\/(?:channel|thread)\/|\/threads\/)[^\s"'<>[\]()]+/giu;
  for (const match of source.matchAll(candidate)) {
    const start = match.index;
    while (index < spans.length && (spans[index]?.end ?? 0) <= start) index++;
    const address = match[0].replace(/[.,;:!?，。！？]+$/u, "");
    const end = start + address.length;
    if ((spans[index]?.start ?? Infinity) < end || !hasAddress(address))
      continue;
    offsets.set(probes.length, { start, end });
    probes += `[ref](<${address}>)\n`;
  }
  if (!offsets.size) return spans;
  for (const parsed of conversationSpans(probes, found)) {
    const range = offsets.get(parsed.start);
    if (parsed.kind !== "link" || !range) continue;
    const target = found.get(parsed.key);
    if (target)
      spans.push({
        ...target,
        ...range,
        label: text.slice(range.start, range.end),
      });
  }
  return spans.sort((a, b) => a.start - b.start);
}

export function replaceLinks(
  source: string,
  spans: LinkRange[],
  allowed: (target: Conversation) => boolean,
): Projection {
  const links: LinkRange[] = [];
  let text = "",
    last = 0;
  for (const span of spans) {
    text += source.slice(last, span.start);
    const start = text.length;
    if (allowed(span)) {
      text += source.slice(span.start, span.end);
      links.push({ ...span, start, end: text.length });
    } else if (!span.definition) text += "Private conversation";
    last = span.end;
  }
  return { text: text + source.slice(last), links };
}

// Model input, reusable summaries and relevance cues are independent of
// the current viewer. Never let the person who refreshes them grant access.
export function neutralMarkdown(text: string) {
  if (!hasAddress(text)) return text;
  const spans = linkedSpans(text);
  return spans.length ? replaceLinks(text, spans, () => false).text : text;
}
