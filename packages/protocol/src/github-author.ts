import { z } from "zod";

export const githubAuthor = z.object({
  id: z.string().min(1).max(200),
  login: z.string().min(1),
  avatarUrl: z.string().nullable(),
});
