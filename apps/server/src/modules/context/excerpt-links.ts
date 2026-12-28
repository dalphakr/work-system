import type { Conversation } from "../../conversation-link-spans.ts";
import type { CommandContext } from "../../registry.ts";
import { unavailableAnswerIds } from "../agent-runs/context-access.ts";
import { linkedChannelIds } from "../agent-runs/context-revisions.ts";
import {
  liveVersions,
  type SourcePolicy,
} from "../agent-runs/context-sources.ts";
import {
  hasAddress,
  type LinkRange,
  linkedSpans,
  type Projection,
  replaceLinks,
} from "./conversation-content.ts";

// One authority check per set of distinct targets, not one per link. The
// public channel membership of a posted answer alone is not a grant for it.
export async function allowedLinks(
  ctx: CommandContext,
  targets: Iterable<Conversation>,
  policy?: SourcePolicy,
  excluded?: ReadonlySet<string>,
) {
  const threads = new Set<string>();
  const channels = new Set<string>();
  for (const target of targets) {
    if (!target.id || target.id.includes("\0") || target.id.length > 512)
      continue;
    if (target.kind === "thread") {
      if (!excluded?.has(target.id)) threads.add(target.id);
    } else if (!ctx.pluginPosts && !ctx.pluginSqlView) channels.add(target.id);
  }
  if (!policy && (ctx.authenticatedMentionAgent || ctx.onBehalfOfCloudAgent))
    return () => false;
  const ids = [...threads];
  const live = await liveVersions(ctx, ids, policy);
  const denied = await unavailableAnswerIds(ctx, ids, policy);
  const visible = await linkedChannelIds(ctx, channels, policy);
  return (target: Conversation) =>
    target.kind === "thread"
      ? !!live.get(target.id)?.version && !denied.has(target.id)
      : visible.has(target.id);
}

export async function projectLinks(
  ctx: CommandContext,
  sources: Iterable<string>,
  policy?: SourcePolicy,
  excluded?: ReadonlySet<string>,
) {
  const parsed = new Map<string, LinkRange[]>();
  const projected = new Map<string, Projection>();
  for (const source of sources) {
    if (!hasAddress(source) || parsed.has(source)) continue;
    const spans = linkedSpans(source);
    if (spans.length) parsed.set(source, spans);
  }
  if (parsed.size) {
    const allowed = await allowedLinks(
      ctx,
      [...parsed.values()].flat(),
      policy,
      excluded,
    );
    for (const [source, spans] of parsed)
      projected.set(source, replaceLinks(source, spans, allowed));
  }
  return (source: string): Projection =>
    projected.get(source) ?? { text: source, links: [] };
}

export async function excerptLinks(
  ctx: CommandContext,
  markdown: string,
  policy?: SourcePolicy,
) {
  return (await projectLinks(ctx, [markdown], policy))(markdown);
}
