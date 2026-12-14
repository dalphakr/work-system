import { sql } from "drizzle-orm";
import { bigint, boolean, index, jsonb, text, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./account.ts";
import { internalSchema } from "./namespace.ts";

export const originalRowWitness = internalSchema.table(
  "original_row_witness",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    relationOid: bigint("relation_oid", { mode: "number" }).notNull(),
    constraintOid: bigint("constraint_oid", { mode: "number" }).notNull(),
    watchOid: bigint("watch_oid", { mode: "number" }).notNull(),
    truncateOid: bigint("truncate_oid", { mode: "number" }).notNull(),
    fenceVersion: text("fence_version").notNull(),
    currentKey: jsonb("current_key").notNull(),
    nullsEqual: boolean("nulls_equal").notNull(),
    deleted: boolean("deleted").default(false).notNull(),
  },
  (t) => [
    index("original_row_witness_live")
      .on(t.relationOid)
      .where(sql`not ${t.deleted}`),
  ],
);
