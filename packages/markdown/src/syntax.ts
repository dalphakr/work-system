import { nameToEmoji } from "gemoji";
import type { Node, Nodes, PhrasingContent, RootContent, Text } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { workMath } from "./math-syntax.ts";
import { namedAnchorPair } from "./named-anchor.ts";

const projectResultBlock =
  /^[ \t>]*(?:`{3,}|~{3,})[ \t]*(?:query|base)[ \t]*$/im;

/**
 * The document path of a query or base result link `[[path.md]]` when the
 * source has a query or base block (06 FM-02). The host opens it only after
 * resolving it within the reader's access like any other link.
 */
export function projectResultLink(source: string, markdown: string) {
  const path = /^\[\[([^[\]\n|#^]+\.(?:md|markdown))\]\]$/iu.exec(
    markdown,
  )?.[1];
  return path !== undefined && projectResultBlock.test(source)
    ? path
    : undefined;
}

export function sourceOf(source: string, node: Node): string {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined
    ? ""
    : source.slice(start, end);
}

interface ScannedTag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  start: number;
  end: number;
}

const tagOpenPattern = /^\{%\s*(\/?)([a-zA-Z_][\w.-]*)(?=\s|\/?%\})/u;

function findTagClose(
  text: string,
  from: number,
  limit: number,
  respectQuotes: boolean,
): number {
  let quote = "";
  for (let i = from; i < limit; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && i + 1 < limit) i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (
      respectQuotes &&
      (ch === '"' || ch === "'") &&
      (i === from || /[\s=(,[]/.test(text[i - 1] ?? ""))
    ) {
      quote = ch;
      continue;
    }
    if (ch === "%" && i + 1 < limit && text[i + 1] === "}") return i + 2;
  }
  return -1;
}

function scanTag(
  text: string,
  start: number,
  limit = text.length,
): ScannedTag | undefined {
  if (start + 4 > limit || text[start] !== "{" || text[start + 1] !== "%")
    return;
  const header = tagOpenPattern.exec(text.slice(start, limit));
  if (!header?.[2]) return;
  const bodyStart = start + header[0].length;
  let end = findTagClose(text, bodyStart, limit, true);
  if (end < 0) end = findTagClose(text, bodyStart, limit, false);
  if (end < 0) return;
  const closing = Boolean(header[1]);
  const selfClosing = !closing && end >= start + 3 && text[end - 3] === "/";
  return { name: header[2], closing, selfClosing, start, end };
}

function precedingBackslashes(text: string, index: number): number {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) count++;
  return count;
}

/** True when the block is a single `{% ws_widget ... %}` tag (06 FM-10). */
export function isWidgetBlock(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{%") || !trimmed.endsWith("%}")) return false;
  const tag = scanTag(trimmed, 0);
  return (
    !!tag &&
    !tag.closing &&
    tag.name === "ws_widget" &&
    tag.end === trimmed.length
  );
}

/** True when the block is a standalone `{% ... %}` tag or matched paired tag block (01 M-04, 06 FM-03). */
export function isTagBlock(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{%") || !trimmed.endsWith("%}")) return false;
  const first = scanTag(trimmed, 0);
  if (!first) return false;
  if (first.end === trimmed.length) return true;
  if (first.closing || first.selfClosing) return false;
  let depth = 1;
  let cursor = first.end;
  while (cursor < trimmed.length) {
    const next = trimmed.indexOf("{%", cursor);
    if (next < 0) return false;
    if (precedingBackslashes(trimmed, next) % 2) {
      cursor = next + 2;
      continue;
    }
    const tag = scanTag(trimmed, next);
    if (!tag) {
      cursor = next + 2;
      continue;
    }
    cursor = tag.end;
    if (tag.name === first.name && !tag.selfClosing) {
      depth += tag.closing ? -1 : 1;
      if (depth === 0) return tag.end === trimmed.length;
    }
  }
  return false;
}

function displayMathValue(node: RootContent, source: string) {
  if (node.type === "math" || (node.type === "code" && node.lang === "math"))
    return node.value;
  if (node.type !== "paragraph") return;
  // `\[…\]` on its own lines is a math block (상세 기획 11).
  const bracketed = /^\\\[((?:(?!\\\])[\s\S])+)\\\]$/u.exec(
    sourceOf(source, node).trim(),
  );
  if (bracketed?.[1]?.trim()) return bracketed[1].trim();
  if (node.children.length !== 1) return;
  const [child] = node.children;
  if (
    child?.type === "inlineMath" &&
    /^\$\$(?![\s$])[^\n]*[^\s$]\$\$$/u.test(sourceOf(source, node).trimEnd())
  )
    return child.value;
}

const sourceBlockKinds = [
  "mermaid",
  "geojson",
  "topojson",
  "stl",
  "query",
  "base",
] as const;

export type DisplayBlockKind = "math" | (typeof sourceBlockKinds)[number];

function isSourceBlockKind(
  lang: string | null | undefined,
): lang is (typeof sourceBlockKinds)[number] {
  return sourceBlockKinds.some((kind) => kind === lang);
}

export function isDisplayBlockKind(value: unknown): value is DisplayBlockKind {
  return value === "math" || sourceBlockKinds.some((kind) => kind === value);
}

export function displayBlock(
  node: RootContent,
  source: string,
): { kind: DisplayBlockKind; value: string } | undefined {
  if (node.type === "code" && isSourceBlockKind(node.lang))
    return { kind: node.lang, value: node.value };
  const formula = displayMathValue(node, source);
  if (formula !== undefined) return { kind: "math", value: formula };
}

export function isRawBlock(node: RootContent, source: string): boolean {
  switch (node.type) {
    case "html":
    case "yaml":
    case "math":
    case "footnoteDefinition":
      return true;
    case "code":
      return [
        "math",
        "mermaid",
        "geojson",
        "topojson",
        "stl",
        "query",
        "base",
      ].includes(node.lang ?? "");
    case "paragraph": {
      const raw = sourceOf(source, node);
      return (
        /^(?:%%|::[\w-]+(?:[{[]|\s|$))/.test(raw) ||
        /^\\\[[\s\S]*\\\]\s*$/.test(raw) ||
        isTagBlock(raw)
      );
    }
    default:
      return false;
  }
}

export type InlineFootnoteSource = { start: number; end: number };

export type RawInlineNode = {
  kind: "raw";
  anchor?: string;
  hiddenComment?: true;
  inlineFootnote?: InlineFootnoteSource;
  raw: string;
  label: string;
};

const asciiPunctuation = /[!"#$%&'()*+,-./:;<=>?@[\\\]^_`{|}~]/;

function valueIndexAt(raw: string, value: string, target: number): number {
  if (raw === value) return target;
  let r = 0;
  let v = 0;
  while (r < target && r < raw.length && v < value.length) {
    const ch = raw[r];
    if (ch === "\r" && raw[r + 1] === "\n" && value[v] === "\n") {
      r += 2;
      v += 1;
    } else if (
      ch === "\\" &&
      r + 1 < raw.length &&
      raw[r + 1] === value[v] &&
      asciiPunctuation.test(raw[r + 1] ?? "")
    ) {
      r += 2;
      v += 1;
    } else if (ch === "&" && value[v] !== "&") {
      const semi = raw.indexOf(";", r + 1);
      if (semi > r && semi - r <= 32) {
        r = semi + 1;
        v += 1;
      } else {
        r += 1;
        v += 1;
      }
    } else if (ch === value[v]) {
      r += 1;
      v += 1;
    } else {
      r += 1;
    }
  }
  return v;
}

function sliceTextNode(
  node: Text,
  source: string,
  from: number,
  to: number,
): Text | undefined {
  if (from >= to) return;
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return;
  if (from === start && to === end) return node;
  const raw = source.slice(start, end);
  const valueStart = valueIndexAt(raw, node.value, from - start);
  const valueEnd = valueIndexAt(raw, node.value, to - start);
  const value = node.value.slice(valueStart, valueEnd);
  if (!value) return;
  return {
    type: "text",
    value,
    position: {
      start: { line: 0, column: 0, offset: from },
      end: { line: 0, column: 0, offset: to },
    },
  };
}

