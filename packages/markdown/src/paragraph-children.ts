import type {
  Blockquote,
  Html,
  PhrasingContent,
  Root,
  RootContent,
} from "mdast";
import type {} from "mdast-util-to-hast";
import type { Plugin } from "unified";
import {
  evidenceAccordionOpening,
  readEvidenceAccordion,
} from "./evidence-accordion.ts";
import { readEvidenceDetailsOpening } from "./evidence-details.ts";
import {
  isColorParagraphClose,
  type MarkdownParagraphColor,
  parseParagraphColors,
  writeHtmlInlineColors,
} from "./syntax.ts";
import {
  notionToggleOpening,
  readMarkdownToggle,
  toggleMarkdownSource,
} from "./toggle.ts";

export type ParagraphColorData = MarkdownParagraphColor & {
  open: string;
  close: string;
  openSuffix?: string;
  closePrefix?: string;
};

declare module "mdast" {
  interface BlockquoteData {
    paragraphChildren?: boolean;
    paragraphColor?: ParagraphColorData;
    htmlQuote?: boolean;
  }
  interface ParagraphData {
    paragraphColor?: ParagraphColorData;
  }
}

type Blocks = (Root | Blockquote)["children"];
type ContainerTag =
  | "p"
  | "quote"
  | "toggle"
  | "evidenceDetails"
  | "evidenceAccordion";
