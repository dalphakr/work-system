import { isDeepStrictEqual } from "node:util";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import {
  pluginRunCredentials,
  pluginRuns,
  pluginToolResults,
  usedWidgetResultIds,
} from "@work-system/db/schema/plugins";
import { conversationCommands } from "@work-system/protocol/conversations";
import type {
  pluginCommands,
  pluginRun,
  widgetLookup,
} from "@work-system/protocol/plugins";
import { and, eq, not, or, sql } from "drizzle-orm";
import { fromMarkdown } from "mdast-util-from-markdown";
import { z } from "zod";
import { delegatedRead } from "../../delegated-posts.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { actingAgentName } from "../agent-runs/acting-agent.ts";
import { deviceHash, lockQueue, matchesDevice } from "../agent-runs/device.ts";
import { postingParent } from "../agent-runs/posting-parent.ts";
import { nearestAiRootId } from "../agent-runs/side-history.ts";
import {
  findThread,
  requireThread,
  type Thread,
} from "../conversations/access.ts";
import { verifiedView } from "./bridge.ts";
import { scopedPost } from "./reads.ts";
import { forbidden, installation, missing, releaseInfo } from "./releases.ts";
import { withInstalledClient } from "./remote.ts";
import { expiredUnboundResult, unboundDeadline } from "./result-expiry.ts";
import { confirmedTools, modelResource } from "./tool-catalog.ts";

type ResultInput = z.output<typeof pluginCommands.createResult.input>;
type Lookup = z.output<typeof widgetLookup>;
const invalidWidget = () =>
  new CommandError(
    "invalid_widget",
    "The widget does not match this Agent answer.",
    409,
  );