function insideInlineCode(
  nodes: readonly PhrasingContent[],
  startIndex: number,
  endOffset: number,
): boolean {
  for (let i = startIndex; i < nodes.length; i++) {
    const candidate = nodes[i];
    const s = candidate?.position?.start.offset;
    const e = candidate?.position?.end.offset;
    if (s === undefined || e === undefined) continue;
    if (endOffset <= s) break;
    if (endOffset > s && endOffset <= e)
      return candidate?.type === "inlineCode";
  }
  return false;
}

function findMustacheEnd(text: string, start: number, limit: number): number {
  let quote = "";
  for (let i = start + 2; i < limit; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && i + 1 < limit) i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (
      (ch === '"' || ch === "'") &&
      (i === start + 2 || /[\s|(,[]/.test(text[i - 1] ?? ""))
    ) {
      quote = ch;
      continue;
    }
    if (
      ch === "}" &&
      i + 1 < limit &&
      text[i + 1] === "}" &&
      precedingBackslashes(text, i) % 2 === 0
    ) {
      return i > start + 2 ? i + 2 : -1;
    }
  }
  return -1;
}

function findCommentEnd(text: string, start: number, limit: number): number {
  for (let i = start + 2; i + 1 < limit; i++) {
    if (
      text[i] === "%" &&
      text[i + 1] === "%" &&
      precedingBackslashes(text, i) % 2 === 0
    ) {
      return i > start + 2 ? i + 2 : -1;
    }
  }
  return -1;
}

function findInlineFootnoteEnd(
  text: string,
  start: number,
  limit: number,
  inCode: (offset: number) => boolean,
): number {
  let depth = 1;
  for (let i = start + 2; i < limit; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < limit) {
      i++;
      continue;
    }
    if ((ch === "[" || ch === "]") && inCode(i + 1)) continue;
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return i > start + 2 ? i + 1 : -1;
    }
  }
  return -1;
}

export function inlineFootnoteContent(
  source: string,
  { start, end }: InlineFootnoteSource,
): PhrasingContent[] {
  return (
    reparseInlineRange(source, start, end) ?? [
      { type: "text", value: source.slice(start, end) },
    ]
  );
}

// `\(…\)` and `\[…\]` inside a sentence (상세 기획 11).
function findLatexMathEnd(
  text: string,
  start: number,
  limit: number,
  close: ")" | "]",
): number {
  for (let i = start + 2; i + 1 < limit; i++) {
    if (
      text[i] === "\\" &&
      text[i + 1] === close &&
      precedingBackslashes(text, i) % 2 === 0
    ) {
      return i > start + 2 ? i + 2 : -1;
    }
  }
  return -1;
}

/**
 * The formula of inline math source: `$x$`, `$$x$$`, GitHub's `$\`x\`$`,
 * `\(x\)` and `\[x\]` (상세 기획 11, 06 FM-02 4단계).
 */
export function inlineMathFormula(raw: string): string | undefined {
  // Pair the longest matching backtick fences that leave a nonempty formula.
  if (raw.startsWith("$") && raw.endsWith("$")) {
    let start = 1;
    let end = raw.length - 1;
    while (end - start > 2 && raw[start] === "`" && raw[end - 1] === "`") {
      start++;
      end--;
    }
    if (start > 1) return raw.slice(start, end).trim() || undefined;
  }
  const formula =
    /^\$\$([\s\S]+)\$\$$/u.exec(raw)?.[1] ??
    /^\$([\s\S]+)\$$/u.exec(raw)?.[1] ??
    /^\\\(([\s\S]+)\\\)$/u.exec(raw)?.[1] ??
    /^\\\[([\s\S]+)\\\]$/u.exec(raw)?.[1];
  return formula?.trim() || undefined;
}

const inlineParser = {
  extensions: [gfm(), ...workMath()],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
};

function shiftPositions(node: PhrasingContent, delta: number): void {
  if (node.position) {
    if (node.position.start.offset !== undefined) {
      node.position.start.offset += delta;
    }
    if (node.position.end.offset !== undefined) {
      node.position.end.offset += delta;
    }
  }
  if ("children" in node) {
    for (const child of node.children) {
      shiftPositions(child, delta);
    }
  }
}

function reparseInlineRange(
  source: string,
  from: number,
  to: number,
): PhrasingContent[] | undefined {
  if (from >= to) return [];
  const slice = source.slice(from, to);
  if (/[\r\n]/.test(slice)) return undefined;
  const tree = fromMarkdown(`}${slice} x`, inlineParser);
  const paragraph = tree.children[0];
  if (tree.children.length !== 1 || paragraph?.type !== "paragraph") {
    return undefined;
  }
  const children = [...paragraph.children];
  const first = children[0];
  const last = children.at(-1);
  if (
    first?.type !== "text" ||
    !first.value.startsWith("}") ||
    last?.type !== "text" ||
    !last.value.endsWith(" x")
  ) {
    return undefined;
  }
  const delta = from - 1;
  for (const child of children) shiftPositions(child, delta);
  first.value = first.value.slice(1);
  if (first.position?.start.offset !== undefined) {
    first.position.start.offset += 1;
  }
  last.value = last.value.slice(0, -2);
  if (last.position?.end.offset !== undefined) {
    last.position.end.offset -= 2;
  }
  if (!last.value) children.pop();
  if (first !== last && !first.value) children.shift();
  return children;
}

/**
 * Group inline syntax that needs verbatim source (such as `{% ... %}`, `{{ ... }}`,
 * `%%...%%`, `^[...]`, unmatched `[^ref]`, and `\(...\)`) into verbatim raw
 * tokens before inline rendering or editing (01 M-04, 06 FM-03).
 */
export function groupRawInlines(
  nodes: readonly PhrasingContent[],
  source: string,
  commentsOnly = false,
): (PhrasingContent | RawInlineNode)[] {
  if (!nodes.length) return [];
  if (commentsOnly && !source.includes("%%")) return [...nodes];
  let containerEnd = 0;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const end = nodes[i]?.position?.end.offset;
    if (end !== undefined) {
      containerEnd = end;
      break;
    }
  }
  if (!containerEnd) return [...nodes];

  const output: (PhrasingContent | RawInlineNode)[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const current = nodes[i];
    if (!current) continue;
    const next = nodes[i + 1];
    const anchor = commentsOnly ? undefined : namedAnchorPair(current, next);
    if (anchor && next) {
      const raw = source.slice(
        current.position?.start.offset,
        next.position?.end.offset,
      );
      output.push({ kind: "raw", raw, label: "", anchor });
      i++;
      continue;
    }
    if (
      current.type !== "text" ||
      current.position?.start.offset === undefined ||
      current.position?.end.offset === undefined
    ) {
      output.push(current);
      continue;
    }

    let activeText: Text = current;
    let textEnd = current.position.end.offset;
    let pos = current.position.start.offset;
    let matched = false;

    const emitRaw = (
      start: number,
      end: number,
      label = source.slice(start, end),
      details?: Pick<RawInlineNode, "hiddenComment" | "inlineFootnote">,
    ) => {
      const before = sliceTextNode(activeText, source, pos, start);
      if (before) output.push(before);
      output.push({
        kind: "raw",
        raw: source.slice(start, end),
        label,
        ...details,
      });
      if (end <= textEnd) {
        pos = end;
      } else {
        const advanced = advanceAfterSpan(nodes, i, end, source, containerEnd);
        if (advanced.reparsed) {
          output.push(
            ...groupRawInlines(advanced.reparsed, source, commentsOnly),
          );
        }
        i = advanced.index;
        if (!advanced.text) {
          pos = textEnd;
        } else {
          activeText = advanced.text;
          textEnd = advanced.end;
          pos = advanced.pos;
        }
      }
      matched = true;
    };

    while (pos < textEnd) {
      matched = false;
      for (let at = pos; at < textEnd; at++) {
        const ch = source[at];
        const next = at + 1 < containerEnd ? source[at + 1] : undefined;
        let spanEnd = -1;

        const comment = ch === "%" && next === "%";
        const footnote = ch === "^" && next === "[";
        if (commentsOnly && !comment) continue;
        if (ch === "{" && next === "%") {
          if (precedingBackslashes(source, at) % 2) {
            emitRaw(at - 1, at + 2, "{%");
            break;
          }
          spanEnd = scanTag(source, at, containerEnd)?.end ?? -1;
        } else if (ch === "{" && next === "{") {
          if (precedingBackslashes(source, at) % 2) {
            emitRaw(at - 1, at + 2, "{{");
            break;
          }
          spanEnd = findMustacheEnd(source, at, containerEnd);
        } else if (comment) {
          if (precedingBackslashes(source, at) % 2) {
            emitRaw(at - 1, at + 2, "%%");
            break;
          }
          spanEnd = findCommentEnd(source, at, containerEnd);
        } else if (footnote && precedingBackslashes(source, at) % 2 === 0) {
          spanEnd = findInlineFootnoteEnd(source, at, containerEnd, (offset) =>
            insideInlineCode(nodes, i, offset),
          );
        } else if (
          ch === "[" &&
          next === "^" &&
          precedingBackslashes(source, at) % 2 === 0
        ) {
          const ref = /^\[\^[^\s\]\\]+\]/u.exec(source.slice(at, containerEnd));
          if (ref) spanEnd = at + ref[0].length;
        } else if (
          ch === "\\" &&
          (next === "(" || next === "[") &&
          precedingBackslashes(source, at) % 2 === 0
        ) {
          spanEnd = findLatexMathEnd(
            source,
            at,
            containerEnd,
            next === "(" ? ")" : "]",
          );
        }

        if (spanEnd > 0 && !insideInlineCode(nodes, i, spanEnd)) {
          emitRaw(
            at,
            spanEnd,
            undefined,
            comment
              ? { hiddenComment: true }
              : footnote
                ? { inlineFootnote: { start: at + 2, end: spanEnd - 1 } }
                : undefined,
          );
          break;
        }
      }

      if (!matched) {
        const rest = sliceTextNode(activeText, source, pos, textEnd);
        if (rest) output.push(rest);
        break;
      }
    }
  }
  return output;
}

