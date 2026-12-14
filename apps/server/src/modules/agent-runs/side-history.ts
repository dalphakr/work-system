import { createHash } from "node:crypto";
import { agentRunItems, agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import {
  sideBranches,
  sideItemVersions,
  sidePassages,
  sidePostVersions,
} from "@work-system/db/schema/side-history";
import {
  isSubagentItemId,
  type RunLogItem,
  runLogItem,
} from "@work-system/protocol/agent-runs";
import {
  getSideHistory,
  type SideManifest,
  type SidePassage,
  sidePassage,
} from "@work-system/protocol/side-history";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  findThread,
  type Thread,
  visiblePost,
} from "../conversations/access.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const missing = () =>
  new CommandError("not_found", "Side conversation source not found.", 404);
const invalid = (message: string) =>
  new CommandError("invalid_input", message, 400);
const conflict = (message: string) =>
  new CommandError("conflict", message, 409);
const pending = () =>
  new CommandError(
    "history_pending",
    "Synchronize the referenced parent history first.",
    425,
  );
const nearestRoot = sql<string>`(select a.id from ${threads} a where a.agent_post_kind='thread'
  and (a.id=${threads}.id or a.id=any(${threads}.path)) order by cardinality(a.path) desc limit 1)`;
export async function nearestAiRootId(ctx: CommandContext, parentId: string) {
  const [location] = await ctx.db
    .select({ id: nearestRoot })
    .from(threads)
    .where(eq(threads.id, parentId));
  return location?.id ?? null;
}
const iso = (at: string) => new Date(at).toISOString();
const conversationalBody = (post: Thread) =>
  post.agentPostKind === "answer"
    ? post.body.replace(
        /^<details><summary>Work summary<\/summary>\n\n[\s\S]*?\n\n<\/details>(?:\n\n)?/,
        "",
      )
    : post.body;
const fingerprint = (side: SideManifest) => hash(JSON.stringify(side));

