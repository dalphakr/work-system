import type { ListItem, RootContent } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { readEvidenceAccordion } from "./evidence-accordion.ts";
import { remarkWorkMath } from "./math-syntax.ts";
import { remarkMarkdownContainers } from "./paragraph-children.ts";
import { sourceOf } from "./syntax.ts";
import { groupMarkdownToggles, readMarkdownToggle } from "./toggle.ts";

export interface TaskCheckbox {
  /** 0-based document order of this task list item. */
  index: number;
  /** Offset of the single check character (' ', '\t', 'x', or 'X') in `source`. */
  offset: number;
  /** Parsed GFM checked state. */
  checked: boolean;
  /** 1-based line number of the task list item in `source`. */
  line: number;
}

export interface TaskCheckboxToggle {
  offset: number;
  checked: boolean;
}

const parser = unified()
  .use(remarkParse)
  .use(remarkMarkdownContainers)
  .use(remarkGfm)
  .use(remarkFrontmatter)
  .use(remarkWorkMath);

const taskMarkerPattern =
  /^(?:[-+*]|\d+[.)])(?:[ \t]+|[ \t]*(?:\r?\n[ \t>]*)+)\[([ \txX])\]/u;

/** Finds the exact offset of the check character inside `[ ]` / `[x]` for a GFM task list item. */
export function taskCheckboxOffset(
  source: string,
  node: ListItem,
): number | undefined {
  if (typeof node.checked !== "boolean") return;
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined || start >= end) return;
  const match = taskMarkerPattern.exec(source.slice(start, end));
  if (!match?.[1]) return;
  const offset = start + match[0].length - 2;
  if (
    source[offset - 1] !== "[" ||
    source[offset] !== match[1] ||
    source[offset + 1] !== "]"
  )
    return;
  return offset;
}

export type CustomTaskStatus = "?" | "-";

export function isCustomTaskStatus(value: unknown): value is CustomTaskStatus {
  return value === "?" || value === "-";
}

/** Read a custom task marker from the first paragraph, preserving inline offsets. */
export function readCustomTaskItem(source: string, item: ListItem) {
  const paragraph = item.children[0];
  const itemStart = item.position?.start.offset;
  if (typeof item.checked === "boolean" || paragraph?.type !== "paragraph")
    return;
  const start = paragraph.position?.start;
  if (
    start?.offset === undefined ||
    itemStart === undefined ||
    !/^(?:[-+*]|\d{1,9}[.)])(?=[ \t\r\n])/u.test(
      source.slice(itemStart, itemStart + 11),
    )
  )
    return;
  const raw = sourceOf(source, paragraph);
  const match = /^\[([?-])\](?:[ \t]+|(?=\r?\n|$))/u.exec(raw);
  const status = match?.[1];
  if (!match || !isCustomTaskStatus(status)) return;
  const end = start.offset + match[0].length;
  const children = paragraph.children.flatMap((inline) => {
    const position = inline.position;
    const from = position?.start.offset;
    const to = position?.end.offset;
    if (!position || from === undefined || to === undefined || from >= end)
      return [inline];
    if (to <= end) return [];
    if (inline.type !== "text") return [inline];
    return [
      {
        ...inline,
        value: inline.value.slice(end - from),
        position: {
          start: {
            ...position.start,
            offset: end,
            column: position.start.column + end - from,
          },
          end: position.end,
        },
      },
    ];
  });
  return {
    status,
    paragraph: { ...paragraph, children },
  };
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) {
    if (source[i] === "\n") line++;
  }
  return line;
}

function collectTaskCheckboxes(
  nodes: RootContent[],
  chunk: string,
  fullSource: string,
  baseOffset: number,
  result: TaskCheckbox[],
) {
  for (const node of groupMarkdownToggles(nodes, chunk)) {
    if (node.type === "html") {
      const raw = sourceOf(chunk, node);
      const toggle = readMarkdownToggle(raw);
      const rawStart = node.position?.start.offset;
      if (rawStart !== undefined) {
        const disclosures = toggle
          ? [toggle]
          : (readEvidenceAccordion(raw)?.items ?? []);
        for (const { body, bodyOffset } of disclosures) {
          if (bodyOffset === undefined || bodyOffset < 0) continue;
          collectTaskCheckboxes(
            parser.parse(body).children,
            body,
            fullSource,
            baseOffset + rawStart + bodyOffset,
            result,
          );
        }
      }
      continue;
    }
    if (node.type === "listItem") {
      const localOffset = taskCheckboxOffset(chunk, node);
      if (localOffset !== undefined && typeof node.checked === "boolean") {
        const offset = baseOffset + localOffset;
        result.push({
          index: result.length,
          offset,
          checked: node.checked,
          line: lineAt(fullSource, offset),
        });
      }
      collectTaskCheckboxes(
        node.children,
        chunk,
        fullSource,
        baseOffset,
        result,
      );
      continue;
    }
    if (node.type === "list" || node.type === "blockquote") {
      collectTaskCheckboxes(
        node.children,
        chunk,
        fullSource,
        baseOffset,
        result,
      );
    }
  }
}

/** Lists all GFM task checkboxes in `source` with their exact mdast-derived source offsets. */
export function findTaskCheckboxes(source: string): TaskCheckbox[] {
  const result: TaskCheckbox[] = [];
  const tree = parser.parse(source);
  collectTaskCheckboxes(tree.children, source, source, 0, result);
  return result;
}

/**
 * Toggles a single GFM task list checkbox in `source`, changing only the
 * character inside `[ ]` / `[x]` (01 M-07). Returns `undefined` when the
 * target does not match an actual task list checkbox.
 */
export function toggleTaskCheckbox(
  source: string,
  target: { offset: number } | { index: number },
  nextChecked?: boolean,
): string | undefined {
  const checkboxes = findTaskCheckboxes(source);
  const match =
    "offset" in target
      ? checkboxes.find((box) => box.offset === target.offset)
      : checkboxes[target.index];
  if (!match) return;
  const mark = (nextChecked ?? !match.checked) ? "x" : " ";
  return `${source.slice(0, match.offset)}${mark}${source.slice(match.offset + 1)}`;
}
