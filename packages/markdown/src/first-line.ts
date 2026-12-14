import type { Nodes, PhrasingContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString as plainText } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import { parseParagraphChildren } from "./paragraph-children.ts";
import {
  attachmentId,
  groupRawInlines,
  htmlCommentTail,
  isHiddenInlineComment,
  isWidgetBlock,
  mapInlineHtmlMarks,
  visibleMarkdownBlocks,
} from "./syntax.ts";

const parser = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };
const parse = (body: string) =>
  parseParagraphChildren(body, (text) => fromMarkdown(text, parser));
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function shorten(text: string, limit = 80, ellipsis = "…") {
  const chars: string[] = [];
  for (const { segment } of graphemes.segment(text)) {
    if (chars.length === limit)
      return `${chars.slice(0, limit - ellipsis.length).join("")}${ellipsis}`;
    chars.push(segment);
  }
  return chars.join("");
}
type Attachment = { id: string; name: string; preview: string | null };
type Node = ReturnType<typeof fromMarkdown>["children"][number];
type Content = Node | ReturnType<typeof fromMarkdown>;
type Definitions = Map<string, string>;

// CommonMark 4.7: when multiple definitions share an identifier, the first wins.
function collectDefinitions(node: Content, definitions: Definitions) {
  if (node.type === "definition" && !definitions.has(node.identifier))
    definitions.set(node.identifier, node.url);
  if ("children" in node)
    for (const child of node.children) collectDefinitions(child, definitions);
}

function firstContentBlock(
  tree: ReturnType<typeof fromMarkdown>,
  body: string,
) {
  const firstNonDefinition = (nodes: readonly Node[]) =>
    visibleMarkdownBlocks(nodes, body).find((n) => n.type !== "definition");
  let block: Node | undefined = firstNonDefinition(tree.children);
  while (
    block?.type === "blockquote" ||
    block?.type === "list" ||
    block?.type === "listItem"
  )
    block = firstNonDefinition(block.children);
  return block;
}

function phrasingPlainText(
  nodes: readonly PhrasingContent[],
  body: string,
): string {
  return mapInlineHtmlMarks<string>(
    groupRawInlines(nodes, body, true).filter(
      (item) => !isHiddenInlineComment(item),
    ),
    (item) => {
      if ("kind" in item) return [item.label];
      if (item.type === "html") return [];
      if (item.type === "break") return ["\n"];
      if ("value" in item) return [item.value];
      if ("alt" in item && item.alt) return [item.alt];
      if ("children" in item) return [phrasingPlainText(item.children, body)];
      return [];
    },
    (_source, children) => children,
    body,
  ).join("");
}

function blockPlainText(node: Nodes, body: string): string {
  if (node.type === "html") return htmlCommentTail(node.value) ?? "";
  if (
    node.type === "paragraph" ||
    node.type === "heading" ||
    node.type === "tableCell"
  ) {
    return phrasingPlainText(node.children, body);
  }
  if ("children" in node) {
    return node.children.map((child) => blockPlainText(child, body)).join("");
  }
  return plainText(node, { includeHtml: false });
}

export function firstLine(
  body: string,
  attachment: (id: string) => Attachment | undefined = () => undefined,
  limit = 80,
  ellipsis = "…",
) {
  const tree = parse(body);
  const block = firstContentBlock(tree, body);
  if (!block) return "";
  const definitions: Definitions = new Map();
  collectDefinitions(tree, definitions);
  let first: Node | undefined = block;
  while (first) {
    if (first.type === "code" || first.type === "inlineCode") return "Code";
    if (first.type === "image" || first.type === "imageReference")
      return "Image";
    if (first.type === "link" || first.type === "linkReference") {
      const url =
        first.type === "link" ? first.url : definitions.get(first.identifier);
      const key = attachmentId(url);
      const file = key && attachment(key);
      if (file)
        return file.preview
          ? "Image"
          : shorten(file.name.replace(/[\r\n]+/g, " "), limit, ellipsis);
    }
    first = "children" in first ? first.children[0] : undefined;
  }
  return shorten(
    blockPlainText(block, body).split("\n", 1)[0]?.trim() ?? "",
    limit,
    ellipsis,
  );
}

