import type { Blockquote, Root, RootContent } from "mdast";
import type { Plugin } from "unified";

const styles = new Map<string, string>();
for (const family of [
  "note",
  "abstract summary tldr",
  "info",
  "todo",
  "tip hint important",
  "success check done",
  "question help faq",
  "warning caution attention",
  "failure fail missing",
  "danger error",
  "bug",
  "example",
  "quote cite",
]) {
  const [style, ...aliases] = family.split(" ");
  if (style) for (const name of [style, ...aliases]) styles.set(name, style);
}

export function calloutStyle(name: string) {
  return styles.get(name.toLowerCase()) ?? "note";
}
export function calloutLabel(name: string) {
  if (!styles.has(name.toLowerCase())) return name;
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

function header(node: Blockquote, source: string) {
  const start = node.position?.start.offset;
  if (start === undefined) return;
  // Only consider a marker on the same physical line as this quote's opener.
  const end = source.indexOf("\n", start);
  const line = source
    .slice(start, end < 0 ? undefined : end)
    .replace(/\r$/, "");
  const match = /^(>[ \t]{0,3})(\[!([^\s[\]]+)\]([+-]?))[ \t]*(.*)$/u.exec(
    line,
  );
  if (!match?.[1] || !match[2] || !match[3]) return;
  return {
    at: start + match[1].length,
    marker: match[2],
    name: match[3],
    fold: match[4] ?? "",
    title: match[5] ?? "",
  };
}

function isMarkdownRoot(node: { type: string }): node is Root {
  return (
    node.type === "root" && "children" in node && Array.isArray(node.children)
  );
}

/** Split the first physical line from the quote body with the same Markdown
 * parser. A same-width ATX prefix preserves every source offset, including
 * the offsets of file mentions and task items inside nested callouts.
 */
export const remarkCallouts: Plugin<[], string, Root> = function () {
  const parse = this.parser;
  if (!parse) return;
  this.parser = (source, file) => {
    const tree = parse(source, file);
    if (!source.includes("[!") || !isMarkdownRoot(tree)) return tree;
    const edits: { at: number; marker: string }[] = [];
    function visit(node: Root | RootContent) {
      if (node.type === "blockquote") {
        const entry = header(node, source);
        if (entry) edits.push(entry);
      }
      if (
        node.type === "root" ||
        node.type === "blockquote" ||
        node.type === "list" ||
        node.type === "listItem"
      )
        node.children.forEach(visit);
    }
    visit(tree);
    if (!edits.length) return tree;
    const parts: string[] = [];
    let last = 0;
    for (const { at, marker } of edits) {
      parts.push(source.slice(last, at), "#".padEnd(marker.length));
      last = at + marker.length;
    }
    return parse(parts.join("") + source.slice(last), file);
  };
};

export function readCallout(node: Blockquote, source: string) {
  const parsed = header(node, source);
  const [heading, ...body] = node.children;
  if (!parsed || heading?.type !== "heading") return;
  const title = [...heading.children];
  // ATX syntax trims closing hashes. A callout title treats them as text.
  const trailing = /(?:^|[ \t]+)#+[ \t]*$/u.exec(parsed.title);
  if (trailing) title.push({ type: "text", value: trailing[0].trimEnd() });
  return { name: parsed.name, fold: parsed.fold, title, body };
}
