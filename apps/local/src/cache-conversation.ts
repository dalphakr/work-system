import { remarkWorkMath } from "@work-system/markdown/math-syntax";
import type { CachePostLine } from "@work-system/protocol/cache";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkWorkMath);
export const hasCacheAddress = (text: string) =>
  /(?:thread|channel|worksystem):\/\/|#\/(?:thread|channel)\/|\/threads\//i.test(
    text,
  );

// A previously authorized file cannot establish the reader's current reach.
// Remove the whole Markdown link before clipping, including the label, title,
// target, and any reference definition. Keep the surrounding public text.
export function offlineMarkdown(text: string) {
  if (!hasCacheAddress(text)) return text;
  const doc = parser.parse(text);
  type Node = typeof doc | (typeof doc.children)[number];
  const definitions = new Map<string, boolean>();
  const ranges: { start: number; end: number; replacement: string }[] = [];
  function hide(node: Node) {
    const start = node.position?.start.offset,
      end = node.position?.end.offset;
    if (start !== undefined && end !== undefined)
      ranges.push({
        start,
        end,
        replacement: node.type === "definition" ? "" : "Private conversation",
      });
  }
  function collect(node: Node) {
    if (node.type === "definition") {
      const sensitive = hasCacheAddress(node.url);
      if (!definitions.has(node.identifier))
        definitions.set(node.identifier, sensitive);
      if (sensitive) hide(node);
    }
    if ("children" in node) for (const child of node.children) collect(child);
  }
  function visit(node: Node) {
    if (
      ((node.type === "link" || node.type === "image") &&
        hasCacheAddress(node.url)) ||
      ((node.type === "linkReference" || node.type === "imageReference") &&
        definitions.get(node.identifier))
    ) {
      hide(node);
      return;
    }
    if ("children" in node) for (const child of node.children) visit(child);
  }
  collect(doc);
  visit(doc);
  let result = "",
    last = 0;
  for (const { start, end, replacement } of ranges.sort(
    (a, b) => a.start - b.start,
  )) {
    result += text.slice(last, start) + replacement;
    last = end;
  }
  return result + text.slice(last);
}

// A JSONL file belongs to the outer discussion, not to any of its individual
// sessions. Resolve repeated IDs before filtering so a tombstone wins over
// an earlier body. Only a standalone, untagged root can use the old format.
export function conversationLines(
  lines: readonly CachePostLine[],
  id: string,
  channelId?: string,
) {
  const byId = new Map(lines.map((line) => [line.id, line]));
  const root = byId.get(id);
  if (!root || (channelId && root.channel_id !== channelId)) return [];
  const tagged = root.ai_thread_id === id;
  if (!tagged && (root.ai_thread_id || root.parent_id)) return [];
  const selected = [...byId.values()].filter(
    (line) =>
      line.channel_id === root.channel_id &&
      line.ai_thread_id === root.ai_thread_id,
  );
  if (tagged) return selected;

  // Compatibility for pre-tag standalone JSONL. Do not cross a tagged
  // branch, a broken parent link or another root in a mixed file.
  const children = new Map<string, CachePostLine[]>();
  for (const line of selected) {
    if (!line.parent_id) continue;
    const group = children.get(line.parent_id) ?? [];
    group.push(line);
    children.set(line.parent_id, group);
  }
  const result = [root];
  for (const line of result) result.push(...(children.get(line.id) ?? []));
  return result;
}
