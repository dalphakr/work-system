import { z } from "zod";

export const localRepoEvents = {
  name: "local.repo.events",
  input: z.strictObject({
    expectedWorkspaceId: z.string().min(1).max(250),
    expectedMemberId: z.string().min(1).max(250),
    after: z.number().int().nonnegative().nullable(),
  }),
  output: z.object({
    cursor: z.number().int().nonnegative(),
    reset: z.boolean(),
    events: z.array(
      z.object({
        type: z.enum([
          "local.repo.statusChanged",
          "local.repo.folderChanged",
          "local.repo.filesChanged",
          "local.agent.projectStatusChanged",
        ]),
        projectId: z.string(),
      }),
    ),
  }),
} as const;
