import { z } from "zod";
import { createUuid } from "../../uuid.ts";

const fileQueryDraft = z.object({
  sql: z.string(),
  rdb: z.string().min(1),
  branch: z.union([z.literal("original"), z.uuid()]),
});

/** One installed File view owns these editor drafts. */
export function fileQueryEditors() {
  const entries = new Map<
    string,
    { token: string; draft: z.output<typeof fileQueryDraft> }
  >();
  return {
    record(name: string, result: unknown) {
      const draft = fileQueryDraft.safeParse(result).data;
      if (!draft) {
        // A legacy reply still renders rows, but supersedes the previous draft.
        entries.delete(name);
        return;
      }
      const token = createUuid();
      entries.set(name, { token, draft });
      return token;
    },
    read(name: string, token: string) {
      const entry = entries.get(name);
      return entry && entry.token === token ? entry.draft : undefined;
    },
    clear() {
      entries.clear();
    },
  };
}
