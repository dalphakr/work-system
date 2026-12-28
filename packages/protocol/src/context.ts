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
export const contextCursor = z.object({
  sequence: z.number().int().nonnegative(),
  asOf: date,
  // Opaque delivery receipt. A cursor is never evidence of current access.
  accessId: z.uuid().optional(),
  receipt: z
    .string()
    .min(1)
    .max(32768)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});
const editTarget = z.object({
  threadId: id,
  part,
  excludePrivateThreads: z.boolean().optional(),
});
const saved = z.object({
  summary: z.string(),
  updatedAt: date,
  editedBy: z.string().nullable(),
});
const deliveredCount = z.number().int().min(0).max(4096);
const partCounts = z.object({
  asWritten: deliveredCount,
  summarized: deliveredCount,
  abridged: deliveredCount.optional(),
  edited: z.boolean().optional(),
  changesSinceEdit: deliveredCount.optional(),
});
export const contextComposition = z.object({
  parts: z
    .object({
      earlier: partCounts.optional(),
      body: partCounts.optional(),
      replies: partCounts.optional(),
    })
    .optional(),
  sharedOriginals: z.object({ included: deliveredCount }).optional(),
  characters: z.number().int().nonnegative(),
  coveredUntil: date.nullable(),
  eventCount: z.number().int().nonnegative(),
  threadIds: z.array(id).max(4096),
  omitted: z.array(z.string()).max(4096),
  summarizedThreadIds: z.array(id).max(4096).optional(),
  abridgedThreadIds: z.array(id).max(4096).optional(),
  leftOutCount: z.number().int().nonnegative().optional(),
  mode: z.enum(["full", "delta", "rebuild"]).optional(),
  sensitive: z.boolean().optional(),
});
const assembled = z.object({
  context: z.string().max(120000),
  location: dataContextLocation.optional(),
  asOf: date,
  cursor: contextCursor,
  unavailableAnswerIds: z.array(z.uuid()).max(8192).optional(),
  composition: contextComposition,
});
export const contextExcerpt = z
  .object({
    kind: z.enum(["original", "summary", "edited", "change", "removed"]),
    text: z.string(),
    threadIds: z.array(id),
    shared: z.boolean().optional(),
    // Proven by the requested thread's own saved Earlier and its source diff.
    afterEdit: z.literal(true).optional(),
    private: z.boolean().optional(),
    author: z.string().optional(),
    at: z.string().optional(),
  })
  .refine(
    (row) =>
      !row.afterEdit ||
      (!row.shared && (row.kind === "change" || row.kind === "removed")),
  );
export type ContextExcerpt = z.output<typeof contextExcerpt>;
export const contextCommands = {
  assemble: defineCommand({
    name: "context.assemble",
    description: "Assemble the caller's authorized conversation context",
    input: target.safeExtend({
      since: date.optional(),
      cursor: contextCursor.optional(),
      requireFull: z.boolean().optional(),
      frozenItemAnswerIds: z.array(z.uuid()).max(4096).optional(),
      replayAnswerIds: z.array(z.uuid()).max(4096).optional(),
      maxCharacters: z.number().int().min(4096).max(120000).optional(),
      // A side conversation inherits frozen history separately from live context.
      excludeBranchIds: z.array(id).max(1000).optional(),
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
    description:
      "Read selected thread context, or pass excerpt for one bounded original Markdown page only. For shares keep threadId on the destination and put the original post ID in excerpt.sourceThreadId. Continue with the same IDs, version and nextOffset as offset.",
    input: z.object({
      threadId: id,
      excludePrivateThreads: z.boolean().optional(),
      // Client readers can request the editable Markdown without Agent envelopes.
      summariesOnly: z.literal(true).optional(),
      parts: z.array(part).min(1).default(["preceding", "body", "following"]),
      // A member preview uses typed Markdown sections without delivery envelopes.
      preview: z.literal(true).optional(),
      excerpt: z
        .strictObject({
          sourceThreadId: id.max(200).optional(),
          query: z
            .string()
            .min(1)
            .max(128)
            .describe("Exact text to find at or after offset")
            .optional(),
          offset: z
            .int()
            .nonnegative()
            .describe("Zero-based UTF-16 offset in visible Markdown")
            .optional(),
          limit: z.int().min(1).max(4096).default(2048),
          version: z
            .string()
            .regex(/^[A-Za-z0-9_-]{43}$/)
            .optional(),
        })
        .optional(),
    }),
    output: z.object({
      threadId: id,
      excerpt: z
        .object({
          sourceThreadId: id.max(200),
          role: z.enum(["member", "agent"]),
          version: z.string().length(43),
          offset: z.int().nonnegative(),
          matchOffset: z.int().nonnegative().nullable().optional(),
          text: z.string().max(4096),
          nextOffset: z.int().nonnegative().nullable(),
          recovery: z.string().max(256),
        })
        .optional(),
      location: dataContextLocation.optional(),
      preceding: z.string().optional(),
      body: z.string().optional(),
      following: z.string().optional(),
      sections: z
        .object({
          preceding: z.array(contextExcerpt).optional(),
          body: z.array(contextExcerpt).optional(),
          following: z.array(contextExcerpt).optional(),
        })
        .optional(),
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
      editTarget
        .extend({ summary: z.string().trim().min(1) })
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
      editTarget.extend({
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
