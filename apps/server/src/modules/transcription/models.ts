import { createHash } from "node:crypto";
import type { Transaction } from "@work-system/db";
import { members, modelUsage, session } from "@work-system/db/schema/account";
import {
  threads,
  transcriptBatches,
  transcriptPersonalGrants,
  transcriptPosts,
} from "@work-system/db/schema/conversations";
import {
  composeTranscript,
  organizerBatchStart,
} from "@work-system/protocol/transcription-organizer";
import {
  type TranscriptionModel,
  type TranscriptionResult,
  transcriptionResult,
} from "@work-system/protocol/transcriptions";
import { and, eq, gt, gte, isNull, lt, lte, or, sql } from "drizzle-orm";
import { context } from "../../context.ts";
import { type CommandContext, CommandError } from "../../registry.ts";
import { decrypt, encrypt } from "../../sealed-value.ts";
import { authSecret } from "../../secret-key.ts";
import {
  admitPersonalTranscription,
  callWorkspaceModel,
  recordTranscriptionUsage,
  transcriptionOptions,
  transcriptionRegistration,
} from "../account/model.ts";
import { currentRequest, requests } from "../account/request.ts";
import { denied, missing, requireChannel } from "../conversations/access.ts";
import { personalSession } from "../conversations/transcript-views.ts";

type Post = typeof transcriptPosts.$inferSelect;
type Target = Pick<Post, "aiModelId" | "modelId">;
const sameModel = (a: Target, b: Target) =>
  a.aiModelId === b.aiModelId && a.modelId === b.modelId;

function unavailable(): never {
  throw new CommandError(
    "model_unavailable",
    "The selected transcription model is unavailable.",
    409,
  );
}
function stale(): never {
  throw new CommandError(
    "conflict",
    "This recording is no longer processing.",
    409,
  );
}
function needsModel(): never {
  throw new CommandError(
    "conflict",
    "Organize the recognized speech with the selected model before posting.",
    409,
  );
}

