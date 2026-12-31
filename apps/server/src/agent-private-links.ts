import {
  type Conversation,
  type ConversationSpan,
  conversationSpans as parseSpans,
  conversationAddressHintPattern as standardAddresses,
} from "./conversation-link-spans.ts";
import { delegatedRead } from "./delegated-posts.ts";
import { rememberExcerptAccess } from "./modules/agent-runs/context-bindings.ts";
import { linkedChannelIds } from "./modules/agent-runs/context-revisions.ts";
import {
  liveVersions,
  requested,
} from "./modules/agent-runs/context-sources.ts";
import { allowedLinks } from "./modules/context/excerpt-links.ts";
import { findThread, visibleChannel } from "./modules/conversations/access.ts";
import type { CommandContext } from "./registry.ts";

export type { Conversation } from "./conversation-link-spans.ts";
export const conversationAddressHintPattern = `${standardAddresses}|channel://`;
export const conversationAddressHint = new RegExp(
  conversationAddressHintPattern,
  "i",
);

function conversationSpans(source: string, found: Map<string, Conversation>) {
  // The hash route is the same width. All ranges refer to the original Markdown.
  return parseSpans(source.replace(/channel:\/\//gi, "#/channel/"), found);
}

const hiddenLabel = "Private conversation";
type LabelRange = {
  start: number;
  end: number;
  key: string;
  span: ConversationSpan;
};

async function hiddenLinks(
  ctx: CommandContext,
  found: Map<string, Conversation>,
  inScope?: (conversation: Conversation) => Promise<boolean>,
) {
  const access = delegatedRead(ctx);
  const hidden = new Set<string>();
  if (!access) {
    // Plugin previews must use the same range as their Markdown bodies.
    // Check the page's distinct targets together, including shared posts.
    const allowed =
      ctx.pluginPosts && found.size
        ? await allowedLinks(ctx, found.values())
        : undefined;
    for (const [key, target] of found)
      if (
        !(allowed ? allowed(target) : await visible(ctx, target)) ||
        (inScope && !(await inScope(target)))
      )
        hidden.add(key);
    return hidden;
  }
  const threads: string[] = [],
    channels: string[] = [];
  for (const [key, target] of found) {
    if (!target.id || target.id.includes("\0") || target.id.length > 512)
      hidden.add(key);
    else (target.kind === "thread" ? threads : channels).push(target.id);
  }
  if (threads.length) await access.filter(requested(threads));
  const live = await liveVersions(ctx, threads);
  const readable = await linkedChannelIds(ctx, channels);
  const dependencies: { kind: "channel"; id: string }[] = [];
  for (const [key, target] of found) {
    const { kind, id } = target;
    const allowed =
      kind === "thread"
        ? !access.hidden(id) && live.get(id)?.version
        : readable.has(id);
    if (!allowed || (inScope && !(await inScope(target)))) hidden.add(key);
    else if (kind === "thread") access.record(id);
    else dependencies.push({ kind, id });
  }
  // The label itself may be quoted by a future answer, even when a channel
  // has no posts. Bind the actual visible targets to this run only.
  if (dependencies.length && ctx.actor.runId)
    await rememberExcerptAccess(ctx, [], dependencies);
  return hidden;
}

function conversationLabels(
  source: string,
  found: Map<string, Conversation>,
  full: boolean,
) {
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
        span,
      });
    } else if (full) {
      const key =
        span.kind === "link"
          ? span.key
          : `${span.target.kind}:${span.target.id}`;
      if (span.kind === "definition") found.set(key, span.target);
      ranges.push({ start: span.start, end: span.end, key, span });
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
  const hidden = await hiddenLinks(ctx, found, inScope);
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
        const ranges = conversationLabels(item, found, !!delegatedRead(ctx));
        if (ranges.length) labels.set(item, ranges);
      }
    } else if (Array.isArray(item)) item.forEach(collect);
    else if (item && typeof item === "object")
      Object.values(item).forEach(collect);
  };
  collect(value);
  if (!labels.size) return value;
  const hidden = await hiddenLinks(ctx, found, inScope);
  if (!hidden.size) return value;
  const rewrite = (text: string) => {
    let result = text;
    // Later ranges first, so earlier offsets stay valid.
    for (const range of [...(labels.get(text) ?? [])].sort(
      (a, b) => b.start - a.start,
    ))
      if (hidden.has(range.key)) {
        const target = found.get(range.key);
        const read = delegatedRead(ctx);
        // Run-bound material must not retain a hidden address or link title.
        // Legacy delegates keep the original 04 9-6 label-only contract.
        const denied =
          read &&
          (ctx.actor.runId ||
            (target?.kind === "thread" && read.hidden(target.id)));
        if (denied) {
          const span = range.span;
          result =
            result.slice(0, span.start) +
            (span.kind === "definition" ? "" : hiddenLabel) +
            result.slice(span.end);
        } else if (
          range.span.kind === "link" &&
          range.span.labelStart !== undefined &&
          range.span.labelEnd !== undefined
        ) {
          result =
            result.slice(0, range.start) +
            hiddenLabel +
            result.slice(range.end);
        }
      }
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
