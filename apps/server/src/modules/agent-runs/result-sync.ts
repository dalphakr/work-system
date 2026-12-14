import { createHmac } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Transaction } from "@work-system/db";
import {
  events,
  members,
  session,
  workspaces,
} from "@work-system/db/schema/account";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import {
  pluginRuns,
  pluginToolCatalogs,
  pluginToolResults,
  runResultSync,
} from "@work-system/db/schema/plugins";
import {
  agentRunCommands,
  resultBodyUpdate,
} from "@work-system/protocol/agent-runs";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import { pluginCommands } from "@work-system/protocol/plugins";
import { and, eq, gt, not, sql } from "drizzle-orm";
import type { z } from "zod";
import { context } from "../../context.ts";
import { type CommandContext, CommandError } from "../../registry.ts";
import { deriveSecretKey } from "../../secret-key.ts";
import { hash } from "../account/auth.ts";
import { currentRequest } from "../account/request.ts";
import { requireThread, type Thread } from "../conversations/access.ts";
import { expiredUnboundResult } from "../plugins/result-expiry.ts";
import { confirmedCatalogTools } from "../plugins/tool-catalog.ts";
import { createResult, widgetBlocks } from "../plugins/widget-results.ts";
import { matchesDevice } from "./device.ts";
import { ack, emit } from "./run-events.ts";
import { writeAnswer } from "./write-answer.ts";

type Run = typeof agentRuns.$inferSelect;
type Grant = typeof runResultSync.$inferSelect;
type Update = z.output<typeof agentRunCommands.update.input>;
const denied = () =>
  new CommandError(
    "forbidden",
    "The result sync grant does not allow this request.",
    403,
  );
const invalid = () =>
  new CommandError("invalid_input", "Cannot verify this tool result.");
const lifetime = 5 * 60_000;