const htmlCommentPrefix = /^(?:[ \t]*<!--[\s\S]*?-->)+/u;

export function htmlCommentTail(value: string) {
  const leading = htmlCommentPrefix.exec(value);
  return leading ? value.slice(leading[0].length) : undefined;
}

export function isHiddenInlineComment(node: PhrasingContent | RawInlineNode) {
  return "kind" in node
    ? node.hiddenComment === true
    : node.type === "html" && htmlCommentTail(node.value)?.trim() === "";
}

export function isHiddenCommentBlock(node: RootContent, source: string) {
  if (node.type === "html") return htmlCommentTail(node.value)?.trim() === "";
  if (node.type !== "paragraph" || !sourceOf(source, node).startsWith("%%"))
    return false;
  const parts = groupRawInlines(node.children, source, true);
  return (
    parts.some(isHiddenInlineComment) &&
    parts.every(
      (item) =>
        isHiddenInlineComment(item) ||
        (!("kind" in item) && item.type === "text" && !item.value.trim()),
    )
  );
}

export function visibleMarkdownBlocks<T extends RootContent>(
  nodes: readonly T[],
  source: string,
): T[] {
  const visible: T[] = [];
  let noBlockCloser = false;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!node || isHiddenCommentBlock(node, source)) continue;
    if (
      !noBlockCloser &&
      node.type === "paragraph" &&
      /^%%[ \t]*(?:\r?\n|$)/u.test(sourceOf(source, node))
    ) {
      // An Obsidian block comment can contain blank lines. Only a delimiter
      // in a paragraph closes it, so a marker inside fenced code stays literal.
      const close = nodes.findIndex(
        (candidate, at) =>
          at > index &&
          candidate.type === "paragraph" &&
          /(?:^|\r?\n)[ \t]*%%[ \t]*$/u.test(sourceOf(source, candidate)),
      );
      if (close >= 0) {
        index = close;
        continue;
      }
      noBlockCloser = true;
    }
    visible.push(node);
  }
  return visible;
}

/** A posted Markdown attachment shows the first visible paragraph, or its first block
 * for documents made up solely of tables, code, etc. Do not split a multiline block. */
export function attachmentExcerpt(source: string) {
  const blocks = visibleMarkdownBlocks(
    fromMarkdown(source, inlineParser).children,
    source,
  );
  const definitions = blocks.filter((node) => node.type === "definition");
  const first =
    blocks.find((node) => node.type === "paragraph") ??
    blocks.find((node) => node.type !== "definition");
  if (!first) return "";
  return [first, ...definitions]
    .map((node) => sourceOf(source, node))
    .join("\n\n");
}

function advanceAfterSpan(
  nodes: readonly PhrasingContent[],
  startIndex: number,
  spanEnd: number,
  source: string,
  containerEnd: number,
): {
  index: number;
  text?: Text;
  pos: number;
  end: number;
  reparsed?: PhrasingContent[];
} {
  for (let j = startIndex + 1; j < nodes.length; j++) {
    const candidate = nodes[j];
    const s = candidate?.position?.start.offset;
    const e = candidate?.position?.end.offset;
    if (s === undefined || e === undefined) continue;
    if (e < spanEnd) continue;
    if (s >= spanEnd) return { index: j - 1, pos: spanEnd, end: spanEnd };
    if (e === spanEnd) return { index: j, pos: e, end: e };
    if (candidate?.type === "text") {
      return { index: j, text: candidate, pos: spanEnd, end: e };
    }

    const lineBreak = source.slice(spanEnd, containerEnd).search(/[\r\n]/);
    if (lineBreak < 0) {
      const reparsed = reparseInlineRange(source, spanEnd, containerEnd);
      if (reparsed) {
        return {
          index: nodes.length - 1,
          pos: containerEnd,
          end: containerEnd,
          reparsed,
        };
      }
    } else {
      const lineEnd = spanEnd + lineBreak;
      if (lineEnd >= e) {
        for (let k = j + 1; k < nodes.length; k++) {
          const nextNode = nodes[k];
          const ns = nextNode?.position?.start.offset;
          const ne = nextNode?.position?.end.offset;
          if (ns === undefined || ne === undefined) continue;
          if (ne <= lineEnd) continue;
          if (ns >= lineEnd) {
            const reparsed = reparseInlineRange(source, spanEnd, lineEnd);
            if (reparsed) {
              return { index: k - 1, pos: lineEnd, end: lineEnd, reparsed };
            }
            break;
          }
          if (nextNode?.type === "text") {
            const reparsed = reparseInlineRange(source, spanEnd, lineEnd);
            if (reparsed) {
              return {
                index: k,
                text: nextNode,
                pos: lineEnd,
                end: ne,
                reparsed,
              };
            }
            break;
          }
          const reparsed = reparseInlineRange(source, spanEnd, ns);
          if (reparsed) {
            return { index: k - 1, pos: ns, end: ns, reparsed };
          }
          break;
        }
      }
    }

    const tail: Text = {
      type: "text",
      value: source.slice(spanEnd, e),
      position: {
        start: { line: 0, column: 0, offset: spanEnd },
        end: { line: 0, column: 0, offset: e },
      },
    };
    return { index: j, text: tail, pos: spanEnd, end: e };
  }
  return { index: nodes.length - 1, pos: spanEnd, end: spanEnd };
}

interface WikiReference {
  start: number;
  kind: "wiki";
  raw: string;
  path: string;
  label: string;
  alias?: string;
  image: boolean;
}

type InlinePart =
  | string
  | WikiReference
  | { kind: "tag"; text: string }
  | { kind: "projectIssue"; text: string; identifier: string }
  | { kind: "literal"; text: string; raw: string; start?: number };

