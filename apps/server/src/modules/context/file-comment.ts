import { fileCommentAnchors } from "@work-system/db/schema/file-comments";
import {
  type FileAnchor,
  fileAnchor,
  type TextAnchor,
  textAnchor,
} from "@work-system/protocol/file-comments";
import { inArray } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import {
  hasAddress,
  linkedSpans,
  neutralMarkdown,
} from "./conversation-content.ts";
import { attr, type Piece } from "./representation.ts";
import type { Frame } from "./share-graph.ts";

// A clipped destination can follow nested brackets in a Markdown label.
// Match the outer opening bracket, or mask back to the start of the window.
function labelStart(text: string, close: number) {
  let depth = 1;
  for (let i = close - 1; i >= 0; i--) {
    if (text[i] !== "[" && text[i] !== "]") continue;
    let j = i;
    while (j > 0 && text[j - 1] === "\\") j--;
    if ((i - j) % 2) continue;
    depth += text[i] === "]" ? 1 : -1;
    if (depth === 0) return i;
  }
  return 0;
}

// Resolve spans before separating the selection from its neighbors. A
// reference can straddle all three fields, or start before the saved prefix.
function passage({ prefix, quote, suffix }: TextAnchor) {
  const text = prefix + quote + suffix;
  const spans = linkedSpans(text).map(({ start, end }) => {
    // If the window begins inside a label, only its URL was parsed.
    const clipped = /\]\(\s*<?$/.exec(text.slice(0, start));
    return {
      start: clipped ? labelStart(text, clipped.index) : start,
      end,
    };
  });
  // The suffix can also stop before the destination ID. Such a link has
  // no resolvable target, even when the whole title is inside the window.
  const labelEnd = text.lastIndexOf("](");
  if (
    labelEnd >= 0 &&
    !text.includes(")", labelEnd) &&
    hasAddress(text.slice(labelEnd))
  ) {
    const start = labelStart(text, labelEnd);
    spans.push({ start, end: text.length });
  }
  spans.sort((a, b) => a.start - b.start);
  function field(tag: string, start: number, value: string) {
    if (!value) return [];
    let safe = "";
    let cursor = start;
    const end = start + value.length;
    for (const span of spans) {
      if (span.start >= end || span.end <= cursor) continue;
      safe += `${text.slice(cursor, span.start)}Private conversation`;
      cursor = span.end;
    }
    safe += text.slice(cursor, end);
    return [`<${tag}>${attr(safe)}</${tag}>`];
  }
  return [
    ...field("before", 0, prefix),
    ...field("quote", prefix.length, quote),
    ...field("after", prefix.length + quote.length, suffix),
  ];
}

// Text editors may store the standard selection inside a plugin position.
// Otherwise only the display label is intended for people reading the comment.
function render(
  rootId: string,
  path: string,
  project: string,
  anchor: FileAnchor,
) {
  const plugin = "plugin" in anchor ? anchor : undefined;
  const selection =
    "quote" in anchor ? anchor : textAnchor.safeParse(anchor.data).data;
  const fields = [
    `thread="${attr(rootId)}"`,
    `project_id="${attr(project)}"`,
    `path="${attr(path)}"`,
    'source="saved_selection"',
  ];
  if (plugin) {
    fields.push(`plugin="${attr(neutralMarkdown(plugin.plugin))}"`);
    fields.push(`label="${attr(neutralMarkdown(plugin.label))}"`);
  }
  if (selection) {
    fields.push(`line="${selection.line}"`);
    // The shared document index counts rendered paragraphs. Blank source
    // lines can disappear in Markdown, so its quote cannot prove an end line.
    if (plugin) {
      const end = selection.line + selection.quote.split(/\r\n?|\n/).length - 1;
      fields.push(`end_line="${end}"`);
    }
  }
  const lines = [
    `<file_comment ${fields.join(" ")}>`,
    "Reference at posting time. Verify the target in the current file before editing.",
  ];
  if (selection) lines.push(...passage(selection));
  lines.push("</file_comment>");
  return lines.join("\n");
}

// Only a selected comment or one of its replies owns a position. Use the
// authorized chain rather than looking up an arbitrary root by a reply ID.
// The immutable position shares its root's visibility and delivery receipt.
export async function fileCommentTargets(ctx: CommandContext, frames: Frame[]) {
  const owners = new Map<string, Frame>();
  for (const frame of frames) {
    const { channel, current, chain, excluded } = frame;
    if (
      channel.type !== "file" ||
      !current ||
      current.deletedAt ||
      excluded.has(current.id) ||
      excluded.has(current.rootId) ||
      owners.has(current.rootId)
    )
      continue;
    const root = chain.find((p) => p.id === current.rootId);
    if (root && !root.parentId && !root.deletedAt) owners.set(root.id, frame);
  }
  const targets = new Map<Frame, Piece>();
  if (!owners.size) return targets;
  const rows = await ctx.db
    .select()
    .from(fileCommentAnchors)
    .where(inArray(fileCommentAnchors.threadId, [...owners.keys()]));
  for (const row of rows) {
    const frame = owners.get(row.threadId);
    if (!frame?.channel.projectId) continue;
    const anchor = fileAnchor.safeParse(row.anchor);
    if (!anchor.success) continue;
    targets.set(frame, {
      kind: "file",
      priority: 0,
      ids: [row.threadId],
      text: render(
        row.threadId,
        frame.channel.name,
        frame.channel.projectId,
        anchor.data,
      ),
    });
  }
  return targets;
}
