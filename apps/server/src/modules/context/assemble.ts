import {
  type ContextByline,
  type contextCommands,
  formatDataContextLocation,
} from "@work-system/protocol/context";
import type { z } from "zod";
import { postTimes } from "../../post-times.ts";
import { type CommandContext, CommandError } from "../../registry.js";
import {
  type Channel,
  findThread,
  readThread,
  requireChannel,
  requireThread,
  type Thread,
} from "../conversations/access.js";
import {
  type Activity,
  activity,
  cachedChannel,
  changedIds,
  channelScope,
  describeEvents,
  iso,
  loadPosts,
  type Post,
  recentRoots,
  replayExclusions,
  watermark,
} from "./data.js";
import { dataChannelLocation } from "./location.ts";
import {
  changeCount,
  changesSinceEdit,
  type EditedPreceding,
  editedPreceding,
  renderChanges,
} from "./preceding.ts";
import {
  bodySummary,
  channelRefreshing,
  covered,
  mergeEditedPreceding,
  refreshChannel,
  savedSummaries,
  threadSummaries,
} from "./summaries.js";

type Request = z.output<typeof contextCommands.assemble.input>;
// Narrows the context to what a Cloud Agent may read (P-249). The actor is the
// member who connected the Agent, so that member's private posts and the shared
// sources only that member can open are removed here.
export type Readable = {
  channelContext: boolean;
  post(p: Post): boolean;
  source(thread: Thread): Promise<boolean>;
};
// The saved earlier context holds public posts only; shared sources are added per member (04 8-14, 2).
const publicOnly: Readable = {
  channelContext: true,
  post: (p) => p.public,
  source: async () => false,
};
const attr = (value: string | number) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const placeholder = (detail: string, tool: string) =>
  `<omitted read="${tool}">${attr(detail)}</omitted>`;
type Piece = {
  text: string;
  // Preserve the authored text separately. A post may itself contain
  // examples of the tags used by the Agent's context format.
  markdown?: string;
  bylines?: ContextByline[];
  ids: string[];
  kind: "recent" | "event" | "discussion" | "post" | "summary";
};
const piece = (
  text: string,
  kind: Piece["kind"],
  ids: string[] = [],
  markdown?: string,
  bylines?: ContextByline[],
): Piece => ({ text, kind, ids, markdown, bylines });
export function summaryMarkdown(pieces: Piece[]) {
  return pieces
    .map((p) => p.markdown)
    .filter(Boolean)
    .join("\n\n");
}
/** Never attribute a generated summary, deleted post or wrapped Agent text
 * to an individual. Omit metadata for the entire set if it is mixed. */
