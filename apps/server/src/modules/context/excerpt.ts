import type { contextCommands } from "@work-system/protocol/context";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import type { ContextDependency } from "../agent-runs/context-access.ts";
import { rememberExcerptAccess } from "../agent-runs/context-bindings.ts";
import { excerptSource } from "./excerpt-source.ts";

type Request = NonNullable<
  z.output<typeof contextCommands.getThread.input>["excerpt"]
>;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function page(body: string, { query, offset = 0, limit }: Request) {
  const start = Math.min(offset, body.length);
  const hit = query === undefined ? start : body.indexOf(query, start);
  if (hit === -1)
    return {
      offset: start,
      matchOffset: null,
      text: "",
      nextOffset: null,
      recovery:
        "No exact match. Try a shorter phrase or a different offset in this source.",
    };
  const segments = graphemes.segment(body);
  const floor = (i: number) => segments.containing(i)?.index ?? body.length;
  // Even an offset inside a joined emoji or a decomposed syllable must
  // return whole graphemes. A continuation always starts on a boundary.
  const before = query ? Math.floor((limit - query.length) / 2) : 0;
  let from = floor(Math.max(start, hit - Math.max(0, before)));
  const end = () => floor(Math.min(from + limit, body.length));
  if (query && end() < hit + query.length) from = floor(hit);
  const to = end();
  if ((from < body.length && to <= from) || (query && to < hit + query.length))
    throw new CommandError(
      "invalid_input",
      "Increase excerpt.limit to fit the match and complete characters.",
    );
  const nextOffset = to < body.length ? to : null;
  return {
    offset: from,
    ...(query && { matchOffset: hit }),
    text: body.slice(from, to),
    nextOffset,
    recovery:
      nextOffset === null
        ? "End of source. Use the same IDs and version for another offset or query."
        : "Call context_get_thread with the same threadId, excerpt.sourceThreadId and excerpt.version. Set excerpt.offset to nextOffset and omit query.",
  };
}

export async function readExcerpt(
  ctx: CommandContext,
  threadId: string,
  input: Request,
  excludePrivateThreads?: boolean,
) {
  const sourceThreadId = input.sourceThreadId ?? threadId;
  const resolve = () =>
    excerptSource(ctx, threadId, sourceThreadId, excludePrivateThreads);
  const source = await resolve();
  const { version, role } = source;
  const stale = () =>
    new CommandError(
      "context_changed",
      "Discard earlier pages. Restart the same source without version or offset.",
      409,
    );
  if (input.version && input.version !== version) throw stale();
  const result = page(source.text, input);
  if (ctx.actor.runId) {
    const ids = new Set(source.ids);
    const dependencies: ContextDependency[] = [];
    for (const link of source.links)
      if (
        link.start < result.offset + result.text.length &&
        link.end > result.offset
      ) {
        if (link.kind === "thread") ids.add(link.id);
        else dependencies.push({ kind: "channel", id: link.id });
      }
    await rememberExcerptAccess(ctx, [...ids], dependencies);
  }
  // The private binding and link checks can await other reads. A changed
  // projection must roll back the binding and return no part of the page.
  if ((await resolve()).version !== version) throw stale();
  return {
    threadId,
    // Required by the original getThread schema. No context parts are built.
    summaries: {},
    excerpt: { sourceThreadId, version, role, ...result },
  };
}