export async function checkModelSession(ctx: CommandContext) {
  const sessionId = requests.getStore()?.sessionId;
  if (!personalSession(ctx) || !sessionId) denied();
  const [active] = await ctx.db
    .select({ id: members.id })
    .from(members)
    .innerJoin(session, eq(session.userId, members.id))
    .where(
      and(
        eq(members.id, ctx.actor.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
        eq(session.id, sessionId),
        gt(session.expiresAt, new Date()),
      ),
    );
  if (!active) missing();
}

export async function selectRecordingModel(
  ctx: CommandContext,
  model: TranscriptionModel,
  isPrivate: boolean,
) {
  const allowPrivate =
    model.scope === "workspace" && model.allowPrivate === true;
  if (isPrivate && model.scope === "workspace" && !allowPrivate)
    throw new CommandError(
      "confirmation_required",
      "Allow the workspace model for this private recording first.",
      409,
    );
  const options = await transcriptionOptions(ctx, model.scope);
  const target =
    model.scope === "workspace"
      ? options.workspace
      : options.personal.find((entry) => sameModel(entry, model));
  if (!target) unavailable();
  return {
    modelScope: model.scope,
    aiModelId: target.aiModelId,
    modelId: target.modelId,
    allowPrivate,
  };
}

export async function validateChoice(ctx: CommandContext, post: Post) {
  if (post.modelScope === "workspace" && post.isPrivate && !post.allowPrivate)
    denied("Allow the workspace model for this private recording first.");
  await transcriptionRegistration(ctx, post);
}

// Do not hold a thread or channel lock over inference. A device can still
// report progress, lose access or remove the recording while the model runs.
async function activeRecording(
  ctx: CommandContext,
  rootId: string,
  scope: Post["modelScope"],
  attempt?: number,
  replay = false,
) {
  await checkModelSession(ctx);
  const [row] = await ctx.db
    .select({ post: transcriptPosts, channelId: threads.channelId })
    .from(threads)
    .innerJoin(transcriptPosts, eq(transcriptPosts.rootId, threads.id))
    .where(
      and(
        eq(threads.id, rootId),
        eq(threads.rootId, rootId),
        isNull(threads.parentThreadId),
        isNull(threads.deletedAt),
        eq(threads.authorId, ctx.actor.memberId),
        eq(threads.isPrivate, transcriptPosts.isPrivate),
      ),
    );
  if (!row) missing();
  const { post } = row;
  const channel = await requireChannel(ctx, row.channelId, true);
  if (channel.type !== "project" && channel.type !== "workspace") missing();
  if (post.modelScope !== scope)
    denied("Use the model selected for this recording.");
  if (
    (!replay && (post.status === "ready" || post.status === "failed")) ||
    (attempt !== undefined && post.attempt !== attempt)
  )
    stale();
  await validateChoice(ctx, post);
  return post;
}

type PersonalCall = Target & { rootId: string; callId: string };

function personalBinding(
  ctx: CommandContext,
  input: PersonalCall,
  attempt: number,
) {
  return digest(
    JSON.stringify([
      ctx.actor.workspaceId,
      ctx.actor.memberId,
      currentRequest().sessionId,
      input.rootId,
      input.aiModelId,
      input.modelId,
      attempt,
      input.callId.toLowerCase(),
    ]),
  );
}

export async function checkPersonal(ctx: CommandContext, input: PersonalCall) {
  const post = await activeRecording(ctx, input.rootId, "personal");
  if (!sameModel(post, input)) denied("Use the selected personal model.");
  if (post.personalPending)
    throw new CommandError(
      "conflict",
      "A personal model call is pending.",
      409,
    );
  await admitPersonalTranscription(ctx, post);
  const binding = personalBinding(ctx, input, post.attempt);
  const [grant] = await ctx.db
    .insert(transcriptPersonalGrants)
    .values({
      callId: input.callId,
      rootId: post.rootId,
      attempt: post.attempt,
      binding,
    })
    .onConflictDoNothing()
    .returning({ id: transcriptPersonalGrants.callId });
  if (!grant)
    throw new CommandError(
      "conflict",
      "This model call ID was already used.",
      409,
    );
  const [granted] = await ctx.db
    .update(transcriptPosts)
    .set({ personalPending: binding })
    .where(
      and(
        eq(transcriptPosts.rootId, post.rootId),
        isNull(transcriptPosts.personalPending),
        eq(transcriptPosts.attempt, post.attempt),
        sql`${transcriptPosts.status} not in ('ready','failed')`,
      ),
    )
    .returning({ id: transcriptPosts.rootId });
  if (!granted) stale();
  return { allowed: true as const };
}

export async function personalUsage(
  ctx: CommandContext,
  input: PersonalCall & {
    inputTokens: number | null;
    outputTokens: number | null;
  },
) {
  const post = await activeRecording(
    ctx,
    input.rootId,
    "personal",
    undefined,
    true,
  );
  if (!sameModel(post, input)) denied("Use the selected personal model.");
  const [grant] = await ctx.db
    .select()
    .from(transcriptPersonalGrants)
    .where(
      and(
        eq(transcriptPersonalGrants.callId, input.callId),
        eq(transcriptPersonalGrants.rootId, post.rootId),
      ),
    );
  if (!grant || grant.binding !== personalBinding(ctx, input, grant.attempt))
    needsModel();
  // A retry can arrive after the limit was crossed, completion or a new
  // preflight. Match the entire original receipt without consuming a permit.
  const [previous] = await ctx.db
    .select()
    .from(modelUsage)
    .where(
      and(
        eq(modelUsage.id, input.callId),
        eq(modelUsage.personalOwnerId, ctx.actor.memberId),
        eq(modelUsage.memberId, ctx.actor.memberId),
        eq(modelUsage.purpose, "transcription"),
        eq(modelUsage.targetId, post.rootId),
        eq(modelUsage.aiModelId, post.aiModelId),
        eq(modelUsage.modelId, post.modelId),
      ),
    );
  if (previous) {
    if (
      previous.inputTokens !== input.inputTokens ||
      previous.outputTokens !== input.outputTokens
    )
      throw new CommandError(
        "conflict",
        "The model call was already recorded.",
        409,
      );
    return { allowed: true as const };
  }
  if (grant.attempt !== post.attempt) stale();
  const [consumed] = await ctx.db
    .update(transcriptPosts)
    .set({
      personalPending: null,
      personalCalls: sql`${transcriptPosts.personalCalls} + 1`,
    })
    .where(
      and(
        eq(transcriptPosts.rootId, post.rootId),
        eq(transcriptPosts.personalPending, grant.binding),
        eq(transcriptPosts.attempt, post.attempt),
        sql`${transcriptPosts.status} not in ('ready','failed')`,
      ),
    )
    .returning({ id: transcriptPosts.rootId });
  if (!consumed) needsModel();
  await recordTranscriptionUsage(ctx, post, input);
  return { allowed: true as const };
}

const digest = (prompt: string) =>
  createHash("sha256").update(prompt).digest("hex");

// The same authorized recorder may resume after reconnecting. The attempt
// counter guards in-flight writes, while this binding survives a Retry.
function batchKey(ctx: CommandContext, post: Post, prompt: string) {
  return digest(
    JSON.stringify([
      ctx.actor.workspaceId,
      ctx.actor.memberId,
      post.rootId,
      post.isPrivate,
      post.allowPrivate,
      post.modelScope,
      post.aiModelId,
      post.modelId,
      prompt,
    ]),
  );
}

const live = () => gt(transcriptBatches.expiresAt, sql`clock_timestamp()`);

async function currentAttempt(db: Transaction, post: Post) {
  const [current] = await db
    .select({ id: transcriptPosts.rootId })
    .from(transcriptPosts)
    .where(
      and(
        eq(transcriptPosts.rootId, post.rootId),
        eq(transcriptPosts.attempt, post.attempt),
        sql`${transcriptPosts.status} not in ('ready','failed')`,
      ),
    )
    .for("share");
  if (!current) stale();
}

// A canonical request for a later turn acknowledges the preceding windows.
// Commit the acknowledgement before inference so an error in this call
// cannot roll back the prefix. Two attempts at the same offset are one unit.
async function beginWindow(db: Transaction, post: Post, start: number) {
  await currentAttempt(db, post);
  const root = eq(transcriptBatches.rootId, post.rootId);
  await db.delete(transcriptBatches).where(
    and(
      root,
      or(
        lte(transcriptBatches.expiresAt, sql`statement_timestamp()`),
        // A miss inside an older prefix invalidates its dependent suffix.
        and(
          eq(transcriptBatches.confirmed, true),
          gte(transcriptBatches.startTurn, start),
        ),
      ),
    ),
  );
  const current = await db
    .select({ key: transcriptBatches.promptHash })
    .from(transcriptBatches)
    .where(and(root, eq(transcriptBatches.startTurn, start)))
    .limit(2);
  // The canonical composer can issue only an initial and one repair prompt
  // per turn offset. Do not let arbitrary variants grow a recording's ledger.
  if (current.length >= 2) needsModel();
  if (start > 0)
    await db
      .update(transcriptBatches)
      .set({ confirmed: true })
      .where(
        and(
          root,
          eq(transcriptBatches.confirmed, false),
          lt(transcriptBatches.startTurn, start),
        ),
      );
  return current[0]?.key;
}

export async function organizeBatch(
  ctx: CommandContext,
  rootId: string,
  prompt: string,
) {
  let start: number;
  try {
    // This validates the entire canonical request, including retry wording.
    start = organizerBatchStart(prompt);
  } catch {
    throw new CommandError(
      "invalid_input",
      "Use a valid batch of recognized speech.",
    );
  }
  const post = await activeRecording(ctx, rootId, "workspace");
  const promptHash = batchKey(ctx, post, prompt);
  // Wait for identical retries, but a different overlapping request cannot
  // acknowledge an answer that was still in flight when the request arrived.
  const lock = sql`hashtextextended(${"transcription-model:" + promptHash}, 0)`;
  const [turn] = await ctx.db.execute<{ immediate: boolean }>(
    sql`select pg_try_advisory_xact_lock(${lock}) as immediate`,
  );
  if (!turn?.immediate)
    await ctx.db.execute(sql`select pg_advisory_xact_lock(${lock})`);
  const [window] = await ctx.db.execute<{ acquired: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${"transcription-window:" + rootId}, 0)) as acquired`,
  );
  if (!window?.acquired)
    throw new CommandError(
      "model_busy",
      "A recording batch is still processing.",
      409,
    );
  const secret = await authSecret();
  const exact = and(
    eq(transcriptBatches.rootId, rootId),
    eq(transcriptBatches.promptHash, promptHash),
    eq(transcriptBatches.startTurn, start),
    live(),
  );
  // A queued duplicate or an observed hit must never silently rebill if
  // cleanup wins while we are waiting for a lock or checking permissions.
  const [hit] = await ctx.db
    .select({ id: transcriptBatches.rootId })
    .from(transcriptBatches)
    .where(exact);
  if (hit || !turn?.immediate) {
    await currentAttempt(ctx.db, post);
    await activeRecording(ctx, rootId, "workspace", post.attempt);
    const [cached] = await ctx.db
      .select({ reply: transcriptBatches.sealedReply })
      .from(transcriptBatches)
      .where(exact)
      .for("share", { skipLocked: true });
    if (!cached) needsModel();
    return { text: decrypt(cached.reply, secret, "transcription-receipt") };
  }
  const previous = await (ctx.commitNow
    ? ctx.commitNow((db) => beginWindow(db, post, start))
    : beginWindow(ctx.db, post, start));

  // Provider usage commits even if a subsequent permission check prevents
  // delivery. Recheck immediately before dispatch after provider admission.
  const run = async (db: Transaction) => {
    const caller = context(db, ctx.actor);
    return callWorkspaceModel(caller, {
      purpose: "transcription",
      targetId: rootId,
      id: post.aiModelId,
      expectedDefault: { aiModelId: post.aiModelId, modelId: post.modelId },
      signal: AbortSignal.timeout(90_000),
      prompt: async () => {
        await activeRecording(caller, rootId, "workspace", post.attempt);
        return prompt;
      },
    });
  };
  const text = await (ctx.commitNow ? ctx.commitNow(run) : run(ctx.db));
  if (!text.trim() || text.length > 24_576 || text.includes("\0"))
    unavailable();
  await activeRecording(ctx, rootId, "workspace", post.attempt);
  await currentAttempt(ctx.db, post);
  // A second canonical prompt for this window means the first answer was
  // rejected. Keep only its key and a sealed empty retry marker. This lets
  // the composer request the exact repair again without replaying bad text.
  if (previous)
    await ctx.db
      .update(transcriptBatches)
      .set({ sealedReply: encrypt("", secret, "transcription-receipt") })
      .where(
        and(
          eq(transcriptBatches.rootId, rootId),
          eq(transcriptBatches.promptHash, previous),
        ),
      );
  await ctx.db.insert(transcriptBatches).values({
    rootId,
    promptHash,
    startTurn: start,
    expiresAt: sql`statement_timestamp() + interval '24 hours'`,
    sealedReply: encrypt(text, secret, "transcription-receipt"),
  });
  return { text };
}

export async function retainPrefix(db: Transaction, rootId: string) {
  await db
    .delete(transcriptBatches)
    .where(
      and(
        eq(transcriptBatches.rootId, rootId),
        or(
          eq(transcriptBatches.confirmed, false),
          lte(transcriptBatches.expiresAt, sql`statement_timestamp()`),
        ),
      ),
    );
}

// An authorized call alone is not evidence that a workspace result used it.
// Rebuild every prompt and the complete result using only this root's replies.
// This also verifies recurring topics, each edit and each proposed voice.
export async function verifyOrganization(
  ctx: CommandContext,
  post: Post,
  result: TranscriptionResult,
) {
  await checkModelSession(ctx);
  await validateChoice(ctx, post);
  if (post.modelScope === "personal") {
    if (post.personalCalls < 1 || post.personalPending) needsModel();
    return;
  }
  // Bound the number of sealed values in memory even for a large or
  // adversarial receipt. Rebuild each request in the composer's own order.
  const replies = new Map<string, { reply: string; confirmed: boolean }>();
  const used = new Set<string>();
  let finalCall = false;
  const secret = await authSecret();
  try {
    const turns = result.turns.map(
      ({ speaker, originalSpeaker, startMs, endMs, text, uncertain }) => ({
        speaker: originalSpeaker ?? speaker,
        startMs,
        endMs,
        text,
        ...(uncertain !== undefined && { uncertain }),
      }),
    );
    const verified = await composeTranscript({ turns }, async (prompt) => {
      const key = batchKey(ctx, post, prompt);
      if (!replies.has(key)) {
        const start = organizerBatchStart(prompt);
        const window = await ctx.db
          .select({
            key: transcriptBatches.promptHash,
            reply: transcriptBatches.sealedReply,
            confirmed: transcriptBatches.confirmed,
          })
          .from(transcriptBatches)
          .where(
            and(
              eq(transcriptBatches.rootId, post.rootId),
              gte(transcriptBatches.startTurn, start),
              live(),
            ),
          )
          .orderBy(transcriptBatches.startTurn)
          .limit(32);
        replies.clear();
        for (const entry of window) replies.set(entry.key, entry);
      }
      const receipt = replies.get(key);
      if (!receipt) needsModel();
      // A prefix from an earlier failed attempt cannot by itself authorize
      // publishing a truncated meeting.
      used.add(key);
      finalCall = !receipt.confirmed;
      return decrypt(receipt.reply, secret, "transcription-receipt");
    });
    if (
      !finalCall ||
      JSON.stringify(transcriptionResult.parse(verified)) !==
        JSON.stringify(result)
    )
      needsModel();
  } catch {
    needsModel();
  }
  // Consume at the end of the publication transaction. Evaluate the
  // database clock after DELETE has waited for every row. A missing or
  // expired proof rolls back publication, including its queued event.
  return async () => {
    const [proof] = await ctx.db.execute<{ valid: boolean }>(sql`
      with consumed as (
        delete from ${transcriptBatches}
        where ${transcriptBatches.rootId} = ${post.rootId}
        returning ${transcriptBatches.promptHash} as key, ${transcriptBatches.expiresAt} as expiry
      )
      select count(*) = ${used.size} and min(expiry) > clock_timestamp() as valid
      from consumed where key = any(${sql.param([...used])}::text[])
    `);
    if (!proof?.valid) needsModel();
  };
}
