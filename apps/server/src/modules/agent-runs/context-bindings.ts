import { members } from "@work-system/db/schema/account";
import {
  contextAccess as access,
  contextBindings as bindings,
} from "@work-system/db/schema/agent-context-access";
import { agentRunItems, agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import { pluginRuns } from "@work-system/db/schema/plugins";
import { sideBranches } from "@work-system/db/schema/side-history";
import type { agentRunCommands } from "@work-system/protocol/agent-runs";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { isDeliveryCursor } from "../context/delivery.ts";
import {
  findThread,
  visibleChannel,
  visiblePost,
} from "../conversations/access.ts";
import {
  addSource,
  changed,
  loadGroups,
  maxSources,
  saveAccess,
  sourceVersions,
  storeVersions,
} from "./context-access.ts";
import { journalSources } from "./context-journal.ts";
import { type ContextDependency, VersionBatch } from "./context-revisions.ts";
import {
  currentVersion,
  matches,
  type SourcePolicy,
} from "./context-sources.ts";

type Snapshot = typeof access.$inferSelect;
type Run = typeof agentRuns.$inferSelect;

export async function verifyAccess(
  ctx: CommandContext,
  snapshot: Snapshot,
  policy?: SourcePolicy,
  toolVersions?: Snapshot["versions"] | null,
) {
  if (
    snapshot.workspaceId !== ctx.actor.workspaceId ||
    snapshot.memberId !== ctx.actor.memberId ||
    snapshot.role !== ctx.actor.role ||
    snapshot.agentId !== (ctx.actor.agentId ?? null)
  )
    changed();
  const groups = await loadGroups(ctx, [snapshot.versions, toolVersions]);
  const initial = groups(snapshot.versions).flat();
  if (!initial.length) changed();
  const tools = groups(toolVersions).flat();
  const versions = tools.length ? [...initial, ...tools] : initial;
  const batch = new VersionBatch();
  for (const [id, v] of versions) batch.add(id, v);
  const live = await batch.read(ctx, policy);
  if (versions.some(([id, v]) => !matches(live.get(id), v))) changed();
  // A subsequent read can add the same answer through a newer receipt.
  // Canonicalize old evidence only after its original digest has matched.
  for (const pair of tools)
    pair[1] = currentVersion(live.get(pair[0]), pair[1]);
  return { initial, tools };
}

// A side inherits the external destination of its first AI root. Follow only
// recorded side links through the run owner's actual path, never an arbitrary
// excluded root or a sibling channel suggested by a client.
async function runDestination(ctx: CommandContext, run: Run) {
  const root = await findThread(ctx, run.threadId);
  if (!root || root.deletedAt || root.authorId !== run.ownerId) changed();
  if (root.agentPostKind !== "thread")
    return { channelId: root.channelId, threadId: root.id };
  const path = [...root.path, root.id];
  const rows = await ctx.db
    .select({
      id: threads.id,
      parent: threads.parentThreadId,
      side: sideBranches.parentAiThreadId,
    })
    .from(threads)
    .leftJoin(sideBranches, eq(sideBranches.childId, threads.id))
    .where(
      and(
        inArray(threads.id, path),
        eq(threads.channelId, root.channelId),
        eq(threads.authorId, run.ownerId),
        eq(threads.agentPostKind, "thread"),
        isNull(threads.deletedAt),
        visiblePost(run.ownerId),
      ),
    );
  const roots = new Map(rows.map((r) => [r.id, r]));
  let current = roots.get(root.id);
  while (current?.side) {
    if (path.indexOf(current.side) >= path.indexOf(current.id)) changed();
    current = roots.get(current.side);
  }
  if (!current) changed();
  if (current.parent) {
    const target = await findThread(ctx, current.parent);
    if (!target || target.deletedAt || target.channelId !== root.channelId)
      changed();
  }
  return { channelId: root.channelId, threadId: current.parent };
}

// The caller has verified the originating device and holds the answer and
// run locks. A heartbeat never clears evidence. A content update without an
// ID still has to satisfy the original binding.
export async function bindRunAccess(
  ctx: CommandContext,
  run: Run,
  id: string | undefined,
) {
  const [prior] = await ctx.db
    .select()
    .from(bindings)
    .where(eq(bindings.runId, run.id));
  const accessId = id ?? prior?.accessId;
  if (!accessId) return false;
  if (
    ctx.actor.agentId ||
    ctx.actor.runId ||
    run.retired ||
    run.ownerId !== ctx.actor.memberId ||
    run.workspaceId !== ctx.actor.workspaceId ||
    (prior && prior.answerId !== run.answerId)
  )
    changed();
  const [snapshot] = await ctx.db
    .select({ row: access })
    .from(access)
    .innerJoin(
      members,
      and(
        eq(members.id, access.memberId),
        eq(members.workspaceId, access.workspaceId),
        eq(members.active, true),
        eq(members.role, ctx.actor.role),
      ),
    )
    .where(
      and(
        eq(access.id, accessId),
        eq(access.memberId, run.ownerId),
        eq(access.workspaceId, run.workspaceId),
        isNull(access.agentId),
      ),
    );
  const row = snapshot?.row;
  const first = prior?.accessId !== accessId;
  if (!row || (first && row.expiresAt.getTime() <= Date.now())) changed();
  const destination = await runDestination(ctx, run);
  if (
    row.channelId !== destination.channelId ||
    row.threadId !== destination.threadId
  )
    changed();
  const { initial } = await verifyAccess(
    ctx,
    row,
    undefined,
    prior?.toolVersions,
  );
  if (initial.some(([id]) => id === run.answerId)) changed();
  if (!first) return true;
  const [answer] = await ctx.db
    .select({ empty: sql<boolean>`${threads.body} = ''` })
    .from(threads)
    .where(eq(threads.id, run.answerId));
  if (!answer?.empty) changed();
  // A harness can emit a completed message or tool result before it writes
  // an answer body. Never relabel such an item with a fallback receipt.
  if (run.lastSeq) {
    const [output] = await ctx.db
      .select({ seq: agentRunItems.seq })
      .from(agentRunItems)
      .where(
        and(
          eq(agentRunItems.runId, run.id),
          sql`${agentRunItems.entry}->>'kind' not in ('context','notice','unknown')`,
        ),
      )
      .limit(1);
    if (output) changed();
  }
  await ctx.db
    .insert(bindings)
    .values({ runId: run.id, answerId: run.answerId, accessId })
    .onConflictDoUpdate({ target: bindings.runId, set: { accessId } });
  return true;
}

function memberRead(ctx: CommandContext) {
  return (
    !ctx.actor.runId &&
    !ctx.actor.agentId &&
    !ctx.authenticatedMentionAgent &&
    !ctx.onBehalfOfCloudAgent &&
    !ctx.approvedAction &&
    !ctx.pluginPosts &&
    !ctx.pluginSqlView
  );
}

// The first prompt can still be waiting for a harness when the member loses
// access. No run or answer identity exists yet. A signed cursor identifies
// the pending delivery only; all permission and revision checks are live.
export async function preparedContextAllowed(
  ctx: CommandContext,
  {
    channelId,
    threadId,
    cursor,
  }: z.output<typeof agentRunCommands.checkPreparedContext.input>,
) {
  const { actor } = ctx;
  const now = Date.now();
  const issued = Date.parse(cursor.asOf);
  if (
    !memberRead(ctx) ||
    !cursor.accessId ||
    !cursor.receipt ||
    !Number.isFinite(issued) ||
    issued < now - 86400000 ||
    issued > now + 60000
  )
    return false;
  const channel = await visibleChannel(ctx.db, actor, channelId);
  if (!channel) return false;
  const scope = [
    actor.workspaceId,
    actor.memberId,
    channelId,
    threadId,
    channel.type,
    false,
    true,
  ];
  if (!isDeliveryCursor(scope, cursor)) return false;
  const [row] = await ctx.db
    .select({ receipt: access })
    .from(access)
    .innerJoin(
      members,
      and(
        eq(members.id, access.memberId),
        eq(members.workspaceId, access.workspaceId),
        eq(members.active, true),
        eq(members.role, actor.role),
      ),
    )
    .where(
      and(
        eq(access.id, cursor.accessId),
        gt(access.expiresAt, new Date(now)),
        eq(access.workspaceId, actor.workspaceId),
        eq(access.memberId, actor.memberId),
        eq(access.role, actor.role),
        isNull(access.agentId),
        eq(access.channelId, channelId),
        threadId === undefined
          ? isNull(access.threadId)
          : eq(access.threadId, threadId),
      ),
    );
  if (!row) return false;
  if (threadId !== undefined) {
    const [anchor] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          eq(threads.id, threadId),
          eq(threads.channelId, channelId),
          isNull(threads.deletedAt),
          visiblePost(actor.memberId),
        ),
      );
    if (!anchor) return false;
  }
  if (!(await currentDelivery(ctx, row.receipt))) return false;
  // A large manifest can cross the expiry boundary while it is being read.
  const checked = Date.now();
  return (
    row.receipt.expiresAt.getTime() > checked && issued >= checked - 86400000
  );
}

