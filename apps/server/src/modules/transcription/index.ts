import { threads, transcriptPosts } from "@work-system/db/schema/conversations";
import {
  transcriptionCommands as commands,
  type TranscriptionStatus,
} from "@work-system/protocol/transcriptions";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { transcriptionOptions } from "../account/model.ts";
import { denied, missing, requireChannel } from "../conversations/access.ts";
import {
  personalSession,
  recordingStatus,
} from "../conversations/transcript-views.ts";
import {
  completeTranscriptionPost,
  createTranscriptionPost,
  registerTranscriptPosts,
  setTranscriptionStatus,
} from "../conversations/transcription.ts";
import {
  checkModelSession,
  checkPersonal,
  organizeBatch,
  personalUsage,
  retainPrefix,
} from "./models.ts";
import { registerPairing } from "./pairing.ts";

const failure = {
  unavailable: "The speech model isn't available on the recording device.",
  empty: "No speech was detected in this recording.",
  interrupted: "Transcription was interrupted on the recording device.",
  storage: "There isn't enough space on the recording device.",
  processing: "The recording device couldn't finish the transcription.",
  model: "The selected model couldn't organize this conversation. Try again.",
};

function checkAccount(
  ctx: CommandContext,
  expected?: { workspaceId: string; memberId: string },
) {
  if (
    !personalSession(ctx) ||
    (expected &&
      (ctx.actor.workspaceId !== expected.workspaceId ||
        ctx.actor.memberId !== expected.memberId))
  ) {
    denied("Continue with the account that started this transcription.");
  }
}

async function checkChannel(ctx: CommandContext, channelId: string) {
  const channel = await requireChannel(ctx, channelId, true);
  if (channel.type !== "workspace" && channel.type !== "project")
    denied("Choose a channel for this transcription.");
  return channel;
}

// All mutations serialize on the same root, including duplicate stops from a
// reconnected device. Never recreate a deleted thread on a delayed completion.
async function progress(
  ctx: CommandContext,
  rootId: string,
  requireModel = false,
) {
  const [row] = await ctx.db
    .select({
      status: transcriptPosts.status,
      channelId: threads.channelId,
      modelScope: transcriptPosts.modelScope,
      error: transcriptPosts.error,
      source: transcriptPosts.source,
      stopPermitHash: transcriptPosts.stopPermitHash,
    })
    .from(threads)
    .innerJoin(transcriptPosts, eq(transcriptPosts.rootId, threads.id))
    .where(
      and(
        eq(threads.id, rootId),
        eq(threads.authorId, ctx.actor.memberId),
        isNull(threads.deletedAt),
      ),
    );
  if (!row) missing();
  await checkChannel(ctx, row.channelId);
  if (requireModel && !row.modelScope)
    throw new CommandError(
      "conflict",
      "Choose a model on the recording device first.",
      409,
    );
  return { rootId, status: recordingStatus(row) };
}
async function serialize(ctx: CommandContext, rootId: string) {
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${"transcription:" + rootId}, 0))`,
  );
}

export function registerTranscriptions(registry: Registry) {
  registerTranscriptPosts(registry);
  const confirmPair = registerPairing(registry, checkAccount, checkChannel);
  registry.register(commands.check, async (input, ctx) => {
    checkAccount(ctx, input);
    await checkChannel(ctx, input.channelId);
    return { allowed: true as const };
  });
  registry.register(commands.models, async (input, ctx) => {
    checkAccount(ctx, input);
    await checkModelSession(ctx);
    await checkChannel(ctx, input.channelId);
    const options = await transcriptionOptions(ctx);
    const workspaceChoices = options.workspaceChoices.map(
      ({ name, selectionKey, costNotice }, index) => ({
        name,
        selectionKey,
        ...(costNotice && { costNotice }),
        ...(index === 0 && options.hasFallback && { hasFallback: true }),
      }),
    );
    const [workspace] = workspaceChoices;
    return {
      ...(workspace && { workspace, workspaceChoices }),
      personal: options.personal,
    };
  });
  registry.registerTask(commands.organize, async (input, ctx, transaction) => {
    checkAccount(ctx, input);
    return organizeBatch(ctx, input.rootId, input.batch, transaction);
  });
  registry.register(commands.personal, async (input, ctx) => {
    checkAccount(ctx, input);
    await serialize(ctx, input.rootId);
    return checkPersonal(ctx, input);
  });
  registry.register(commands.personalUsage, async (input, ctx) => {
    checkAccount(ctx, input);
    await serialize(ctx, input.rootId);
    return personalUsage(ctx, input);
  });
  registry.register(commands.create, async (input, ctx) => {
    checkAccount(ctx, input);
    await serialize(ctx, input.rootId);
    await checkModelSession(ctx);
    await createTranscriptionPost(ctx, input, confirmPair(input));
    return progress(ctx, input.rootId);
  });
  registry.register(commands.advance, async (input, ctx) => {
    checkAccount(ctx, input);
    const { rootId, status } = input;
    await serialize(ctx, rootId);
    await checkModelSession(ctx);
    const current = await progress(ctx, rootId, true);
    const terminal: TranscriptionStatus[] = ["ready", "failed"];
    if (
      terminal.includes(current.status) ||
      (current.status === "organizing" && status === "separating")
    )
      return current;
    await setTranscriptionStatus(
      ctx,
      rootId,
      status,
      status === "failed" ? failure[input.reason ?? "processing"] : undefined,
    );
    if (status === "failed") await retainPrefix(ctx.db, rootId);
    await ctx.db
      .update(transcriptPosts)
      .set({
        progressAt: sql`now()`,
        modelFailed: status === "failed" && input.reason === "model",
        ...(status === "failed" && { personalPending: null }),
      })
      .where(eq(transcriptPosts.rootId, rootId));
    return { rootId, status };
  });
  registry.register(commands.complete, async (input, ctx) => {
    checkAccount(ctx, input);
    const { rootId, result } = input;
    await serialize(ctx, rootId);
    if (
      result.turns.reduce(
        (n, t) => n + t.text.length + (t.body?.length ?? 0),
        0,
      ) > 2_000_000
    )
      throw new CommandError("too_large", "This transcript is too long.", 413);
    await completeTranscriptionPost(ctx, rootId, result);
    return { rootId, status: "ready" as const };
  });
  registry.register(commands.retry, async ({ rootId }, ctx) => {
    checkAccount(ctx);
    await serialize(ctx, rootId);
    await checkModelSession(ctx);
    const { status } = await progress(ctx, rootId, true);
    if (status === "failed") {
      await setTranscriptionStatus(ctx, rootId, "receiving");
      await retainPrefix(ctx.db, rootId);
      await ctx.db
        .update(transcriptPosts)
        .set({
          progressAt: sql`now()`,
          modelFailed: false,
          attempt: sql`${transcriptPosts.attempt} + 1`,
          personalPending: null,
          personalCalls: 0,
        })
        .where(eq(transcriptPosts.rootId, rootId));
    }
    return { rootId };
  });
}
