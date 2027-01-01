import { createHash } from "node:crypto";
import { members, user } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
  transcriptCorrections,
  transcriptPosts,
  transcriptTopics,
  transcriptTurns,
} from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import {
  type Transcript,
  type TranscriptionModel,
  type TranscriptionResult,
  type TranscriptionSource,
  type TranscriptionStatus,
  transcriptionCommands,
  transcriptionResult,
} from "@work-system/protocol/transcriptions";
import { and, asc, countDistinct, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  indexNewThreadBodies,
  indexThreadBody,
} from "../../thread-body-parts.ts";
import {
  checkModelSession,
  selectRecordingModel,
  validateChoice,
  verifyOrganization,
} from "../transcription/models.ts";
import {
  denied,
  emitThread,
  missing,
  requireChannel,
  requireThread,
  type Thread,
  visiblePost,
} from "./access.ts";
import { onPost } from "./activity.ts";
import {
  countedSpeaker,
  originalTurn,
  personalSession,
  recordingStatus,
  speaker,
  transcriptionReceipt,
  unknownSpeaker,
} from "./transcript-views.ts";

type Recording = typeof transcriptPosts.$inferSelect;
type Turn = typeof transcriptTurns.$inferSelect;
type CreatePost = {
  rootId: string;
  channelId: string;
  isPrivate: boolean;
  source: TranscriptionSource;
  model: TranscriptionModel | null;
  stopPermit?: string;
  durationMs: number;
  recordedAt?: string;
  incomplete?: boolean;
};

function conflict(message: string): never {
  throw new CommandError("conflict", message, 409);
}

