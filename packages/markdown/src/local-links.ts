import type { Root, RootContent } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { remarkWorkMath } from "./math-syntax.ts";
import { remarkParagraphChildren } from "./paragraph-children.ts";
import { encodeFilePath, resolveFile } from "./syntax.ts";

const markdown = unified()
  .use(remarkParse)
  .use(remarkParagraphChildren)
  .use(remarkGfm)
  .use(remarkFrontmatter)
  .use(remarkWorkMath)
  .use(remarkStringify);

/** Makes local Agent links portable before the response is stored. */
export function normalizeLocalMarkdownLinks(
  source: string,
  localRoot: string,
): string {
  const replacements: { from: number; to: number; value: string }[] = [];
  function visit(node: Root | RootContent) {
    if (
      (node.type === "link" || node.type === "definition") &&
      node.url.startsWith("/")
    ) {
      const hash = node.url.indexOf("#");
      const path = hash < 0 ? node.url : node.url.slice(0, hash);
      const fragment = hash < 0 ? "" : node.url.slice(hash);
      const file = resolveFile(path, { localRoot });
      const from = node.position?.start.offset;
      const to = node.position?.end.offset;
      if (!file || from === undefined || to === undefined) return;
      const url =
        encodeFilePath(file.path) +
        (file.line ? `:${file.line}` : "") +
        fragment;
      const children: RootContent[] =
        node.type === "definition"
          ? [{ ...node, url }]
          : [{ type: "paragraph", children: [{ ...node, url }] }];
      replacements.push({
        from,
        to,
        value: markdown.stringify({ type: "root", children }).trimEnd(),
      });
      return;
    }
    if ("children" in node) for (const child of node.children) visit(child);
  }

  visit(markdown.parse(source));
  let result = source;
  for (const { from, to, value } of replacements.reverse()) {
    result = result.slice(0, from) + value + result.slice(to);
  }
  return result;
}
