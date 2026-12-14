import { z } from "zod";
import { catalogDevice } from "./plugins.ts";
import { repositoryName } from "./projects.ts";

// 03 GH-10: the member's desktop local runtime asks for a short-lived credential
// for one Git clone, fetch, or push of a project's repository. Agents can't call it.
export const getGitCredential = {
  name: "github.getGitCredential",
  description:
    "Issue the connected GitHub account's Git credential to this desktop",
  input: catalogDevice.extend({
    projectId: z.string().min(1).max(160),
    /** Also return the commit author used when this Mac has no Git identity. */
    author: z.boolean().default(false),
  }),
  output: z.object({
    repository: repositoryName,
    username: z.literal("x-access-token"),
    password: z.string().min(1),
    author: z.object({ name: z.string().min(1), email: z.string() }).optional(),
  }),
};
