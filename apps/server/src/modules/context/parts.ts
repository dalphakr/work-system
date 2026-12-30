import {
  type DataContextLocation,
  formatDataContextLocation,
} from "@work-system/protocol/context";
import { type CommandContext, CommandError } from "../../registry.ts";
import { type Channel, readThread } from "../conversations/access.ts";
import { loadPosts } from "./data.ts";
import { evidencePreview } from "./evidence-text.ts";
import { fileCommentTargets } from "./file-comment.ts";
import { project } from "./grounded-memory.ts";
import { contextChannelName, dataChannelLocation } from "./location.ts";
import { materialize } from "./material.ts";
import { eligible } from "./memory-sources.ts";
import {
  changeCount,
  changesSinceEdit,
  editedPreceding,
  renderChanges,
} from "./preceding.ts";
import {
  manualDependency,
  projectPieces,
  validateProjection,
} from "./projection.ts";
import {
  attr,
  digest,
  earlierBylines,
  excerpts,
  type Piece,
  pieceContent,
  postPiece,
  wrapped,
} from "./representation.ts";
import type { Part } from "./scope.ts";
import {
  allParts,
  channelSnapshot,
  type Frame,
  frame,
  type Options,
  publicOnly,
  shareGraph,
  stale,
  validateFrames,
} from "./share-graph.ts";
import { completeFrames } from "./shared-frames.ts";
import { bindPieces, delegatedContext, memberViewer } from "./tool-sources.ts";

const preceding = new Set<Part>(["preceding"]);

async function earlierFrame(
  ctx: CommandContext,
  channel: Channel,
  id: string,
  readable: Options["readable"],
  excluded: ReadonlySet<string>,
  excludePrivateThreads?: boolean,
) {
  const target = await readThread(ctx, id, excludePrivateThreads);
  if (target.channelId !== channel.id) stale();
  const { cached } = await channelSnapshot(ctx, channel, excluded);
  const source = await frame(ctx, channel, target, {
    requested: preceding,
    excluded,
    readable,
    excludePrivateThreads,
    coveredUntil: cached?.coveredUntil?.toISOString(),
  });
  if (!source) stale();
  return source;
}

// A manual Earlier replaces only the public prefix of this branch. Compare
// with the holder's own public scope, not a descendant's later siblings.
// Neither visible private rows nor traversed shares enter persisted material.
async function editedPrefix(
  ctx: CommandContext,
  f: Frame,
  deadline: number,
  checks: Frame[],
  preview?: boolean,
) {
  if (
    !f.current ||
    f.readable === publicOnly ||
    f.readable?.channelContext === false
  )
    return;
  const chain = f.chain
    .filter((p) => !p.deletedAt && !f.excluded.has(p.id))
    .reverse();
  const saved = await editedPreceding(
    ctx,
    chain.map((p) => p.id),
  );
  const holder = chain.map((p) => saved.get(p.id)).find((s) => !!s);
  if (!holder) return;
  const ids = [...new Set(holder.sources.flatMap((s) => s.ids))];
  if (ids.some((id) => f.excluded.has(id))) return;
  if (ids.length) {
    const rows = await loadPosts(ctx, f.channel, { ids, publicOnly: true });
    if (
      rows.length !== ids.length ||
      rows.some((p) => !eligible(p) || (f.readable && !f.readable.post(p)))
    )
      return;
    checks.push({ ...f, via: undefined, posts: rows, unchanged: () => false });
  }
  const source = await earlierFrame(
    ctx,
    f.channel,
    holder.threadId,
    publicOnly,
    f.excluded,
    f.excludePrivateThreads,
  );
  checks.push(source);
  const material = (
    await materialize(ctx, source, deadline, {
      budget: 24000,
      preview,
      allowWork: false,
    })
  ).result.preceding;
  const changes = changesSinceEdit(holder.sources, material);
  // Resolve each source before combining the change records. A Markdown
  // definition in one post must never authorize a label in another post.
  const updated = material.filter((p) => changes.changed.includes(p));
  await projectPieces(ctx, updated, f.policy, f.excluded);
  const appended = renderChanges(changes);
  const piece = wrapped(
    `<edited_preceding thread="${attr(holder.threadId)}" edited_at="${holder.updatedAt.toISOString()}">\n`,
    holder.text,
    "\n</edited_preceding>",
    {
      kind: "discussion",
      excerptKind: "edited",
      editHolder: holder.threadId,
      edit: manualDependency(
        "preceding",
        holder.threadId,
        holder.text,
        holder.updatedAt,
      ),
      at: holder.updatedAt.toISOString(),
      priority: 1,
      summarized: true,
      ids,
      version: digest([holder, material.map((p) => p.version)]),
    },
  );
  const prefix = [piece];
  if (appended)
    prefix.push({
      kind: "discussion",
      priority: 2,
      text: appended,
      links: updated.flatMap((p) => p.links ?? []),
      additionalEdits: updated.flatMap((p) => p.edit ?? []),
      ids: changes.changed.flatMap((p) => p.ids),
      version: digest(changes),
      changeHolder: holder.threadId,
      changedSummaries: material
        .filter((p) => p.summarized && changes.changed.includes(p))
        .flatMap((p) => p.ids),
      changes: [
        ...excerpts(updated, undefined, preview).map((p) => ({
          ...p,
          kind: "change" as const,
        })),
        ...changes.removed.map((s) => ({
          kind: "removed" as const,
          text: "",
          threadIds: s.ids,
        })),
      ],
    });
  const holderIndex =
    holder.threadId === f.current.id
      ? f.slices.findIndex((s) => s.part !== "preceding")
      : f.slices.findIndex((s) => s.anchor.id === holder.threadId);
  const cut = holderIndex < 0 ? f.slices.length : holderIndex;
  const prior = f.slices.splice(0, cut);
  if (
    holder.threadId !== f.current.id &&
    holder.threadId === f.current.rootId
  ) {
    const inherited = await earlierFrame(
      ctx,
      f.channel,
      holder.threadId,
      f.readable,
      f.excluded,
      f.excludePrivateThreads,
    );
    checks.push(inherited);
    prior.push(...inherited.slices);
  }
  for (const slice of prior)
    for (const p of slice.rows)
      if (!p.public)
        prefix.push(postPiece(p, slice.role, { visibleIds: f.visibleIds }));
  return { prefix, holder, material, changes: changeCount(changes) };
}

