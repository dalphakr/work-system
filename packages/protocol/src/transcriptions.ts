import { z } from "zod";
import { defineCommand } from "./command.ts";

const id = z.string().min(1).max(200);
const root = { rootId: z.uuid() };
const rootKey = z.strictObject(root);
const ms = z.int().nonnegative().max(86_400_000);
const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\r\n]+$/);
export const transcriptionSource = z.enum(["room", "call", "mac", "file"]);
export type TranscriptionSource = z.infer<typeof transcriptionSource>;
export const transcriptionStatus = z.enum([
  "selecting",
  "receiving",
  "separating",
  "organizing",
  "ready",
  "failed",
]);
export type TranscriptionStatus = z.infer<typeof transcriptionStatus>;
export const transcriptionSpeaker = z.object({
  id,
  name: z.string(),
  memberId: id.optional(),
});
export type TranscriptionSpeaker = z.infer<typeof transcriptionSpeaker>;
const voice = z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
const personalModel = {
  aiModelId: z.uuid(),
  modelId: z.string().min(1).max(256),
};
const selectionKey = z.string().min(1).max(128);
const costNotice = z.enum(["premium", "unpriced"]).optional();
const workspaceChoice = z.object({
  name: z.string(),
  selectionKey,
  costNotice,
  hasFallback: z.boolean().optional(),
});
const confirmedCost = z.literal(true).optional();
export const transcriptionModel = z.discriminatedUnion("scope", [
  z.strictObject({
    scope: z.literal("workspace"),
    selectionKey: selectionKey.optional(),
    confirmedCost,
    allowPrivate: z.literal(true).optional(),
  }),
  z.strictObject({
    scope: z.literal("personal"),
    ...personalModel,
    confirmedCost,
  }),
]);
export type TranscriptionModel = z.infer<typeof transcriptionModel>;
const speech = {
  startMs: ms,
  endMs: ms,
  text: z
    .string()
    .min(1)
    .max(16_384)
    .refine((value) => !!value.trim()),
  uncertain: z.boolean().optional(),
};
const topic = z.int().nonnegative().max(20_000);
const topicTitle = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\r\n\0]+$/)
  .optional();
export const transcriptTurn = z.object({
  id,
  threadId: id,
  topicThreadId: id,
  ...speech,
  speaker: transcriptionSpeaker,
  originalSpeaker: voice.optional(),
  topic,
  topicTitle,
});
export type TranscriptTurn = z.infer<typeof transcriptTurn>;
export const transcriptionPost = z.object({
  rootId: id,
  source: transcriptionSource,
  status: transcriptionStatus,
  durationMs: ms,
  recordedAt: z.iso.datetime().optional(),
  speakerCount: z.int().nonnegative(),
  // Present only on the generated topic post. Topic zero is valid.
  topic: topic.optional(),
  revision: z.int().nonnegative(),
  canManage: z.boolean(),
  error: z.string().optional(),
  modelFailure: z
    .object({ scope: z.enum(["personal", "workspace"]), name: z.string() })
    .optional(),
  incomplete: z.boolean().optional(),
  turn: transcriptTurn.optional(),
});
export type TranscriptionPost = z.infer<typeof transcriptionPost>;
export const transcript = z.object({
  rootId: id,
  title: z.string(),
  revision: z.int().nonnegative(),
  turns: z.array(transcriptTurn),
});
export type Transcript = z.infer<typeof transcript>;
// Device-local recognition produces only text and timing. Speaker identifiers
// are local to this recording, never workspace user IDs or voice profiles.
const phrase = z.strictObject({
  ...speech,
  speaker: voice,
});
export const transcriptionResult = z.strictObject({
  title: z.string().trim().min(1).max(240),
  turns: z
    .array(
      phrase.extend({
        originalSpeaker: voice.optional(),
        topic,
        topicTitle,
        body: z.string().trim().min(1).max(16_384).optional(),
      }),
    )
    .max(10_000),
});
export type TranscriptionResult = z.infer<typeof transcriptionResult>;

