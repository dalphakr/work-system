import { z } from "zod";
import { defineCommand } from "./command.ts";
import { pluginCommitSha, pluginRefOrigin } from "./plugins.ts";
import { relativeFilePath } from "./projects.ts";

const id = z.string().min(1).max(180);
export const navigationLocation = z.union([
  z.strictObject({
    kind: z.enum(["project", "channel", "thread", "issue", "pull-request"]),
    id,
    replyId: id.optional(),
  }),
  z.strictObject({ kind: z.literal("attachment"), id: z.uuid() }),
  z.strictObject({
    kind: z.enum(["project-files", "file", "fileComments"]),
    projectId: id,
    path: z.union([z.literal(""), relativeFilePath]),
    ref: pluginCommitSha.optional(),
    refOrigin: pluginRefOrigin.optional(),
  }),
]);
export const navigationCommands = {
  checkLocations: defineCommand({
    name: "navigation.checkLocations",
    description:
      "Check current access to remote navigation history without returning content",
    input: z.strictObject({ locations: z.array(navigationLocation).max(1000) }),
    output: z.object({ readable: z.array(z.boolean()) }),
  }),
};
