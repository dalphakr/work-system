import { z } from "zod";

export const gitCommitSha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

export const gitRefOrigin = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("project") }),
  z.strictObject({ kind: z.literal("local-head") }),
  z.strictObject({
    kind: z.literal("pull"),
    pullId: z.string().min(1).max(180),
  }),
]);