const openingTag = /^<(p|quote)>[ \t]*(?:\r?\n|$)/u;
const coloredParagraphLineOpening =
  /^(<p[ \t]+(?:color|style)[ \t]*=[ \t]*(?:"[^"\r\n">]+"|'[^'\r\n'>]+'|[^\s"'=<>`]+)[ \t]*>)/iu;
const coloredOpeningLine =
  /^(<p[ \t]+(?:color|style)[ \t]*=[ \t]*(?:"[^"\r\n">]+"|'[^'\r\n'>]+'|[^\s"'=<>`]+)[ \t]*>)[ \t]*(?:\r?\n|$)/iu;
const closingTags =
  /^(?:(?:<\/[pP][ \t]*>|<\/(?:quote|toggle|details)>)[ \t]*(?:\r?\n|$))+$/u;
const evidenceClosing = /\{%[ \t]*\/(details|accordion)[ \t]*%\}/gu;

function paragraphColorHProperties(color: MarkdownParagraphColor) {
  if ("styleColors" in color)
    return { style: writeHtmlInlineColors(color.styleColors) };
  return color.role === "background"
    ? { dataMarkdownBg: color.color }
    : { dataMarkdownColor: color.color };
}

interface RawLine {
  text: string;
  offset: number;
  eol: string;
}

function splitSourceLines(raw: string): RawLine[] {
  const lines: RawLine[] = [];
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\n") {
      const cr = i > start && raw[i - 1] === "\r";
      lines.push({
        text: raw.slice(start, cr ? i - 1 : i),
        offset: start,
        eol: cr ? "\r\n" : "\n",
      });
      start = i + 1;
    }
  }
  lines.push({ text: raw.slice(start), offset: start, eol: "" });
  return lines;
}

function findColoredParagraphClose(
  lines: readonly string[],
  startLine: number,
  openEndCol: number,
) {
  const joined = lines.slice(startLine).join("\n");
  const lineStarts: number[] = [];
  let cursor = 0;
  for (let k = startLine; k < lines.length; k++) {
    lineStarts.push(cursor);
    cursor += (lines[k]?.length ?? 0) + 1;
  }
  const locate = (index: number) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if ((lineStarts[mid] ?? 0) <= index) low = mid;
      else high = mid - 1;
    }
    return {
      line: startLine + low,
      col: index - (lineStarts[low] ?? 0),
    };
  };
  let p = openEndCol;
  while (p < joined.length) {
    const ch = joined[p];
    if (ch === "\\" && p + 1 < joined.length) {
      p += 2;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (joined[p + ticks] === "`") ticks++;
      let q = p + ticks;
      let closedAt = -1;
      while (q < joined.length) {
        if (joined[q] === "`") {
          let run = 1;
          while (joined[q + run] === "`") run++;
          if (run === ticks) {
            closedAt = q;
            break;
          }
          q += run;
        } else {
          q++;
        }
      }
      p = closedAt >= 0 ? closedAt + ticks : p + ticks;
      continue;
    }
    if (ch === "<") {
      const closeMatch = /^<\/p[ \t]*>/iu.exec(joined.slice(p));
      if (closeMatch) {
        const closeTag = closeMatch[0];
        const after = p + closeTag.length;
        const nextNl = joined.indexOf("\n", after);
        const restOfLine = joined.slice(
          after,
          nextNl === -1 ? joined.length : nextNl,
        );
        if (!/^[ \t]*$/u.test(restOfLine)) return undefined;
        const startPos = locate(p);
        return {
          endLine: startPos.line,
          closeStartCol: startPos.col,
          closeEndCol: startPos.col + closeTag.length,
          closeTag,
        };
      }
      if (/^<p(?:[\s/>]|$)/iu.test(joined.slice(p))) return undefined;
    }
    p++;
  }
  return undefined;
}

function trailingStandaloneClosingOffset(value: string): number | undefined {
  if (closingTags.test(value)) return 0;
  if (!coloredParagraphLineOpening.test(value)) return undefined;
  const rawLines = splitSourceLines(value);
  const texts = rawLines.map((line) => line.text);
  let i = 0;
  while (i < texts.length) {
    const line = texts[i] ?? "";
    const leading = i === 0 ? 0 : (/^[ \t]{0,3}/u.exec(line)?.[0].length ?? 0);
    const openMatch = coloredParagraphLineOpening.exec(line.slice(leading));
    const openTag = openMatch?.[1];
    if (!openTag || !parseParagraphColors(openTag)) break;
    const closed = findColoredParagraphClose(
      texts,
      i,
      leading + openTag.length,
    );
    if (!closed) return undefined;
    i = closed.endLine + 1;
  }
  if (i === 0 || i >= rawLines.length) return undefined;
  const offset = rawLines[i]?.offset;
  if (offset === undefined) return undefined;
  return closingTags.test(value.slice(offset)) ? offset : undefined;
}

function rawOffsetForValueLine(
  raw: string,
  value: string,
  valueOffset: number,
) {
  const rawLines = splitSourceLines(raw);
  const valueLines = splitSourceLines(value);
  if (rawLines.length !== valueLines.length) return valueOffset;
  const index = valueLines.findIndex((line) => line.offset === valueOffset);
  return index >= 0 ? (rawLines[index]?.offset ?? valueOffset) : valueOffset;
}

interface LineMapping {
  line: number;
  column: number;
  offset: number;
}

function remapNodePositions(
  node: Root | RootContent | PhrasingContent,
  lineMap: readonly LineMapping[],
) {
  const mapPoint = (
    point: { line: number; column: number; offset?: number } | undefined,
  ) => {
    if (!point) return;
    const entry = lineMap[point.line - 1];
    if (!entry) return;
    const delta = point.column - 1;
    point.line = entry.line;
    point.column = entry.column + delta;
    point.offset = entry.offset + delta;
  };
  mapPoint(node.position?.start);
  mapPoint(node.position?.end);
  if ("children" in node) {
    for (const child of node.children) remapNodePositions(child, lineMap);
  }
}

function expandColoredParagraphHtml(
  node: Html,
  source: string,
  parse: (text: string) => Root,
): RootContent[] {
  if (!coloredParagraphLineOpening.test(node.value)) return [node];
  const start = node.position?.start;
  const end = node.position?.end;
  if (start?.offset === undefined || end?.offset === undefined) return [node];
  const raw = source.slice(start.offset, end.offset);
  const rawLines = splitSourceLines(raw);
  const valueLines = splitSourceLines(node.value);
  if (rawLines.length !== valueLines.length) return [node];

  const lineStart: number[] = [];
  const lineNum: number[] = [];
  const lineCol: number[] = [];
  const lineEol: string[] = [];
  const texts: string[] = [];
  for (let k = 0; k < rawLines.length; k++) {
    const rawLine = rawLines[k];
    const valueLine = valueLines[k];
    if (!rawLine || !valueLine) return [node];
    const prefixLen = rawLine.text.length - valueLine.text.length;
    if (prefixLen < 0 || !rawLine.text.endsWith(valueLine.text)) return [node];
    lineStart.push(start.offset + rawLine.offset + prefixLen);
    lineNum.push(start.line + k);
    lineCol.push((k === 0 ? start.column : 1) + prefixLen);
    lineEol.push(rawLine.eol);
    texts.push(valueLine.text);
  }

  const output: RootContent[] = [];
  let lineIndex = 0;
  const emitTailAsHtml = () => {
    const firstRaw = rawLines[lineIndex];
    const lastLine = rawLines.at(-1);
    const firstLineNum = lineNum[lineIndex];
    const firstLineCol = lineCol[lineIndex];
    const firstStartOffset = lineStart[lineIndex];
    if (
      !firstRaw ||
      !lastLine ||
      firstLineNum === undefined ||
      firstLineCol === undefined ||
      firstStartOffset === undefined
    )
      return;
    const valueOffset = valueLines[lineIndex]?.offset ?? 0;
    output.push({
      type: "html",
      value: node.value.slice(valueOffset),
      position: {
        start: {
          line: firstLineNum,
          column: firstLineCol,
          offset: firstStartOffset,
        },
        end,
      },
    });
  };

  while (lineIndex < texts.length) {
    const currentText = texts[lineIndex] ?? "";
    const leading =
      lineIndex === 0 ? 0 : (/^[ \t]{0,3}/u.exec(currentText)?.[0].length ?? 0);
    const openMatch = coloredParagraphLineOpening.exec(
      currentText.slice(leading),
    );
    const openTag = openMatch?.[1];
    const parsedColor = openTag ? parseParagraphColors(openTag) : undefined;
    if (!openTag || !parsedColor) {
      if (lineIndex === 0) return [node];
      const tailMap: LineMapping[] = [];
      let tailText = "";
      for (let k = lineIndex; k < texts.length; k++) {
        const num = lineNum[k];
        const col = lineCol[k];
        const off = lineStart[k];
        if (num === undefined || col === undefined || off === undefined)
          return [node];
        tailMap.push({ line: num, column: col, offset: off });
        tailText += (texts[k] ?? "") + (k < texts.length - 1 ? lineEol[k] : "");
      }
      const tailParsed = parse(tailText);
      for (const child of tailParsed.children) {
        remapNodePositions(child, tailMap);
        output.push(child);
      }
      break;
    }

    const openEndCol = leading + openTag.length;
    const closed = findColoredParagraphClose(texts, lineIndex, openEndCol);
    if (!closed) {
      if (lineIndex === 0) return [node];
      emitTailAsHtml();
      break;
    }

    const { endLine, closeStartCol, closeEndCol, closeTag } = closed;
    let openSuffix = "";
    let closePrefix = "";
    let bodyStartLine = lineIndex;
    let bodyStartCol = openEndCol;
    let bodyEndLine = endLine;
    let bodyEndCol = closeStartCol;

    if (endLine > lineIndex) {
      const afterOpen = currentText.slice(openEndCol);
      if (/^[ \t]*$/u.test(afterOpen)) {
        openSuffix = afterOpen + (lineEol[lineIndex] ?? "");
        bodyStartLine = lineIndex + 1;
        bodyStartCol = 0;
      }
      const endText = texts[endLine] ?? "";
      const beforeClose = endText.slice(0, closeStartCol);
      if (/^[ \t]*$/u.test(beforeClose) && endLine > bodyStartLine) {
        closePrefix = (lineEol[endLine - 1] ?? "") + beforeClose;
        bodyEndLine = endLine - 1;
        bodyEndCol = (texts[bodyEndLine] ?? "").length;
      }
    }

    const bodyMap: LineMapping[] = [];
    let body = "";
    for (let k = bodyStartLine; k <= bodyEndLine; k++) {
      const text = texts[k] ?? "";
      const fromCol = k === bodyStartLine ? bodyStartCol : 0;
      const toCol = k === bodyEndLine ? bodyEndCol : text.length;
      const num = lineNum[k];
      const col = lineCol[k];
      const off = lineStart[k];
      if (num === undefined || col === undefined || off === undefined)
        return [node];
      bodyMap.push({
        line: num,
        column: col + fromCol,
        offset: off + fromCol,
      });
      body += text.slice(fromCol, toCol);
      if (k < bodyEndLine) body += lineEol[k] ?? "\n";
    }

    if (!body.trim()) {
      if (lineIndex === 0) return [node];
      emitTailAsHtml();
      break;
    }

    const inner = parse(body);
    const [paragraph] = inner.children;
    if (inner.children.length !== 1 || paragraph?.type !== "paragraph") {
      if (lineIndex === 0) return [node];
      emitTailAsHtml();
      break;
    }

    remapNodePositions(paragraph, bodyMap);
    const paraStartLine = lineNum[lineIndex];
    const paraStartCol = lineCol[lineIndex];
    const paraStartOff = lineStart[lineIndex];
    const paraEndLine = lineNum[endLine];
    const paraEndCol = lineCol[endLine];
    const paraEndOff = lineStart[endLine];
    if (
      paraStartLine === undefined ||
      paraStartCol === undefined ||
      paraStartOff === undefined ||
      paraEndLine === undefined ||
      paraEndCol === undefined ||
      paraEndOff === undefined
    )
      return [node];

    paragraph.position = {
      start: {
        line: paraStartLine,
        column: paraStartCol + leading,
        offset: paraStartOff + leading,
      },
      end: {
        line: paraEndLine,
        column: paraEndCol + closeEndCol,
        offset: paraEndOff + closeEndCol,
      },
    };
    paragraph.data = {
      ...paragraph.data,
      paragraphColor: {
        ...parsedColor,
        open: openTag,
        close: closeTag,
        openSuffix,
        closePrefix,
      },
      hProperties: {
        ...paragraph.data?.hProperties,
        ...paragraphColorHProperties(parsedColor),
      },
    };
    output.push(paragraph);
    lineIndex = endLine + 1;
  }

  return output.length ? output : [node];
}

function expandColoredParagraphs(
  nodes: RootContent[],
  source: string,
  parse: (text: string) => Root,
): RootContent[] {
  const result: RootContent[] = [];
  for (const node of nodes) {
    if (node.type === "html") {
      result.push(...expandColoredParagraphHtml(node, source, parse));
      continue;
    }
    if (node.type === "blockquote" || node.type === "listItem") {
      node.children = expandColoredParagraphs(
        node.children,
        source,
        parse,
      ).filter(isBlock);
    } else if (node.type === "list") {
      for (const item of node.children) {
        item.children = expandColoredParagraphs(
          item.children,
          source,
          parse,
        ).filter(isBlock);
      }
    }
    result.push(node);
  }
  return result;
}

/** Reparse paired, standalone paragraph delimiters as same-width separators.
 * Markdown inside the group keeps the original document's source offsets.
 * Delimiters come from HTML and prose nodes, keeping code blocks opaque.
 */
export function parseParagraphChildren(
  source: string,
  parse: (text: string) => Root,
  toggleBlocks = false,
): Root {
  const tree = parse(source);
  const hasParagraphClose = /<\/p[ \t]*>/iu.test(source);
  if (
    !hasParagraphClose &&
    !source.includes("</quote>") &&
    !(
      toggleBlocks &&
      (source.includes("</toggle>") ||
        source.includes("/details") ||
        source.includes("/accordion"))
    )
  )
    return tree;
  type Opening = {
    at: number;
    tag: ContainerTag;
    length: number;
    color?: MarkdownParagraphColor;
  };
  const pairs = new Map<
    number,
    Opening & { close: number; closeLength: number; closeRaw?: string }
  >();
  // GFM can place an unindented closing tag under the last task/list item.
  // Validate the actual sibling boundary in the second parse instead.
  const openTags: Opening[] = [];
  function close(tag: string, at: number, length: number, closeRaw?: string) {
    const open = openTags.at(-1);
    if (!open || open.tag !== tag) return;
    if (
      tag === "p" &&
      (open.color
        ? closeRaw !== undefined && !isColorParagraphClose(closeRaw)
        : closeRaw !== undefined && closeRaw !== "</p>")
    )
      return;
    const lineStart = source.lastIndexOf("\n", at - 1) + 1;
    const lineEnd = source.indexOf("\n", at + length);
    if (
      !/^[ \t>]*$/u.test(source.slice(lineStart, at)) ||
      !/^[ \t\r]*$/u.test(
        source.slice(at + length, lineEnd === -1 ? source.length : lineEnd),
      )
    )
      return;
    openTags.pop();
    const value = source.slice(open.at, at);
    const valid =
      tag === "evidenceAccordion"
        ? readEvidenceAccordion(
            toggleMarkdownSource(source, open.at, at + length),
          )
        : tag === "toggle" || tag === "evidenceDetails"
          ? readMarkdownToggle(
              toggleMarkdownSource(source, open.at, at + length),
            )
          : /\r?\n[\t >]*\r?\n/u.test(value);
    if (valid)
      pairs.set(open.at, {
        ...open,
        close: at,
        closeLength: length,
        closeRaw,
      });
  }

  function scan(nodes: Blocks) {
    for (const node of nodes) {
      const notion =
        toggleBlocks && node.type === "html"
          ? notionToggleOpening.exec(node.value)
          : null;
      if (node.type === "blockquote" || node.type === "listItem")
        scan(node.children);
      if (node.type === "list")
        for (const item of node.children) scan(item.children);
      const position = node.position;
      const start = position?.start.offset;
      if (toggleBlocks && node.type === "paragraph" && start !== undefined) {
        const raw = source.slice(start, position?.end.offset);
        const evidence = readEvidenceDetailsOpening(raw);
        const accordion = evidenceAccordionOpening.exec(raw)?.[0];
        if (evidence)
          openTags.push({
            at: start,
            tag: "evidenceDetails",
            length: evidence.source.length,
          });
        else if (accordion)
          openTags.push({
            at: start,
            tag: "evidenceAccordion",
            length: accordion.length,
          });
        for (const match of raw.matchAll(evidenceClosing)) {
          const at = start + match.index;
          if (at < start + (evidence?.source.length ?? accordion?.length ?? 0))
            continue;
          const inlineCode = node.children.some(
            (child) =>
              child.type === "inlineCode" &&
              (child.position?.start.offset ?? Infinity) <= at &&
              at < (child.position?.end.offset ?? 0),
          );
          if (!inlineCode)
            close(
              match[1] === "accordion"
                ? "evidenceAccordion"
                : "evidenceDetails",
              at,
              match[0].length,
            );
        }
      }
      if (node.type === "html" && node.position?.start.offset !== undefined) {
        const at = node.position.start.offset;
        if (notion)
          openTags.push({ at, tag: "toggle", length: notion[0].length });
        const tag = openingTag.exec(node.value)?.[1];
        if (
          (tag === "p" || tag === "quote") &&
          !/^<\/(?:p|quote)>[ \t]*$/mu.test(node.value)
        ) {
          openTags.push({ at, tag, length: tag.length + 2 });
          continue;
        }
        const coloredOpen = !tag
          ? coloredOpeningLine.exec(node.value)?.[1]
          : undefined;
        const parsedColor = coloredOpen
          ? parseParagraphColors(coloredOpen)
          : undefined;
        if (
          parsedColor &&
          coloredOpen &&
          !/^<\/p[ \t]*>[ \t]*$/imu.test(node.value)
        ) {
          openTags.push({
            at,
            tag: "p",
            length: coloredOpen.length,
            color: parsedColor,
          });
          continue;
        }
      }
      // An unknown closing tag such as </quote> can be inline HTML when
      // CommonMark continues a paragraph. Only use it on its own line.
      const candidates = node.type === "paragraph" ? node.children : [node];
      for (const candidate of candidates) {
        if (candidate.type !== "html") continue;
        const closeStart = notion
          ? 0
          : trailingStandaloneClosingOffset(candidate.value);
        if (closeStart === undefined) continue;
        const at = candidate.position?.start.offset;
        if (at === undefined) continue;
        const raw = source.slice(at, candidate.position?.end.offset);
        const rawStart =
          closeStart === 0
            ? 0
            : rawOffsetForValueLine(raw, candidate.value, closeStart);
        for (const match of raw
          .slice(rawStart)
          .matchAll(/<\/([pP][ \t]*|quote|toggle)>/gu)) {
          const matched = match[0];
          const name = match[1];
          if (!name) continue;
          const tagName = name[0] === "p" || name[0] === "P" ? "p" : name;
          close(tagName, at + rawStart + match.index, matched.length, matched);
        }
      }
    }
  }
  scan(tree.children);
  if (!pairs.size) {
    if (hasParagraphClose) {
      tree.children = expandColoredParagraphs(tree.children, source, parse);
    }
    return tree;
  }
  const edits = [...pairs]
    .flatMap(
      ([open, { close, closeLength, length }]) =>
        [
          [
            open,
            source
              .slice(open, open + length)
              .replace(/[^\r\n]+/gu, (line, index) =>
                (index === 0 ? "*" : " ").repeat(line.length),
              ),
          ],
          [close, "*".repeat(closeLength)],
        ] as const,
    )
    .sort((a, b) => a[0] - b[0]);
  let last = 0;
  const parts: string[] = [];
  for (const [at, marker] of edits) {
    parts.push(source.slice(last, at), marker);
    last = at + marker.length;
  }
  const parsed = parse(parts.join("") + source.slice(last));
  const closeMarkers = new Map(
    [...pairs.values()].map(({ close, closeLength }) => [close, closeLength]),
  );
  function splitSwallowedCloseMarkers(nodes: RootContent[]): RootContent[] {
    const out: RootContent[] = [];
    for (const node of nodes) {
      if (node.type === "blockquote" || node.type === "listItem")
        node.children = splitSwallowedCloseMarkers(node.children).filter(
          isBlock,
        );
      if (node.type === "list") {
        for (const item of node.children)
          item.children = splitSwallowedCloseMarkers(item.children).filter(
            isBlock,
          );
      }
      const start = node.position?.start;
      const startOffset = start?.offset;
      const endOffset = node.position?.end.offset;
      if (
        node.type === "html" &&
        start &&
        startOffset !== undefined &&
        endOffset !== undefined
      ) {
        const raw = source.slice(startOffset, endOffset);
        const rawLines = splitSourceLines(raw);
        const valueLines = splitSourceLines(node.value);
        if (rawLines.length === valueLines.length && rawLines.length > 1) {
          const peeled: RootContent[] = [];
          let keepCount = rawLines.length;
          while (keepCount > 1) {
            const rawLine = rawLines[keepCount - 1];
            const valLine = valueLines[keepCount - 1];
            if (!rawLine || !valLine) break;
            const prefixLen = rawLine.text.length - valLine.text.length;
            const trimmed = valLine.text.trimEnd();
            const lineOffset = startOffset + rawLine.offset + prefixLen;
            const markerLen = closeMarkers.get(lineOffset);
            if (
              prefixLen >= 0 &&
              markerLen !== undefined &&
              trimmed === "*".repeat(markerLen)
            ) {
              const lineNumber = start.line + keepCount - 1;
              const colStart = 1 + prefixLen;
              peeled.unshift({
                type: "thematicBreak",
                position: {
                  start: {
                    line: lineNumber,
                    column: colStart,
                    offset: lineOffset,
                  },
                  end: {
                    line: lineNumber,
                    column: colStart + markerLen,
                    offset: lineOffset + markerLen,
                  },
                },
              });
              keepCount--;
            } else {
              break;
            }
          }
          if (peeled.length) {
            const lastKeptRaw = rawLines[keepCount - 1];
            const lastKeptVal = valueLines[keepCount - 1];
            if (lastKeptRaw && lastKeptVal) {
              const keptEndOffset =
                startOffset + lastKeptRaw.offset + lastKeptRaw.text.length;
              const keptEndLine = start.line + keepCount - 1;
              const keptEndCol =
                (keepCount === 1 ? start.column : 1) + lastKeptRaw.text.length;
              out.push({
                type: "html",
                value: node.value.slice(
                  0,
                  lastKeptVal.offset + lastKeptVal.text.length,
                ),
                position: {
                  start,
                  end: {
                    line: keptEndLine,
                    column: keptEndCol,
                    offset: keptEndOffset,
                  },
                },
              });
              out.push(...peeled);
              continue;
            }
          }
        }
      }
      out.push(node);
    }
    return out;
  }
  parsed.children = splitSwallowedCloseMarkers(parsed.children);
  let closed = 0;
  function group(nodes: RootContent[]): RootContent[] {
    const result: RootContent[] = [];
    const stack: {
      at: number;
      opening: RootContent;
      children: RootContent[];
    }[] = [];
    for (const node of nodes) {
      if (node.type === "blockquote" || node.type === "listItem")
        node.children = group(node.children).filter(isBlock);
      if (node.type === "list") group(node.children);
      const at = node.position?.start.offset;
      const parent = stack.at(-1);
      const pair = parent && pairs.get(parent.at);
      if (node.type === "thematicBreak" && at !== undefined && pairs.has(at)) {
        stack.push({ at, opening: node, children: [] });
      } else if (
        node.type === "thematicBreak" &&
        parent &&
        pair &&
        at === pair.close
      ) {
        closed++;
        stack.pop();
        const children = parent.children.filter(isBlock);
        if (pair.tag === "p") {
          if (
            /^<p(?:[ \t][^>]*)?>[ \t]*\r?\n[ \t]*\r?\n/iu.test(
              source.slice(parent.at, at),
            )
          )
            children.unshift({ type: "paragraph", children: [] });
          if (children.length === 1 && children[0]?.type === "paragraph")
            children.push({ type: "paragraph", children: [] });
        }
        const start = parent.opening.position?.start;
        const end = node.position?.end;
        if (!start || !end) continue;
        const position = { start, end };
        const out = stack.at(-1)?.children ?? result;
        if (
          (pair.tag === "toggle" ||
            pair.tag === "evidenceDetails" ||
            pair.tag === "evidenceAccordion") &&
          end.offset !== undefined
        ) {
          out.push({
            type: "html",
            value: toggleMarkdownSource(source, parent.at, end.offset),
            position,
          });
        } else if (
          pair.tag === "quote" &&
          children.length &&
          parent.children.every(isBlock)
        ) {
          out.push({
            type: "blockquote",
            data: { htmlQuote: true },
            position,
            children,
          });
        } else if (
          parent.children.every(isBlock) &&
          children[0]?.type === "paragraph" &&
          children.length > 1
        ) {
          out.push({
            type: "blockquote",
            data: {
              paragraphChildren: true,
              ...(pair.color && {
                paragraphColor: {
                  ...pair.color,
                  open: source.slice(pair.at, pair.at + pair.length),
                  close: pair.closeRaw ?? "</p>",
                },
              }),
              hName: "div",
              hProperties: {
                dataParagraphChildren: true,
                ...(pair.color && paragraphColorHProperties(pair.color)),
              },
            },
            position,
            children,
          });
        } else {
          out.push({
            type: "html",
            value: source.slice(parent.at, end.offset),
            position,
          });
        }
      } else (parent?.children ?? result).push(node);
    }
    return result;
  }
  parsed.children = group(parsed.children);
  if (closed === pairs.size) {
    if (hasParagraphClose) {
      parsed.children = expandColoredParagraphs(parsed.children, source, parse);
    }
    return parsed;
  }
  if (toggleBlocks) return parseParagraphChildren(source, parse);
  if (hasParagraphClose) {
    tree.children = expandColoredParagraphs(tree.children, source, parse);
  }
  return tree;
}

function isBlock(node: RootContent): node is Blockquote["children"][number] {
  switch (node.type) {
    case "paragraph":
    case "heading":
    case "list":
    case "code":
    case "html":
    case "table":
    case "blockquote":
    case "thematicBreak":
    case "math":
    case "definition":
    case "footnoteDefinition":
      return true;
    default:
      return false;
  }
}
function isRoot(node: { type: string }): node is Root {
  return (
    node.type === "root" && "children" in node && Array.isArray(node.children)
  );
}

function containerParser(notionToggles: boolean): Plugin<[], string, Root> {
  return function () {
    const parse = this.parser;
    if (!parse) return;
    this.parser = (source, file) => {
      const tree = parse(source, file);
      if (!isRoot(tree)) return tree;
      return parseParagraphChildren(
        source,
        (text) => {
          const parsed = text === source ? tree : parse(text, file);
          return isRoot(parsed) ? parsed : tree;
        },
        notionToggles,
      );
    };
  };
}

export const remarkParagraphChildren = containerParser(false);
export const remarkMarkdownContainers = containerParser(true);
