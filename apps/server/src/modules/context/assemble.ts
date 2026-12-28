import type { contextCommands } from "@work-system/protocol/context";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { rememberContextAccess } from "../agent-runs/context-access.ts";
import {
  type Channel,
  requireChannel,
  requireThread,
} from "../conversations/access.ts";
import { pack, type Section } from "./budget.ts";
import { type LinkRange, neutralMarkdown } from "./conversation-content.ts";
import {
  activity,
  describeEvents,
  loadPosts,
  ownAgentPosts,
  replayExclusions,
  watermark,
} from "./data.ts";
import { deliver, sessionStart } from "./delivery.ts";
import { projectLinks } from "./excerpt-links.ts";
import { project } from "./grounded-memory.ts";
import { contextChannelName } from "./location.ts";
import { maySummarize } from "./memory-sources.ts";
import { parts } from "./parts.ts";
import {
  manualDependency,
  references,
  validateProjection,
} from "./projection.ts";
import { replayAccess } from "./replay-access.ts";
import { attr, digest, eventPiece, wrapped } from "./representation.ts";
import { channelSnapshot, type Readable, stale } from "./share-graph.ts";
import { channelRefreshing, refreshChannel } from "./summaries.ts";
import { bindPieces, delegatedContext } from "./tool-sources.ts";

export { parts, precedingMaterial } from "./parts.ts";
export type { Readable } from "./share-graph.ts";

type Request = z.output<typeof contextCommands.assemble.input>;

async function channelRead(
  ctx: CommandContext,
  channel: Channel,
  limit: number,
  excluded = new Set<string>(),
  readable?: Readable,
  plannedRootId?: string,
) {
  const { scope, cached, location } = await channelSnapshot(
    ctx,
    channel,
    excluded,
  );
  const events =
    readable?.channelContext === false
      ? []
      : await activity(
          ctx,
          location
            ? scope.map((ch) => ({
                ...ch,
                name: contextChannelName(ch, location),
              }))
            : scope,
          cached?.coveredSequence ?? 0,
          limit,
          200,
          excluded,
          plannedRootId,
        );
  const allowed = new Set<string>();
  if (readable) {
    for (const ch of scope) {
      const ids = events.flatMap((e) =>
        e.channelId === ch.id && e.threadId ? [e.threadId] : [],
      );
      if (!ids.length) continue;
      for (const p of await loadPosts(ctx, ch, { ids }))
        if (readable.post(p)) allowed.add(p.id);
    }
  }
  const visible = readable
    ? events.filter((e) => !e.threadId || allowed.has(e.threadId))
    : events;
  const live = new Set<string>();
  const eventLinks = new Map<number, LinkRange[]>();
  const note =
    cached?.editedBy && cached.summary
      ? manualDependency("note", channel.id, cached.summary, cached.updatedAt)
      : undefined;
  const markup = note ? note.text : neutralMarkdown(cached?.summary ?? "");
  const projected = (
    await projectLinks(ctx, [markup], readable?.source, excluded)
  )(markup);
  const info = {
    channelId: channel.id,
    location,
    summary: projected.text,
    state: (await channelRefreshing(ctx, channel.id))
      ? ("updating" as const)
      : (cached?.state ?? ("none" as const)),
    coveredUntil: cached?.coveredUntil?.toISOString() ?? null,
    updatedAt: cached?.updatedAt.toISOString() ?? null,
    editedBy: cached?.editedBy ?? null,
    events: await describeEvents(
      ctx,
      visible,
      live,
      eventLinks,
      readable?.source,
      excluded,
    ),
    omittedEvents: readable
      ? 0
      : Math.max(0, (events[0]?.total ?? 0) - events.length),
  };
  const sources = info.summary ? (cached?.sourceIds ?? []) : [];
  return { info, live, sources, note, links: projected.links, eventLinks };
}

// Check the same event window and validated note again after taking the run
// lock. Neither an internal prefetch nor an ordinary member read binds a tool.
async function validateChannelRead(
  ctx: CommandContext,
  read: Awaited<ReturnType<typeof channelRead>>,
  limit: number,
  excluded?: Set<string>,
  plannedRootId?: string,
) {
  const channel = await requireChannel(ctx, read.info.channelId);
  const fresh = await channelRead(
    ctx,
    channel,
    limit,
    excluded,
    undefined,
    plannedRootId,
  );
  const fingerprint = (value: typeof read) =>
    digest([
      value.info,
      value.sources,
      [...value.live],
      value.note,
      value.links,
      [...value.eventLinks],
    ]);
  if (fingerprint(fresh) !== fingerprint(read)) stale();
}