async function sourceHeader(
  ctx: CommandContext,
  f: Frame,
  channels: Set<string>,
  covered: ReadonlySet<string>,
  preview?: boolean,
) {
  if (channels.has(f.channel.id)) return [];
  channels.add(f.channel.id);
  const { cached, location } = await channelSnapshot(
    ctx,
    f.channel,
    f.excluded,
  );
  const label = location ? `${formatDataContextLocation(location)}\n` : "";
  const projected =
    cached?.memory && !cached.editedBy
      ? project(
          cached.memory.facts.filter((fact) => !covered.has(fact.id)),
          4000,
        )
      : undefined;
  const summary = projected?.text ?? cached?.summary ?? "";
  return [
    wrapped(
      `${label}<channel_context channel="${attr(contextChannelName(f.channel, location))}" status="${summary ? "ready" : "unavailable"}">\n`,
      summary,
      "\n</channel_context>",
      {
        ids: [],
        kind: "channel",
        location,
        ...(preview &&
          cached && {
            previewText: evidencePreview({
              text: summary,
              ids: cached.sourceIds,
              facts: projected?.facts ?? cached.memory?.facts,
              edited: !!cached.editedBy,
              manual: cached.manual?.text,
            }),
          }),
        ...(cached?.editedBy && {
          edit: manualDependency(
            "note",
            f.channel.id,
            cached.summary,
            cached.updatedAt,
          ),
        }),
        priority: 6,
        version: digest([cached, location]),
        protectedIds: projected
          ? projected.facts.map((fact) => fact.id)
          : cached?.sourceIds,
      },
    ),
  ];
}

