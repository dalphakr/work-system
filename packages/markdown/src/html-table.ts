import type { Element, ElementContent } from "hast";
import { fromHtml } from "hast-util-from-html";
import type { Paragraph } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { readHtmlInlineColors, writeHtmlInlineColors } from "./syntax.ts";

type Alignment = "left" | "center" | "right";
type Scope = "row" | "col";
type Section = "thead" | "tbody" | "tfoot";

function elements(nodes: ElementContent[], tags: readonly string[]) {
  const children: Element[] = [];
  for (const node of nodes) {
    if (node.type === "text" && !node.value.trim()) continue;
    if (node.type !== "element" || !tags.includes(node.tagName)) return;
    children.push(node);
  }
  return children;
}

export function tableAlignment(value: unknown): Alignment | undefined {
  if (value === "left" || value === "center" || value === "right") return value;
}

export function tableScope(value: unknown): Scope | undefined {
  if (value === "row" || value === "col") return value;
}

export function tableSection(value: unknown): Section | undefined {
  if (value === "thead" || value === "tbody" || value === "tfoot") return value;
}

export function tableSpan(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
    return value;
}

export function tableCellWidth(value: unknown): number | undefined {
  return tableSpan(
    typeof value === "string" && /^\d+$/u.test(value) ? Number(value) : value,
  );
}

export function tableCellHtmlWidth(value: unknown): string | undefined {
  if (typeof value === "string" && /^\d+(?:\.\d+)?%$/u.test(value))
    return value;
  const pixels = tableCellWidth(value);
  return pixels === undefined ? undefined : String(pixels);
}

function readTableCellStyle(value: unknown) {
  if (typeof value !== "string") return;
  let width: string | undefined;
  const colorDeclarations: string[] = [];
  for (const declaration of value.split(";")) {
    const property = declaration.trim();
    if (!property) continue;
    const widthMatch = /^width\s*:/iu.exec(property);
    if (!widthMatch) {
      colorDeclarations.push(property);
      continue;
    }
    const candidate = property.slice(widthMatch[0].length).trimStart();
    if (
      !candidate ||
      !/^(?:0|(?:\d+(?:\.\d+)?|\.\d+)(?:px|%|em|rem|ch))$/iu.test(candidate)
    )
      return;
    width = candidate;
  }
  const colors = readHtmlInlineColors(colorDeclarations.join(";"));
  if (colorDeclarations.length && !colors) return;
  const css = [
    width && `width: ${width}`,
    colors && writeHtmlInlineColors(colors),
  ]
    .filter(Boolean)
    .join("; ");
  if (css) return { css, width };
}

export function tableCellStyle(value: unknown): string | undefined {
  return readTableCellStyle(value)?.css;
}

export function tableCellRenderStyle(cell: {
  dataWidth?: unknown;
  htmlWidth?: unknown;
  htmlStyle?: unknown;
}): string | undefined {
  const style = readTableCellStyle(cell.htmlStyle);
  const width = tableCellWidth(cell.dataWidth);
  if (
    !style?.width &&
    !tableCellHtmlWidth(cell.htmlWidth) &&
    width !== undefined
  )
    return [`width: ${width}px`, style?.css].filter(Boolean).join("; ");
  return style?.css;
}

