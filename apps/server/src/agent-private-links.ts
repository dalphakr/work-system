import {
  type Conversation,
  type ConversationSpan,
  conversationAddressHint,
  conversationSpans,
} from "./conversation-link-spans.ts";
import { findThread, visibleChannel } from "./modules/conversations/access.ts";
import type { CommandContext } from "./registry.ts";

export type { Conversation } from "./conversation-link-spans.ts";
export {
  conversationAddressHint,
  conversationAddressHintPattern,
} from "./conversation-link-spans.ts";

const hiddenLabel = "Private conversation";
type LabelRange = { start: number; end: number; key: string };

function conversationLabels(source: string, found: Map<string, Conversation>) {
  const ranges: LabelRange[] = [];
  for (const span of conversationSpans(source, found)) {
    if (
      span.kind === "link" &&
      span.labelStart !== undefined &&
      span.labelEnd !== undefined
    ) {
      ranges.push({
        start: span.labelStart,
        end: span.labelEnd,
        key: span.key,
      });
    }
  }
  return ranges;
}

async function visible(ctx: CommandContext, conversation: Conversation) {
  if (!conversation.id) return false;
  if (conversation.kind === "thread")
    return (await findThread(ctx, conversation.id)) !== null;
  return (await visibleChannel(ctx.db, ctx.actor, conversation.id)) !== null;
}

/**
 * 01 T-10·D-45, 05 SR-03: remove conversation link labels and their reference
 * definitions before search matching. Returns null when no conversation links
 * are present.
 */
export function stripConversationLinks(source: string): string | null {
  if (!conversationAddressHint.test(source)) return null;
  const found = new Map<string, Conversation>();
  const spans = conversationSpans(source, found);
  if (!spans.length) return null;
  let result = source;
  for (const span of spans.sort((a, b) => b.start - a.start)) {
    const replacement = span.kind === "definition" ? "" : "\u001f";
    result = result.slice(0, span.start) + replacement + result.slice(span.end);
  }
  return result;
}

/**
 * 01 T-10·D-45, 05 SR-07: rewrite Markdown text for plain-text previews
 * (snippets, first lines, excerpts and DM previews). Inaccessible or missing
 * conversation links become "Private conversation", visible conversation links
 * stay wrapped as inline links so block-level prefixes like `# ` aren't stripped
 * when re-parsed, and conversation link reference definitions are omitted.
 */
export async function rewriteConversationLinksForPreview(
  ctx: CommandContext,
  sources: readonly string[],
  // A narrower reader, such as a plugin view's PB-07 range, can hide more.
  inScope?: (conversation: Conversation) => Promise<boolean>,
): Promise<Map<string, string>> {
  const found = new Map<string, Conversation>();
  const parsed = new Map<string, ConversationSpan[]>();
  for (const source of sources) {
    if (parsed.has(source) || !conversationAddressHint.test(source)) continue;
    const spans = conversationSpans(source, found);
    if (spans.length) parsed.set(source, spans);
  }
  const rewritten = new Map<string, string>();
  if (!parsed.size) return rewritten;
  const hidden = new Set<string>();
  for (const [key, conversation] of found)
    if (
      !(await visible(ctx, conversation)) ||
      (inScope && !(await inScope(conversation)))
    )
      hidden.add(key);
  for (const [source, spans] of parsed) {
    let result = source;
    for (const span of spans.sort((a, b) => b.start - a.start)) {
      let replacement: string;
      if (
        span.kind === "definition" ||
        span.labelStart === undefined ||
        span.labelEnd === undefined
      ) {
        replacement = "";
      } else if (hidden.has(span.key)) {
        replacement = hiddenLabel;
      } else {
        replacement = `[${source.slice(span.labelStart, span.labelEnd)}]()`;
      }
      result =
        result.slice(0, span.start) + replacement + result.slice(span.end);
    }
    rewritten.set(source, result);
  }
  return rewritten;
}

/**
 * 04 9-6, 01 T-10·D-45: text the Agent reads never shows the label of a link
 * to a thread, DM or self chat the owner can't see, or one that doesn't
 * exist. The stored text is unchanged. Missing and hidden conversations get
 * the same label, so the label can't tell whether the target exists.
 */
export async function hidePrivateConversationLinks(
  ctx: CommandContext,
  value: unknown,
  // A narrower reader, such as a plugin view's PB-07 range, can hide more.
  inScope?: (conversation: Conversation) => Promise<boolean>,
): Promise<unknown> {
  const found = new Map<string, Conversation>();
  const labels = new Map<string, LabelRange[]>();
  const collect = (item: unknown) => {
    if (typeof item === "string") {
      if (!labels.has(item) && conversationAddressHint.test(item)) {
        const ranges = conversationLabels(item, found);
        if (ranges.length) labels.set(item, ranges);
      }
    } else if (Array.isArray(item)) item.forEach(collect);
    else if (item && typeof item === "object")
      Object.values(item).forEach(collect);
  };
  collect(value);
  if (!labels.size) return value;
  const hidden = new Set<string>();
  for (const [key, conversation] of found)
    if (
      !(await visible(ctx, conversation)) ||
      (inScope && !(await inScope(conversation)))
    )
      hidden.add(key);
  if (!hidden.size) return value;
  const rewrite = (text: string) => {
    let result = text;
    // Later ranges first, so earlier offsets stay valid.
    for (const range of [...(labels.get(text) ?? [])].sort(
      (a, b) => b.start - a.start,
    ))
      if (hidden.has(range.key))
        result =
          result.slice(0, range.start) + hiddenLabel + result.slice(range.end);
    return result;
  };
  const replace = (item: unknown): unknown => {
    if (typeof item === "string") return rewrite(item);
    if (Array.isArray(item)) return item.map(replace);
    // Only plain JSON objects are rebuilt. Dates and other values stay as is.
    if (item && Object.getPrototypeOf(item) === Object.prototype)
      return Object.fromEntries(
        Object.entries(item as Record<string, unknown>).map(([key, entry]) => [
          key,
          replace(entry),
        ]),
      );
    return item;
  };
  return replace(value);
}
