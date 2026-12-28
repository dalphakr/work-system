import { z } from "zod";
import { defineCommand } from "./command.ts";
import { githubAuthor } from "./github-author.ts";
import { relativeFilePath } from "./projects.ts";

export const fileAddress = z.object({
  projectId: z.string().min(1).max(160),
  path: relativeFilePath,
});
export const textAnchor = z
  .object({
    quote: z.string().min(1).max(1000),
    prefix: z.string().max(64),
    suffix: z.string().max(64),
    line: z.number().int().positive(),
  })
  .strict();
export const pluginDataAnchor = z
  .object({
    plugin: z.string().min(1).max(160),
    data: z
      .json()
      .refine(
        (v) => new TextEncoder().encode(JSON.stringify(v)).length <= 4096,
      ),
    label: z.string().min(1).max(200),
  })
  .strict();
export const fileAnchor = z.union([textAnchor, pluginDataAnchor]);
export type FileAddress = z.infer<typeof fileAddress>;
export type TextAnchor = z.infer<typeof textAnchor>;
export type FileAnchor = z.infer<typeof fileAnchor>;
export const channelInfo = z.object({
  canPost: z.boolean(),
  pathState: z.enum(["present", "deleted", "unknown"]).default("unknown"),
  channelId: z.string().nullable(),
  threadCount: z.number().int().nonnegative(),
  parents: z.array(
    z.object({ id: z.string(), name: z.string(), folderPath: z.string() }),
  ),
  anchors: z.array(
    z.object({
      threadId: z.string(),
      authorId: z.string().nullable(),
      githubAuthor: githubAuthor.nullish(),
      isPrivate: z.boolean(),
      postedAt: z.string(),
      anchor: fileAnchor,
    }),
  ),
});
export const fileCommentCommands = {
  get: defineCommand({
    name: "fileChannel.get",
    description: "Read visible comments attached to a project file",
    input: fileAddress.extend({
      excludePrivateThreads: z.boolean().optional(),
    }),
    output: channelInfo,
    agentReadable: true,
  }),
  ensure: defineCommand({
    name: "fileChannel.ensure",
    description: "Resolve the file channel for a new comment",
    input: fileAddress,
    output: z.object({ channelId: z.string() }),
    agentReadable: true,
  }),
};
