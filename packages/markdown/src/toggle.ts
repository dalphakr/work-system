import type { RootContent } from "mdast";
import { readEvidenceDetailsOpening } from "./evidence-details.ts";

export { readEvidenceAccordion } from "./evidence-accordion.ts";
export {
  evidenceDetailsInitialOpen,
  readEvidenceDetailsOpening,
  readEvidenceDisclosureOpening,
} from "./evidence-details.ts";

const tag = /<(\/?details)(?:\s+open(?:=(?:""|''|"open"|'open'|open))?)?\s*>/gi;
export const notionToggleOpening =
  /^<toggle(?:[ \t]+heading="h([1-4])")?>(?=[ \t]*(?:\r?\n|$))/u;

interface MarkdownToggle {
  open: boolean;
  level: number | null;
  summary: string;
  summaryOffset: number;
  body: string;
  bodyOffset: number;
  evidence?: { opening: string; closing: string; openMobile?: boolean };
}

function readNotionToggle(raw: string): MarkdownToggle | undefined {
  const opening = notionToggleOpening.exec(raw);
  const closing = /\r?\n<\/toggle>[ \t]*(?:\r?\n[ \t]*)*$/u.exec(raw);
  const titleStart = raw.indexOf("\n") + 1;
  if (!opening || !closing || !titleStart || titleStart > closing.index) return;
  const inner = raw.slice(titleStart, closing.index);
  const parts = /^([^\r\n]*)(?:(\r?\n[ \t]*(?:\r?\n|$))([\s\S]*))?$/u.exec(
    inner,
  );
  if (!parts) return;
  const title = parts[1] ?? "";
  const summary = title.trim();
  return {
    open: false,
    level: opening[1] ? Number(opening[1]) : null,
    summary: summary === "<p />" ? "" : summary,
    summaryOffset: titleStart + title.length - title.trimStart().length,
    body: parts[3] ?? "",
    bodyOffset: titleStart + title.length + (parts[2]?.length ?? 0),
  };
}

function readEvidenceToggle(raw: string): MarkdownToggle | undefined {
  const details = readEvidenceDetailsOpening(raw);
  if (!details) return;
  const rest = raw.slice(details.source.length);
  const closing =
    /(?:^|\r?\n)[ \t]*(\{%[ \t]*\/details[ \t]*%\})[ \t\r\n]*$/u.exec(rest);
  if (!closing?.[1]) return;
  const gap = /^[ \t]*\r?\n(?:[ \t]*\r?\n)*/u.exec(rest);
  const bodyStart = gap?.[0].length ?? 0;
  return {
    level: null,
    open: details.open,
    summary: details.title,
    summaryOffset: details.titleStart + 1,
    body: rest.slice(bodyStart, closing.index),
    bodyOffset: details.source.length + bodyStart,
    evidence: {
      opening: details.source,
      closing: closing[1],
      openMobile: details.openMobile,
    },
  };
}

export function readMarkdownToggle(raw: string): MarkdownToggle | undefined {
  if (raw.startsWith("{%")) return readEvidenceToggle(raw);
  const opening =
    /^\s*<details(\s+open(?:=(?:""|''|"open"|'open'|open))?)?\s*>\s*<summary>/i.exec(
      raw,
    );
  if (!opening) return readNotionToggle(raw);
  // The first summary ends the label. Nested details belong to the body.
  const summaryEnd = /<\/summary>/i.exec(raw);
  const closing = /<\/details>\s*$/i.exec(raw);
  if (!summaryEnd || !closing || summaryEnd.index >= closing.index) return;
  const labelSource = raw.slice(opening[0].length, summaryEnd.index);
  const label = labelSource.trim();
  const heading = /^<h([1-6])>([\s\S]*?)<\/h\1>$/i.exec(label);
  const summary = heading?.[2] ?? label;
  const body = raw
    .slice(summaryEnd.index + summaryEnd[0].length, closing.index)
    .trimStart();
  return {
    open: Boolean(opening[1]),
    level: heading ? Number(heading[1]) : null,
    summary,
    summaryOffset:
      opening[0].length +
      labelSource.length -
      labelSource.trimStart().length +
      (heading ? 4 : 0),
    body,
    bodyOffset: closing.index - body.length,
  };
}

export function toggleMarkdownSource(
  source: string,
  start: number,
  end: number,
) {
  const prefix = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
  const raw = source.slice(start, end);
  if (!prefix || !/^[ \t>]+$/u.test(prefix)) return raw;
  return raw
    .split("\n")
    .map((line, index) => {
      if (!index) return line;
      if (line.startsWith(prefix)) return line.slice(prefix.length);
      return line.trimEnd() === prefix.trimEnd()
        ? line.slice(line.trimEnd().length)
        : line;
    })
    .join("\n");
}

/** A CommonMark HTML block ends at a blank line, even inside a details element. */
export function groupMarkdownToggles<T extends RootContent>(
  nodes: T[],
  source: string,
): (T | Extract<RootContent, { type: "html" }>)[] {
  const blocks: (T | Extract<RootContent, { type: "html" }>)[] = [];
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!node) continue;
    const isolated = isolatedHtmlBlock(nodes, index, source);
    if (isolated) {
      blocks.push(isolated.block);
      index = isolated.endIndex;
      continue;
    }
    const start = node.position?.start;
    if (
      node.type !== "html" ||
      start?.offset === undefined ||
      !/^\s*<details[\s>]/i.test(node.value)
    ) {
      blocks.push(node);
      continue;
    }
    let depth = 0;
    let endIndex = index;
    for (; endIndex < nodes.length; endIndex++) {
      const part = nodes[endIndex];
      if (part?.type !== "html") continue;
      for (const [, name] of part.value.matchAll(tag))
        depth += name?.startsWith("/") ? -1 : 1;
      if (depth <= 0) break;
    }
    const end = nodes[endIndex]?.position?.end;
    if (depth === 0 && end?.offset !== undefined) {
      const block = {
        type: "html" as const,
        value: "",
        position: { start, end },
      };
      const value = toggleMarkdownSource(source, start.offset, end.offset);
      if (readMarkdownToggle(value)) {
        blocks.push({ ...block, value });
        index = endIndex;
        continue;
      }
    }
    blocks.push(node);
  }
  return blocks;
}

const isolatedHtmlOpening = /^\{%\s*html\s*%\}/u;
const isolatedHtmlClosing = /\{%\s*\/html\s*%\}$/u;

/**
 * 06 FM-02: a `{% html %}` block whose content has HTML lines or blank lines
 * parses as several Markdown blocks. It stays one raw block so it shows in one
 * isolated frame and its source is written back as is.
 */
function isolatedHtmlBlock(
  nodes: readonly RootContent[],
  index: number,
  source: string,
) {
  const first = nodes[index];
  const start = first?.position?.start;
  const firstEnd = first?.position?.end.offset;
  if (
    first?.type !== "paragraph" ||
    start?.offset === undefined ||
    firstEnd === undefined
  )
    return;
  const opening = source.slice(start.offset, firstEnd).trimEnd();
  if (!isolatedHtmlOpening.test(opening) || isolatedHtmlClosing.test(opening))
    return;
  for (let endIndex = index + 1; endIndex < nodes.length; endIndex++) {
    const end = nodes[endIndex]?.position?.end;
    if (end?.offset === undefined) return;
    if (
      !isolatedHtmlClosing.test(
        source.slice(start.offset, end.offset).trimEnd(),
      )
    )
      continue;
    return {
      endIndex,
      block: {
        type: "html" as const,
        value: toggleMarkdownSource(source, start.offset, end.offset),
        position: { start, end },
      },
    };
  }
}