function readCell(cell: Element, raw: string) {
  const header = cell.tagName === "th";
  const align = tableAlignment(cell.properties.align);
  const scope = header ? tableScope(cell.properties.scope) : undefined;
  const colspan = tableSpan(cell.properties.colSpan);
  const rowspan = tableSpan(cell.properties.rowSpan);
  const dataWidth = tableCellWidth(cell.properties.dataWidth);
  const htmlWidth = tableCellHtmlWidth(cell.properties.width);
  const htmlStyle = tableCellStyle(cell.properties.style);
  if (
    !Object.keys(cell.properties).every(
      (key) =>
        (key === "align" && align) ||
        (key === "scope" && scope) ||
        (key === "colSpan" && colspan !== undefined && colspan <= 1000) ||
        (key === "rowSpan" && rowspan !== undefined && rowspan <= 65534) ||
        (key === "dataWidth" && dataWidth !== undefined) ||
        (key === "width" && htmlWidth !== undefined) ||
        (key === "style" && htmlStyle !== undefined),
    ) ||
    !cell.children.every(
      (node) =>
        node.type === "text" ||
        (node.type === "element" &&
          node.tagName === "br" &&
          !Object.keys(node.properties).length),
    )
  )
    return;
  const from = cell.position?.start.offset;
  const to = cell.position?.end.offset;
  if (from === undefined || to === undefined) return;
  const opening = /^<t[dh](?:\s[^>]*)?>/iu.exec(raw.slice(from, to));
  const closing = /<\/t[dh]\s*>$/iu.exec(raw.slice(from, to));
  if (!opening || !closing) return;
  const inside = raw.slice(from + opening[0].length, from + closing.index);
  const content = inside.trim();
  const start =
    from +
    opening[0].length +
    (content ? inside.indexOf(content) : inside.length);
  const parsed = fromMarkdown(content, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  }).children;
  const [paragraph] = parsed;
  if (parsed.length > 1 || (paragraph && paragraph.type !== "paragraph"))
    return;
  return {
    header,
    align,
    scope,
    colspan,
    rowspan,
    dataWidth,
    htmlWidth,
    htmlStyle,
    start,
    end: start + content.length,
    content,
    paragraph,
  };
}

export function readHtmlTable(raw: string) {
  if (!/^\s*<table\s*>/iu.test(raw) || !/<\/table\s*>\s*$/iu.test(raw)) return;
  const root = fromHtml(raw, { fragment: true });
  const roots = root.children.filter(
    (node) => node.type !== "text" || node.value.trim(),
  );
  const [table] = roots;
  if (
    roots.length !== 1 ||
    table?.type !== "element" ||
    table.tagName !== "table"
  )
    return;
  const sections = elements(table.children, ["thead", "tbody", "tfoot"]);
  if (!sections?.length) return;
  const groups: {
    section: Section;
    rows: NonNullable<ReturnType<typeof readCell>>[][];
  }[] = [];
  let width: number | undefined;
  for (const group of sections) {
    const section = tableSection(group.tagName);
    const rows = elements(group.children, ["tr"]);
    if (!section || !rows?.length || Object.keys(group.properties).length)
      return;
    const parsed = [];
    // For each column, remember the first row that is free after a span.
    const occupiedUntil: number[] = [];
    for (const [rowIndex, row] of rows.entries()) {
      const cells = elements(row.children, ["th", "td"]);
      if (!cells || Object.keys(row.properties).length) return;
      const parsedCells = [];
      let column = 0;
      for (const cell of cells) {
        const result = readCell(cell, raw);
        if (!result) return;
        while ((occupiedUntil[column] ?? 0) > rowIndex) column++;
        const end = column + (result.colspan ?? 1);
        const nextFreeRow = rowIndex + (result.rowspan ?? 1);
        if (nextFreeRow > rows.length || (width !== undefined && end > width))
          return;
        for (; column < end; column++) {
          if ((occupiedUntil[column] ?? 0) > rowIndex) return;
          occupiedUntil[column] = nextFreeRow;
        }
        parsedCells.push(result);
      }
      while ((occupiedUntil[column] ?? 0) > rowIndex) column++;
      width ??= column;
      if (!width || column !== width) return;
      parsed.push(parsedCells);
    }
    groups.push({ section, rows: parsed });
  }
  return groups;
}

export function positionedCellParagraph(
  cell: NonNullable<ReturnType<typeof readCell>>,
  tableStart: number,
): Paragraph {
  const paragraph: Paragraph = cell.paragraph ?? {
    type: "paragraph",
    children: [],
  };
  const shift = (node: Paragraph | Paragraph["children"][number]) => {
    for (const point of [node.position?.start, node.position?.end]) {
      if (point?.offset !== undefined) point.offset += tableStart + cell.start;
    }
    if ("children" in node) node.children.forEach(shift);
  };
  shift(paragraph);
  return paragraph;
}