export function summaryBylines(pieces: Piece[]) {
  const bylines: ContextByline[] = [];
  for (const piece of pieces) {
    if (!piece.markdown) continue;
    if (!piece.bylines) return;
    for (const byline of piece.bylines) bylines.push(byline);
  }
  return bylines.length ? bylines : undefined;
}
function post(p: Post, cache?: string | null, change?: string) {
  const times = postTimes(p);
  const values: Record<string, string | number | null> = {
    id: p.id,
    parent: p.parentId,
    depth: p.path.length,
    author: p.author ?? p.authorId,
    posted_at: iso(times.posted_at),
    updated_at: times.updated_at ? iso(times.updated_at) : null,
    visibility: p.public ? "public" : "private",
    type: p.type,
    agent: p.agent,
    issue: p.issueNumber,
    issue_title: p.issueTitle,
    issue_status: p.issueStatus,
    pr: p.prNumber,
    pr_title: p.prTitle,
    pr_state: p.prState,
    change: change ?? null,
    summarized: cache ? "true" : null,
  };
  const head = Object.entries(values)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}="${attr(v ?? "")}"`)
    .join(" ");
  const body = p.deletedAt ? "[deleted]" : (cache ?? p.body);
  const bylines =
    p.public &&
    !p.deletedAt &&
    !cache &&
    !p.agent &&
    p.author &&
    body &&
    p.type !== "activity"
      ? [
          {
            threadId: p.id,
            author: p.author,
            postedAt: iso(times.posted_at),
            codeUnits: body.length,
          },
        ]
      : undefined;
  return piece(
    `<thread ${head}>\n${body}\n</thread>`,
    "post",
    [p.id],
    body,
    bylines,
  );
}
function eventLine(e: Activity) {
  // 04 8-3 and 8-7: "{time} {member} replied {id} to {parent} in #{channel} [issue PRA-001: {title}]: {first line}".
  const channel = e.channelName ? `#${e.channelName}` : e.channelId;
  const parent = e.parentId ? ` to ${e.parentId}` : "";
  const title = e.title
    ? ` [${attr(e.titlePrefix ? `${e.titlePrefix}: ${e.title}` : e.title)}]`
    : "";
  return piece(
    `${e.at} ${e.author} ${e.action} ${e.threadId ?? "summary"}${parent} in ${attr(channel)}${title}${e.preview ? `: ${attr(e.preview)}` : ""}`,
    "event",
    e.threadId ? [e.threadId] : [],
  );
}
type Parts = { preceding: Piece[]; body: Piece[]; following: Piece[] };
function byTree(records: Post[], root: string) {
  const children = new Map<string, Post[]>();
  for (const p of records)
    if (p.parentId) {
      const list = children.get(p.parentId) ?? [];
      list.push(p);
      children.set(p.parentId, list);
    }
  const result: Post[] = [];
  const pending = [...(children.get(root) ?? [])].reverse();
  while (pending.length) {
    const p = pending.pop();
    if (!p) break;
    result.push(p);
    const replies = children.get(p.id);
    if (replies)
      for (let i = replies.length - 1; i >= 0; i--) {
        const r = replies[i];
        if (r) pending.push(r);
      }
  }
  return result;
}
export async function parts(
  ctx: CommandContext,
  channel: Channel,
  threadId: string | undefined,
  deadline: number,
  {
    sharedSource = false,
    excludePrivateThreads,
    readable,
    coveredUntil,
    edits = true,
    excluded = new Set<string>(),
  }: {
    sharedSource?: boolean;
    excludePrivateThreads?: boolean;
    readable?: Readable;
    coveredUntil?: string | null;
    edits?: boolean;
    excluded?: ReadonlySet<string>;
  } = {},
): Promise<{
  result: Parts;
  relevant: Map<string, Post>;
  summaries: ReturnType<typeof savedSummaries>;
  edited: { row: EditedPreceding; changes: number } | null;
}> {
  const target = threadId
    ? await readThread(ctx, threadId, excludePrivateThreads)
    : null;
  if (target && target.channelId !== channel.id)
    throw new CommandError("not_found", "Thread not found.", 404);
  const recent =
    target?.parentThreadId || sharedSource
      ? []
      : await recentRoots(ctx, channel.id, {
          except: target?.id,
          before: target ? (target.publishedAt ?? target.createdAt) : undefined,
          after: coveredUntil,
          publicOnly: readable === publicOnly,
          excludePrivateThreads,
        });
  const roots = target ? [target.rootId, ...recent] : recent;
  const loaded = await loadPosts(ctx, channel, {
    rootIds: roots,
    excludePrivateThreads,
  });
  const posts = readable ? loaded.filter((p) => readable.post(p)) : loaded;
  const byId = new Map(posts.map((p) => [p.id, p]));
  const current = threadId ? byId.get(threadId) : null;
  const parents = (target?.path ?? recent)
    .map((id) => byId.get(id))
    .filter((p) => p !== undefined);
  if (target && !target.parentThreadId)
    parents.unshift(
      ...recent.map((id) => byId.get(id)).filter((p) => p !== undefined),
    );
  const cache = await threadSummaries(
    ctx,
    posts,
    [
      ...new Set([
        ...parents,
        ...(current ? [current] : []),
        ...posts.filter((p) => p.body.length > 12000),
      ]),
    ].filter((p) => !excluded.has(p.id)),
    deadline,
  );
  const result: Parts = { preceding: [], body: [], following: [] };
  const relevant = new Map<string, Post>();
  const starts = new Map<string, number>();
  const add = (p: Post) => {
    relevant.set(p.id, p);
    return post(p, bodySummary(cache.get(p.id), p));
  };
  function following(p: Post, selected: Post[], allowSummary: boolean) {
    const all = byTree(posts, p.id);
    const summary = cache.get(p.id);
    const valid =
      allowSummary &&
      covered(
        summary,
        posts.filter((row) => row.path.includes(p.id)),
      );
    // Only a summary of an eligible whole branch can replace raw replies in the preceding section.
    const ids = valid ? new Set(summary?.coveredIds) : new Set<string>();
    if (!selected.length) return [];
    const visibleIds = new Set(
      selected.filter((r) => !excluded.has(r.id)).map((r) => r.id),
    );
    const use = valid && [...ids].every((id) => visibleIds.has(id));
    const detail: Piece[] = [];
    if (use && summary?.followingSummary)
      detail.push(
        piece(
          `<following summarized="true">\n${summary.followingSummary}\n</following>`,
          "summary",
          [...ids],
          summary.followingSummary,
        ),
      );
    for (const r of all)
      if (visibleIds.has(r.id)) {
        relevant.set(r.id, r);
        if (!use || !ids.has(r.id)) detail.push(add(r));
      }
    return detail;
  }
  for (const p of parents) {
    const branch = target?.parentThreadId
      ? (target.path[p.path.length + 1] ?? target.id)
      : undefined;
    const selected = byTree(posts, p.id).filter(
      (r) =>
        !branch ||
        (r.id !== branch &&
          !r.path.includes(branch) &&
          (!target ||
            new Date(postTimes(r).posted_at) <=
              new Date(postTimes(target).posted_at))),
    );
    let block = [
      ...(excluded.has(p.id) ? [] : [add(p)]),
      ...following(p, selected, true),
    ];
    if (!block.length) continue;
    if (recent.includes(p.id))
      block = [
        piece(
          block.map((b) => b.text).join("\n"),
          "recent",
          block.flatMap((b) => b.ids),
          readable === publicOnly ? summaryMarkdown(block) : undefined,
          readable === publicOnly ? summaryBylines(block) : undefined,
        ),
      ];
    starts.set(p.id, result.preceding.length);
    result.preceding.push(...block);
  }
  // 04 8-14 (3, 4): the nearest edited post in the chain replaces everything above it
  // with its edited earlier context and the source changes made after the edit.
  let edited: { row: EditedPreceding; changes: number } | null = null;
  if (current && edits) {
    const chain = [current.id, ...[...current.path].reverse()].filter(
      (id) => !excluded.has(id),
    );
    const saved = await editedPreceding(ctx, chain);
    const holder = chain
      .map((id) => saved.get(id))
      .find((row) => row !== undefined);
    if (holder) {
      const cut =
        holder.threadId === current.id
          ? result.preceding.length
          : (starts.get(holder.threadId) ?? 0);
      const material = await precedingMaterial(
        ctx,
        channel,
        holder.threadId,
        deadline,
        excluded,
      );
      const changes = changesSinceEdit(
        holder.sources.filter((s) => !s.ids.some((id) => excluded.has(id))),
        material,
      );
      let appended = renderChanges(changes);
      let text = holder.text;
      if (!excluded.size && appended.length > 24000) {
        const merged = await mergeEditedPreceding(
          ctx,
          holder,
          appended,
          material,
          deadline,
        );
        if (merged) {
          text = merged;
          appended = "";
        }
      }
      // A recent piece groups public and private posts. Rehydrate only the
      // visible, non-persistable posts, never the entire group. A descendant
      // does not load the top-level holder's preceding roots on its own.
      const inherited =
        holder.threadId !== current.id && current.path[0] === holder.threadId
          ? await parts(ctx, channel, holder.threadId, deadline, {
              sharedSource,
              excludePrivateThreads,
              readable,
              coveredUntil,
              edits: false,
              excluded,
            })
          : null;
      const earlier =
        inherited?.result.preceding ?? result.preceding.slice(0, cut);
      const own: Piece[] = [];
      for (const block of earlier) {
        if (block.kind !== "post" && block.kind !== "recent") continue;
        for (const id of block.ids) {
          const row = (inherited?.relevant ?? relevant).get(id);
          if (row && inherited) relevant.set(id, row);
          if (row && !row.public) {
            own.push(post(row));
          }
        }
      }
      const replacement = piece(
        `<edited_preceding thread="${attr(holder.threadId)}" edited_at="${holder.updatedAt.toISOString()}">\n${text}\n</edited_preceding>${appended ? `\n${appended}` : ""}`,
        "discussion",
        material.flatMap((p) => p.ids),
      );
      result.preceding.splice(0, cut, replacement, ...own);
      if (holder.threadId === current.id)
        edited = {
          row: { ...holder, text },
          changes: appended ? changeCount(changes) : 0,
        };
    }
  }
  if (current && !sharedSource) {
    const chain = [
      ...parents.filter((p) => current.path.includes(p.id)),
      current,
    ];
    for (const share of chain.filter(
      (p) => p.sourceThreadId && !excluded.has(p.id),
    )) {
      const source = share.sourceThreadId
        ? await findThread(ctx, share.sourceThreadId, excludePrivateThreads)
        : null;
      if (!source || source.deletedAt) continue;
      if (readable && !(await readable.source(source))) continue;
      const sourceChannel = await requireChannel(ctx, source.channelId);
      const sourceLocation = await dataChannelLocation(ctx, sourceChannel);
      const locationText = sourceLocation
        ? `${formatDataContextLocation(sourceLocation)}\n`
        : "";
      const nested = await parts(ctx, sourceChannel, source.id, deadline, {
        sharedSource: true,
        excludePrivateThreads,
        readable,
        excluded,
      });
      const content = [
        ...nested.result.preceding,
        ...nested.result.body,
        ...nested.result.following,
      ];
      let channelText = "";
      if (sourceChannel.id !== channel.id) {
        const cached = await cachedChannel(
          ctx,
          await channelScope(ctx, sourceChannel),
        );
        channelText = `<channel_context channel="${attr(sourceChannel.name)}" status="${cached?.summary ? "ready" : "unavailable"}">\n${cached?.summary ?? ""}\n</channel_context>\n`;
      }
      for (const [id, row] of nested.relevant) relevant.set(id, row);
      const shared = piece(
        `<shared_from thread="${attr(source.id)}">\n${locationText}${channelText}${content.map((p) => p.text).join("\n")}\n</shared_from>`,
        "discussion",
        content.flatMap((p) => p.ids),
      );
      const at = result.preceding.findIndex((p) => p.ids.includes(share.id));
      result.preceding.splice(at < 0 ? result.preceding.length : at, 0, shared);
    }
  }
  if (current) {
    if (!excluded.has(current.id)) result.body.push(add(current));
    result.following.push(
      ...following(current, byTree(posts, current.id), true),
    );
  }
  return {
    result,
    relevant,
    summaries: savedSummaries(
      current ? cache.get(current.id) : undefined,
      current ?? undefined,
      posts,
    ),
    edited,
  };
}
// The public earlier context of a thread built from its sources, without edits (04 8-14, 2).
export async function precedingMaterial(
  ctx: CommandContext,
  channel: Channel,
  threadId: string,
  deadline: number,
  excluded?: ReadonlySet<string>,
) {
  const cached = await cachedChannel(ctx, await channelScope(ctx, channel));
  const { result } = await parts(ctx, channel, threadId, deadline, {
    readable: publicOnly,
    coveredUntil: cached?.coveredUntil?.toISOString() ?? null,
    edits: false,
    excluded,
  });
  return result.preceding;
}
export async function channelInfo(
  ctx: CommandContext,
  channel: Channel,
  limit: number,
  excluded?: ReadonlySet<string>,
) {
  const scope = await channelScope(ctx, channel);
  const cached = await cachedChannel(ctx, scope);
  const events = await activity(
    ctx,
    scope,
    cached?.coveredSequence ?? 0,
    limit,
    200,
    excluded,
  );
  return {
    channelId: channel.id,
    location: await dataChannelLocation(ctx, channel),
    summary: cached?.summary ?? "",
    state: (await channelRefreshing(ctx, channel.id))
      ? ("updating" as const)
      : (cached?.state ?? ("none" as const)),
    coveredUntil: cached?.coveredUntil?.toISOString() ?? null,
    updatedAt: cached?.updatedAt.toISOString() ?? null,
    editedBy: cached?.editedBy ?? null,
    events: await describeEvents(ctx, events),
    omittedEvents: Math.max(0, (events[0]?.total ?? 0) - events.length),
  };
}
type Section = { tag: string; items: Piece[] };
const maxChars = 120000;
function pack(root: string, sections: Section[]) {
  const omitted: string[] = [];
  const render = () =>
    `<${root}>\n${sections.map((s) => `<${s.tag}>\n${s.items.map((p) => p.text).join("\n")}\n</${s.tag.split(" ")[0]}>`).join("\n")}\n</${root.split(" ")[0]}>`;
  let length = render().length;
  for (const kind of ["recent", "event"] as const) {
    if (length <= maxChars) break;
    for (const section of sections) {
      let removed = 0;
      section.items = section.items.filter((p) => {
        if (p.kind !== kind || length <= maxChars - 128) return true;
        removed++;
        length -= p.text.length + 1;
        return false;
      });
      if (removed) {
        const reason = `${removed} ${kind}`;
        omitted.push(reason);
        const mark = piece(
          placeholder(
            reason,
            kind === "recent" ? "thread_list" : "context_get_channel",
          ),
          "summary",
        );
        section.items.unshift(mark);
        length += mark.text.length + 1;
      }
    }
  }
  const remaining = sections.flatMap((s) => s.items);
  for (const p of remaining) {
    if (length <= maxChars) break;
    if (p.text.length > 20000) {
      const half = 9700;
      const reason = `${p.text.length - 2 * half} characters from ${p.ids[0] ?? "context"}`;
      const before = p.text.length;
      p.text =
        p.text.slice(0, half) +
        placeholder(reason, "thread_get") +
        p.text.slice(-half);
      length += p.text.length - before;
      omitted.push(reason);
    }
  }
  // A wide raw discussion can still exceed the limit even if each body is short.
  for (const section of [...sections].sort(
    (a, b) => Number(a.tag === "body") - Number(b.tag === "body"),
  )) {
    if (length <= maxChars) break;
    let n = 0;
    section.items = section.items.filter((p) => {
      if (
        length <= maxChars - 120 ||
        (section.tag === "current" && p === section.items[0])
      )
        return true;
      n++;
      length -= p.text.length + 1;
      return false;
    });
    if (n) {
      const reason = `${n} entries in ${section.tag.split(" ")[0]}`;
      omitted.push(reason);
      const mark = piece(placeholder(reason, "context_get_thread"), "summary");
      section.items.unshift(mark);
      length += mark.text.length + 1;
    }
  }
  return {
    context: render(),
    omitted,
    ids: [...new Set(sections.flatMap((s) => s.items.flatMap((p) => p.ids)))],
    eventCount: sections
      .flatMap((s) => s.items)
      .filter((p) => p.kind === "event").length,
  };
}
export async function assemble(
  ctx: CommandContext,
  input: Request,
  readable?: Readable,
) {
  const thread = input.threadId
    ? await requireThread(ctx, input.threadId)
    : null;
  const id = thread?.channelId ?? input.channelId;
  if (
    !id ||
    (thread && input.channelId && thread.channelId !== input.channelId)
  )
    throw new CommandError("not_found", "Channel or thread not found.", 404);
  const channel = await requireChannel(ctx, id),
    deadline = Date.now() + 20000;
  await refreshChannel(ctx, channel, { deadline });
  const mark = await watermark(ctx);
  const exclude = await replayExclusions(
    ctx,
    channel.id,
    input.excludeThreadIds,
  );
  const info = await channelInfo(ctx, channel, mark.cursor, exclude);
  const data = await parts(ctx, channel, input.threadId, deadline, {
    readable,
    coveredUntil: info.coveredUntil,
    excluded: exclude,
  });
  const skip = (p: Post) =>
    exclude.has(p.id) ||
    (!!input.agentId &&
      p.authorId === ctx.actor.memberId &&
      p.agent === input.agentId);
  const delta = input.since !== undefined || input.cursor !== undefined;
  const sinceText = input.since ?? input.cursor?.asOf;
  const since = sinceText ? Date.parse(sinceText) : 0;
  const rawEvents = delta
    ? await activity(
        ctx,
        await channelScope(ctx, channel),
        input.cursor?.sequence ?? 0,
        mark.cursor,
        undefined,
        exclude,
      )
    : info.events;
  const filtered = delta
    ? rawEvents.filter((e) => {
        const post = e.threadId ? data.relevant.get(e.threadId) : undefined;
        return (
          (input.cursor !== undefined || Date.parse(e.at) > since) &&
          !exclude.has(e.threadId ?? "") &&
          !(post && skip(post))
        );
      })
    : rawEvents;
  const omittedEvents = delta
    ? Math.max(0, filtered.length - 200)
    : info.omittedEvents;
  const events = delta
    ? await describeEvents(ctx, filtered.slice(-200))
    : info.events;
  const sections: Section[] = [];
  const channelContext = readable?.channelContext ?? true;
  if (
    channelContext &&
    (!delta ||
      (info.updatedAt &&
        Date.parse(info.updatedAt) > since &&
        sinceText !== undefined))
  )
    sections.push({
      tag: `channel_context channel="${attr(channel.name)}" status="${info.summary ? "ready" : "unavailable"}" covered_until="${info.coveredUntil ?? ""}"`,
      items: [piece(info.summary, "summary")],
    });
  if (channelContext && (!delta || events.length))
    sections.push({
      tag: "events",
      items: [
        ...(omittedEvents
          ? [
              piece(
                placeholder(
                  `${String(omittedEvents)} older events`,
                  "context_get_channel",
                ),
                "summary",
              ),
            ]
          : []),
        ...events.map(eventLine),
      ],
    });
  if (delta) {
    const changes = input.cursor
      ? await changedIds(ctx, input.cursor.sequence, mark.cursor, data.relevant)
      : new Set(events.map((e) => e.threadId));
    const changed = [...data.relevant.values()].filter(
      (p) =>
        !skip(p) &&
        (changes.has(p.id) ||
          (!!sinceText &&
            [p.createdAt, p.editedAt, p.publishedAt, p.deletedAt].some(
              (t) => !!t && Date.parse(t) > since,
            ))),
    );
    if (changed.length)
      sections.push({
        tag: "changes",
        items: changed.map((p) =>
          post(
            p,
            null,
            p.deletedAt
              ? "deleted"
              : postTimes(p).updated_at
                ? "updated"
                : "created",
          ),
        ),
      });
  } else {
    sections.push(
      { tag: "preceding", items: data.result.preceding },
      {
        tag: "current",
        items: [...data.result.body, ...data.result.following],
      },
    );
  }
  const output = pack(
    delta
      ? `work_system_updates since="${attr(sinceText ?? "")}"`
      : 'work_system_context version="1"',
    sections,
  );
  const context = delta && !sections.length ? "" : output.context;
  return {
    context,
    location: info.location,
    asOf: mark.asOf,
    cursor: { sequence: mark.cursor, asOf: mark.asOf },
    composition: {
      characters: context.length,
      coveredUntil: info.coveredUntil,
      eventCount: output.eventCount,
      threadIds: output.ids,
      omitted: [
        ...(omittedEvents ? [`${omittedEvents} older events`] : []),
        ...output.omitted,
      ],
    },
  };
}
