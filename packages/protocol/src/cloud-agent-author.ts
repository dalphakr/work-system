import { z } from "zod";

/**
 * The cloud Agent that wrote a post with its own credential (01 T-07). The
 * post's authorAgent holds its current alias, or the alias at writing time when
 * the Agent can't be read, and authorId the member who connected it. Earlier
 * servers omit the field.
 */
export const cloudAgentAuthor = z.object({
  id: z.string().min(1).max(200),
  service: z.enum(["chatgpt_dot"]),
  disconnected: z.boolean(),
});
export type CloudAgentAuthor = z.infer<typeof cloudAgentAuthor>;

/** The names of the services a cloud Agent runs on (P-249). */
export const cloudAgentServiceNames = {
  chatgpt_dot: "ChatGPT Dot",
} as const;
