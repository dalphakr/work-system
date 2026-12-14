import { boolean, jsonb, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { members, workspaces } from "./account.ts";
import { internalSchema } from "./namespace.ts";

// The builtin database exists for every workspace, including older installs.
// Rows here represent settings overrides and explicit (non-owner) memberships.
export const builtinRdbSettings = internalSchema.table("builtin_rdb_settings", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  displayName: text("display_name").notNull().default("Workspace"),
  private: boolean().notNull().default(false),
  requireReview: boolean("require_review").notNull().default(true),
});

export const builtinRdbMembers = internalSchema.table("builtin_rdb_members", {
  memberId: text("member_id")
    .primaryKey()
    .references(() => members.id, { onDelete: "cascade" }),
  admin: boolean().notNull().default(false),
});

export interface BuiltinSchemaSnapshot {
  name: string;
  tables: {
    oid: number;
    name: string;
    kind: "table" | "view" | "materialized_view";
    description: string | null;
    estimated_rows: number | null;
  }[];
}
export const builtinRdbStructureCache = internalSchema.table(
  "builtin_rdb_structure_cache",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    schemas: jsonb().$type<BuiltinSchemaSnapshot[]>().notNull(),
    fingerprint: text().notNull(),
    sqlSetupRequired: boolean("sql_setup_required").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  },
);