export async function verifySideReplay(
  ctx: CommandContext,
  id: string,
  side: SideManifest,
) {
  const [row] = await ctx.db
    .select({ digest: sideBranches.manifestHash })
    .from(sideBranches)
    .where(eq(sideBranches.childId, id));
  if (row?.digest !== fingerprint(side))
    throw conflict("A side conversation's history boundary cannot change.");
}
function referenceText(entry: RunLogItem) {
  if (
    entry.method !== "item/completed" &&
    !(entry.finishedAt && entry.status === "completed")
  )
    return null;
  // Section 13-13 transfers completed conversation text across devices.
  // The original device keeps its tool results, approvals and working logs.
  return entry.kind === "message" && !isSubagentItemId(entry.parentItemId)
    ? entry.detail.text
    : null;
}
export async function preserveSideItem(
  ctx: CommandContext,
  runId: string,
  entry: RunLogItem,
) {
  if (referenceText(entry) === null) return;
  await ctx.db
    .insert(sideItemVersions)
    .values({ runId, seq: entry.seq, revision: entry.revision, entry })
    .onConflictDoNothing();
}
type Source = { post: Thread; run: typeof agentRuns.$inferSelect | null };
async function postPassage(
  ctx: CommandContext,
  source: Source,
  ref: Extract<SideManifest["history"][number], { kind: "post" }>,
): Promise<SidePassage | null> {
  const { post, run } = source;
  if (!ref.text || post.deletedAt) return null;
  if (post.agentPostKind === "answer" && run?.state !== "completed")
    return null;
  const bodyHash = hash(ref.text);
  let revision = post.syncRevision,
    editedAt = post.editedAt;
  if (
    conversationalBody(post) !== ref.text ||
    (ref.revision !== undefined && ref.revision !== revision) ||
    (ref.editedAt !== undefined &&
      Date.parse(ref.editedAt ?? "") !== Date.parse(editedAt ?? "") &&
      ref.editedAt !== editedAt)
  ) {
    const [old] = await ctx.db
      .select()
      .from(sidePostVersions)
      .where(
        and(
          eq(sidePostVersions.postId, post.id),
          eq(sidePostVersions.hash, bodyHash),
          ref.revision === undefined
            ? undefined
            : eq(sidePostVersions.revision, ref.revision),
          ref.editedAt === undefined
            ? undefined
            : ref.editedAt === null
              ? isNull(sidePostVersions.editedAt)
              : eq(sidePostVersions.editedAt, ref.editedAt),
        ),
      )
      .orderBy(desc(sidePostVersions.revision), desc(sidePostVersions.editedAt))
      .limit(1);
    if (!old)
      throw conflict("The referenced post version has not been recorded.");
    revision = old.revision;
    editedAt = old.editedAt;
  }
  return {
    kind: "post",
    postId: post.id,
    role:
      post.agentPostKind === "answer" && run?.ownerId === ctx.actor.memberId
        ? "assistant"
        : "user",
    text: ref.text,
    authorId: post.authorId ?? undefined,
    githubAuthor: post.authorId ? undefined : (post.githubAuthor ?? undefined),
    createdAt: iso(post.createdAt),
    revision,
    bodyHash,
    editedAt: editedAt ? iso(editedAt) : null,
  };
}
async function itemPassage(
  ctx: CommandContext,
  post: Thread,
  ref: Extract<SideManifest["history"][number], { kind: "item" }>,
  before: Thread | undefined,
): Promise<SidePassage | null> {
  const [current] = await ctx.db
    .select({ entry: agentRunItems.entry })
    .from(agentRunItems)
    .where(
      and(eq(agentRunItems.runId, ref.runId), eq(agentRunItems.seq, ref.seq)),
    );
  if (!current) throw pending();
  let entry = runLogItem.parse(current.entry);
  if (entry.revision < ref.revision) throw pending();
  if (entry.revision !== ref.revision) {
    const [prior] = await ctx.db
      .select()
      .from(sideItemVersions)
      .where(
        and(
          eq(sideItemVersions.runId, ref.runId),
          eq(sideItemVersions.seq, ref.seq),
          eq(sideItemVersions.revision, ref.revision),
        ),
      );
    // A superseded unfinished revision never becomes a finished reference.
    if (!prior) return null;
    entry = runLogItem.parse(prior.entry);
  }
  const createdAt = entry.finishedAt ?? entry.at;
  if (before && Date.parse(createdAt) >= Date.parse(before.createdAt))
    return null;
  const text = referenceText(entry);
  return !text
    ? null
    : {
        ...ref,
        postId: post.id,
        authorId: post.authorId ?? undefined,
        githubAuthor: post.authorId
          ? undefined
          : (post.githubAuthor ?? undefined),
        createdAt,
        role: "assistant",
        text,
        bodyHash: hash(text),
        editedAt: null,
      };
}
export async function saveSideHistory(
  ctx: CommandContext,
  child: Thread,
  side: SideManifest,
) {
  if (
    ctx.actor.agentId ||
    child.agentPostKind !== "thread" ||
    !child.parentThreadId ||
    child.authorId !== ctx.actor.memberId
  )
    throw invalid("A side conversation needs its own child root.");
  const parent = await findThread(ctx, child.parentThreadId);
  const root = await findThread(ctx, side.parentAiThreadId);
  if (
    !parent ||
    parent.deletedAt ||
    !root ||
    root.deletedAt ||
    root.authorId !== ctx.actor.memberId ||
    root.agentPostKind !== "thread" ||
    root.channelId !== child.channelId ||
    parent.channelId !== child.channelId
  )
    throw missing();
  if ((await nearestAiRootId(ctx, parent.id)) !== root.id)
    throw invalid("The posting position belongs to another AI thread.");

  const runIds = new Set(
    side.history.flatMap((ref) => (ref.kind === "item" ? [ref.runId] : [])),
  );
  if (side.baseRunId) runIds.add(side.baseRunId);
  const known = runIds.size
    ? await ctx.db
        .select()
        .from(agentRuns)
        .where(inArray(agentRuns.id, [...runIds]))
    : [];
  if (
    known.some(
      (r) =>
        r.threadId !== root.id ||
        r.workspaceId !== ctx.actor.workspaceId ||
        r.ownerId !== ctx.actor.memberId,
    )
  )
    throw missing();
  if (known.length !== runIds.size) throw pending();
  const runs = new Map(known.map((r) => [r.id, r]));
  const ids = new Set([
    ...known.map((r) => r.answerId),
    ...side.history.flatMap((ref) => (ref.kind === "post" ? [ref.postId] : [])),
  ]);
  if (side.beforePromptId) ids.add(side.beforePromptId);
  const rows = ids.size
    ? await ctx.db
        .select({ post: threads, run: agentRuns })
        .from(threads)
        .leftJoin(
          agentRuns,
          and(eq(agentRuns.answerId, threads.id), eq(agentRuns.retired, false)),
        )
        .where(
          and(
            inArray(threads.id, [...ids]),
            eq(threads.channelId, child.channelId),
            visiblePost(ctx.actor.memberId),
            sql`${nearestRoot}=${root.id}`,
          ),
        )
    : [];
  const sources = new Map(rows.map((row) => [row.post.id, row]));
  if (sources.size !== ids.size) throw missing();
  const before = side.beforePromptId
    ? sources.get(side.beforePromptId)?.post
    : undefined;
  if (before) {
    const [nested] = await ctx.db
      .select({ id: sideBranches.childId })
      .from(sideBranches)
      .where(eq(sideBranches.childId, root.id));
    if (
      nested ||
      before.agentPostKind !== "prompt" ||
      before.authorId !== ctx.actor.memberId ||
      before.deletedAt
    )
      throw invalid("Choose a prompt in the main AI conversation.");
  }
  await ctx.db.insert(sideBranches).values({
    childId: child.id,
    parentAiThreadId: root.id,
    baseRunId: side.baseRunId,
    beforePromptId: side.beforePromptId,
    manifestHash: fingerprint(side),
  });
  const entries = [];
  const seen = new Set<string>();
  for (const ref of side.history) {
    const key = JSON.stringify(
      ref.kind === "post" ? ["post", ref.postId] : ["item", ref.runId, ref.seq],
    );
    if (seen.has(key)) throw invalid("Duplicate history reference.");
    seen.add(key);
    const id = ref.kind === "post" ? ref.postId : runs.get(ref.runId)?.answerId;
    const source = id ? sources.get(id) : undefined;
    if (!source) throw missing();
    if (
      source.post.deletedAt ||
      (before &&
        Date.parse(source.post.createdAt) >= Date.parse(before.createdAt))
    )
      continue;
    const passage =
      ref.kind === "post"
        ? await postPassage(ctx, source, ref)
        : await itemPassage(ctx, source.post, ref, before);
    if (passage)
      entries.push({
        childId: child.id,
        position: entries.length,
        postId: source.post.id,
        passage,
      });
  }
  for (let offset = 0; offset < entries.length; offset += 500)
    await ctx.db
      .insert(sidePassages)
      .values(entries.slice(offset, offset + 500));
}
export function registerSideHistory(registry: Registry) {
  registry.register(getSideHistory, async ({ aiThreadId }, ctx) => {
    const child = await findThread(ctx, aiThreadId);
    if (
      ctx.actor.agentId ||
      !child ||
      child.deletedAt ||
      child.authorId !== ctx.actor.memberId ||
      child.agentPostKind !== "thread"
    )
      throw missing();
    const branches = await ctx.db
      .select()
      .from(sideBranches)
      .where(inArray(sideBranches.childId, [...child.path, child.id]));
    const byId = new Map(branches.map((b) => [b.childId, b]));
    const branch = byId.get(child.id);
    if (!branch) return { side: null };
    const ancestry = [];
    for (
      let b: typeof branch | undefined = branch;
      b;
      b = byId.get(b.parentAiThreadId)
    )
      ancestry.unshift(b.childId);
    const rows = await ctx.db
      .select({ childId: sidePassages.childId, passage: sidePassages.passage })
      .from(sidePassages)
      .innerJoin(threads, eq(threads.id, sidePassages.postId))
      .where(
        and(
          inArray(sidePassages.childId, ancestry),
          eq(threads.channelId, child.channelId),
          isNull(threads.deletedAt),
          visiblePost(ctx.actor.memberId),
        ),
      )
      .orderBy(asc(sidePassages.position));
    const pages = new Map<string, SidePassage[]>();
    for (const row of rows) {
      const page = pages.get(row.childId) ?? [];
      page.push(sidePassage.parse(row.passage));
      pages.set(row.childId, page);
    }
    const [base] = branch.baseRunId
      ? await ctx.db
          .select({ id: agentRuns.id })
          .from(agentRuns)
          .innerJoin(threads, eq(threads.id, agentRuns.answerId))
          .where(
            and(
              eq(agentRuns.id, branch.baseRunId),
              isNull(threads.deletedAt),
              visiblePost(ctx.actor.memberId),
            ),
          )
      : [];
    const before = branch.beforePromptId
      ? await findThread(ctx, branch.beforePromptId)
      : null;
    return {
      side: {
        parentAiThreadId: branch.parentAiThreadId,
        baseRunId: base?.id ?? null,
        beforePromptId: before && !before.deletedAt ? before.id : null,
        history: ancestry.flatMap((id) => pages.get(id) ?? []),
      },
    };
  });
}