async function registered(ctx: CommandContext, run: Run) {
  const [link] = await ctx.db
    .select({
      plugin: pluginRuns,
      catalogId: pluginToolCatalogs.id,
      deviceId: pluginToolCatalogs.deviceId,
    })
    .from(pluginRuns)
    .innerJoin(
      pluginToolCatalogs,
      and(
        eq(pluginRuns.toolCatalogId, pluginToolCatalogs.id),
        eq(pluginToolCatalogs.memberId, ctx.actor.memberId),
        eq(pluginToolCatalogs.workspaceId, ctx.actor.workspaceId),
      ),
    )
    .where(
      and(
        eq(pluginRuns.id, run.id),
        eq(pluginRuns.retired, false),
        eq(pluginRuns.answerId, run.answerId),
        eq(pluginRuns.memberId, ctx.actor.memberId),
        eq(pluginRuns.workspaceId, ctx.actor.workspaceId),
      ),
    );
  if (
    !link ||
    run.retired ||
    !run.finishedAt ||
    run.ownerId !== ctx.actor.memberId ||
    run.workspaceId !== ctx.actor.workspaceId ||
    link.plugin.threadId !== run.threadId ||
    link.plugin.parentThreadId !== run.parentThreadId
  )
    throw denied();
  const root = await requireThread(ctx, run.threadId);
  if (root.deletedAt || root.authorId !== run.ownerId) throw denied();
  if (
    run.parentThreadId &&
    (await requireThread(ctx, run.parentThreadId)).deletedAt
  )
    throw denied();
  return link;
}
async function stale(ctx: CommandContext, answer: Thread, grant: Grant) {
  if (grant.baseBodyHash !== hash(answer.body)) return true;
  const [edit] = await ctx.db
    .select({ seq: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.workspaceId, ctx.actor.workspaceId),
        gt(events.sequence, grant.baseSequence),
        eq(events.type, "thread.updated"),
        sql`${events.payload}->>'threadId' = ${answer.id}`,
      ),
    )
    .limit(1);
  return !!edit;
}
function current(answer: Thread) {
  return { currentAnswer: { id: answer.id, body: answer.body } };
}
export async function issueResultSync(
  ctx: CommandContext,
  run: Run,
  i: Update,
  first: boolean,
) {
  const proof = i.catalog;
  if (
    !proof ||
    !i.pendingResults ||
    !i.pendingUpdateSeq ||
    i.state !== run.state
  )
    throw denied();
  const link = await registered(ctx, run);
  if (
    proof.toolCatalogId !== link.catalogId ||
    proof.deviceId !== link.deviceId ||
    !matchesDevice(link.deviceId, proof.deviceKey)
  )
    throw denied();
  const answer = await requireThread(ctx, run.answerId, "author");
  const results = [...i.pendingResults].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  if (new Set(results.map((r) => r.id)).size !== results.length)
    throw invalid();
  const where = eq(runResultSync.runId, run.id);
  const [saved] = await ctx.db
    .select()
    .from(runResultSync)
    .where(where)
    .for("update");
  if (saved) {
    if (
      saved.terminalSeq !== i.updateSeq ||
      saved.pendingSeq !== i.pendingUpdateSeq ||
      !isDeepStrictEqual(saved.results, results)
    )
      throw denied();
    if (run.updateSeq === saved.pendingSeq || (await stale(ctx, answer, saved)))
      return current(answer);
  } else if (!first) throw denied();
  const { sessionId, secret } = currentRequest();
  const expiresAt =
    saved?.sessionId === sessionId && saved.expiresAt.getTime() > Date.now()
      ? saved.expiresAt
      : new Date(Date.now() + lifetime);
  const token =
    "wsrs_" +
    createHmac("sha256", deriveSecretKey(secret, "agent-result-sync"))
      .update(
        JSON.stringify([
          "result-sync",
          run.id,
          sessionId,
          expiresAt.toISOString(),
        ]),
      )
      .digest("base64url");
  const credential = { sessionId, tokenHash: hash(token), expiresAt };
  if (saved) await ctx.db.update(runResultSync).set(credential).where(where);
  else {
    const [workspace] = await ctx.db
      .select({ sequence: workspaces.sequence })
      .from(workspaces)
      .where(eq(workspaces.id, run.workspaceId));
    if (!workspace) throw denied();
    await ctx.db.insert(runResultSync).values({
      runId: run.id,
      terminalSeq: i.updateSeq,
      pendingSeq: i.pendingUpdateSeq,
      results,
      baseSequence: workspace.sequence,
      baseBodyHash: hash(answer.body),
      ...credential,
    });
  }
  return {
    resultSyncToken: token,
    resultSyncExpiresAt: expiresAt.toISOString(),
  };
}

function grantQuery(db: Transaction, tokenHash: string) {
  return db
    .select({
      registration: runResultSync,
      answerId: pluginRuns.answerId,
      memberId: members.id,
      workspaceId: members.workspaceId,
      role: members.role,
    })
    .from(runResultSync)
    .innerJoin(pluginRuns, eq(pluginRuns.id, runResultSync.runId))
    .innerJoin(session, eq(runResultSync.sessionId, session.id))
    .innerJoin(
      members,
      and(
        eq(members.id, session.userId),
        eq(members.id, pluginRuns.memberId),
        eq(members.workspaceId, pluginRuns.workspaceId),
      ),
    )
    .where(
      and(
        eq(runResultSync.tokenHash, tokenHash),
        gt(runResultSync.expiresAt, new Date()),
        gt(session.expiresAt, new Date()),
        eq(members.active, true),
      ),
    );
}