async function activeMember(ctx: CommandContext, id: string, lock = false) {
  const query = ctx.db
    .select({ id: members.id, name: user.name })
    .from(members)
    .innerJoin(user, eq(user.id, members.id))
    .where(
      and(
        eq(members.id, id),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    );
  const [member] = await (lock ? query.for("share") : query);
  return member ?? missing();
}

// Jobs can outlive both membership and repository access. Hold the grants
// through the final insert, taking broader locks before any thread row.
async function recorder(ctx: CommandContext, channelId: string) {
  if (!personalSession(ctx)) missing();
  const { memberId } = ctx.actor;
  const person = await activeMember(ctx, memberId, true);
  const channel = await requireChannel(ctx, channelId, true);
  if (channel.type !== "workspace" && channel.type !== "project")
    denied("Choose a channel for this transcription.");
  if (channel.projectId) {
    const [project] = await ctx.db
      .select({ id: projects.id })
      .from(projects)
      .innerJoin(
        projectMembers,
        and(
          eq(projectMembers.projectId, projects.id),
          eq(projectMembers.userId, memberId),
        ),
      )
      .innerJoin(
        repositoryGrants,
        and(
          eq(repositoryGrants.projectId, projects.id),
          eq(repositoryGrants.memberId, memberId),
        ),
      )
      .where(
        and(
          eq(projects.id, channel.projectId),
          eq(projects.workspaceId, ctx.actor.workspaceId),
          eq(projects.archived, false),
          eq(repositoryGrants.state, "granted"),
        ),
      )
      .for("share");
    if (!project) missing();
  }
  const [joined] = await ctx.db
    .select({ id: channels.id })
    .from(channels)
    .innerJoin(
      channelMembers,
      and(
        eq(channelMembers.channelId, channels.id),
        eq(channelMembers.userId, memberId),
      ),
    )
    .where(
      and(
        eq(channels.id, channelId),
        eq(channels.workspaceId, ctx.actor.workspaceId),
        eq(channels.archived, false),
      ),
    )
    .for("share");
  if (!joined) denied();
  return person;
}

export async function createTranscriptionPost(
  ctx: CommandContext,
  input: CreatePost,
  permission: "create" | "receipt-only",
): Promise<void> {
  await recorder(ctx, input.channelId);
  const {
    rootId,
    channelId,
    isPrivate,
    source,
    durationMs,
    incomplete,
    model,
  } = input;
  const stopPermitHash = input.stopPermit
    ? createHash("sha256").update(input.stopPermit).digest("hex")
    : null;
  // The device clock describes the recording only. Native feed and unread
  // cursors always use server time, even for an offline recording.
  const recordedAt =
    source !== "file" && input.recordedAt
      ? new Date(input.recordedAt).toISOString()
      : null;
  const now = new Date().toISOString();
  const insert = ctx.db
    .insert(threads)
    .values({
      id: rootId,
      channelId,
      rootId,
      path: [],
      authorId: ctx.actor.memberId,
      body: transcriptionReceipt,
      isPrivate,
      createdAt: now,
      publishedAt: isPrivate ? null : now,
    })
    .onConflictDoNothing()
    .returning();
  const [root] = permission === "create" ? await insert : [];
  if (!root) {
    const [existing] = await ctx.db
      .select({ thread: threads, post: transcriptPosts })
      .from(threads)
      .innerJoin(transcriptPosts, eq(transcriptPosts.rootId, threads.id))
      .where(
        and(
          eq(threads.id, rootId),
          eq(threads.rootId, rootId),
          isNull(threads.parentThreadId),
          eq(threads.channelId, channelId),
          eq(threads.authorId, ctx.actor.memberId),
          isNull(threads.deletedAt),
          eq(threads.isPrivate, isPrivate),
          eq(transcriptPosts.isPrivate, isPrivate),
          eq(transcriptPosts.source, source),
          eq(transcriptPosts.durationMs, durationMs),
          recordedAt
            ? eq(transcriptPosts.recordedAt, recordedAt)
            : isNull(transcriptPosts.recordedAt),
          eq(transcriptPosts.incomplete, !!incomplete),
        ),
      )
      .for("update");
    if (!existing) {
      if (permission === "receipt-only")
        denied("Confirm Stop on the connected Mac.");
      conflict("Message ID is unavailable.");
    }
    const { post, thread } = existing;
    const selecting = recordingStatus(post) === "selecting";
    // Pre-migration bound posts have no digest. A newly stopped Mac
    // recording must keep the exact signed permit even after a restart.
    if (
      (selecting ||
        permission === "receipt-only" ||
        post.stopPermitHash !== null) &&
      post.stopPermitHash !== stopPermitHash
    )
      denied("Use the original Stop confirmation on the recording Mac.");
    // A slow metadata-only Stop can arrive after the explicit choice, or
    // after publication. It never replaces a binding or sends a heartbeat.
    if (model === null) return;
    if (selecting) {
      const binding = await selectRecordingModel(ctx, model, isPrivate);
      await checkModelSession(ctx);
      const [selected] = await ctx.db
        .update(transcriptPosts)
        .set({
          ...binding,
          status: "receiving",
          error: null,
          modelFailed: false,
          progressAt: sql`clock_timestamp()`,
        })
        .where(
          and(
            eq(transcriptPosts.rootId, rootId),
            eq(transcriptPosts.status, post.status),
            isNull(transcriptPosts.modelScope),
          ),
        )
        .returning({ id: transcriptPosts.rootId });
      if (!selected) conflict("The recording changed. Reopen the thread.");
      await emitThread(ctx, thread, "thread.updated");
      return;
    }
    if (
      post.modelScope !== model.scope ||
      (model.scope === "personal"
        ? post.aiModelId !== model.aiModelId || post.modelId !== model.modelId
        : post.allowPrivate !== (isPrivate && !!model.allowPrivate))
    )
      conflict("Use the model already selected for this recording.");
    await validateChoice(ctx, post, model);
    return;
  }
  const binding =
    model === null
      ? { modelScope: null, aiModelId: null, modelId: null }
      : await selectRecordingModel(ctx, model, isPrivate);
  await ctx.db.insert(transcriptPosts).values({
    rootId,
    ...binding,
    stopPermitHash,
    source,
    durationMs,
    recordedAt,
    isPrivate,
    status: model === null ? "selecting" : "receiving",
    incomplete: !!incomplete,
  });
  // Only the fixed processing title enters the normal follow and notice path.
  // No recognized speech ever enters onPost or the attachment/mention binders.
  await onPost({ ...ctx, resolveAgentMentions: undefined }, root, "created");
  await emitThread(ctx, root, "thread.created");
}

async function recording(ctx: CommandContext, rootId: string, write: boolean) {
  if (!personalSession(ctx)) missing();
  const seen = await requireThread(ctx, rootId);
  if (seen.deletedAt || seen.parentThreadId || seen.rootId !== rootId)
    missing();
  if (write && seen.authorId !== ctx.actor.memberId)
    denied("Only the recorder can change this transcription.");
  const owner = write
    ? await recorder(ctx, seen.channelId)
    : await activeMember(ctx, ctx.actor.memberId);
  // One root serializes completion, corrections, deletion and original reads.
  const [root] = await ctx.db
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.id, rootId),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
      ),
    )
    .for(write ? "update" : "share");
  if (
    !root ||
    root.channelId !== seen.channelId ||
    root.authorId !== seen.authorId
  )
    missing();
  await requireChannel(ctx, root.channelId, write);
  const [post] = await ctx.db
    .select()
    .from(transcriptPosts)
    .where(
      and(
        eq(transcriptPosts.rootId, root.id),
        eq(transcriptPosts.isPrivate, root.isPrivate),
      ),
    )
    .for(write ? "update" : "share");
  if (!post) missing();
  return { root, post, owner };
}

