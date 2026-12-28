import { channelContexts } from "@work-system/db/schema/context";
import { eq } from "drizzle-orm";
import type { CommandContext } from "../../registry.js";
import type { Channel } from "../conversations/access.js";
import { currentChannel, liveSources, validEdit } from "./memory-sources.js";

export async function storedChannel(ctx: CommandContext, id: string) {
  const [row] = await ctx.db
    .select()
    .from(channelContexts)
    .where(eq(channelContexts.channelId, id));
  return row ?? null;
}

// Shared by assembly, scheduled updates and device exports. Never rescue a
// stale projection by dropping an inaccessible ID from its provenance.
export async function cachedChannel(ctx: CommandContext, scope: Channel[]) {
  const parent = scope[0];
  if (!parent) return null;
  const stored = await storedChannel(ctx, parent.id);
  if (!stored) return null;
  // A dormant edit may be retained in storage for attribution. Do not
  // return its raw text with a different, newer automatic projection.
  const row = stored.editedBy ? stored : { ...stored, manual: null };
  const channel = await currentChannel(ctx, parent.id);
  if (
    !channel ||
    channel.type !== parent.type ||
    channel.projectId !== parent.projectId ||
    channel.folderPath !== parent.folderPath
  )
    return null;
  if (!row.sourceIds.length) {
    // A free-standing channel note is explicitly authored for its current
    // readership. An old automatic summary with no sources cannot be
    // authorized, even if the workspace has not emitted any new events.
    if (
      row.memory?.versions.length ||
      row.memory?.facts.length ||
      row.manual?.ids.length
    )
      return null;
    return row.editedBy || !row.summary ? row : null;
  }
  if (new Set(row.sourceIds).size !== row.sourceIds.length) return null;
  const live = await liveSources(ctx, scope, row.sourceIds);
  if (live.length !== row.sourceIds.length) return null;
  const versions = new Map(live.map((p) => [p.id, p.version]));
  if (
    row.manual &&
    (!validEdit(row.manual, versions) || row.manual.by !== row.editedBy)
  )
    return null;
  if (row.memory) {
    const saved = row.memory.versions;
    return row.memory.facts.every((f) => versions.has(f.id)) &&
      saved.length === row.sourceIds.length &&
      row.sourceIds.every((id, i) => versions.get(id) === saved[i])
      ? row
      : null;
  }
  // Pre-migration rows lack source revisions. Accept only unedited originals
  // for a short upgrade window. The next refresh rebuilds them from scratch.
  if (
    (!row.editedBy && Date.now() - row.updatedAt.getTime() > 86400000) ||
    live.some(
      (p) =>
        p.syncRevision ||
        (p.editedAt && Date.parse(p.editedAt) >= row.updatedAt.getTime()),
    )
  )
    return null;
  return row;
}