export async function dispatchResultSync(
  db: Transaction,
  token: string,
  name: string,
  input: unknown,
) {
  const create = name === pluginCommands.createResult.name;
  if (!create && name !== agentRunCommands.update.name) throw denied();
  const tokenHash = hash(token);
  const [owner] = await grantQuery(db, tokenHash);
  if (!owner) throw denied();
  const ctx = context(db, {
    memberId: owner.memberId,
    role: owner.role,
    workspaceId: owner.workspaceId,
  });
  const answer = await requireThread(ctx, owner.answerId, "author");
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.id, owner.registration.runId))
    .for("update");
  if (
    !run ||
    answer.agentPostKind !== "answer" ||
    answer.parentThreadId !== (run.parentThreadId ?? run.threadId)
  )
    throw denied();
  const link = await registered(ctx, run);
  // Rotation, logout, expiry and account revocation can happen while waiting for the answer lock.
  const [active] = await grantQuery(db, tokenHash).for("share");
  if (!active || active.role !== owner.role) throw denied();
  const { registration } = active;
  const proof = { toolCatalogId: link.catalogId, deviceId: link.deviceId };
  async function verifyTool(pluginId: string, toolName: string) {
    const tool = link.plugin.tools.find(
      (t) => t.pluginId === pluginId && t.toolName === toolName,
    );
    if (!tool?.resource) throw invalid();
    try {
      await confirmedCatalogTools(ctx, proof, [tool]);
    } catch (e) {
      if (e instanceof CommandError && e.code === "not_found") throw invalid();
      throw e;
    }
  }
  if (create) {
    const parsed = pluginCommands.createResult.input.safeParse(input);
    if (!parsed.success || !isDeepStrictEqual(input, parsed.data))
      throw denied();
    const i = parsed.data;
    const allowed = registration.results.find((r) => r.id === i.id);
    if (
      !allowed ||
      allowed.pluginId !== i.pluginId ||
      allowed.toolName !== i.toolName
    )
      throw denied();
    let digest: string;
    try {
      digest = hash(canonicalJson([i.input, i.result]));
    } catch {
      throw invalid();
    }
    if (digest !== allowed.payloadHash) throw denied();
    if (await stale(ctx, answer, registration))
      throw new CommandError(
        "conflict",
        "The answer was edited. Resume on the original device.",
        409,
      );
    await verifyTool(i.pluginId, i.toolName);
    if (registration.recordedIds.includes(i.id)) {
      const [row] = await db
        .select({ id: pluginToolResults.id })
        .from(pluginToolResults)
        .where(
          and(
            eq(pluginToolResults.id, i.id),
            eq(pluginToolResults.runId, run.id),
            not(expiredUnboundResult()),
          ),
        );
      if (!row) throw invalid();
      return row;
    }
    if (run.updateSeq === registration.pendingSeq) throw denied();
    const recorded = await createResult(
      {
        ...ctx,
        actor: { ...ctx.actor, agentId: link.plugin.agentId, runId: run.id },
      },
      i,
    );
    await db
      .update(runResultSync)
      .set({ recordedIds: [...registration.recordedIds, recorded.id] })
      .where(eq(runResultSync.runId, run.id));
    return recorded;
  }
  const body = resultBodyUpdate.safeParse(input);
  if (!body.success || body.data.runId !== run.id) throw denied();
  if (body.data.updateSeq <= run.updateSeq)
    return { ...ack(run), ...current(answer) };
  if (body.data.updateSeq !== registration.pendingSeq) throw denied();
  if (await stale(ctx, answer, registration))
    return { ...ack(run), ...current(answer) };
  if (run.updateSeq !== registration.terminalSeq) throw denied();
  for (const ref of widgetBlocks(body.data.body)) {
    const item = registration.results.find((r) => r.id === ref.result);
    if (item) await verifyTool(item.pluginId, item.toolName);
  }
  await writeAnswer(ctx, run, registration.pendingSeq, body.data.body);
  const [next] = await db
    .update(agentRuns)
    .set({ updateSeq: registration.pendingSeq, cursor: run.cursor + 1 })
    .where(eq(agentRuns.id, run.id))
    .returning();
  if (!next) throw denied();
  await emit(ctx, next);
  const [workspace] = await db
    .select({ sequence: workspaces.sequence })
    .from(workspaces)
    .where(eq(workspaces.id, run.workspaceId));
  if (!workspace) throw denied();
  await db
    .update(runResultSync)
    .set({
      baseSequence: workspace.sequence,
      baseBodyHash: hash(body.data.body),
    })
    .where(eq(runResultSync.runId, run.id));
  return ack(next);
}