export async function setTranscriptionStatus(
  ctx: CommandContext,
  rootId: string,
  status: TranscriptionStatus,
  error?: string,
): Promise<void> {
  const { root, post } = await recording(ctx, rootId, true);
  if (post.status === "ready") return;
  if (!post.modelScope || status === "selecting")
    conflict("Choose a model on the recording device first.");
  if (status === "ready")
    conflict("Post the transcript before marking it ready.");
  const message =
    status === "failed" ? error?.trim() || "Transcription failed." : null;
  if (post.status === status && post.error === message) return;
  await ctx.db
    .update(transcriptPosts)
    .set({ status, error: message })
    .where(eq(transcriptPosts.rootId, rootId));
  await emitThread(ctx, root, "thread.updated");
}

function prepareTurns(
  result: TranscriptionResult,
  post: Recording,
  owner: { id: string; name: string },
) {
  if (
    !result.title.trim() ||
    result.title.includes("\0") ||
    !result.turns.length
  )
    throw new CommandError("invalid_input", "No transcribed speech was found.");
  const speakers = new Map<
    string,
    Pick<Turn, "speakerNumber" | "speakerId" | "speakerName" | "memberId">
  >();
  // Only an original, isolated microphone track may identify the recorder.
  // A repair must name another observed voice, never a member or a new ID.
  const reliable = new Set(
    result.turns
      .filter((t) => !t.uncertain)
      .map((t) => t.originalSpeaker ?? t.speaker),
  );
  const ordered = result.turns
    .map((t) => {
      if (!t.originalSpeaker || t.originalSpeaker === t.speaker) return t;
      if (t.speaker === "me") return { ...t, speaker: t.originalSpeaker };
      if (t.speaker === "unknown" || !reliable.has(t.speaker))
        throw new CommandError(
          "invalid_input",
          "Choose a recognized voice from this conversation.",
        );
      return t;
    })
    .sort((a, b) => a.startMs - b.startMs);
  // Recognition confidence and anonymous voice grouping are independent.
  // Keep uncertain personal attribution and mixed voices isolated per turn.
  const grouped = (turn: TranscriptionResult["turns"][number]) =>
    turn.speaker !== "unknown" &&
    (!turn.uncertain || /^s[1-9]\d{0,3}$/u.test(turn.speaker));
  const confirmed = new Set(ordered.filter(grouped).map((t) => t.speaker));
  const personal =
    (post.source === "call" || post.source === "mac") && confirmed.has("me");
  // Keep the engine's s1, s2, … labels even if a later speaker is the
  // first to have a clear turn. Reserve no number for a mixed interval.
  const numbers = new Map<string, number>();
  for (const id of confirmed) {
    const match = /^s([1-9]\d{0,3})$/u.exec(id);
    if (match) numbers.set(id, Number(match[1]));
  }
  const reserved = new Set(numbers.values());
  let next = 1;
  for (const id of confirmed) {
    if (numbers.has(id) || (personal && id === "me")) continue;
    while (reserved.has(next)) next++;
    numbers.set(id, next++);
  }
  if (personal) {
    while (reserved.has(next)) next++;
    numbers.set("me", next);
  }
  // A single publication time keeps all timestamps real. The native timeline
  // breaks ties by ID, so allocate the IDs in speech order before grouping.
  const topicNumbers = new Set(ordered.map((item) => item.topic));
  const ids = Array.from({ length: ordered.length + topicNumbers.size }, () =>
    crypto.randomUUID(),
  ).sort();
  const titles = new Map<number, string>();
  for (const { topic, topicTitle } of ordered) {
    if (!topicTitle) continue;
    if (titles.has(topic) && titles.get(topic) !== topicTitle)
      throw new CommandError("invalid_input", "Use one title for each topic.");
    titles.set(topic, topicTitle);
  }
  const topics = new Map<
    number,
    { threadId: string; topic: number; body: string }
  >();
  let nextId = 0;
  for (const topic of topicNumbers) {
    const threadId = ids[nextId++];
    if (!threadId) throw new Error("Missing native topic ID.");
    topics.set(topic, {
      topic,
      threadId,
      body: titles.get(topic) ?? `Topic ${topics.size + 1}`,
    });
  }
  const replies = ordered.map((item, ordinal) => {
    const threadId = ids[nextId++];
    if (
      !threadId ||
      !item.text.trim() ||
      item.text.includes("\0") ||
      item.body?.includes("\0") ||
      !item.speaker.trim() ||
      !Number.isSafeInteger(item.startMs) ||
      !Number.isSafeInteger(item.endMs) ||
      item.startMs < 0 ||
      item.endMs <= item.startMs ||
      item.endMs > post.durationMs ||
      !Number.isSafeInteger(item.topic) ||
      item.topic < 0
    )
      throw new CommandError(
        "invalid_input",
        "The transcript contains an invalid speech segment.",
      );
    // A collision carries no reliable identity. Keep it out of both the
    // personal mic account and bulk corrections for unrelated mixed voices.
    const isolated = !grouped(item);
    const uncertain = !!item.uncertain || isolated;
    const key = isolated ? `uncertain:${ordinal}` : item.speaker;
    let identity = speakers.get(key);
    if (!identity) {
      const speakerNumber = numbers.get(key) ?? 0;
      const mine = personal && key === "me";
      identity = {
        speakerId: crypto.randomUUID(),
        speakerNumber,
        speakerName: isolated
          ? unknownSpeaker
          : mine
            ? owner.name
            : `Speaker ${speakerNumber}`,
        memberId: mine ? owner.id : null,
      };
      speakers.set(key, identity);
    }
    const topic = topics.get(item.topic);
    if (!topic) throw new Error("Missing native topic.");
    const turn: Turn = {
      rootId: post.rootId,
      threadId,
      ordinal,
      startMs: item.startMs,
      endMs: item.endMs,
      topic: item.topic,
      topicTitle: topic.body,
      original: item.text,
      originalSpeaker: item.originalSpeaker ?? item.speaker,
      modelSpeaker: item.speaker,
      uncertain,
      ...identity,
    };
    return {
      turn,
      topicThreadId: topic.threadId,
      body: item.body?.trim() || item.text,
    };
  });
  return {
    topics: [...topics.values()],
    replies,
    speakerCount: confirmed.size,
  };
}

