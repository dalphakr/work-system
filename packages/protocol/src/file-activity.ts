import { z } from "zod";
import { defineCommand } from "./command.ts";
import { fileAddress } from "./file-comments.ts";

const id = z.string().min(1).max(200);
const cursor = z.object({ postedAt: z.iso.datetime(), threadId: id });
export const listFileActivity = defineCommand({
  name: "fileChannel.listActivity",
  description: "Read public file threads posted to this parent channel",
  input: z
    .strictObject({
      channelId: id,
      before: cursor.optional(),
      // 01 R-04, C-14: the parent channel timeline can open around a time.
      after: cursor.optional(),
      around: z.iso.datetime({ offset: true }).optional(),
      limit: z.int().min(1).max(100).default(50),
    })
    .refine(
      (value) =>
        [value.before, value.after, value.around].filter(Boolean).length <= 1,
      "Choose one of before, after, or around.",
    ),
  output: z.object({
    items: z.array(
      fileAddress.extend({
        kind: z.literal("thread_posted"),
        threadId: id,
        fileChannelId: id,
        authorId: id.nullable(),
        authorName: z.string(),
        firstLine: z.string(),
        postedAt: z.iso.datetime(),
      }),
    ),
    nextBefore: cursor.nullable(),
    // Only sent for after and around requests.
    nextAfter: cursor.nullable().optional(),
  }),
});
