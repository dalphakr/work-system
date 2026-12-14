import type { Root, RootContent } from "mdast";
import type { Handle } from "mdast-util-from-markdown";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { remarkWorkMath } from "./math-syntax.ts";
import { parseParagraphChildren } from "./paragraph-children.ts";

export interface MarkdownBlockTransfer {
  write(event: ClipboardEvent | DragEvent, text: string): boolean;
  read(event: ClipboardEvent | DragEvent): Promise<string> | undefined;
}

type Destination = { url: string; start: number; end: number };

// Read the destination token after Markdown has resolved escapes/entities.
// Its bounds exclude the label, title and, for literal URLs, the angle brackets.
function parseTransfer(source: string) {
  const spans: Destination[] = [];
  const capture: Handle = function (token) {
    const node = this.stack.at(-1);
    if (
      node?.type !== "link" &&
      node?.type !== "image" &&
      node?.type !== "definition"
    )
      return;
    const margin = token.type.endsWith("Literal") ? 1 : 0;
    const bom = source.startsWith("\uFEFF") ? 1 : 0;
    spans.push({
      url: node.url,
      start: bom + token.start.offset + margin,
      end: bom + token.end.offset - margin,
    });
  };
  const parser = unified()
    .use(remarkParse)
    .use(remarkFrontmatter)
    .use(remarkGfm)
    .use(remarkWorkMath);
  parser.data("fromMarkdownExtensions", [
    {
      exit: {
        resourceDestinationLiteral: capture,
        resourceDestinationRaw: capture,
        definitionDestinationLiteral: capture,
        definitionDestinationRaw: capture,
      },
    },
  ]);
  const body = source.replace(/^\uFEFF/u, "");
  const tree = parseParagraphChildren(
    body,
    (text) => {
      spans.length = 0;
      return parser.parse(text);
    },
    true,
  );
  return { tree, spans };
}

function walk(
  node: Root | RootContent,
  visit: (node: RootContent) => boolean | void,
) {
  if (node.type !== "root" && visit(node) === false) return;
  if ("children" in node) for (const child of node.children) walk(child, visit);
}

export function markdownBlockDestinations(source: string): string[] {
  const urls = new Set<string>();
  walk(parseTransfer(source).tree, (node) => {
    if (
      node.type === "link" ||
      node.type === "image" ||
      node.type === "definition"
    )
      urls.add(node.url);
  });
  return [...urls];
}

function escapeDestination(url: string) {
  return url
    .replace(/&/gu, "&amp;")
    .replace(/[\s()<>\\]/gu, encodeURIComponentForMarkdown);
}

/** The host classifies these URLs using the recipient's current conversation access. */
export function maskPrivateBlockLinks(
  source: string,
  privateUrls: ReadonlySet<string>,
): string {
  if (!privateUrls.size) return source;
  const { tree } = parseTransfer(source);
  const definitions = new Map<string, string>();
  walk(tree, (node) => {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url);
  });
  const parts: string[] = [];
  let end = 0;
  const bom = source.startsWith("\uFEFF") ? 1 : 0;
  walk(tree, (node) => {
    const url =
      node.type === "linkReference" || node.type === "imageReference"
        ? definitions.get(node.identifier)
        : node.type === "definition" ||
            node.type === "link" ||
            node.type === "image"
          ? node.url
          : undefined;
    if (!url || !privateUrls.has(url) || !node.position) return;
    const start = node.position.start.offset,
      stop = node.position.end.offset;
    if (start === undefined || stop === undefined) return;
    parts.push(source.slice(end, bom + start));
    // Inline reference uses before removing the definition, including its private title.
    if (node.type !== "definition")
      parts.push(`[Private conversation](${escapeDestination(url)})`);
    end = bom + stop;
    return false;
  });
  return parts.join("") + source.slice(end);
}

/** The host supplies only destinations resolved with the source and target grants. */
export function rewriteMarkdownBlockLinks(
  source: string,
  resolved: ReadonlyMap<string, string>,
): string {
  if (!resolved.size) return source;
  let end = 0;
  const parts: string[] = [];
  for (const span of parseTransfer(source).spans) {
    const url = resolved.get(span.url);
    if (!url || url === span.url) continue;
    // Keep the replacement inside the original destination token.
    const escaped = escapeDestination(url);
    parts.push(source.slice(end, span.start), escaped);
    end = span.end;
  }
  return parts.join("") + source.slice(end);
}

function encodeURIComponentForMarkdown(character: string) {
  return character === "("
    ? "%28"
    : character === ")"
      ? "%29"
      : encodeURIComponent(character);
}