export async function completeTranscriptionPost(
  ctx: CommandContext,
  rootId: string,
  input: TranscriptionResult,
): Promise<void> {
  const { root, post, owner } = await recording(ctx, rootId, true);
  if (!post.modelScope)
    conflict("Choose a model on the recording device first.");
  const parsed = transcriptionResult.safeParse(input);
  if (!parsed.success)
    throw new CommandError("invalid_input", "The transcript is invalid.");
  const result = parsed.data;
  // Compare the normalized device payload, never the mutable speaker mapping.
  // The root lock makes a second delivery observe the committed receipt.
  const completionHash = createHash("sha256")
    .update(JSON.stringify(result))
    .digest("hex");
  if (post.status === "ready") {
    if (post.completionHash !== completionHash)
      conflict(
        "A different transcript has already been posted for this recording.",
      );
    return;
  }
  if (post.status === "failed")
    conflict("Retry this transcription before posting it.");
  const { topics, replies, speakerCount } = prepareTurns(result, post, owner);
  const consumeReceipts = await verifyOrganization(ctx, post, result);
  const now = new Date().toISOString();
  const common = {
    channelId: root.channelId,
    rootId,
    authorId: root.authorId,
    isPrivate: root.isPrivate,
    createdAt: now,
    publishedAt: root.isPrivate ? null : now,
  };
  // Insert parents first. Topic bodies and speech are inert, including text
  // that resembles a mention, a widget, or an attachment reference.
  const children = [
    ...topics.map(({ threadId, body }) => ({
      ...common,
      id: threadId,
      parentThreadId: rootId,
      path: [rootId],
      body,
    })),
    ...replies.map(({ turn, topicThreadId, body }) => ({
      ...common,
      id: turn.threadId,
      parentThreadId: topicThreadId,
      path: [rootId, topicThreadId],
      body,
    })),
  ];
  // Bound SQL parameters for long recordings without splitting the commit.
  const limit = 500;
  for (let offset = 0; offset < children.length; offset += limit) {
    const batch = children.slice(offset, offset + limit);
    await ctx.db.insert(threads).values(batch);
    await indexNewThreadBodies(ctx.db, batch);
  }
  for (let offset = 0; offset < topics.length; offset += limit) {
    await ctx.db
      .insert(transcriptTopics)
      .values(
        topics
          .slice(offset, offset + limit)
          .map(({ threadId, topic }) => ({ rootId, threadId, topic })),
      );
  }
  for (let offset = 0; offset < replies.length; offset += limit) {
    await ctx.db
      .insert(transcriptTurns)
      .values(replies.slice(offset, offset + limit).map(({ turn }) => turn));
  }
  const [updated] = await ctx.db
    .update(threads)
    .set({ body: result.title, syncRevision: sql`${threads.syncRevision} + 1` })
    .where(eq(threads.id, rootId))
    .returning();
  if (!updated) missing();
  await indexThreadBody(ctx.db, rootId, updated.body);
  await ctx.db
    .update(transcriptPosts)
    .set({
      status: "ready",
      speakerCount,
      revision: 1,
      error: null,
      completionHash,
    })
    .where(eq(transcriptPosts.rootId, rootId));
  await emitThread(ctx, updated, "thread.updated");
  await consumeReceipts?.();
}