// A lost dependency is a refusal on both read-only probes. Keep unrelated
// database errors distinguishable from a completed authorization decision.
async function currentDelivery(
  ctx: CommandContext,
  snapshot: Snapshot,
  tools?: Snapshot["versions"] | null,
) {
  try {
    await verifyAccess(ctx, snapshot, undefined, tools);
    return true;
  } catch (error) {
    if (error instanceof CommandError && error.code === "context_changed")
      return false;
    throw error;
  }
}

type OwnerCheck = NonNullable<
  z.output<typeof agentRunCommands.get.input>["checkContextAccess"]
>;

async function ownerReceipt(
  ctx: CommandContext,
  answerId: string,
  check: OwnerCheck,
) {
  const { actor } = ctx;
  const [row] = await ctx.db
    .select({ receipt: access, tools: bindings.toolVersions })
    .from(bindings)
    .innerJoin(access, eq(access.id, bindings.accessId))
    .innerJoin(agentRuns, eq(agentRuns.id, bindings.runId))
    .innerJoin(threads, eq(threads.id, bindings.answerId))
    .innerJoin(members, eq(members.id, agentRuns.ownerId))
    .where(
      and(
        eq(agentRuns.id, check.runId),
        eq(agentRuns.workspaceId, actor.workspaceId),
        eq(agentRuns.ownerId, actor.memberId),
        eq(agentRuns.answerId, answerId),
        eq(agentRuns.retired, false),
        eq(agentRuns.state, "completed"),
        eq(members.active, true),
        eq(members.workspaceId, actor.workspaceId),
        eq(members.role, actor.role),
        eq(threads.id, answerId),
        eq(threads.authorId, actor.memberId),
        eq(threads.channelId, check.channelId),
        eq(threads.agentPostKind, "answer"),
        sql`${threads.parentThreadId}=coalesce(${agentRuns.parentThreadId},${agentRuns.threadId})`,
        isNull(threads.deletedAt),
        visiblePost(actor.memberId),
        sql`exists (select from ${threads} root where root.id=${agentRuns.threadId}
        and root.author_id=${actor.memberId} and root.channel_id=${check.channelId}
        and root.deleted_at is null)`,
        eq(access.id, check.accessId),
        eq(access.memberId, actor.memberId),
        eq(access.workspaceId, actor.workspaceId),
        eq(access.role, actor.role),
        isNull(access.agentId),
        eq(access.channelId, check.channelId),
        check.threadId === undefined
          ? isNull(access.threadId)
          : and(
              eq(access.threadId, check.threadId),
              sql`exists (select from ${threads} anchor where anchor.id=${access.threadId}
          and anchor.channel_id=${threads.channelId} and anchor.deleted_at is null
          and (anchor.id=${agentRuns.threadId} or anchor.id=any(${threads.path})))`,
            ),
      ),
    );
  if (row && (await visibleChannel(ctx.db, actor, check.channelId))) return row;
}

