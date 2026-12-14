import { index, text } from "drizzle-orm/pg-core";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";

// An orphaned ID remains reserved, but can never establish visibility.
export const deletedAttachments = internalSchema.table(
  "deleted_attachments",
  {
    attachmentId: text("attachment_id").primaryKey(),
    threadId: text("thread_id").references(() => threads.id, {
      onDelete: "set null",
    }),
  },
  (t) => [index("deleted_attachments_thread").on(t.threadId)],
);
