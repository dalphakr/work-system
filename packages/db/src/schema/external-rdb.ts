import {
  boolean,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { members, workspaces } from "./account.ts";
import { internalSchema } from "./namespace.ts";

export const externalRdbs = internalSchema.table(
  "external_rdb",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => members.id),
    name: text().notNull(),
    displayName: text("display_name").notNull(),
    private: boolean().notNull(),
    requireReview: boolean("require_review").default(true).notNull(),
    connection: text().notNull(),
    includedSchemas: jsonb("included_schemas").$type<string[]>().notNull(),
    serverVersion: text("server_version").notNull(),
    canWrite: boolean("can_write").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    unavailable: boolean().notNull().default(false),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    checkId: uuid("check_id"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [unique().on(t.workspaceId, t.name)],
);

export const externalRdbMembers = internalSchema.table(
  "external_rdb_member",
  {
    rdbId: uuid("rdb_id")
      .notNull()
      .references(() => externalRdbs.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    admin: boolean().notNull().default(false),
    joinedAt: timestamp("joined_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.rdbId, t.memberId] })],
);