const markdownTagBody = String.raw`\p{L}[\p{L}\p{M}\p{N}_-]*(?:/[\p{L}\p{M}\p{N}_-]+)*(?![\p{L}\p{M}\p{N}_/#-])`;
const inlineReferenceStart = String.raw`(?<![^\s([{“‘"'])`;
const markdownTagPattern = new RegExp(
  `${inlineReferenceStart}#${markdownTagBody}`,
  "gu",
);
const markdownTagSourcePattern = new RegExp(
  String.raw`${inlineReferenceStart}\\*(#|&num;|&#0*35;|&#[xX]0*23;)(${markdownTagBody})`,
  "gu",
);

/** Match authored tags without treating numeric references or URL fragments as tags. */
export function markdownTags(text: string) {
  return text.matchAll(markdownTagPattern);
}

const projectIssuePrefix = String.raw`(?![Gg][Hh]\\?-)[A-Za-z][A-Za-z0-9]{1,9}`;
const projectIssueEnd = String.raw`(?![A-Za-z0-9_/#-])`;
const projectIssuePattern = new RegExp(
  String.raw`${inlineReferenceStart}${projectIssuePrefix}-\d{3,}${projectIssueEnd}`,
  "gu",
);
const projectIssueSourcePattern = new RegExp(
  String.raw`${inlineReferenceStart}(${projectIssuePrefix})(\\?)-(\d{3,})${projectIssueEnd}`,
  "gu",
);

export interface GithubReference {
  text: string;
  repository?: string;
  issue?: string;
  commit?: string;
}

const githubReferencePattern = new RegExp(
  String.raw`${inlineReferenceStart}(?:([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]+)(?:#([1-9]\d*)|@([0-9a-f]{7,40}))|[Gg][Hh]-([1-9]\d*)|#([1-9]\d*))(?![A-Za-z0-9_\/#@-])`,
  "gu",
);

/**
 * GitHub issue, PR and commit references in plain text: `#26`, `GH-26`,
 * `owner/repo#26` and `owner/repo@SHA` (상세 기획 11). `raw` is the source of
 * the text node, so a reference written with an escape stays text.
 */
export function githubReferenceParts(
  text: string,
  raw: string,
): (string | GithubReference)[] {
  const parts: (string | GithubReference)[] = [];
  let end = 0;
  for (const match of text.matchAll(githubReferencePattern)) {
    const [reference, repository, repositoryIssue, commit, ghIssue, issue] =
      match;
    const written = new RegExp(
      `(?<!\\\\)${reference.replace(/[.\\/-]/gu, "\\$&")}`,
    );
    if (!written.test(raw)) continue;
    parts.push(text.slice(end, match.index), {
      text: reference,
      repository,
      issue: repositoryIssue ?? ghIssue ?? issue,
      commit,
    });
    end = match.index + reference.length;
  }
  parts.push(text.slice(end));
  return parts.filter((part) => part !== "");
}

/**
 * Hides block IDs in reading view: ` ^release-check` at the end of a line, or a
 * line with only the ID after a list or quote (상세 기획 11).
 */
export function hideBlockIds(text: string): string {
  const parts: string[] = [];
  let cursor = 0;
  for (const id of text.matchAll(/\^[A-Za-z0-9-]+(?=\r?\n|$)/gu)) {
    let start = id.index;
    if (text[start - 1] === "\n") {
      start -= text[start - 2] === "\r" ? 2 : 1;
    } else {
      while (text[start - 1] === " " || text[start - 1] === "\t") start--;
      if (start !== 0 && start === id.index) continue;
    }
    parts.push(text.slice(cursor, start));
    cursor = id.index + id[0].length;
  }
  if (!cursor) return text;
  parts.push(text.slice(cursor));
  return parts.join("");
}

export function markdownProjectIssues(text: string) {
  return text.matchAll(projectIssuePattern);
}

export function declaredMarkdownProjectIssues(source: string) {
  const identifiers = new Set<string>();
  if (!/-\d{3,}/u.test(source)) return identifiers;
  function visit(node: Nodes) {
    if (node.type === "link" || node.type === "linkReference") return;
    if (node.type === "text") {
      for (const part of inlineParts(node, source)) {
        if (typeof part !== "string" && part.kind === "projectIssue")
          identifiers.add(part.identifier);
      }
    } else if ("children" in node) {
      node.children.forEach(visit);
    }
  }
  visit(fromMarkdown(source, inlineParser));
  return identifiers;
}

const wikiPattern = /(!?)\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]/gu;
const citationInlinePattern = new RegExp(
  `${wikiPattern.source}|(【F:[^†】]+†L\\d+(?:-L\\d+)?】)`,
  "gu",
);
const markdownInlinePattern = new RegExp(
  `${citationInlinePattern.source}|(${markdownTagPattern.source})|(${projectIssuePattern.source})`,
  "gu",
);

export function inlineParts(
  node: Text,
  source: string,
  includeReferences = true,
) {
  return splitInline(
    node,
    source,
    includeReferences ? markdownInlinePattern : citationInlinePattern,
  );
}

export function wikiParts(node: Text, source: string) {
  return splitInline(node, source, wikiPattern).map((part) =>
    typeof part === "string" || part.kind === "wiki" ? part : part.text,
  );
}

function splitInline(
  node: Text,
  source: string,
  pattern: RegExp,
): InlinePart[] {
  const rawText = sourceOf(source, node);
  const parts: InlinePart[] = [];
  const sourceTags = rawText.matchAll(markdownTagSourcePattern);
  const sourceIssues = rawText.matchAll(projectIssueSourcePattern);
  let end = 0;
  let rawEnd = 0;
  // Keep one source cursor so repeated escaped and live tokens stay in order.
  for (const match of node.value.matchAll(pattern)) {
    const [raw, embed, target, alias, citation, tag, projectIssue] = match;
    if (tag) {
      for (const original of sourceTags) {
        const [spelling, hash, name] = original;
        if (!hash || !name || original.index < rawEnd || `#${name}` !== tag)
          continue;
        const prefixLength = spelling.length - hash.length - name.length;
        if (prefixLength > 1) continue;
        parts.push(
          node.value.slice(end, match.index),
          spelling === tag
            ? { kind: "tag", text: tag }
            : { kind: "literal", text: tag, raw: spelling },
        );
        end = match.index + tag.length;
        rawEnd = original.index + spelling.length;
        break;
      }
      continue;
    }
    if (projectIssue) {
      for (const original of sourceIssues) {
        const [spelling, prefix, escapedHyphen, number] = original;
        if (original.index < rawEnd || `${prefix}-${number}` !== projectIssue)
          continue;
        parts.push(
          node.value.slice(end, match.index),
          escapedHyphen
            ? { kind: "literal", text: projectIssue, raw: spelling }
            : {
                kind: "projectIssue",
                text: projectIssue,
                identifier: projectIssue.toUpperCase(),
              },
        );
        end = match.index + projectIssue.length;
        rawEnd = original.index + spelling.length;
        break;
      }
      continue;
    }
    const originalIndex = rawText.indexOf(raw, rawEnd);
    if (originalIndex < 0) continue;
    rawEnd = originalIndex + raw.length;
    let escapes = 0;
    for (let i = originalIndex - 1; rawText[i] === "\\"; i--) escapes++;
    const before = node.value.slice(end, match.index);
    const start = (node.position?.start.offset ?? 0) + originalIndex;
    if (escapes % 2)
      parts.push(before, {
        kind: "literal",
        text: raw,
        raw: rawText.slice(originalIndex - 1, rawEnd),
      });
    else if (citation)
      parts.push(before, { kind: "literal", text: raw, raw, start });
    else if (target)
      parts.push(before, {
        kind: "wiki",
        start,
        raw,
        path: target.trim(),
        label: alias?.trim() || target.trim(),
        alias: alias?.trim() || undefined,
        image: embed === "!",
      });
    end = match.index + raw.length;
  }
  parts.push(node.value.slice(end));
  return parts;
}

export function rawInline(
  node: PhrasingContent,
  source: string,
): string | undefined {
  if (
    node.type === "html" ||
    node.type === "inlineMath" ||
    node.type === "footnoteReference"
  ) {
    return sourceOf(source, node);
  }
}