type PartOptions = Partial<Options> & {
  budget?: number;
  viewing?: boolean;
  preview?: boolean;
  bylines?: boolean;
  allowWork?: boolean;
};
export async function parts(
  ctx: CommandContext,
  channel: Channel,
  threadId: string | undefined,
  deadline: number,
  input: PartOptions = {},
) {
  const delegated = !input.readable && delegatedContext(ctx);
  const options: Options = {
    ...input,
    requested: input.requested ?? allParts,
    excluded: input.excluded ?? new Set(),
  };
  const target = threadId
    ? await readThread(ctx, threadId, options.excludePrivateThreads)
    : undefined;
  if (target && target.channelId !== channel.id)
    throw new CommandError("not_found", "Thread not found.", 404);
  const main = await frame(ctx, channel, target, options);
  if (!main) stale();
  const frames = await shareGraph(ctx, main, options);
  const checks = [...frames];
  // Keep comment positions out of summary jobs and editable Earlier notes.
  const targets = input.preview
    ? undefined
    : await fileCommentTargets(ctx, frames);

  const build = async (f: Frame) => {
    const edit =
      f.via || options.requested.has("preceding")
        ? await editedPrefix(ctx, f, deadline, checks, input.preview)
        : undefined;
    const data = await materialize(ctx, f, delegated ? 0 : deadline, {
      budget: Math.floor((input.budget ?? 120000) / frames.length),
      frames: frames.length,
      viewing: input.viewing && !f.via,
      preview: input.preview,
      allowWork: input.allowWork !== false,
      prefix: edit?.prefix,
    });
    if (edit) {
      data.result.preceding.unshift(...edit.prefix);
    }
    const target = targets?.get(f);
    if (target && (f.via || options.requested.has("body")))
      data.result.body.unshift(target);
    const edited =
      edit && !f.via && f.current?.id === edit.holder.threadId
        ? { row: edit.holder, changes: edit.changes }
        : null;
    const eligibleIds = new Set(f.posts.filter(eligible).map((p) => p.id));
    const material =
      edit && edited
        ? edit.material
        : data.result.preceding.filter(
            (p) =>
              p.kind !== "discussion" &&
              p.ids.length &&
              p.ids.every((id) => eligibleIds.has(id)),
          );
    return { ...data, edited, material };
  };
  const primary = await build(main);
  for (const piece of primary.result.preceding) piece.part = "earlier";
  for (const piece of primary.result.body) piece.part = "body";
  for (const piece of primary.result.following) piece.part = "replies";
  // A channel can be visited again farther down the same share path.
  // Project its single header against all of its planned roots, including
  // peers intentionally left outside a narrow selection.
  const coverage = new Map<string, Set<string>>();
  for (const f of frames) {
    const ids = coverage.get(f.channel.id) ?? new Set<string>();
    for (const p of f.posts) if (p.rootId === f.current?.rootId) ids.add(p.id);
    coverage.set(f.channel.id, ids);
  }
  const channels = new Set([channel.id]);
  const shared: Piece[] = [];
  const headers = new Map<Frame, string>();
  // Original material precedes the next sharing step. Use flat sibling
  // frames so a truncated or cyclic path never creates dangling markup.
  for (const f of frames.slice(1).reverse()) {
    const { result, skipped } = await build(f);
    primary.skipped.preceding +=
      skipped.preceding + skipped.body + skipped.following;
    const header = await sourceHeader(
      ctx,
      f,
      channels,
      coverage.get(f.channel.id) ?? new Set(),
      input.preview,
    );
    if ((delegated || input.preview) && header[0]?.version)
      headers.set(f, header[0].version);
    for (const p of [
      ...header,
      ...result.preceding,
      ...result.body,
      ...result.following,
    ])
      shared.push({
        ...p,
        shared: f.current?.id,
        protectedIds: [
          ...f.hops,
          ...(p.excerptKind === "removed" ? [] : p.ids),
          ...(p.protectedIds ?? []),
        ],
        version: digest([f.hops, f.channel.id, p.version]),
      });
  }
  if (shared.length) {
    const at = primary.result.preceding.findIndex((p) =>
      frames.some((f) => f.via && p.ids.includes(f.via)),
    );
    primary.result.preceding.splice(
      at < 0 ? primary.result.preceding.length : at,
      0,
      ...shared,
    );
  }
  // A shared channel note can cite posts outside the root validated below.
  // Recheck that projection after a tool waits for the active run lock.
  const validate = async (
    delivered: Piece[],
    primaryLocation?: DataContextLocation,
  ) => {
    for (const [source, version] of headers) {
      if (
        !delivered.some(
          (p) => p.kind === "channel" && p.shared === source.current?.id,
        )
      )
        continue;
      const { cached, location } = await channelSnapshot(
        ctx,
        source.channel,
        source.excluded,
      );
      if (version !== digest([cached, location])) stale();
    }
    await validateFrames(ctx, checks);
    await validateProjection(ctx, delivered, main.policy, primaryLocation);
  };
  const pieces = [
    ...primary.result.preceding,
    ...primary.result.body,
    ...primary.result.following,
  ];
  // Each edge was resolved from a visible, non-deleted card on the direct
  // path. A sibling or a cycle cut during traversal cannot create an edge.
  const reached = new Map(frames.slice(1).map((f) => [f.via, f]));
  for (const p of pieces) {
    if (
      (p.kind !== "post" && p.kind !== "recent") ||
      p.excerptKind === "removed"
    )
      continue;
    const source = reached.get(p.ids[0]);
    if (source?.current && source.into === p.shared)
      p.forwards = source.current.id;
  }
  if (input.viewing && reached.size)
    completeFrames(pieces).frames.apply(pieces);
  // All roles use the same authorized text before sizing, packing and
  // computing the receipt. Shared headers retain their own raw proofs.
  await projectPieces(ctx, pieces, main.policy, options.excluded);
  const restricted = new Set(
    checks.flatMap((f) =>
      f.posts.filter((p) => !p.public && !p.deletedAt).map((p) => p.id),
    ),
  );
  for (const piece of pieces) {
    if (!piece.shared)
      piece.protectedIds = piece.ids.filter((id) => restricted.has(id));
  }
  const location = input.viewing
    ? await dataChannelLocation(ctx, channel)
    : undefined;
  if (input.viewing) {
    // The badge is a viewer property. Do not infer it from DM, RDB or
    // guarded visibility, and never persist it in a reusable summary.
    if (memberViewer(ctx)) {
      const personal = new Set(
        checks.flatMap((f) =>
          f.posts
            .filter(
              (p) =>
                p.viewerPrivate &&
                !p.deletedAt &&
                p.authorId === ctx.actor.memberId,
            )
            .map((p) => p.id),
        ),
      );
      for (const piece of pieces) {
        const id = piece.ids[0];
        if (
          id &&
          piece.ids.length === 1 &&
          !piece.summarized &&
          !piece.changes &&
          personal.has(id)
        )
          piece.viewerPrivate = true;
      }
    }
    // The legacy summary fields mirror the already projected content,
    // never a second copy of an unmasked stored note.
    for (const key of ["body", "following"] as const) {
      const saved = primary.summaries[key];
      if (!saved || !options.requested.has(key)) continue;
      const represented = primary.result[key].find(
        (p) => p.summarized && p.content,
      );
      if (
        represented?.content &&
        !(input.preview && represented.previewText === "")
      )
        saved.summary = pieceContent(represented, input.preview);
      else primary.summaries[key] = null;
    }
    if (primary.edited) {
      const note = primary.result.preceding.find(
        (p) => p.editHolder === threadId && !p.shared,
      );
      if (note?.content)
        primary.edited.row = {
          ...primary.edited.row,
          text: note.text.slice(note.content.start, note.content.end),
        };
    }
    if (delegated) {
      const selected = [...options.requested].flatMap(
        (part) => primary.result[part],
      );
      if (options.requested.has("preceding"))
        selected.push(...primary.material);
      await bindPieces(ctx, selected, location);
    }
    await validate(pieces, location);
  }
  return {
    ...primary,
    bylines:
      input.bylines && !primary.edited
        ? earlierBylines(primary.material, main.posts)
        : undefined,
    location,
    validate,
    sensitive:
      channel.type !== "workspace" ||
      !!channel.projectId ||
      frames.length > 1 ||
      checks.some((f) =>
        f.slices.some((s) => s.rows.some((p) => !p.public || p.sourceThreadId)),
      ) ||
      primary.result.preceding.some((p) => !!p.protectedIds?.length),
    // The planner already decided which siblings belong to the request.
    // A broader channel rollup must not reintroduce a discarded branch.
    plannedRoot: coverage.get(channel.id) ?? new Set<string>(),
    summarized: new Set(
      pieces.filter((p) => p.summarized).flatMap((p) => p.ids),
    ),
    represented: new Set(pieces.flatMap((p) => p.ids)),
  };
}

export async function precedingMaterial(
  ctx: CommandContext,
  channel: Channel,
  threadId: string,
  deadline: number,
  excludePrivateThreads?: boolean,
) {
  const source = await earlierFrame(
    ctx,
    channel,
    threadId,
    publicOnly,
    new Set(),
    excludePrivateThreads,
  );
  const data = await materialize(ctx, source, deadline, {
    budget: 120000,
    allowWork: true,
  });
  await validateFrames(ctx, [source]);
  return data.result.preceding;
}