const scope = { workspaceId: id, memberId: id };
const scoped = { ...root, ...scope };
const state = z.object({ ...root, status: transcriptionStatus });
const request = z.object({
  id: z.uuid(),
  channelId: id,
  channelName: z.string(),
  isPrivate: z.boolean(),
});
const control = z.enum([
  "accept",
  "decline",
  "pause",
  "resume",
  "stop",
  "discard",
  "posted",
  "discarded",
]);
const display = phrase.extend({ interim: z.boolean().optional(), id });
const link = z.uuid();
export const transcriptionCommands = {
  check: defineCommand({
    name: "transcription.check",
    description: "Check whether you can start a new transcription here.",
    input: z.strictObject({ ...scope, channelId: id }),
    output: z.object({ allowed: z.literal(true) }),
  }),
  models: defineCommand({
    name: "transcription.models",
    description:
      "List available models for organizing a conversation in this channel.",
    input: z.strictObject({ ...scope, channelId: id }),
    output: z.object({
      workspace: workspaceChoice.optional(),
      workspaceChoices: z.array(workspaceChoice).optional(),
      personal: z.array(
        z.object({ ...personalModel, name: z.string(), costNotice }),
      ),
    }),
  }),
  organize: defineCommand({
    name: "transcription.organize",
    description:
      "Organize a verified batch of recognized speech with the selected workspace model.",
    input: z.strictObject({ ...scoped, batch: z.string().min(1).max(262_144) }),
    output: z.object({ text: z.string() }),
  }),
  personal: defineCommand({
    name: "transcription.personal",
    description:
      "Check the selected personal model before processing this recording on your Mac.",
    input: z.strictObject({ ...scoped, ...personalModel, callId: z.uuid() }),
    output: z.object({ allowed: z.literal(true) }),
  }),
  personalUsage: defineCommand({
    name: "transcription.personalUsage",
    description:
      "Record the selected personal model's measured usage for one transcription call.",
    input: z.strictObject({
      ...scoped,
      ...personalModel,
      callId: z.uuid(),
      inputTokens: z.int().nonnegative().max(65_536).nullable(),
      outputTokens: z.int().nonnegative().max(8_192).nullable(),
    }),
    output: z.object({ allowed: z.literal(true) }),
  }),
  get: defineCommand({
    name: "transcription.get",
    description: "Read the original words of a visible transcription.",
    input: rootKey,
    output: transcript,
  }),
  identify: defineCommand({
    name: "transcription.identify",
    description: "Correct a speaker for one utterance or this conversation.",
    input: z
      .strictObject({
        ...root,
        turnId: id,
        revision: z.int().nonnegative(),
        scope: z.enum(["speaker", "turn"]),
        name: name.optional(),
        memberId: id.optional(),
      })
      .refine((i) => !(i.name && i.memberId)),
    output: transcript,
  }),
  create: defineCommand({
    name: "transcription.create",
    description:
      "Post a recording for model selection or confirm its model on this device.",
    input: z.strictObject({
      ...scoped,
      channelId: id,
      isPrivate: z.boolean(),
      source: transcriptionSource,
      model: transcriptionModel.nullable(),
      stopPermit: z.string().max(200).optional(),
      durationMs: ms,
      recordedAt: z.iso.datetime().optional(),
      incomplete: z.boolean().optional(),
    }),
    output: state,
  }),
  advance: defineCommand({
    name: "transcription.advance",
    description: "Report on-device processing progress.",
    input: z.strictObject({
      ...scoped,
      status: z.enum(["separating", "organizing", "failed"]),
      reason: z
        .enum([
          "unavailable",
          "empty",
          "interrupted",
          "storage",
          "processing",
          "model",
        ])
        .optional(),
    }),
    output: state,
  }),
  complete: defineCommand({
    name: "transcription.complete",
    description: "Post this device's completed words as topic replies.",
    input: z.strictObject({ ...scoped, result: transcriptionResult }),
    output: state,
  }),
  retry: defineCommand({
    name: "transcription.retry",
    description: "Retry processing in the original thread.",
    input: rootKey,
    output: rootKey,
  }),
  available: defineCommand({
    name: "transcription.available",
    description: "Check for your connected Mac.",
    input: z.strictObject(scope),
    output: z.object({ macName: name.optional(), hostId: link.optional() }),
  }),
  host: defineCommand({
    name: "transcription.host",
    description: "Receive a request on your Mac without enabling capture.",
    input: z.strictObject({ ...scope, hostId: link, name }),
    output: z.object({ request: request.optional() }),
  }),
  request: defineCommand({
    name: "transcription.request",
    description: "Ask your connected Mac to confirm meeting transcription.",
    input: z.strictObject({
      ...scoped,
      hostId: link,
      channelId: id,
      isPrivate: z.boolean(),
    }),
    output: rootKey,
  }),
  sync: defineCommand({
    name: "transcription.sync",
    description:
      "Sync controls and provisional captions between your two devices.",
    input: z.strictObject({
      ...scoped,
      action: control.optional(),
      isPrivate: z.boolean().optional(),
      elapsedMs: ms.optional(),
      cannotResume: z.boolean().optional(),
      awaitingMacConsent: z.boolean().optional(),
      recovering: z.literal(true).optional(),
      since: z.int().nonnegative().optional(),
      captions: z.array(display).max(60).optional(),
    }),
    output: z.object({
      resumeRequested: z.boolean().optional(),
      stopPermit: z.string().max(200).optional(),
      cannotResume: z.boolean().optional(),
      awaitingMacConsent: z.boolean().optional(),
      phase: z.enum([
        "requesting",
        "recording",
        "paused",
        "stopping",
        "posted",
        "declined",
        "discarded",
        "discarding",
      ]),
      isPrivate: z.boolean(),
      elapsedMs: ms,
      revision: z.int().nonnegative(),
      captions: z.array(display).optional(),
    }),
  }),
};
