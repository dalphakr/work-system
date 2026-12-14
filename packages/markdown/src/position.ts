import type { PhrasingContent, RootContent } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { namedAnchorPair } from "./named-anchor.ts";
import { parseParagraphChildren } from "./paragraph-children.ts";
import { groupMarkdownToggles, readMarkdownToggle } from "./toggle.ts";

type Lines = { start: number; end: number };

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter);

function text(parts: PhrasingContent[]): string {
  let label = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (namedAnchorPair(part, parts[i + 1])) {
      i++;
      continue;
    }
    if ("value" in part) label += part.value;
    else if ("children" in part) label += text(part.children);
  }
  return label;
}

export function markdownHeadingSlug(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

type Heading = {
  level: number;
  line: number;
  label: string;
  end: number;
  parent: symbol;
};

function collectHeadings(
  source: string,
  anchors: Map<string, Lines>,
  offset = 0,
): Heading[] {
  function collectInline(nodes: PhrasingContent[]) {
    for (const [i, node] of nodes.entries()) {
      const name = namedAnchorPair(node, nodes[i + 1]);
      if (name && !anchors.has(name) && node.position) {
        const line = offset + node.position.start.line;
        anchors.set(name, { start: line, end: line });
      } else if ("children" in node) collectInline(node.children);
    }
  }
  const tree = parseParagraphChildren(
    source,
    (part) => parser.parse(part),
    true,
  );
  function collect(nodes: RootContent[], end: number): Heading[] {
    const parent = Symbol();
    return groupMarkdownToggles(nodes, source).flatMap((node): Heading[] => {
      if (!node.position) return [];
      const line = offset + node.position.start.line;
      const label = (children: PhrasingContent[]) =>
        markdownHeadingSlug(text(children));
      if (
        node.type === "heading" ||
        node.type === "paragraph" ||
        node.type === "tableCell"
      )
        collectInline(node.children);
      if (node.type === "heading")
        return [
          { level: node.depth, line, label: label(node.children), end, parent },
        ];
      if (node.type === "blockquote" || node.type === "listItem")
        return collect(node.children, offset + node.position.end.line);
      if (
        node.type === "list" ||
        node.type === "table" ||
        node.type === "tableRow"
      )
        return collect(node.children, end);
      if (node.type !== "html") return [];
      const toggle = readMarkdownToggle(node.value);
      if (!toggle) return [];
      const summary = parser.parse(toggle.summary).children[0];
      const headings: Heading[] = [];
      if (toggle.level !== null) {
        headings.push({
          level: toggle.level,
          line,
          label:
            summary?.type === "paragraph"
              ? label(summary.children)
              : markdownHeadingSlug(toggle.summary),
          end: offset + node.position.end.line,
          parent,
        });
      }
      const bodyOffset = toggle.bodyOffset;
      if (toggle.body && bodyOffset >= 0) {
        const precedingLines =
          node.value.slice(0, bodyOffset).split("\n").length - 1;
        headings.push(
          ...collectHeadings(
            toggle.body.replace(/\r?\n$/u, ""),
            anchors,
            line + precedingLines - 1,
          ),
        );
      }
      return headings;
    });
  }
  return collect(tree.children, offset + source.split("\n").length);
}

function offsets(node: RootContent): Lines | undefined {
  const position = node.position;
  if (position) return { start: position.start.line, end: position.end.line };
}

function blockSection(source: string, id: string): Lines | undefined {
  if (!/^[A-Za-z0-9-]+$/u.test(id)) return;
  const marker = `^${id}`;
  const lines = source.split(/\r?\n/);
  let previous: RootContent | undefined;
  for (const block of parser.parse(source).children) {
    const range = offsets(block);
    if (!range) continue;
    // A bare ID after a list or quote can be parsed as lazy continuation text.
    // Only plain paragraph text can declare it, never code or inline markup.
    const find = (node: RootContent): Lines | undefined => {
      if (node.type === "text" && node.position) {
        const { start, end } = node.position;
        for (let line = start.line; line <= end.line; line++) {
          const raw = lines[line - 1]?.trimEnd() ?? "";
          if (!raw.endsWith(marker)) continue;
          const column = raw.length - marker.length + 1;
          if (
            (line === start.line && column < start.column) ||
            (line === end.line && raw.length >= end.column)
          )
            continue;
          if (raw.trimStart() === marker) {
            if (line === range.start) return previous && offsets(previous);
            return { start: range.start, end: line - 1 };
          }
          if (
            block.type === "paragraph" &&
            line === range.end &&
            /\s/u.test(raw[column - 2] ?? "")
          )
            return range;
        }
      } else if (
        node.type === "paragraph" ||
        node.type === "list" ||
        node.type === "listItem" ||
        node.type === "blockquote"
      ) {
        for (const child of node.children) {
          const result = find(child);
          if (result) return result;
        }
      }
    };
    const found = find(block);
    if (found) return found;
    previous = block;
  }
}

export function markdownSection(
  source: string,
  target: { lines?: Lines; heading?: string; block?: string },
): Lines | undefined {
  if (target.lines) return target.lines;
  if (!target.heading && !target.block) return;
  if (target.block) return blockSection(source, target.block);

  const anchors = new Map<string, Lines>();
  const headings = collectHeadings(source, anchors);
  const explicit = target.heading && anchors.get(target.heading);
  if (explicit) return explicit;
  const counts = new Map<string, number>();
  const sections = headings.map((heading) => {
    const count = counts.get(heading.label) ?? 0;
    counts.set(heading.label, count + 1);
    return {
      ...heading,
      name: count ? `${heading.label}-${count}` : heading.label,
    };
  });
  let section: Lines | undefined;
  for (const name of target.heading?.split("#").filter(Boolean) ?? []) {
    const within = section;
    const key = markdownHeadingSlug(name);
    const inScope = (candidate: Heading) =>
      !within ||
      (candidate.line > within.start && candidate.line <= within.end);
    let index = sections.findIndex(
      (candidate) => candidate.name === key && inScope(candidate),
    );
    // A Wiki heading chain can identify a title whose document-wide slug was numbered.
    if (index < 0 && within)
      index = sections.findIndex(
        (candidate) => candidate.label === key && inScope(candidate),
      );
    const found = sections[index];
    if (!found) return;
    const next = sections.find(
      ({ level, parent }, i) =>
        i > index && parent === found.parent && level <= found.level,
    );
    section = {
      start: found.line,
      end: next ? Math.min(found.end, next.line - 1) : found.end,
    };
  }
  return section;
}
