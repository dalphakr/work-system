import {
  foreignKey,
  index,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { members, workspaces } from "./account.ts";
import { internalSchema } from "./namespace.ts";

export const metricViews = internalSchema.table(
  "metric_views",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    rdbId: uuid("rdb_id").notNull(),
    name: text().notNull(),
    yaml: text().notNull(),
    updatedBy: text("updated_by").references(() => members.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique().on(t.workspaceId, t.rdbId, t.name),
    unique().on(t.workspaceId, t.id),
  ],
);

export const metricViewNames = internalSchema.table(
  "metric_view_names",
  {
    workspaceId: uuid("workspace_id").notNull(),
    name: text().notNull(),
    viewId: uuid("view_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.name] }),
    foreignKey({
      name: "metric_view_names_view_fk",
      columns: [t.workspaceId, t.viewId],
      foreignColumns: [metricViews.workspaceId, metricViews.id],
    }).onDelete("cascade"),
    index("metric_view_names_view").on(t.workspaceId, t.viewId),
  ],
);
