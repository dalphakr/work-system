import { createHash } from "node:crypto";
import { members } from "@work-system/db/schema/account";
import {
  channelContexts,
  threadContexts,
} from "@work-system/db/schema/context";
import { channels } from "@work-system/db/schema/conversations";
import {
  type DataContextLocation,
  formatDataContextLocation,
} from "@work-system/protocol/context";
import { and, eq, isNotNull, type SQLWrapper, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { dataChannelLocation } from "../context/location.ts";
import { visibleChannel } from "../conversations/access.ts";
import {
  directMembership,
  liveVersions,
  requiresResourceCheck,
  type SourcePolicy,
} from "./context-sources.ts";

// Internal only. A section is the raw selected revision before the reader's
// link projection and truncation. Neither its text nor its editor is stored.
export type ContextDependency =
  | { kind: "channel"; id: string }
  | { kind: "location"; id: string; location: DataContextLocation }
  | {
      kind: "body" | "following" | "preceding" | "note";
      id: string;
      at: string;
      text: string;
    };

type Kind = ContextDependency["kind"];
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const stamp = (value: unknown) => `ctx:${hash(JSON.stringify(value))}`;
export const dependencyKey = ({ kind, id }: ContextDependency) =>
  `${kind}:${id}`;

export function selectedVersion(d: ContextDependency) {
  if (d.kind === "channel") return;
  if (d.kind === "location")
    return stamp(["location", d.id, formatDataContextLocation(d.location)]);
  return stamp([d.kind, d.id, d.at, hash(d.text)]);
}

const sections = {
  preceding: [
    threadContexts.preceding,
    threadContexts.precedingEditedBy,
    threadContexts.precedingUpdatedAt,
  ],
  body: [
    threadContexts.bodySummary,
    threadContexts.bodyEditedBy,
    threadContexts.bodyUpdatedAt,
  ],
  following: [
    threadContexts.followingSummary,
    threadContexts.followingEditedBy,
    threadContexts.followingUpdatedAt,
  ],
} as const;
const idsIn = (field: SQLWrapper, ids: Set<string>) =>
  sql`${field}=any(array(select jsonb_array_elements_text(${JSON.stringify([...ids])}::jsonb)))`;
const contentHash = (field: SQLWrapper) =>
  sql<string | null>`encode(sha256(convert_to(${field}, 'UTF8')), 'hex')`;

// Only server-created, tagged versions can denote a section. Ordinary post
// IDs (including legacy non-UUIDs) keep their existing meaning and digest.
export class VersionBatch {
  private readonly posts: Set<string>;
  private readonly byKind = new Map<Kind, Set<string>>();
  constructor(ids?: readonly string[]) {
    this.posts = new Set(ids);
  }

  add(id: string, version: string) {
    if (!version.startsWith("ctx:")) {
      this.posts.add(id);
      return;
    }
    const colon = id.indexOf(":");
    const kind = id.slice(0, colon);
    if (
      kind === "preceding" ||
      kind === "body" ||
      kind === "following" ||
      kind === "channel" ||
      kind === "location" ||
      kind === "note"
    )
      this.include(kind, id.slice(colon + 1));
  }

  include(kind: Kind, id: string) {
    const ids = this.byKind.get(kind) ?? new Set<string>();
    ids.add(id);
    this.byKind.set(kind, ids);
  }

  get size() {
    let n = this.posts.size;
    for (const ids of this.byKind.values()) n += ids.size;
    return n;
  }

  async read(ctx: CommandContext, policy?: SourcePolicy) {
    if (!this.byKind.size) return liveVersions(ctx, [...this.posts], policy);
    // A holder with no cited posts still needs current post visibility.
    // Checking it does not make unrelated edits on that post a dependency.
    const ids = new Set(this.posts);
    for (const [kind, set] of this.byKind)
      if (kind !== "channel" && kind !== "note" && kind !== "location")
        for (const id of set) ids.add(id);
    const live = await liveVersions(ctx, [...ids], policy);
    const setVersion = (kind: Kind, id: string, version: string) => {
      const key = `${kind}:${id}`;
      // Ambiguous legacy identities may never shadow a real post.
      if (this.posts.has(key)) live.delete(key);
      else live.set(key, { version, item: null });
    };
    for (const [kind, wanted] of this.byKind) {
      if (kind === "channel" || kind === "note" || kind === "location")
        continue;
      const visible = new Set(
        [...wanted].filter((id) => live.get(id)?.version),
      );
      if (!visible.size) continue;
      const [body, by, at] = sections[kind];
      const rows = await ctx.db
        .select({ id: threadContexts.threadId, at, digest: contentHash(body) })
        .from(threadContexts)
        .where(and(idsIn(threadContexts.threadId, visible), isNotNull(by)));
      for (const row of rows)
        if (row.digest)
          setVersion(
            kind,
            row.id,
            stamp([kind, row.id, row.at?.toISOString() ?? "", row.digest]),
          );
    }
    const links = this.byKind.get("channel");
    const notes = this.byKind.get("note");
    const locations = this.byKind.get("location");
    const targets = new Set([
      ...(links ?? []),
      ...(notes ?? []),
      ...(locations ?? []),
    ]);
    if (!targets.size) return live;
    const channels = await channelVersions(ctx, targets, policy, locations);
    const selected = new Set<string>();
    for (const [id, version] of channels) {
      if (notes?.has(id)) selected.add(id);
      if (links?.has(id) && !ctx.pluginPosts && !ctx.pluginSqlView)
        setVersion("channel", id, version.channel);
      if (version.location) setVersion("location", id, version.location);
    }
    if (selected.size) {
      const rows = await ctx.db
        .select({
          id: channelContexts.channelId,
          at: channelContexts.updatedAt,
          digest: contentHash(channelContexts.summary),
        })
        .from(channelContexts)
        .where(
          and(
            idsIn(channelContexts.channelId, selected),
            isNotNull(channelContexts.editedBy),
          ),
        );
      for (const row of rows)
        if (row.digest)
          setVersion(
            "note",
            row.id,
            stamp(["note", row.id, row.at.toISOString(), row.digest]),
          );
    }
    return live;
  }
}

async function channelVersions(
  ctx: CommandContext,
  targets: Set<string>,
  policy?: SourcePolicy,
  locations?: ReadonlySet<string>,
) {
  const result = new Map<string, { channel: string; location?: string }>();
  if (!targets.size) return result;
  if (policy) {
    const allowed = await policy.channels?.([...targets]);
    for (const id of targets) if (!allowed?.has(id)) targets.delete(id);
    if (!targets.size) return result;
  }
  const { actor } = ctx;
  // Resolve simple workspace and direct channels in a single membership
  // read. File, project and data channels keep their full resource policy.
  const reachable = await ctx.db
    .select({
      id: channels.id,
      type: channels.type,
      name: channels.name,
      projectId: channels.projectId,
      folderPath: channels.folderPath,
      rdbId: channels.rdbId,
      metricViewId: channels.metricViewId,
      createdAt: channels.createdAt,
      resourceCheck: requiresResourceCheck,
    })
    .from(channels)
    .innerJoin(
      members,
      and(
        eq(members.id, actor.memberId),
        eq(members.workspaceId, actor.workspaceId),
        eq(members.active, true),
      ),
    )
    .where(
      and(
        idsIn(channels.id, targets),
        directMembership(actor.memberId),
        eq(channels.workspaceId, actor.workspaceId),
      ),
    );
  for (const ch of reachable) {
    const check = ch.resourceCheck || locations?.has(ch.id);
    const channel = check
      ? await visibleChannel(ctx.db, actor, ch.id)
      : undefined;
    if (check && !channel) continue;
    // A stored RDB channel can retain its original name across a rename.
    // Use the same authorized location as the renderer, including schema,
    // table or metric view, only for an actually delivered location.
    const location =
      channel && locations?.has(ch.id)
        ? await dataChannelLocation(ctx, channel)
        : undefined;
    result.set(ch.id, {
      channel: stamp([
        "channel",
        actor.workspaceId,
        ch.id,
        ch.type,
        ch.name,
        ch.projectId,
        ch.folderPath,
        ch.rdbId,
        ch.metricViewId,
        ch.createdAt,
      ]),
      location:
        location && selectedVersion({ kind: "location", id: ch.id, location }),
    });
  }
  return result;
}

// The displayed target set and a later replay must apply the same checks.
export async function linkedChannelIds(
  ctx: CommandContext,
  ids: Iterable<string>,
  policy?: SourcePolicy,
) {
  if (
    ctx.pluginPosts ||
    ctx.pluginSqlView ||
    (!policy && (ctx.authenticatedMentionAgent || ctx.onBehalfOfCloudAgent))
  )
    return new Set<string>();
  const live = await channelVersions(ctx, new Set(ids), policy);
  return new Set(live.keys());
}
