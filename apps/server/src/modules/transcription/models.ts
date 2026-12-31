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
  parseOrganizerPrompt,
} from "@work-system/protocol/transcription-organizer";
import {
  type TranscriptionModel,
  type TranscriptionResult,
  transcriptionResult,
} from "@work-system/protocol/transcriptions";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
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

export async function organizeBatch(
  ctx: CommandContext,
  rootId: string,
  batch: string,
) {
  let prompt: string;
  try {
    prompt = parseOrganizerPrompt(batch);
    if (prompt !== batch) throw new Error();
  } catch {
    throw new CommandError(
      "invalid_input",
      "Use a valid batch of recognized speech.",
    );
  }
  // Serialize only identical submissions. This lock is unrelated to receipt
  // progress, speaker changes, deletion or the watchdog.
  const promptHash = digest(prompt);
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${"transcription-model:" + rootId + ":" + promptHash}, 0))`,
  );
  const post = await activeRecording(ctx, rootId, "workspace");
  const [cached] = await ctx.db
    .select({ reply: transcriptBatches.sealedReply })
    .from(transcriptBatches)
    .where(
      and(
        eq(transcriptBatches.rootId, rootId),
        eq(transcriptBatches.promptHash, promptHash),
      ),
    );
  const secret = await authSecret();
  if (cached)
    return { text: decrypt(cached.reply, secret, "transcription-receipt") };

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
  const [current] = await ctx.db
    .select({ id: transcriptPosts.rootId })
    .from(transcriptPosts)
    .where(
      and(
        eq(transcriptPosts.rootId, rootId),
        eq(transcriptPosts.attempt, post.attempt),
        sql`${transcriptPosts.status} not in ('ready','failed')`,
      ),
    )
    .for("share");
  if (!current) stale();
  await ctx.db.insert(transcriptBatches).values({
    rootId,
    promptHash,
    sealedReply: encrypt(text, secret, "transcription-receipt"),
  });
  return { text };
}

export async function clearBatches(ctx: CommandContext, rootId: string) {
  await ctx.db
    .delete(transcriptBatches)
    .where(eq(transcriptBatches.rootId, rootId));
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
  const batches = await ctx.db
    .select()
    .from(transcriptBatches)
    .where(eq(transcriptBatches.rootId, post.rootId));
  if (!batches.length) needsModel();
  const replies = new Map(batches.map((b) => [b.promptHash, b.sealedReply]));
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
      const sealed = replies.get(digest(prompt));
      if (!sealed) needsModel();
      return decrypt(sealed, secret, "transcription-receipt");
    });
    if (
      JSON.stringify(transcriptionResult.parse(verified)) !==
      JSON.stringify(result)
    )
      needsModel();
  } catch {
    needsModel();
  }
  await clearBatches(ctx, post.rootId);
}
