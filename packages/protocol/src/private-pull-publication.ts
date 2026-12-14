import { z } from "zod";
import { catalogDevice } from "./plugins.ts";
import { pullCommands } from "./projects.ts";

export const reservePrivatePullPublication = {
  name: "projects.pull.reservePrivatePublication",
  description:
    "Reserve this issue's branch for the author's private pull request",
  input: catalogDevice.extend({
    projectId: z.uuid(),
    threadId: z.uuid(),
    branch: z.string().min(1),
    paths: pullCommands.createPrivate.input.shape.paths.optional(),
    dataTargets: z.array(z.uuidv7()).default([]),
    draft: z.boolean().optional(),
  }),
  output: z.object({
    publicationId: z.hash("sha256"),
    published: z.boolean(),
  }),
};