export interface FileReference {
  path: string;
  projectId?: string;
  /** Ordinal of the matched file mention in the posted Markdown source. */
  selectedOrdinal?: number;
  line?: number;
  endLine?: number;
  heading?: string;
  block?: string;
  ref?: string;
  page?: number;
}

export interface SkillReference {
  harness: "codex" | "claude" | "work-system";
  name: string;
}

export function skillReference(
  url: string | undefined,
): SkillReference | undefined {
  const [, harness, segment] =
    /^skill:\/\/(codex|claude|work-system)\/([^\s/?#]+)$/u.exec(url ?? "") ??
    [];
  if (
    (harness !== "codex" &&
      harness !== "claude" &&
      harness !== "work-system") ||
    !segment
  )
    return;
  try {
    const name = decodeURIComponent(segment);
    if (name.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name))
      return { harness, name };
  } catch {
    // An invalid percent escape is not a skill reference.
  }
}

export function skillReferenceUrl(reference: SkillReference): string {
  const name = encodeURIComponent(reference.name).replace(
    /[()]/gu,
    (character) => (character === "(" ? "%28" : "%29"),
  );
  return `skill://${reference.harness}/${name}`;
}

export function fileReference(url: string): FileReference | undefined {
  const hash = url.indexOf("#");
  const pathname = hash < 0 ? url : url.slice(0, hash);
  if (
    !pathname ||
    pathname.startsWith("//") ||
    pathname.includes("?") ||
    pathname.includes("\\")
  )
    return;
  const [, path = pathname, line] = /^(.*):([1-9]\d*)$/.exec(pathname) ?? [];
  if (!path || path.includes(":")) return;
  try {
    const decoded = decodeURIComponent(path);
    if (
      decoded.includes("\\") ||
      decoded.includes(":") ||
      decoded.startsWith("//") ||
      Array.from(decoded).some(hasControlCharacter)
    )
      return;
    return {
      path: decoded,
      ...fileFragmentPosition(url, decoded),
      ...(line && Number.isSafeInteger(Number(line))
        ? { line: Number(line) }
        : {}),
    };
  } catch {
    return undefined;
  }
}

function hasControlCharacter(character: string): boolean {
  const code = character.charCodeAt(0);
  return code < 32 || code === 127;
}

function pdfPage(fragment: string) {
  const match = /^#page=([1-9]\d*)$/u.exec(fragment);
  const page = Number(match?.[1]);
  return Number.isSafeInteger(page) ? page : undefined;
}

/** Resolve the fragment against the matched file, including extensionless Wiki references. */
export function fileFragmentPosition(
  url: string,
  path: string,
): Pick<FileReference, "page" | "heading" | "block" | "line" | "endLine"> {
  const hash = url.indexOf("#");
  if (hash < 0) return {};
  const fragment = url.slice(hash);
  const page = pdfPage(fragment);
  if (page) return { page };
  if (!/\.(md|markdown)$/iu.test(path)) return {};
  try {
    const anchor = decodeURIComponent(fragment.slice(1));
    if (!anchor || Array.from(anchor).some(hasControlCharacter)) return {};
    const lines = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/u.exec(anchor);
    if (lines) {
      const line = Number(lines[1]);
      const endLine = Number(lines[2] ?? line);
      if (!Number.isSafeInteger(endLine) || endLine < line) return {};
      return lines[2] ? { line, endLine } : { line };
    }
    if (anchor.startsWith("^"))
      return anchor.length > 1 ? { block: anchor.slice(1) } : {};
    return { heading: anchor };
  } catch {
    return {};
  }
}

export function attachmentReference(uri: string | undefined) {
  const match =
    /^attachment:\/\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(#.*)?$/i.exec(
      uri ?? "",
    );
  if (!match?.[1]) return;
  const id = match[1].toLowerCase();
  if (!match[2]) return { id };
  const page = pdfPage(match[2]);
  if (page) return { id, page };
}

export function attachmentId(uri: string | undefined) {
  return attachmentReference(uri)?.id;
}

export function threadReference(uri: string | undefined) {
  const match =
    /^thread:\/\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(
      uri ?? "",
    );
  if (match?.[1]) return { id: match[1] };
}

export interface MemberReference {
  id: string;
}

export function memberReference(
  uri: string | undefined,
): MemberReference | undefined {
  const [, segment] = /^member:\/\/([^\s/?#]+)$/iu.exec(uri ?? "") ?? [];
  if (!segment) return;
  try {
    const id = decodeURIComponent(segment);
    if (id.trim() && !Array.from(id).some(hasControlCharacter)) return { id };
  } catch {
    // An invalid percent escape is not a member reference.
  }
}

// A cloud Agent mention, [@alias](agent://{id}) (P-249, 상세 기획 11).
export function agentReference(
  uri: string | undefined,
): { id: string } | undefined {
  const match =
    /^agent:\/\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(
      uri ?? "",
    );
  if (match?.[1]) return { id: match[1] };
}

/**
 * The name of a skill or app mention written as a link: `[$name](…/SKILL.md)`
 * or `[$CRM](app://crm)` (상세 기획 11).
 */
export function dollarLinkName(label: string, url: string): string | undefined {
  const name = /^\$(\S.*)$/u.exec(label.trim())?.[1]?.trim();
  if (name && (/^app:\/\/\S+$/iu.test(url) || /(?:^|\/)SKILL\.md$/u.test(url)))
    return name;
}

/**
 * Links to other apps' items keep their address and label, but don't open
 * (상세 기획 11).
 */
export function preservedLinkAddress(url: string): boolean {
  return (
    /^(?:plugin|mcp-resource|codex-file-mention|sites-project|chatgpt-conversation|agent|subagent|app):\/\/\S/iu.test(
      url,
    ) || /^(?:codex:\/\/review|obsidian:\/\/open)(?:[/?#]|$)/iu.test(url)
  );
}

export function safeUrl(url: string, image = false): string | undefined {
  const value = url.trim();
  if (
    !value ||
    value.startsWith("//") ||
    value.includes("\\") ||
    Array.from(value).some(hasControlCharacter)
  )
    return;
  if (fileReference(value)?.line && !value.includes("/")) return `./${value}`;
  const scheme = /^([^/?#]*):/.exec(value)?.[1]?.toLowerCase();
  if (
    !scheme ||
    scheme === "http" ||
    scheme === "https" ||
    (!image && scheme === "mailto")
  )
    return value;
}

export function relativeFilePath(path: string, documentPath?: string): string {
  if (!documentPath) return path;
  const from = documentPath.split("/").slice(0, -1);
  const to = path.split("/");
  while (from.length > 0 && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  return [...from.map(() => ".."), ...to].join("/");
}

function withoutTrailingSlashes(path: string) {
  let end = path.length;
  while (path[end - 1] === "/") end--;
  return path.slice(0, end);
}

export function resolveFile(
  url: string,
  context: { localRoot?: string; documentPath?: string },
): FileReference | undefined {
  const file = fileReference(url);
  if (!file) return;
  const absolute = file.path.startsWith("/");
  const root = withoutTrailingSlashes(context.localRoot ?? "");
  if (absolute && (!root || !file.path.startsWith(`${root}/`))) return;
  const path = absolute && root ? file.path.slice(root.length + 1) : file.path;
  const parts = absolute
    ? []
    : (context.documentPath?.split("/").slice(0, -1) ?? []);
  for (const part of path.split("/")) {
    if (part === "..") {
      if (parts.length === 0) return;
      parts.pop();
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  if (parts.length > 0) return { ...file, path: parts.join("/") };
}

export function wikiFileName(path: string) {
  return path.replace(/\.md$/i, "");
}

function wikiPathMatches(path: string, target: string): boolean {
  const full = path.toLowerCase();
  const name = target.toLowerCase();
  const matches = (candidate: string) =>
    candidate === name || candidate.endsWith(`/${name}`);
  if (matches(full)) return true;
  const basename = name.slice(name.lastIndexOf("/") + 1);
  if (basename.lastIndexOf(".") > 0) return false;
  return matches(full.replace(/([^/])\.[^./]+$/u, "$1"));
}

export type WikiAliasesByPath = ReadonlyMap<string, readonly string[]>;

export function isBareWikiName(target: string): boolean {
  return !target.includes("/") && target.lastIndexOf(".") <= 0;
}

function wikiCandidateMatches(
  path: string,
  target: string,
  aliases?: WikiAliasesByPath,
): boolean {
  if (wikiPathMatches(path, target)) return true;
  // Explicit paths and extensions must describe the actual file.
  if (!aliases || !isBareWikiName(target) || !/\.(?:md|markdown)$/i.test(path))
    return false;
  const name = target.toLowerCase();
  return (
    aliases.get(path)?.some((alias) => alias.toLowerCase() === name) ?? false
  );
}

/** Select a Wiki target from the caller's readable project paths (FM-07). */
export function matchWikiPath(
  targetPath: string,
  files: readonly string[],
  documentPath?: string,
  aliasesByPath?: WikiAliasesByPath,
): string | undefined {
  const folderOf = (path: string) =>
    path.split("/").slice(0, -1).join("/").toLowerCase();
  const folder = folderOf(documentPath ?? "");
  const inFolder = (path: string) =>
    !!documentPath && folderOf(path) === folder;
  const matches = files.filter((path) =>
    wikiCandidateMatches(path, targetPath, aliasesByPath),
  );
  return matches.sort(
    (left, right) =>
      Number(inFolder(right)) - Number(inFolder(left)) ||
      left.length - right.length ||
      (left < right ? -1 : left > right ? 1 : 0),
  )[0];
}

export function pickerWikiPath(
  path: string,
  files: readonly string[],
  aliasesByPath?: WikiAliasesByPath,
): string {
  const short = wikiFileName(path);
  const name = short.slice(short.lastIndexOf("/") + 1);
  if (
    wikiPathMatches(path, name) &&
    !files.some(
      (file) =>
        file !== path && wikiCandidateMatches(file, name, aliasesByPath),
    )
  )
    return name;
  if (
    wikiPathMatches(path, short) &&
    !files.some(
      (file) =>
        file !== path && wikiCandidateMatches(file, short, aliasesByPath),
    )
  )
    return short;
  return path;
}

export function resolveWikiFile(
  url: string,
  context: {
    files?: readonly string[];
    aliasesByPath?: WikiAliasesByPath;
    documentPath?: string;
    localRoot?: string;
  },
): FileReference | undefined {
  const file = fileReference(url);
  if (!file) return;
  if (/^(?:\.\.?\/|\/)/.test(file.path)) return resolveFile(url, context);
  const path = matchWikiPath(
    file.path,
    context.files ?? [],
    context.documentPath,
    context.aliasesByPath,
  );
  if (path) return { ...file, path, ...fileFragmentPosition(url, path) };
  if (
    file.path.includes("/") &&
    !file.path.split("/").some((part) => part === ".." || part === ".")
  )
    return file;
}

export function encodeFilePath(path: string): string {
  return path.replace(/[%#?]/g, (character) => encodeURIComponent(character));
}

export function imageUrl(
  url: string,
  context?: {
    localRoot?: string;
    documentPath?: string;
    resolveImage?: (path: string) => string | undefined;
  },
): string | undefined {
  const file = context?.resolveImage ? resolveFile(url, context) : undefined;
  const resolved = file ? context?.resolveImage?.(file.path) : url;
  return resolved ? safeUrl(resolved, true) : undefined;
}

type InlineItem = PhrasingContent | RawInlineNode;

export const markdownColors = [
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
] as const;
export type MarkdownColor = (typeof markdownColors)[number];
export type MarkdownColorRole = "text" | "background";
export type MarkdownInlineColor = {
  color: MarkdownColor;
  role: MarkdownColorRole;
};

const colorSpanOpenPattern =
  /^<span[ \t]+color[ \t]*=[ \t]*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'=<>`]+))[ \t]*>$/iu;
const colorStyleOpenPattern =
  /^<(span|p)[ \t]+style[ \t]*=[ \t]*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'=<>`]+))[ \t]*>$/iu;
const colorSpanClosePattern = /^<\/span[ \t]*>$/iu;
const colorParagraphOpenPattern =
  /^<p[ \t]+color[ \t]*=[ \t]*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'=<>`]+))[ \t]*>$/iu;
const colorParagraphClosePattern = /^<\/p[ \t]*>$/iu;

export function parseMarkdownColorValue(
  raw: string,
): MarkdownInlineColor | undefined {
  const normalized = raw.toLowerCase();
  const background = normalized.endsWith("_bg");
  const candidate = background ? normalized.slice(0, -3) : normalized;
  const color = markdownColors.find((name) => name === candidate);
  if (!color) return;
  return {
    color,
    role: background ? "background" : "text",
  };
}

export function parseInlineColorSpanOpen(
  raw: string,
): MarkdownInlineColor | undefined {
  const match = colorSpanOpenPattern.exec(raw);
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value ? parseMarkdownColorValue(value) : undefined;
}

type HtmlInlineColors = { color?: string; backgroundColor?: string };

const colorDeclaration = /^(color|background-color)\s*:/iu;
const colorValue =
  /^(?:[a-z]+|#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([a-z\d+.%,/ -]+\))$/iu;

export function readHtmlInlineColors(
  style: string,
): HtmlInlineColors | undefined {
  const colors: HtmlInlineColors = {};
  for (const declaration of style.split(";")) {
    const rule = declaration.trim();
    if (!rule) continue;
    const match = colorDeclaration.exec(rule);
    if (!match) return;
    const property = match[1]?.toLowerCase();
    const value = rule.slice(match[0].length).trimStart();
    if (!value || !colorValue.test(value)) return;
    if (property === "color") colors.color = value;
    else colors.backgroundColor = value;
  }
  if (colors.color || colors.backgroundColor) return colors;
}

function parseColorStyleOpen(raw: string, tag: "span" | "p") {
  const match = colorStyleOpenPattern.exec(raw);
  if (match?.[1]?.toLowerCase() !== tag) return;
  const value = match[2] ?? match[3] ?? match[4];
  return value ? readHtmlInlineColors(value) : undefined;
}

export function parseStyleSpanOpen(raw: string) {
  return parseColorStyleOpen(raw, "span");
}

export function parseStyleParagraphOpen(raw: string) {
  return parseColorStyleOpen(raw, "p");
}

export function writeHtmlInlineColors({
  color,
  backgroundColor,
}: HtmlInlineColors) {
  return [
    color && `color: ${color}`,
    backgroundColor && `background-color: ${backgroundColor}`,
  ]
    .filter(Boolean)
    .join("; ");
}

export function isInlineColorSpanClose(raw: string): boolean {
  return colorSpanClosePattern.test(raw);
}

export function parseColorParagraphOpen(
  raw: string,
): MarkdownInlineColor | undefined {
  const match = colorParagraphOpenPattern.exec(raw);
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value ? parseMarkdownColorValue(value) : undefined;
}

export type MarkdownParagraphColor =
  | MarkdownInlineColor
  | { styleColors: HtmlInlineColors };

export function parseParagraphColors(
  raw: string,
): MarkdownParagraphColor | undefined {
  const palette = parseColorParagraphOpen(raw);
  if (palette) return palette;
  const styleColors = parseStyleParagraphOpen(raw);
  if (styleColors) return { styleColors };
}

export function isColorParagraphClose(raw: string): boolean {
  return colorParagraphClosePattern.test(raw);
}

export const obsidianHighlightColors = {
  "🔴": "red",
  "🟠": "orange",
  "🟡": "yellow",
  "🟢": "green",
  "🔵": "blue",
  "🟣": "purple",
} as const satisfies Record<string, MarkdownColor>;

export type ObsidianHighlightEmoji = keyof typeof obsidianHighlightColors;
export type ObsidianHighlightColor =
  (typeof obsidianHighlightColors)[ObsidianHighlightEmoji];

const obsidianHighlightEmojiByColor: Record<
  ObsidianHighlightColor,
  ObsidianHighlightEmoji
> = {
  red: "🔴",
  orange: "🟠",
  yellow: "🟡",
  green: "🟢",
  blue: "🔵",
  purple: "🟣",
};

const obsidianHighlightEmojiPattern = /^(🔴|🟠|🟡|🟢|🔵|🟣)/u;
const obsidianHighlightOpenPattern = /^==(🔴|🟠|🟡|🟢|🔵|🟣)( ?)$/u;

export function parseObsidianHighlightColor(
  raw: string,
): ObsidianHighlightColor | undefined {
  const normalized = raw.toLowerCase();
  return normalized in obsidianHighlightEmojiByColor
    ? (normalized as ObsidianHighlightColor)
    : undefined;
}

export function obsidianHighlightEmoji(
  color: ObsidianHighlightColor,
): ObsidianHighlightEmoji {
  return obsidianHighlightEmojiByColor[color];
}

export function parseObsidianHighlightOpen(raw: string):
  | {
      emoji: ObsidianHighlightEmoji;
      color: ObsidianHighlightColor;
      space: boolean;
    }
  | undefined {
  const match = obsidianHighlightOpenPattern.exec(raw);
  const emoji = match?.[1] as ObsidianHighlightEmoji | undefined;
  if (!emoji) return;
  return {
    emoji,
    color: obsidianHighlightColors[emoji],
    space: match?.[2] === " ",
  };
}

export type HtmlMarkSource<Tag extends string> = {
  tag: Tag;
  open: string;
  close: string;
  offset?: number;
  color?: MarkdownInlineColor;
  styleColors?: HtmlInlineColors;
  highlightColor?: ObsidianHighlightColor;
};

export function mapInlineUnderlines<T>(
  items: readonly InlineItem[],
  render: (item: InlineItem) => T[],
  wrap: (source: HtmlMarkSource<"u" | "ins">, children: T[]) => T[],
) {
  return mapInlineTags(items, render, wrap, ["u", "ins"]);
}

const htmlMarkTags = ["u", "ins", "mark", "sup", "sub", "kbd", "span"] as const;
export type HtmlMarkTag = (typeof htmlMarkTags)[number];

export function mapInlineHtmlMarks<T>(
  items: readonly InlineItem[],
  render: (item: InlineItem) => T[],
  wrap: (source: HtmlMarkSource<HtmlMarkTag>, children: T[]) => T[],
  source?: string,
) {
  return mapInlineTags(
    items,
    source === undefined
      ? render
      : (item) => splitEmojiShortcodes(item, source).flatMap(render),
    wrap,
    htmlMarkTags,
    source,
  );
}

const emojiShortcodePattern = /:([a-zA-Z\d_+-]+)([\\]?):/gu;
const inlineUrlPattern = /\b(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>]+/giu;

function splitEmojiShortcodes(item: InlineItem, source: string): InlineItem[] {
  if ("kind" in item || item.type !== "text" || !item.value.includes(":"))
    return [item];
  const offset = item.position?.start.offset;
  if (offset === undefined) return [item];
  const raw = sourceOf(source, item);
  const matches = [...raw.matchAll(emojiShortcodePattern)];
  if (matches.length === 0) return [item];

  const protectedRanges = [
    ...raw.matchAll(citationInlinePattern),
    ...raw.matchAll(inlineUrlPattern),
  ].map((match): [number, number] => [
    match.index,
    match.index + match[0].length,
  ]);
  const items: InlineItem[] = [];
  let cursor = 0;
  for (const match of matches) {
    const [shortcode, name, escapedClose] = match;
    if (
      !name ||
      !Object.hasOwn(nameToEmoji, name) ||
      insideRanges(protectedRanges, match.index)
    )
      continue;
    const emoji = nameToEmoji[name];
    if (!emoji) continue;
    const escapedOpen = precedingBackslashes(raw, match.index) % 2 === 1;
    const start = match.index - Number(escapedOpen);
    const end = match.index + shortcode.length;
    const before = sliceTextNode(item, source, offset + cursor, offset + start);
    if (before) items.push(before);
    items.push({
      kind: "raw",
      raw: raw.slice(start, end),
      label: escapedOpen || escapedClose ? `:${name}:` : emoji,
    });
    cursor = end;
  }
  const tail = sliceTextNode(
    item,
    source,
    offset + cursor,
    offset + raw.length,
  );
  if (tail) items.push(tail);
  return items;
}

type HighlightScanToken =
  | { kind: "item"; item: InlineItem }
  | { kind: "delim"; offset?: number }
  | { kind: "newline"; item: InlineItem };

type ParsedInline<Tag extends string> =
  | { kind: "item"; item: InlineItem }
  | {
      kind: "mark";
      source: HtmlMarkSource<Tag>;
      children: ParsedInline<Tag>[];
    };

function literalEqualsItem(offset?: number): Text {
  return {
    type: "text",
    value: "==",
    ...(offset !== undefined && {
      position: {
        start: { line: 0, column: 0, offset },
        end: { line: 0, column: 0, offset: offset + 2 },
      },
    }),
  };
}

function wikiRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  if (!text.includes("[[")) return ranges;
  for (const match of text.matchAll(wikiPattern)) {
    const start = match.index;
    if (start !== undefined) ranges.push([start, start + match[0].length]);
  }
  return ranges;
}

function insideRanges(
  ranges: readonly [number, number][],
  at: number,
): boolean {
  return ranges.some(([start, end]) => at >= start && at < end);
}

function tokenizeHighlightItems(
  items: readonly InlineItem[],
  source?: string,
): HighlightScanToken[] {
  const hasEquals = items.some(
    (item) =>
      !("kind" in item) && item.type === "text" && item.value.includes("=="),
  );
  if (!hasEquals) return items.map((item) => ({ kind: "item", item }));

  const tokens: HighlightScanToken[] = [];
  for (const item of items) {
    if ("kind" in item || item.type !== "text") {
      tokens.push(
        !("kind" in item) && item.type === "break"
          ? { kind: "newline", item }
          : { kind: "item", item },
      );
      continue;
    }
    if (!item.value.includes("==") && !item.value.includes("\n")) {
      tokens.push({ kind: "item", item });
      continue;
    }

    const start = item.position?.start.offset;
    const end = item.position?.end.offset;
    if (source !== undefined && start !== undefined && end !== undefined) {
      const raw = source.slice(start, end);
      const protectedRanges = wikiRanges(raw);
      let segmentStart = 0;
      const flush = (to: number) => {
        const sliced = sliceTextNode(
          item,
          source,
          start + segmentStart,
          start + to,
        );
        if (sliced) tokens.push({ kind: "item", item: sliced });
      };
      for (let at = 0; at < raw.length; ) {
        if (raw[at] === "\r" || raw[at] === "\n") {
          const nlLen = raw[at] === "\r" && raw[at + 1] === "\n" ? 2 : 1;
          flush(at);
          const nl = sliceTextNode(
            item,
            source,
            start + at,
            start + at + nlLen,
          );
          if (nl) tokens.push({ kind: "newline", item: nl });
          at += nlLen;
          segmentStart = at;
          continue;
        }
        if (raw[at] === "=" && !insideRanges(protectedRanges, at)) {
          let runEnd = at;
          while (runEnd < raw.length && raw[runEnd] === "=") runEnd++;
          if (runEnd - at === 2) {
            if (precedingBackslashes(source, start + at) % 2 === 1) {
              flush(at - 1);
              tokens.push({
                kind: "item",
                item: { kind: "raw", raw: "\\==", label: "==" },
              });
            } else {
              flush(at);
              tokens.push({ kind: "delim", offset: start + at });
            }
            at = runEnd;
            segmentStart = at;
            continue;
          }
          at = runEnd;
          continue;
        }
        at++;
      }
      flush(raw.length);
      continue;
    }

    const protectedRanges = wikiRanges(item.value);
    let segmentStart = 0;
    const flushValue = (to: number) => {
      if (to > segmentStart) {
        tokens.push({
          kind: "item",
          item: { type: "text", value: item.value.slice(segmentStart, to) },
        });
      }
    };
    for (let at = 0; at < item.value.length; ) {
      if (item.value[at] === "\n") {
        flushValue(at);
        tokens.push({
          kind: "newline",
          item: { type: "text", value: "\n" },
        });
        at++;
        segmentStart = at;
        continue;
      }
      if (item.value[at] === "=" && !insideRanges(protectedRanges, at)) {
        let runEnd = at;
        while (runEnd < item.value.length && item.value[runEnd] === "=")
          runEnd++;
        if (runEnd - at === 2) {
          flushValue(at);
          tokens.push({ kind: "delim" });
          at = runEnd;
          segmentStart = at;
          continue;
        }
        at = runEnd;
        continue;
      }
      at++;
    }
    flushValue(item.value.length);
  }
  return tokens;
}

function extractObsidianHighlightPrefix<Tag extends string>(
  children: ParsedInline<Tag>[],
  source?: string,
): {
  color?: ObsidianHighlightColor;
  open: string;
  children: ParsedInline<Tag>[];
} {
  const first = children[0];
  if (
    first?.kind !== "item" ||
    "kind" in first.item ||
    first.item.type !== "text"
  ) {
    return { open: "==", children };
  }
  const match = obsidianHighlightEmojiPattern.exec(first.item.value);
  const emoji = match?.[1] as ObsidianHighlightEmoji | undefined;
  if (!emoji) return { open: "==", children };
  const start = first.item.position?.start.offset;
  if (
    source !== undefined &&
    start !== undefined &&
    !source.startsWith(emoji, start)
  ) {
    return { open: "==", children };
  }
  const rest = first.item.value.slice(emoji.length);
  const hasOther = children.length > 1;
  const spaced =
    rest.startsWith(" ") && (rest.slice(1).trim().length > 0 || hasOther);
  const unspaced = !spaced && (rest.trim().length > 0 || hasOther);
  if (!spaced && !unspaced) return { open: "==", children };

  const stripLength = emoji.length + (spaced ? 1 : 0);
  const remainingText = first.item.value.slice(stripLength);
  const nextChildren = remainingText
    ? [
        {
          kind: "item" as const,
          item: {
            type: "text" as const,
            value: remainingText,
            ...(first.item.position && {
              position: {
                start: {
                  ...first.item.position.start,
                  ...(first.item.position.start.offset !== undefined && {
                    offset: first.item.position.start.offset + stripLength,
                  }),
                },
                end: first.item.position.end,
              },
            }),
          },
        },
        ...children.slice(1),
      ]
    : children.slice(1);
  return {
    color: obsidianHighlightColors[emoji],
    open: spaced ? `==${emoji} ` : `==${emoji}`,
    children: nextChildren,
  };
}

/** Pair only literal formatting tags (attribute-free tags and color spans)
 * and `==...==` / Obsidian colored highlights within one inline container.
 * Code, escaped brackets and FM-03 tokens have already been parsed as other nodes.
 */
function mapInlineTags<T, Tag extends string>(
  items: readonly InlineItem[],
  render: (item: InlineItem) => T[],
  wrap: (source: HtmlMarkSource<Tag>, children: T[]) => T[],
  tags: readonly Tag[],
  source?: string,
): T[] {
  const markTag = tags.find((allowed) => allowed === "mark");
  const tokens: HighlightScanToken[] = markTag
    ? tokenizeHighlightItems(items, source)
    : items.map((item) => ({ kind: "item", item }));

  const result: ParsedInline<Tag>[] = [];
  type HtmlFrame = {
    kind: "html";
    node: Extract<PhrasingContent, { type: "html" }>;
    tag: Tag;
    children: ParsedInline<Tag>[];
  };
  type HighlightFrame = {
    kind: "highlight";
    tag: Tag;
    offset?: number;
    children: ParsedInline<Tag>[];
  };
  const stack: (HtmlFrame | HighlightFrame)[] = [];
  const output = () => stack.at(-1)?.children ?? result;
  const unwindHighlight = (index: number) => {
    const [frame] = stack.splice(index, 1);
    if (frame?.kind !== "highlight") return;
    const target = stack[index - 1]?.children ?? result;
    target.push(
      { kind: "item", item: literalEqualsItem(frame.offset) },
      ...frame.children,
    );
  };

  const findOpenHighlight = () => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i]?.kind === "highlight") return i;
    }
    return -1;
  };

  for (const token of tokens) {
    if (token.kind === "newline") {
      const openHighlight = findOpenHighlight();
      if (openHighlight >= 0) unwindHighlight(openHighlight);
      output().push({ kind: "item", item: token.item });
      continue;
    }
    if (token.kind === "delim") {
      if (!markTag) continue;
      const openHighlight = findOpenHighlight();
      if (openHighlight < 0) {
        stack.push({
          kind: "highlight",
          tag: markTag,
          offset: token.offset,
          children: [],
        });
        continue;
      }
      while (stack.length - 1 > openHighlight) {
        const unclosed = stack.pop();
        if (unclosed?.kind === "html") {
          output().push(
            { kind: "item", item: unclosed.node },
            ...unclosed.children,
          );
        }
      }
      const current = stack.pop();
      if (current?.kind === "highlight") {
        if (current.children.length === 0) {
          output().push(
            { kind: "item", item: literalEqualsItem(current.offset) },
            { kind: "item", item: literalEqualsItem(token.offset) },
          );
        } else {
          const extracted = extractObsidianHighlightPrefix(
            current.children,
            source,
          );
          output().push({
            kind: "mark",
            source: {
              tag: current.tag,
              open: extracted.open,
              close: "==",
              offset: current.offset,
              ...(extracted.color && { highlightColor: extracted.color }),
            },
            children: extracted.children,
          });
        }
      }
      continue;
    }

    const item = token.item;
    if (!("kind" in item) && item.type === "html") {
      const match = /^<(\/?)([a-z]+)(?=[\s/>])/iu.exec(item.value);
      const name = match?.[2]?.toLowerCase();
      const tag = tags.find((allowed) => allowed === name);
      if (tag) {
        if (!match?.[1] && !item.value.endsWith("/>")) {
          stack.push({ kind: "html", node: item, tag, children: [] });
          continue;
        }
        if (match?.[1]) {
          const top = stack.at(-1);
          const below = stack.at(-2);
          if (
            top?.kind === "highlight" &&
            below?.kind === "html" &&
            below.tag === tag
          ) {
            unwindHighlight(stack.length - 1);
          }
          const current = stack.at(-1);
          if (current?.kind === "html" && current.tag === tag) {
            stack.pop();
            // Keep an empty pair as editable source; a mark needs some content.
            const children = current.children;
            const color =
              tag === "span"
                ? parseInlineColorSpanOpen(current.node.value)
                : undefined;
            const styleColors =
              tag === "span"
                ? parseStyleSpanOpen(current.node.value)
                : undefined;
            const valid =
              children.length > 0 &&
              (tag === "span"
                ? !!(color || styleColors) && isInlineColorSpanClose(item.value)
                : /^<[a-z]+[ \t]*>$/iu.test(current.node.value) &&
                  /^<\/[a-z]+[ \t]*>$/iu.test(item.value));
            if (valid) {
              output().push({
                kind: "mark",
                source: {
                  tag,
                  open: current.node.value,
                  close: item.value,
                  offset: current.node.position?.start.offset,
                  ...(color && { color }),
                  ...(styleColors && { styleColors }),
                },
                children,
              });
            } else {
              output().push({ kind: "item", item: current.node }, ...children, {
                kind: "item",
                item,
              });
            }
            continue;
          }
        }
      }
    }
    output().push({ kind: "item", item });
  }
  while (stack.length) {
    const unclosed = stack.pop();
    if (!unclosed) continue;
    if (unclosed.kind === "html") {
      output().push(
        { kind: "item", item: unclosed.node },
        ...unclosed.children,
      );
    } else {
      output().push(
        { kind: "item", item: literalEqualsItem(unclosed.offset) },
        ...unclosed.children,
      );
    }
  }
  const emit = (nodes: readonly ParsedInline<Tag>[]): T[] =>
    nodes.flatMap((node) =>
      node.kind === "item"
        ? render(node.item)
        : wrap(node.source, emit(node.children)),
    );
  return emit(result);
}
