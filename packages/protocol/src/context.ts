import { z } from "zod";
import { defineCommand } from "./command.ts";

const id = z.string().min(1);
const dataChannelIdentity = z.object({
  channelId: id,
  rdbId: id,
  rdbName: z.string(),
});
export const dataContextLocation = z.discriminatedUnion("type", [
  dataChannelIdentity.extend({ type: z.literal("rdb") }),
  dataChannelIdentity.extend({ type: z.literal("schema"), schema: id }),
  dataChannelIdentity.extend({
    type: z.literal("table"),
    schema: id,
    table: id,
  }),
  dataChannelIdentity.extend({
    type: z.literal("metric_view"),
    metricView: id,
  }),
]);
export type DataContextLocation = z.infer<typeof dataContextLocation>;

export function formatDataContextLocation(location: DataContextLocation) {
  const fields = {
    channel_id: location.channelId,
    channel_type: location.type,
    rdb_id: location.rdbId,
    rdb: location.rdbName,
    ...("schema" in location && { schema: location.schema }),
    ...(location.type === "table" && { table: location.table }),
    ...(location.type === "metric_view" && {
      metric_view: location.metricView,
    }),
  };
  const attributes = Object.entries(fields).map(
    ([name, value]) =>
      `${name}="${value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}"`,
  );
  return `<location ${attributes.join(" ")} />`;
}

const target = z
  .object({ channelId: id.optional(), threadId: id.optional() })
  .refine((v) => !!(v.channelId || v.threadId), "Choose a channel or thread.");
const date = z.iso.datetime({ offset: true });
// The reader uses these boundaries only when the earlier context consists
// entirely of authorized messages. Their Markdown remains in summary once.
const byline = z.object({
  threadId: id,
  author: z.string().min(1),
  postedAt: date,
  codeUnits: z.number().int().positive(),
});
export type ContextByline = z.infer<typeof byline>;
const part = z.enum(["preceding", "body", "following"]);
// Longest saved summary per thread context part.
const summaryLimits = { body: 2000, following: 3000, preceding: 24000 };
const activity = z.object({
  sequence: z.number().int(),
  at: z.string(),
  author: z.string(),
  action: z.string(),
  threadId: z.string().nullable(),
  parentId: z.string().nullable().default(null),
  channelId: z.string(),
  channelName: z.string().nullable().default(null),
  preview: z.string(),
  title: z.string().nullable().default(null),
  titlePrefix: z.string().nullable().default(null),
});
const channel = z.object({
  channelId: id,
  location: dataContextLocation.optional(),
  summary: z.string(),
  coveredUntil: date.nullable(),
  updatedAt: date.nullable(),
  editedBy: z.string().nullable(),
  state: z.enum(["none", "ready", "updating", "failed"]),
  events: z.array(activity),
  omittedEvents: z.number().int(),
});
const cursor = z.object({
  sequence: z.number().int().nonnegative(),
  asOf: date,
});
const saved = z.object({
  summary: z.string(),
  updatedAt: date,
  editedBy: z.string().nullable(),
});
const assembled = z.object({
  context: z.string(),
  location: dataContextLocation.optional(),
  asOf: date,
  cursor,
  composition: z.object({
    characters: z.number().int(),
    coveredUntil: date.nullable(),
    eventCount: z.number().int(),
    threadIds: z.array(id),
    omitted: z.array(z.string()),
  }),
});
export const contextCommands = {
  assemble: defineCommand({
    name: "context.assemble",
    description: "Assemble the caller's authorized conversation context",
    input: target.safeExtend({
      since: date.optional(),
      cursor: cursor.optional(),
      excludeThreadIds: z.array(id).max(1000).default([]),
      agentId: id.optional(),
    }),
    output: assembled,
  }),
  getChannel: defineCommand({
    name: "context.getChannel",
    description: "Read a channel summary and uncovered events",
    input: z.object({ channelId: id }),
    output: channel,
    agentReadable: true,
  }),
  getThread: defineCommand({
    name: "context.getThread",
    description: "Read selected context parts of a visible thread",
    input: z.object({
      threadId: id,
      excludePrivateThreads: z.boolean().optional(),
      // Client readers can request the editable Markdown without Agent envelopes.
      summariesOnly: z.literal(true).optional(),
      parts: z.array(part).min(1).default(["preceding", "body", "following"]),
    }),
    output: z.object({
      threadId: id,
      location: dataContextLocation.optional(),
      preceding: z.string().optional(),
      body: z.string().optional(),
      following: z.string().optional(),
      summaries: z.object({
        body: saved.nullable().optional(),
        following: saved.nullable().optional(),
        // 04 8-14: the saved or edited earlier context with its source thread IDs.
        preceding: saved
          .extend({
            sources: z.array(id),
            changesSinceEdit: z.number().int().nonnegative(),
            bylines: z.array(byline).optional(),
          })
          .nullable()
          .optional(),
      }),
    }),
    agentReadable: true,
  }),
  editThread: defineCommand({
    name: "context.editThread",
    description: "Edit or reset a saved thread context part",
    input: z.union([
      z
        .object({ threadId: id, part, summary: z.string().trim().min(1) })
        .superRefine((value, issue) => {
          const limit = summaryLimits[value.part];
          if (value.summary.length > limit)
            issue.addIssue({
              code: "custom",
              path: ["summary"],
              message: `Keep the summary under ${limit} characters.`,
            });
        }),
      // A confirmation can outlive the revision on screen. Keep the original
      // desktop command, but never let an old server silently drop a guard.
      z.object({
        threadId: id,
        part,
        reset: z.union([
          z.literal(true),
          saved.extend({
            editedBy: id,
            summary: z.string().max(summaryLimits.preceding),
          }),
        ]),
      }),
    ]),
    output: saved.nullable(),
  }),
  editChannel: defineCommand({
    name: "context.editChannel",
    description: "Edit the channel summary as a participant",
    input: z.object({ channelId: id, summary: z.string().max(4000) }),
    output: channel,
  }),
  refresh: defineCommand({
    name: "context.refresh",
    description: "Refresh a channel or thread using the workspace model",
    input: target,
    output: z.object({
      state: z.enum(["ready", "unavailable"]),
      updatedAt: date.nullable(),
    }),
  }),
};
