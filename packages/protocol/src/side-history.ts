import { z } from "zod";
import { defineCommand } from "./command.ts";
import { githubAuthor } from "./github-author.ts";

const id = z.string().min(1).max(256);
const positive = z.int().positive();
const postRef = z.strictObject({
  kind: z.literal("post"),
  postId: id,
  text: z.string().max(100000),
  revision: z.int().nonnegative().optional(),
  editedAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
const itemRef = z.strictObject({
  kind: z.literal("item"),
  runId: z.uuid(),
  seq: positive,
  revision: positive,
});
export const sideManifest = z.strictObject({
  parentAiThreadId: id,
  baseRunId: z.uuid().nullable(),
  beforePromptId: id.optional(),
  history: z.array(z.discriminatedUnion("kind", [postRef, itemRef])),
});
const passage = {
  postId: id,
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  revision: z.int().nonnegative(),
  bodyHash: z.string(),
  createdAt: z.string(),
  authorId: id.optional(),
  githubAuthor: githubAuthor.optional(),
  editedAt: z.string().nullable(),
};
export const sidePassage = z.discriminatedUnion("kind", [
  z.strictObject({ ...passage, kind: z.literal("post") }),
  itemRef.extend(passage),
]);
export type SideManifest = z.output<typeof sideManifest>;
export type SidePassage = z.output<typeof sidePassage>;
export const getSideHistory = defineCommand({
  name: "aiThread.getSideHistory",
  description:
    "Restore the frozen, currently readable references of your side conversation",
  input: z.strictObject({ aiThreadId: id }),
  output: z.object({
    side: z
      .object({
        parentAiThreadId: id,
        baseRunId: z.uuid().nullable(),
        beforePromptId: id.nullable(),
        history: z.array(sidePassage),
      })
      .nullable(),
  }),
});