async function original(
  ctx: CommandContext,
  root: Thread,
  revision: number,
): Promise<Transcript> {
  const rows = await ctx.db
    .select({ turn: transcriptTurns, topicThreadId: transcriptTopics.threadId })
    .from(transcriptTurns)
    .innerJoin(threads, eq(threads.id, transcriptTurns.threadId))
    .innerJoin(
      transcriptTopics,
      and(
        eq(transcriptTopics.threadId, threads.parentThreadId),
        eq(transcriptTopics.rootId, transcriptTurns.rootId),
        eq(transcriptTopics.topic, transcriptTurns.topic),
      ),
    )
    .where(
      and(
        eq(transcriptTurns.rootId, root.id),
        eq(threads.rootId, root.id),
        eq(threads.channelId, root.channelId),
        eq(threads.isPrivate, root.isPrivate),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
      ),
    )
    .orderBy(asc(transcriptTurns.ordinal));
  await activeMember(ctx, ctx.actor.memberId);
  await requireChannel(ctx, root.channelId);
  return {
    rootId: root.id,
    title: root.body,
    revision,
    turns: rows.map(({ turn, topicThreadId }) =>
      originalTurn(turn, topicThreadId),
    ),
  };
}

// A one-post change can move a line to an existing linked speaker. An
// immediate undo restores the exact group, even if two guests share a name.
// Outside that revision, a name alone never joins two people.
async function correctedIdentity(
  ctx: CommandContext,
  turn: Turn,
  revision: number,
  scope: "turn" | "speaker",
  member: { id: string; name: string } | undefined,
  guest: string | undefined,
) {
  let id = turn.speakerId;
  let number = turn.speakerNumber;
  if (scope === "turn" && turn.speakerNumber > 0) {
    const [last] = await ctx.db
      .select({ previous: transcriptCorrections.previous })
      .from(transcriptCorrections)
      .where(
        and(
          eq(transcriptCorrections.rootId, turn.rootId),
          eq(transcriptCorrections.revision, revision),
          eq(transcriptCorrections.threadId, turn.threadId),
          eq(transcriptCorrections.scope, "turn"),
        ),
      );
    const previous = last?.previous;
    if (
      previous &&
      previous.memberId === member?.id &&
      (member || previous.name === (guest ?? `Speaker ${previous.number}`))
    )
      return { ...previous, name: member?.name ?? previous.name };
    const [linked] = member
      ? await ctx.db
          .select({
            id: transcriptTurns.speakerId,
            number: transcriptTurns.speakerNumber,
          })
          .from(transcriptTurns)
          .where(
            and(
              eq(transcriptTurns.rootId, turn.rootId),
              eq(transcriptTurns.memberId, member.id),
            ),
          )
          .orderBy(asc(transcriptTurns.ordinal))
          .limit(1)
      : [];
    if (linked) {
      id = linked.id;
      number = linked.number;
    } else {
      const [next] = await ctx.db
        .select({
          number: sql<number>`max(${transcriptTurns.speakerNumber}) + 1`,
        })
        .from(transcriptTurns)
        .where(eq(transcriptTurns.rootId, turn.rootId));
      id = crypto.randomUUID();
      number = next?.number ?? number;
    }
  }
  return {
    id,
    number,
    name:
      member?.name ??
      guest ??
      (turn.speakerNumber === 0 ? unknownSpeaker : `Speaker ${number}`),
    ...(member && { memberId: member.id }),
  };
}