// The negative response is identical for missing, guessed and inaccessible
// deliveries. Ordinary owner checks still return just the permission bit.
export async function ownerContextAllowed(
  ctx: CommandContext,
  answerId: string,
  check: OwnerCheck,
) {
  const denied = { contextAccessAllowed: false };
  if (!memberRead(ctx)) return denied;
  const row = await ownerReceipt(ctx, answerId, check);
  if (!row) return denied;
  if (!check.sourceThreadIds?.length)
    return {
      contextAccessAllowed: await currentDelivery(ctx, row.receipt, row.tools),
    };
  try {
    const { initial } = await verifyAccess(
      ctx,
      row.receipt,
      undefined,
      row.tools,
    );
    const contextSources = await journalSources(
      ctx,
      initial,
      check.sourceThreadIds,
    );
    // READ COMMITTED can see an edit, retirement or role change during the
    // projection. Recheck the binding and all revisions before disclosure.
    if (!contextSources) return denied;
    const live = await ownerReceipt(ctx, answerId, check);
    if (!live || !(await currentDelivery(ctx, live.receipt, live.tools)))
      return denied;
    return { contextAccessAllowed: true, contextSources };
  } catch (error) {
    if (error instanceof CommandError && error.code === "context_changed")
      return denied;
    throw error;
  }
}

