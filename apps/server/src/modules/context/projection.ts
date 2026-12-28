import {
  type DataContextLocation,
  formatDataContextLocation,
} from "@work-system/protocol/context";
import type { CommandContext } from "../../registry.ts";
import type { ContextDependency } from "../agent-runs/context-access.ts";
import type { SourcePolicy } from "../agent-runs/context-sources.ts";
import { visibleChannel } from "../conversations/access.ts";
import { type LinkRange, neutralMarkdown } from "./conversation-content.ts";
import { allowedLinks, projectLinks } from "./excerpt-links.ts";
import { dataChannelLocation } from "./location.ts";
import type { Piece } from "./representation.ts";
import { stale } from "./share-graph.ts";

export function manualDependency(
  kind: Exclude<ContextDependency["kind"], "channel" | "location">,
  id: string,
  text: string,
  date?: Date | null,
) {
  return {
    kind,
    id,
    text,
    at: date?.toISOString() ?? "",
  } satisfies ContextDependency;
}

// Work on content boundaries from the serializer. Never interpret a user's
// Markdown as engine markup. Newly generated evidence is always neutral.
export async function projectPieces(
  ctx: CommandContext,
  pieces: Piece[],
  policy?: SourcePolicy,
  excluded?: ReadonlySet<string>,
) {
  const bodies = new Map<Piece, string>();
  const previews = new Map<Piece, string>();
  for (const piece of pieces) {
    if (!piece.content || piece.excerptKind === "removed") continue;
    const body = piece.text.slice(piece.content.start, piece.content.end);
    const reusable =
      (piece.summarized || piece.kind === "channel") && !piece.edit;
    bodies.set(piece, reusable ? neutralMarkdown(body) : body);
    if (piece.previewText !== undefined)
      previews.set(
        piece,
        reusable ? neutralMarkdown(piece.previewText) : piece.previewText,
      );
  }
  // Reformatting can change Markdown boundaries. Project both variants in
  // one authorization batch, and recheck links retained by either variant.
  const project = await projectLinks(
    ctx,
    previews.size
      ? [...bodies.values(), ...previews.values()]
      : bodies.values(),
    policy,
    excluded,
  );
  for (const [piece, body] of previews) {
    const { text, links } = project(body);
    piece.previewText = text;
    if (links.length) piece.links = links;
  }
  for (const [piece, body] of bodies) {
    if (!piece.content) continue;
    const { text, links } = project(body);
    const { start, end } = piece.content;
    if (text !== piece.text.slice(start, end)) {
      piece.text = piece.text.slice(0, start) + text + piece.text.slice(end);
      piece.content = { start, end: start + text.length };
    }
    if (links.length)
      piece.links = piece.links ? [...piece.links, ...links] : links;
  }
}

function selectedLocations(pieces: Piece[], primary?: DataContextLocation) {
  const locations = new Map<string, DataContextLocation>();
  if (primary) locations.set(primary.channelId, primary);
  for (const p of pieces) {
    if (!p.location) continue;
    const old = locations.get(p.location.channelId);
    if (
      old &&
      old !== p.location &&
      formatDataContextLocation(old) !== formatDataContextLocation(p.location)
    )
      stale();
    locations.set(p.location.channelId, p.location);
  }
  return locations;
}

export function references(pieces: Piece[], primary?: DataContextLocation) {
  const threads = new Set<string>();
  const channels = new Set<string>();
  const dependencies: ContextDependency[] = [];
  for (const p of pieces) {
    if (p.edit) dependencies.push(p.edit);
    if (p.additionalEdits?.length) dependencies.push(...p.additionalEdits);
    for (const link of p.links ?? []) {
      if (link.kind === "thread") threads.add(link.id);
      else channels.add(link.id);
    }
  }
  for (const id of channels) dependencies.push({ kind: "channel", id });
  for (const [id, location] of selectedLocations(pieces, primary))
    dependencies.push({ kind: "location", id, location });
  return { threads, dependencies };
}

export async function validateProjection(
  ctx: CommandContext,
  pieces: Piece[],
  policy?: SourcePolicy,
  primary?: DataContextLocation,
) {
  for (const [id, location] of selectedLocations(pieces, primary)) {
    const channel = await visibleChannel(ctx.db, ctx.actor, id);
    const current = channel && (await dataChannelLocation(ctx, channel));
    if (
      !current ||
      formatDataContextLocation(current) !== formatDataContextLocation(location)
    )
      stale();
  }
  const links: LinkRange[] = [];
  for (const p of pieces) if (p.links) links.push(...p.links);
  if (!links.length) return;
  const allowed = await allowedLinks(ctx, links, policy);
  if (!links.every(allowed)) stale();
}
