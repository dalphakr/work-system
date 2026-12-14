import { sql } from "drizzle-orm";
import {
  check,
  jsonb,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { members, workspaces } from "./account.ts";
import { internalSchema } from "./namespace.ts";

export const entities = internalSchema.table(
  "entities",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    rdbId: uuid("rdb_id").notNull(),
    name: text().notNull(),
    snapshot: jsonb().notNull(),
    updatedBy: text("updated_by").references(() => members.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique().on(t.workspaceId, t.rdbId, t.name),
    check(
      "entities_manual_links_array",
      sql`NOT (${t.snapshot} ? 'manualLinks') OR jsonb_typeof(${t.snapshot}->'manualLinks') = 'array'`,
    ),
  ],
);