const wikiLink = /(!?)\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]/gu;

// The words a reader sees in one block. File links, images, embeds, widgets
// and code show no words here, so a block made only of them is skipped.
function inlineText(
  node: Content,
  body: string,
  files: boolean,
  definitions: Definitions,
): string {
  switch (node.type) {
    case "text":
      // A wiki link shows its alias or its file name (06 FN-05). An embed
      // shows a preview, not words.
      return node.value.replace(wikiLink, (_raw, embed, target, alias) =>
        embed ? "" : (alias ?? target.split("/").at(-1) ?? target).trim(),
      );
    case "inlineCode":
      return node.value;
    case "break":
      return " ";
    case "image":
    case "imageReference":
    case "html":
    case "footnoteReference":
      return "";
    case "link":
      if (!files && attachmentId(node.url)) return "";
      break;
    case "linkReference":
      if (!files && attachmentId(definitions.get(node.identifier))) return "";
      break;
  }
  if ("children" in node) {
    if (
      node.type === "paragraph" ||
      node.type === "heading" ||
      node.type === "tableCell" ||
      node.type === "strong" ||
      node.type === "emphasis" ||
      node.type === "delete" ||
      node.type === "link" ||
      node.type === "linkReference"
    ) {
      return mapInlineHtmlMarks<string>(
        groupRawInlines(node.children, body, true).filter(
          (item) => !isHiddenInlineComment(item),
        ),
        (child) =>
          "kind" in child
            ? [child.label]
            : [inlineText(child, body, files, definitions)],
        (_source, children) => children,
        body,
      ).join("");
    }
    return node.children
      .map((child) => inlineText(child, body, files, definitions))
      .join("");
  }
  return "";
}

function blockText(node: Node, body: string, definitions: Definitions): string {
  switch (node.type) {
    case "code":
    case "definition":
    case "thematicBreak":
      return "";
    case "html":
      return htmlCommentTail(node.value) ?? "";
    case "paragraph":
    case "heading":
    case "tableCell": {
      const start = node.position?.start.offset ?? 0;
      const end = node.position?.end.offset ?? 0;
      if (isWidgetBlock(body.slice(start, end))) return "";
      return inlineText(node, body, false, definitions).trim()
        ? inlineText(node, body, true, definitions)
        : "";
    }
  }
  return "children" in node
    ? visibleMarkdownBlocks<Node>(node.children, body)
        .map((child) => blockText(child as Node, body, definitions))
        .filter(Boolean)
        .join(" ")
    : "";
}

/**
 * 05 DM-25: the whole body as one line of plain words, cut at 200
 * characters. A body without words names its first block like M-09.
 */
export function previewText(
  body: string,
  attachment: (id: string) => Attachment | undefined = () => undefined,
) {
  const tree = parse(body);
  const definitions: Definitions = new Map();
  collectDefinitions(tree, definitions);
  const words = visibleMarkdownBlocks(tree.children, body)
    .map((block) => blockText(block, body, definitions))
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
  if (words) return shorten(words, 200, "");
  // The first block names the post, inside quotes and lists like M-09.
  const first = firstContentBlock(tree, body);
  if (first?.type === "paragraph") {
    const start = first.position?.start.offset ?? 0;
    const end = first.position?.end.offset ?? 0;
    if (isWidgetBlock(body.slice(start, end))) return "Widget";
    const lead = first.children[0];
    if (lead?.type === "text" && /^\s*!\[\[[^[\]\n]+\]\]/u.test(lead.value))
      return "Embed";
  }
  return firstLine(body, attachment, 200, "");
}