// Called inside the authenticated excerpt command, before its final read.
// The run token, never tool arguments, identifies the recipient. Locking the
// journal serializes concurrent page reads with finalization and retry.
export async function rememberExcerptAccess(
  ctx: CommandContext,
  ids: readonly string[],
  dependencies: readonly ContextDependency[] = [],
) {
  const { agentId, runId, memberId, workspaceId, role } = ctx.actor;
  if (!runId || !(ids.length || dependencies.length)) return;
  if (!agentId || ctx.authenticatedMentionAgent || ctx.onBehalfOfCloudAgent)
    changed();
  // The first binding takes a foreign-key lock on the answer. Take that
  // lock before the journal, just like agentRun.update and agentRun.retry.
  const [answer] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.authorId, memberId),
        eq(threads.agentPostKind, "answer"),
        isNull(threads.deletedAt),
        visiblePost(memberId),
        sql`exists (select from ${pluginRuns} p where p.id=${runId} and p.member_id=${memberId}
        and p.agent_id=${agentId} and p.workspace_id=${workspaceId}
        and p.answer_id=${threads.id} and not p.retired)`,
      ),
    )
    .for("key share");
  if (!answer || ids.includes(answer.id)) changed();
  const [run] = await ctx.db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.id, runId),
        eq(agentRuns.ownerId, memberId),
        eq(agentRuns.workspaceId, workspaceId),
        eq(agentRuns.retired, false),
        eq(agentRuns.answerId, answer.id),
        inArray(agentRuns.state, [
          "running",
          "waiting_approval",
          "waiting_input",
        ]),
      ),
    )
    .for("no key update");
  if (!run) changed();
  const owner = { ...ctx, actor: { workspaceId, memberId, role } };
  const destination = await runDestination(owner, run);
  const [previous] = await ctx.db
    .select({
      snapshot: access,
      tools: bindings.toolVersions,
      answerId: bindings.answerId,
    })
    .from(bindings)
    .innerJoin(access, eq(access.id, bindings.accessId))
    .where(eq(bindings.runId, runId));
  if (previous) {
    if (
      previous.answerId !== run.answerId ||
      previous.snapshot.channelId !== destination.channelId ||
      previous.snapshot.threadId !== destination.threadId
    )
      changed();
  }
  const prior = previous
    ? await verifyAccess(owner, previous.snapshot, undefined, previous.tools)
    : undefined;
  const added = await sourceVersions(ctx, ids, [], [], undefined, dependencies);
  const tools = new Map(prior?.tools ?? []);
  for (const [id, v] of added) addSource(tools, id, v);
  const combined = new Set([
    ...(prior?.initial ?? []).map(([id]) => id),
    ...tools.keys(),
  ]);
  if (combined.size > maxSources || combined.has(run.answerId)) changed();
  if (previous && tools.size === (prior?.tools.length ?? 0)) return;
  // A tool may finish before the first device update has reached the server.
  // Keep its evidence independent of subsequent dispatch receipt binding.
  const accessId =
    previous?.snapshot.id ??
    (await saveAccess(
      owner,
      {
        channelId: destination.channelId,
        threadId: destination.threadId ?? undefined,
      },
      tools,
    ));
  const toolVersions = await storeVersions(owner, [...tools]);
  await ctx.db
    .insert(bindings)
    .values({ runId, answerId: run.answerId, accessId, toolVersions })
    .onConflictDoUpdate({ target: bindings.runId, set: { toolVersions } });
}