export function registerTranscriptPosts(registry: Registry): void {
  registry.register(transcriptionCommands.get, async ({ rootId }, ctx) => {
    const { root, post } = await recording(ctx, rootId, false);
    if (post.status !== "ready") missing();
    return original(ctx, root, post.revision);
  });
  registry.register(transcriptionCommands.identify, async (input, ctx) => {
    const { rootId, turnId, scope, memberId } = input;
    const { root, post } = await recording(ctx, rootId, true);
    if (post.status !== "ready") missing();
    if (input.revision !== post.revision)
      conflict(
        "The transcript changed. Open it again before correcting the speaker.",
      );
    const [selected] = await ctx.db
      .select()
      .from(transcriptTurns)
      .where(
        and(
          eq(transcriptTurns.rootId, rootId),
          eq(transcriptTurns.threadId, turnId),
        ),
      );
    if (!selected) missing();
    const member = memberId
      ? await activeMember(ctx, memberId, true)
      : undefined;
    const guest = input.name?.trim();
    if (guest?.includes("\0"))
      throw new CommandError("invalid_input", "Enter a speaker name.");
    const replacement = await correctedIdentity(
      ctx,
      selected,
      post.revision,
      scope,
      member,
      guest,
    );
    const revision = post.revision + 1;
    await ctx.db.insert(transcriptCorrections).values({
      rootId,
      revision,
      actorId: ctx.actor.memberId,
      threadId: turnId,
      scope,
      previous: { ...speaker(selected), number: selected.speakerNumber },
      replacement,
    });
    const changed = await ctx.db
      .update(transcriptTurns)
      .set({
        speakerId: replacement.id,
        speakerNumber: replacement.number,
        speakerName: replacement.name,
        memberId: member?.id ?? null,
      })
      .where(
        and(
          eq(transcriptTurns.rootId, rootId),
          scope === "turn"
            ? eq(transcriptTurns.threadId, turnId)
            : eq(transcriptTurns.speakerId, selected.speakerId),
        ),
      )
      .returning({ id: transcriptTurns.threadId });
    const [counts] = await ctx.db
      .select({ total: countDistinct(countedSpeaker) })
      .from(transcriptTurns)
      .where(eq(transcriptTurns.rootId, rootId));
    await ctx.db
      .update(transcriptPosts)
      .set({ revision, speakerCount: counts?.total })
      .where(eq(transcriptPosts.rootId, rootId));
    // Invalidate cached context and receipts even for identical display names.
    await ctx.db
      .update(threads)
      .set({ syncRevision: sql`${threads.syncRevision} + 1` })
      .where(inArray(threads.id, [rootId, ...changed.map((row) => row.id)]));
    await emitThread(ctx, root, "thread.updated");
    return original(ctx, root, revision);
  });
}
