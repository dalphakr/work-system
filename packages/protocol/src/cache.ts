import { z } from "zod";
import { defineCommand } from "./command.ts";
import { dataContextLocation } from "./context.ts";

const id = z.string().min(1);
const date = z.iso.datetime({ offset: true });

export const cacheChannelType = z.enum([
  "workspace",
  "project",
  "dm",
  "group_dm",
  "self",
  "file",
  "table",
  "schema",
  "rdb",
  "metric_view",
]);

export const cacheChannelProject = z.object({
  id,
  name: z.string(),
  identifier: z.string(),
});

export const cacheParentChannel = z.object({
  id,
  name: z.string(),
});

/** Metadata stored in `{cacheDir}/channels/{name}--{id}/channel.json` (04 13-10, 13-11). */
export const cacheChannelMeta = z.object({
  id,
  name: z.string(),
  folder_name: z.string().optional(),
  type: cacheChannelType,
  project: cacheChannelProject.nullable(),
  parent_channel: cacheParentChannel.nullable(),
  location: dataContextLocation.optional(),
  status: z.enum(["syncing", "ready"]).default("ready"),
  updated_at: date,
});
export type CacheChannelMeta = z.infer<typeof cacheChannelMeta>;

export const cacheChannelContext = z.object({
  summary: z.string(),
  coveredUntil: date.nullable(),
  updatedAt: date,
  state: z.enum(["ready", "failed"]),
});
export type CacheChannelContext = z.infer<typeof cacheChannelContext>;

export const cachePostIssue = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
});

/**
 * One JSONL line inside `{cacheDir}/channels/{name}--{id}/threads/{rootId}.jsonl`
 * (04 13-10). `body` is serialized last.
 */
export const cachePostLine = z.object({
  id,
  parent_id: id.nullable(),
  channel_id: id,
  author: z.string(),
  agent: z.string().nullable(),
  ai_thread_id: id.nullable(),
  posted_at: date,
  edited_at: date.nullable(),
  visibility: z.enum(["public", "private"]),
  type: z.enum(["thread", "pr", "activity"]),
  issue: cachePostIssue.nullable(),
  shared_from: id.nullable(),
  deleted: z.boolean(),
  body: z.string(),
});
export type CachePostLine = z.infer<typeof cachePostLine>;

export const cacheExportEntry = z.object({
  rootId: id,
  authorId: id.nullable().optional(),
  agentPostKind: z.enum(["thread", "prompt", "answer"]).nullable().optional(),
  // Owner replay only. Never part of cachePostLine or a live event.
  replayPromptEdited: z.literal(true).optional(),
  replayPromptKey: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  sharedFromLocation: dataContextLocation.optional(),
  post: cachePostLine,
});
export type CacheExportEntry = z.infer<typeof cacheExportEntry>;

export const cacheExportCursor = z.object({
  postedAt: date,
  id,
});

export const cacheDeletedPost = z.object({
  channelId: id,
  rootId: id.nullable(),
  id,
});

export const cacheSharedChange = z.object({
  channelId: id,
  rootId: id,
  id,
  sharedFrom: id.nullable(),
  sharedFromLocation: dataContextLocation.optional(),
});

export const cacheCommands = {
  listDirectChannels: defineCommand({
    name: "cache.listDirectChannels",
    description:
      "List the caller's direct conversation IDs for the device cache, including closed conversations",
    input: z.object({}),
    output: z.array(id),
  }),
  exportChannel: defineCommand({
    name: "cache.exportChannel",
    description:
      "Export visible posts and channel context for a session cache channel",
    input: z.object({
      channelId: id,
      cursor: cacheExportCursor.optional(),
      replayThreadId: id.max(256).optional(),
      limit: z.number().int().min(1).max(500).default(200),
    }),
    output: z.object({
      channel: cacheChannelMeta,
      context: cacheChannelContext.nullable(),
      posts: z.array(cacheExportEntry),
      nextCursor: cacheExportCursor.nullable(),
      cursor: z.number().int().nonnegative(),
    }),
  }),
  listChanges: defineCommand({
    name: "cache.listChanges",
    description:
      "List session cache changes, context updates, access revocations, and share visibility changes since a workspace sequence",
    input: z.object({
      channelIds: z.array(id).max(1000),
      replayThreadId: id.max(256).optional(),
      cursor: z.number().int().nonnegative(),
    }),
    output: z.object({
      cursor: z.number().int().nonnegative(),
      revokedChannelIds: z.array(id),
      resyncChannelIds: z.array(id),
      channels: z.array(cacheChannelMeta),
      contexts: z.array(
        z.object({
          channelId: id,
          context: cacheChannelContext.nullable(),
        }),
      ),
      upsertPosts: z.array(cacheExportEntry),
      deletedPosts: z.array(cacheDeletedPost),
      sharedChanges: z.array(cacheSharedChange),
    }),
  }),
};

export const localCacheStatus = z.object({
  bytes: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
  channels: z.array(id),
  chosenChannelIds: z.array(id).default([]),
  automaticChannelIds: z.array(id).default([]),
  syncingChannelIds: z.array(id).default([]),
});
export type LocalCacheStatus = z.infer<typeof localCacheStatus>;

export const localSetChosenChannelsInput = z.object({
  channelIds: z.array(id).max(1000),
});
export const localSetChosenChannelsOutput = z.object({
  chosenChannelIds: z.array(id),
  syncingChannelIds: z.array(id),
});
