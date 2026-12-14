import type { ElementContent } from "hast";
import { fromHtml } from "hast-util-from-html";
import { toHtml } from "hast-util-to-html";
import { defaultHandlers, toMdast } from "hast-util-to-mdast";
import type { List } from "mdast";
import { toHast } from "mdast-util-to-hast";

declare module "mdast" {
  interface ListData {
    htmlOrdered?: boolean;
  }
}

import { safeUrl } from "@work-system/markdown/syntax";

const nativeTypes = new Set(["1", "a", "A", "i", "I"]);
const itemTags = new Set([
  "li",
  "p",
  "ul",
  "em",
  "strong",
  "del",
  "code",
  "br",
  "blockquote",
]);

function supported(node: ElementContent): boolean {
  if (node.type === "text") return true;
  if (node.type !== "element") return false;
  const { tagName, properties, children } = node;
  const keys = Object.keys(properties);
  if (tagName === "ol") {
    if (
      !keys.every(
        (key) => key === "start" || key === "type" || key === "dataFormat",
      ) ||
      (properties.start !== undefined &&
        !Number.isSafeInteger(properties.start)) ||
      (properties.type !== undefined &&
        !nativeTypes.has(String(properties.type))) ||
      (properties.dataFormat !== undefined &&
        properties.dataFormat !== "hangul") ||
      (properties.dataFormat && properties.type)
    )
      return false;
  } else if (tagName === "a") {
    if (
      !keys.every((key) => key === "href" || key === "title") ||
      typeof properties.href !== "string" ||
      !safeUrl(properties.href)
    )
      return false;
  } else if (!itemTags.has(tagName) || keys.length) return false;
  return children.every(supported);
}

/** Convert only supported list markup. Everything else keeps the raw HTML fallback. */
export function readHtmlOrderedList(raw: string): List | undefined {
  if (!/^\s*<ol[\s>]/i.test(raw) || !/<\/ol>\s*$/i.test(raw)) return;
  const roots = fromHtml(raw, { fragment: true }).children.filter(
    (node) => node.type !== "text" || node.value.trim(),
  );
  const root = roots[0];
  if (
    roots.length !== 1 ||
    root?.type !== "element" ||
    root.tagName !== "ol" ||
    !supported(root)
  )
    return;
  const list = toMdast(root, {
    handlers: {
      ol(state, element) {
        const node = defaultHandlers.ol(state, element);
        const { start, type, dataFormat } = element.properties;
        node.start = typeof start === "number" ? start : 1;
        node.data = {
          htmlOrdered: true,
          hProperties: {
            ...(type && { type }),
            ...(dataFormat && { dataFormat }),
            ...(start !== undefined && { start }),
          },
        };
        return node;
      },
    },
  });
  if (list.type === "list" && list.children.length) return list;
}

export function writeHtmlOrderedList(list: List): string {
  // Leave raw Markdown constructs as literal text in HTML, never executable markup.
  const tree = toHast(list, {
    handlers: { html: (_state, node) => ({ type: "text", value: node.value }) },
  });
  return toHtml(tree);
}
