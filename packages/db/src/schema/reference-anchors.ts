import {
  index,
  pgSchema,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { internalSchema } from "./namespace.ts";

export const referenceSchema = pgSchema("work_system_ref");
export const memberRefs = referenceSchema.table("members", {
  id: text().primaryKey(),
});
export const projectRefs = referenceSchema.table("projects", {
  id: text().primaryKey(),
});
export const channelRefs = referenceSchema.table("channels", {
  id: text().primaryKey(),
});
export const threadRefs = referenceSchema.table("threads", {
  id: text().primaryKey(),
});
export const issueRefs = referenceSchema.table("issues", {
  id: text().primaryKey(),
});

export const anchorRemovals = internalSchema.table(
  "reference_anchor_removals",
  {
    kind: text().notNull(),
    id: text().notNull(),
    retryAt: timestamp("retry_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.kind, t.id] }),
    index("anchor_removals_due").on(t.retryAt),
  ],
);

// Drizzle has no declaration for a deferrable constraint trigger. Include the
// actual PostgreSQL trigger definition in the schema parity comparison.
export const threadReferenceLifetimeConstraint = {
  type: "t",
  definition:
    "CREATE CONSTRAINT TRIGGER thread_reference_lifetime AFTER INSERT OR DELETE OR UPDATE OF deleted_at ON work_system_internal.threads DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION work_system_internal.sync_thread_reference_lifetime()",
};