export async function channelInfo(
  ctx: CommandContext,
  channel: Channel,
  limit: number,
  mode?: "direct",
) {
  const read = await channelRead(ctx, channel, limit);
  if (mode === "direct") {
    const source = {
      kind: "channel" as const,
      priority: 6,
      text: read.info.summary,
      ids: [...read.sources, ...read.live],
      links: [...read.links, ...[...read.eventLinks.values()].flat()],
      edit: read.info.summary ? read.note : undefined,
      location: read.info.location,
    };
    if (delegatedContext(ctx)) {
      await bindPieces(ctx, [source]);
      await validateChannelRead(ctx, read, limit);
    } else await validateProjection(ctx, [source]);
  }
  return read.info;
}

export async function assemble(
  ctx: CommandContext,
  input: Request,
  readable?: Readable,
) {
  const thread = input.threadId
    ? await requireThread(ctx, input.threadId)
    : undefined;
  const id = thread?.channelId ?? input.channelId;
  if (
    !id ||
    (thread && input.channelId && thread.channelId !== input.channelId)
  )
    throw new CommandError("not_found", "Channel or thread not found.", 404);
  const channel = await requireChannel(ctx, id);
  const deadline = Date.now() + 20000;
  const budget = input.maxCharacters ?? 120000;
  const withChannel = readable?.channelContext ?? true;
  const delegated = !readable && delegatedContext(ctx);
  const scope = [
    ctx.actor.workspaceId,
    ctx.actor.memberId,
    channel.id,
    input.threadId,
    channel.type,
    !!readable,
    withChannel,
    ...(ctx.actor.agentId ? [ctx.actor.agentId, ctx.actor.runId] : []),
  ];
  const excluded = await replayExclusions(
    ctx,
    id,
    input.excludeThreadIds,
    input.excludeBranchIds,
  );
  if (input.agentId && (input.cursor || input.since)) {
    const since = sessionStart(scope, input, new Date().toISOString());
    for (const own of await ownAgentPosts(ctx, id, input.agentId, since))
      excluded.add(own);
  }
  // A thread request plans its own root and only consumes validated
  // channel material outside it. Leave channel upkeep to jobs and refresh.
  if (
    !thread &&
    !delegated &&
    withChannel &&
    maySummarize(channel) &&
    !excluded.size
  )
    await refreshChannel(ctx, channel, { deadline });
  const mark = await watermark(ctx);
  const current = await channelSnapshot(ctx, channel, excluded);
  const data = await parts(ctx, channel, input.threadId, deadline, {
    readable,
    coveredUntil: current.cached?.coveredUntil?.toISOString(),
    excluded,
    branches: input.excludeBranchIds,
    replay: input.excludeThreadIds,
    budget,
  });
  const read = await channelRead(
    ctx,
    channel,
    mark.cursor,
    excluded,
    readable,
    thread?.rootId,
  );
  const { info } = read;
  const sections: Section[] = [];
  if (withChannel) {
    if (
      (current.cached?.updatedAt.toISOString() ?? null) !== info.updatedAt ||
      digest([current.location]) !== digest([info.location])
    )
      stale();
    const covered = info.coveredUntil ?? "";
    // A channel rollup often contains the same posts already selected for
    // this branch. Remove only grounded overlapping rows, never manual text.
    const automatic = !current.cached?.editedBy && current.cached?.memory;
    const channelFacts = automatic
      ? project(
          automatic.facts.filter(
            (f) => !data.plannedRoot.has(f.id) && !data.represented.has(f.id),
          ),
          4000,
        )
      : undefined;
    const summary = channelFacts?.text ?? info.summary;
    const sourceIds = channelFacts
      ? channelFacts.facts.map((f) => f.id)
      : read.sources;
    sections.push({
      tag: "channel",
      items: [
        wrapped(
          `<channel_context channel="${attr(contextChannelName(channel, info.location))}" status="${summary ? "ready" : "unavailable"}" covered_until="${covered}">\n`,
          summary,
          "\n</channel_context>",
          {
            kind: "channel",
            priority: 6,
            ids: [],
            protectedIds: channel.type === "workspace" ? [] : sourceIds,
            journalIds: sourceIds,
            ...(!channelFacts &&
              summary && { links: read.links, edit: read.note }),
            version: digest([current.cached, info.location]),
          },
        ),
      ],
    });
    const events = info.events
      .filter(
        (e) =>
          !e.threadId ||
          (!data.summarized.has(e.threadId) &&
            (!data.plannedRoot.has(e.threadId) ||
              data.represented.has(e.threadId))),
      )
      .map((e) => {
        const represented = data.represented.has(e.threadId ?? "");
        const piece = eventPiece(
          e,
          represented,
          read.live.has(e.threadId ?? ""),
        );
        if (info.location?.channelId === e.channelId)
          piece.location = info.location;
        if (!represented) piece.links = read.eventLinks.get(e.sequence);
        // A reference to an already represented post contains no independent
        // preview. It must not bind an original that missed the final budget.
        if (represented || !(e.preview || e.title)) piece.journalIds = [];
        return piece;
      });
    if (info.omittedEvents)
      events.unshift({
        text: `<omitted read="context_get_channel">${info.omittedEvents} older events</omitted>`,
        omission: `${info.omittedEvents} older events`,
        leftOutCount: info.omittedEvents,
        kind: "summary",
        priority: 8,
        ids: [],
      });
    sections.push({ tag: "events", items: events });
  }
  sections.push(
    {
      tag: "preceding",
      items: data.result.preceding,
      skipped: data.skipped.preceding,
    },
    {
      tag: "current",
      items: [...data.result.body, ...data.result.following],
      skipped: data.skipped.body + data.skipped.following,
    },
  );
  const packed = pack(sections, budget, input.threadId);
  const replay = await replayAccess(
    ctx,
    channel,
    input.excludeThreadIds,
    input.replayAnswerIds ?? [],
    input.frozenItemAnswerIds ?? [],
    !!readable || delegated,
  );
  // A delta retains the previous inputs that are still in the packed
  // snapshot. Do not grant access for discarded pieces or clipped links.
  const retained = packed.sections.flatMap((s) => s.items);
  const proof = references(retained, info.location);
  const {
    delivered: _delivered,
    finishCursor,
    ...output
  } = deliver(
    scope,
    { sequence: mark.cursor, asOf: mark.asOf },
    input,
    packed.sections,
    data.sensitive ||
      proof.threads.size > 0 ||
      proof.dependencies.length > 0 ||
      replay.accepted.length > 0 ||
      replay.frozen.length > 0,
    packed.omitted,
    budget,
  );
  if (delegated) {
    await bindPieces(ctx, retained, info.location);
    if (
      retained.some(
        (p) => p.kind === "event" || (p.kind === "channel" && !p.shared),
      )
    )
      await validateChannelRead(
        ctx,
        read,
        mark.cursor,
        excluded,
        thread?.rootId,
      );
  }
  // Record the exact retained snapshot inside this command's transaction.
  // Journal visibility is separate from the eligibility of public answers.
  const dependencies = new Set(replay.accepted);
  if (!delegated) for (const id of proof.threads) dependencies.add(id);
  const editsAndChannels = delegated ? [] : proof.dependencies;
  const journalIds = new Set<string>();
  for (const section of delegated ? [] : packed.sections)
    for (const piece of section.items) {
      for (const id of piece.protectedIds ?? []) dependencies.add(id);
      // A pending Cloud reply needs the same versions as a local handoff.
      // The guard marks same-channel public originals eligible for reuse.
      if (piece.excerptKind !== "removed") {
        for (const id of piece.journalIds ?? piece.ids) journalIds.add(id);
      }
      if (
        channel.type !== "workspace" &&
        !piece.shared &&
        piece.excerptKind !== "removed"
      )
        for (const id of piece.ids) dependencies.add(id);
    }
  const accessId =
    dependencies.size ||
    replay.frozen.length ||
    journalIds.size ||
    editsAndChannels.length
      ? await rememberContextAccess(
          ctx,
          { channelId: channel.id, threadId: input.threadId },
          [...dependencies],
          output.composition.mode === "rebuild"
            ? undefined
            : input.cursor?.accessId,
          replay.frozen,
          [...journalIds],
          editsAndChannels,
        )
      : undefined;
  await data.validate(retained, info.location);
  return {
    ...output,
    cursor: finishCursor(accessId),
    ...((input.replayAnswerIds || input.frozenItemAnswerIds) && {
      unavailableAnswerIds: replay.denied,
    }),
    location: info.location,
    composition: {
      ...output.composition,
      coveredUntil: withChannel ? info.coveredUntil : null,
    },
  };
}