export async function registerRun(
  ctx: CommandContext,
  agentId: string,
  input: z.output<typeof pluginRun>,
  tokenHash: string | undefined,
  deviceKey?: string,
) {
  if (ctx.actor.agentId) throw forbidden();
  await lockQueue(ctx, input.threadId);
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${input.id},419))`,
  );
  const thread = await requireThread(ctx, input.threadId, "author");
  const parent = await postingParent(ctx, thread, input.parentThreadId);
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${input.answerId},0))`,
  );
  if (input.answerId === thread.id) throw invalidWidget();
  const [journal] = await ctx.db
    .select()
    .from(agentRuns)
    .where(
      or(
        and(
          eq(agentRuns.answerId, input.answerId),
          eq(agentRuns.retired, false),
        ),
        eq(agentRuns.id, input.id),
      ),
    )
    .for("share");
  if (
    journal &&
    (journal.retired ||
      (journal.state === "queued" && !!tokenHash) ||
      (!!tokenHash && journal.finishedAt !== null) ||
      journal.state === "interrupted" ||
      journal.id !== input.id ||
      journal.answerId !== input.answerId ||
      journal.threadId !== thread.id ||
      (journal.parentThreadId ?? journal.threadId) !== parent.id ||
      journal.ownerId !== ctx.actor.memberId ||
      !matchesDevice(journal.deviceHash, deviceKey))
  )
    throw forbidden();
  const tools = [...input.tools].sort(
    (a, b) =>
      a.pluginId.localeCompare(b.pluginId) ||
      a.toolName.localeCompare(b.toolName),
  );
  if (
    new Set(tools.map((t) => JSON.stringify([t.pluginId, t.toolName]))).size !==
    tools.length
  )
    throw invalidWidget();
  let [run] = await ctx.db
    .select()
    .from(pluginRuns)
    .where(eq(pluginRuns.id, input.id));
  if (
    input.catalog &&
    (!deviceKey ||
      (run?.runDeviceHash && !matchesDevice(run.runDeviceHash, deviceKey)))
  )
    throw forbidden();
  const fromCatalog = input.catalog
    ? await confirmedTools(ctx, input.catalog, tools)
    : null;
  if (
    run &&
    (run.toolCatalogId ?? null) !== (input.catalog?.toolCatalogId ?? null)
  )
    throw forbidden();
  if (!run) {
    const [existing] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, input.answerId));
    if (existing && !journal) throw invalidWidget();
    const declared = fromCatalog ?? [];
    for (const tool of fromCatalog ? [] : tools) {
      const p = await installation(ctx, tool.pluginId, { lock: true });
      if (!p.enabled || p.activeReleaseId !== tool.releaseId) throw forbidden();
      const release = await releaseInfo(ctx, p),
        t = release.catalog.tools.find((t) => t.name === tool.toolName);
      const resource = t && modelResource(t);
      if (resource === undefined) throw forbidden();
      declared.push({ ...tool, pluginName: p.name, resource });
    }
    await ctx.db
      .insert(pluginRuns)
      .values({
        id: input.id,
        workspaceId: ctx.actor.workspaceId,
        memberId: ctx.actor.memberId,
        agentId,
        threadId: thread.id,
        parentThreadId: parent.id === thread.id ? null : parent.id,
        answerId: input.answerId,
        toolCatalogId: input.catalog?.toolCatalogId,
        runDeviceHash:
          input.catalog && deviceKey ? deviceHash(deviceKey) : null,
        tools: declared,
      })
      .onConflictDoNothing();
    [run] = await ctx.db
      .select()
      .from(pluginRuns)
      .where(eq(pluginRuns.id, input.id));
  }
  if (
    !run ||
    run.workspaceId !== ctx.actor.workspaceId ||
    run.memberId !== ctx.actor.memberId ||
    run.agentId !== agentId ||
    run.threadId !== thread.id ||
    (run.parentThreadId ?? run.threadId) !== parent.id ||
    run.answerId !== input.answerId ||
    !isDeepStrictEqual(
      run.tools.map(({ pluginId, releaseId, toolName }) => ({
        pluginId,
        releaseId,
        toolName,
      })),
      tools,
    )
  )
    throw invalidWidget();
  if (tokenHash)
    await ctx.db
      .insert(pluginRunCredentials)
      .values({ tokenHash, runId: run.id });
}
export async function currentRun(ctx: CommandContext) {
  if (!ctx.actor.runId || !ctx.actor.agentId) throw forbidden();
  const [run] = await ctx.db
    .select()
    .from(pluginRuns)
    .where(
      and(
        eq(pluginRuns.id, ctx.actor.runId),
        eq(pluginRuns.retired, false),
        eq(pluginRuns.agentId, ctx.actor.agentId),
        eq(pluginRuns.workspaceId, ctx.actor.workspaceId),
        eq(pluginRuns.memberId, ctx.actor.memberId),
      ),
    )
    .for("share");
  if (!run) throw forbidden();
  const thread = await requireThread(ctx, run.threadId);
  if (thread.deletedAt || thread.authorId !== ctx.actor.memberId)
    throw forbidden();
  return { run, thread };
}
export async function checkRunAnswer(ctx: CommandContext, input: unknown) {
  const post = conversationCommands.syncPrivate.input.parse(input);
  if (post.kind === "answer") {
    const [scope] = await ctx.db
      .select({ thread: agentRuns.threadId })
      .from(agentRuns)
      .where(
        and(eq(agentRuns.answerId, post.id), eq(agentRuns.retired, false)),
      );
    // An answer sync locks the run's root queue before the answer, the
    // order agentRun.bind, agentRun.retry and aiThread.sendPrompt use. An
    // answer without a run used to take only the answer lock here and then
    // wait for the root in thread.syncPrivate, crossing a bind of the same
    // answer (40P01). Without a run, the root is the one bind accepts for
    // this parent: its nearest AI root, or the parent itself when a run
    // answers an ordinary thread. The client's aiThreadId is not trusted for
    // the lock; syncPrivate rejects a mismatch and checks access.
    const rootId =
      scope?.thread ??
      (post.parentThreadId
        ? ((await nearestAiRootId(ctx, post.parentThreadId)) ??
          post.parentThreadId)
        : null);
    if (rootId) await lockQueue(ctx, rootId);
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${post.id},0))`,
    );
    const [current] = await ctx.db
      .select({ id: agentRuns.id, retryOf: agentRuns.retryOf })
      .from(agentRuns)
      .where(
        and(eq(agentRuns.answerId, post.id), eq(agentRuns.retired, false)),
      );
    if (current?.retryOf && current.id !== ctx.actor.runId) throw forbidden();
  }
  if (!ctx.actor.runId) return;
  const { run, thread } = await currentRun(ctx);
  if (
    post.kind !== "answer" ||
    post.id !== run.answerId ||
    post.channelId !== thread.channelId ||
    post.parentThreadId !== (run.parentThreadId ?? thread.id)
  )
    throw forbidden();
}
export async function createResult(ctx: CommandContext, input: ResultInput) {
  const { run } = await currentRun(ctx);
  const tool = run.tools.find(
    (t) => t.pluginId === input.pluginId && t.toolName === input.toolName,
  );
  if (!tool?.resource)
    throw new CommandError(
      "invalid_input",
      "The run does not offer this tool with a widget UI.",
    );
  const [firstUse] = await ctx.db
    .insert(usedWidgetResultIds)
    .values({ id: input.id })
    .onConflictDoNothing()
    .returning({ id: usedWidgetResultIds.id });
  if (firstUse) {
    await ctx.db.insert(pluginToolResults).values({
      ...input,
      runId: run.id,
      releaseId: tool.releaseId,
      resource: tool.resource,
      pluginName: tool.pluginName,
      createdAt: new Date(),
    });
    return firstUse;
  }
  const [saved] = await ctx.db
    .select({ id: pluginToolResults.id })
    .from(pluginToolResults)
    .where(
      and(
        eq(pluginToolResults.id, input.id),
        eq(pluginToolResults.runId, run.id),
        eq(pluginToolResults.pluginId, tool.pluginId),
        eq(pluginToolResults.toolName, tool.toolName),
        eq(pluginToolResults.releaseId, tool.releaseId),
        eq(pluginToolResults.resource, tool.resource),
        eq(pluginToolResults.input, input.input),
        eq(pluginToolResults.result, input.result),
        not(expiredUnboundResult()),
      ),
    );
  if (!saved) throw new CommandError("invalid_input", "Invalid tool result.");
  return saved;
}
export function widgetBlocks(body: string) {
  const refs: Lookup[] = [];
  function walk(
    node:
      | ReturnType<typeof fromMarkdown>
      | ReturnType<typeof fromMarkdown>["children"][number],
  ) {
    if (node.type === "text") {
      for (const match of node.value.matchAll(
        /\{%\s*ws_widget\s+([^%]*?)\s*\/?%\}/g,
      )) {
        const attrs: Record<string, string> = {};
        for (const a of (match[1] ?? "").matchAll(
          /(?:^|\s)([a-zA-Z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
        )) {
          const k = a[1];
          if (!k || Object.hasOwn(attrs, k)) throw invalidWidget();
          attrs[k] = a[2] ?? a[3] ?? "";
        }
        if (attrs.result === undefined && /\bresult\s*=/.test(match[1] ?? ""))
          throw invalidWidget();
        if (attrs.result !== undefined) {
          if (
            !attrs.plugin ||
            !attrs.resource ||
            !z.uuid().safeParse(attrs.result).success
          )
            throw invalidWidget();
          refs.push({
            plugin: attrs.plugin,
            resource: attrs.resource,
            result: attrs.result,
          });
        }
      }
    } else if ("children" in node)
      for (const child of node.children) walk(child);
  }
  walk(fromMarkdown(body));
  return refs;
}
export async function bindPluginWidgetResults(
  ctx: CommandContext,
  post: Thread,
  verifiedDeviceRunId?: string,
) {
  if (post.agentPostKind !== "answer") return;
  const refs = widgetBlocks(post.body);
  if (!refs.length) return;
  const run = verifiedDeviceRunId
    ? (
        await ctx.db
          .select()
          .from(pluginRuns)
          .where(
            and(
              eq(pluginRuns.id, verifiedDeviceRunId),
              eq(pluginRuns.memberId, ctx.actor.memberId),
              eq(pluginRuns.workspaceId, ctx.actor.workspaceId),
            ),
          )
      )[0]
    : ctx.actor.runId
      ? (await currentRun(ctx)).run
      : null;
  if (!run) throw invalidWidget();
  if (
    post.id !== run.answerId ||
    post.parentThreadId !== (run.parentThreadId ?? run.threadId) ||
    post.authorId !== run.memberId
  )
    throw invalidWidget();
  for (const ref of refs) {
    const [saved] = await ctx.db
      .select()
      .from(pluginToolResults)
      .where(
        and(
          eq(pluginToolResults.id, ref.result),
          eq(pluginToolResults.runId, run.id),
          eq(pluginToolResults.resource, ref.resource),
        ),
      )
      .for("update");
    if (
      !saved ||
      (saved.postId !== null && saved.postId !== post.id) ||
      (!saved.postId && unboundDeadline(saved.createdAt) <= Date.now())
    )
      throw invalidWidget();
    if (saved.pluginName !== ref.plugin) throw invalidWidget();
    if (!saved.postId)
      await ctx.db
        .update(pluginToolResults)
        .set({ postId: post.id })
        .where(eq(pluginToolResults.id, saved.id));
  }
}
export async function removePluginWidgetResults(
  ctx: CommandContext,
  postId: string,
) {
  await ctx.db
    .delete(pluginToolResults)
    .where(eq(pluginToolResults.postId, postId));
}
export async function loadWidget(
  ctx: CommandContext,
  ref: Lookup,
  outer?: { threadId?: string; channelId?: string; file: boolean },
) {
  if (!z.uuid().safeParse(ref.result).success) throw missing();
  const [found] = await ctx.db
    .select({ saved: pluginToolResults, run: pluginRuns })
    .from(pluginToolResults)
    .innerJoin(pluginRuns, eq(pluginRuns.id, pluginToolResults.runId))
    .where(
      and(
        eq(pluginToolResults.id, ref.result),
        eq(pluginRuns.workspaceId, ctx.actor.workspaceId),
        eq(pluginToolResults.resource, ref.resource),
      ),
    );
  if (!found) throw missing();
  const { saved, run } = found;
  if (saved.postId) {
    const post = await findThread(ctx, saved.postId);
    if (!post || post.deletedAt) throw missing();
    const access = delegatedRead(ctx);
    await access?.require(post.id);
    access?.record(post.id, post.body);
  } else if (
    run.memberId !== ctx.actor.memberId ||
    unboundDeadline(saved.createdAt) <= Date.now()
  )
    throw missing();
  if (outer) await scopedPost(ctx, outer, saved.postId ?? run.threadId);
  const p = await installation(ctx, saved.pluginId);
  if (!p.enabled || p.name !== ref.plugin) throw missing();
  const r = await releaseInfo(ctx, p);
  const agent = await actingAgentName(ctx);
  const who = { id: ctx.actor.memberId, ...(agent && { agent }) };
  try {
    const ui = await withInstalledClient(ctx, p, r, (server) =>
      server.ui(saved.resource, who),
    );
    return { saved, p, r, ...ui };
  } catch {
    throw missing();
  }
}
export async function getWidgetResult(
  ctx: CommandContext,
  ref: Lookup,
  scope?: Parameters<typeof loadWidget>[2],
) {
  const { saved } = await loadWidget(ctx, ref, scope);
  const { _meta: _, ...result } = saved.result;
  return { id: saved.id, input: saved.input, result };
}
async function outerScope(
  registry: Registry,
  ctx: CommandContext,
  parentId?: string,
) {
  if (!parentId) return undefined;
  const { t } = await verifiedView(registry, ctx, parentId);
  return { threadId: t.threadId, channelId: t.channelId, file: !!t.file };
}
export async function readWidget(
  registry: Registry,
  ctx: CommandContext,
  ref: Lookup & { parentViewId?: string },
) {
  try {
    return await getWidgetResult(
      ctx,
      ref,
      await outerScope(registry, ctx, ref.parentViewId),
    );
  } catch {
    throw missing();
  }
}
export async function openWidget(
  registry: Registry,
  ctx: CommandContext,
  ref: Lookup & { parentViewId?: string },
) {
  try {
    // The host delivers this response only to the recorded resource in its own frame.
    if (ref.parentViewId) await verifiedView(registry, ctx, ref.parentViewId);
    const { saved, p, r, resource, csp } = await loadWidget(ctx, ref);
    return {
      id: saved.id,
      pluginId: p.id,
      releaseId: r.id,
      input: saved.input,
      result: saved.result,
      ...(saved.postId === null
        ? {
            unboundExpiresAt: new Date(
              unboundDeadline(saved.createdAt),
            ).toISOString(),
          }
        : {}),
      resource,
      csp,
    };
  } catch {
    throw missing();
  }
}
