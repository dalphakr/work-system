import {
  bigint,
  jsonb,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { members } from "./account.ts";
import { channels, threads } from "./conversations.ts";
import { externalRdbs } from "./external-rdb.ts";
import { internalSchema } from "./namespace.ts";

export const tableChannels = internalSchema.table(
  "table_channels",
  {
    channelId: text("channel_id")
      .primaryKey()
      .references(() => channels.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").notNull(),
    schemaName: text("schema_name").notNull(),
    tableName: text("table_name").notNull(),
    lastKnownOid: bigint("last_known_oid", { mode: "number" }),
  },
  (t) => [unique().on(t.workspaceId, t.schemaName, t.tableName)],
);
export const externalTableChannels = internalSchema.table(
  "external_table_channels",
  {
    channelId: text("channel_id")
      .primaryKey()
      .references(() => channels.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").notNull(),
    rdbId: uuid("rdb_id")
      .notNull()
      .references(() => externalRdbs.id, { onDelete: "cascade" }),
    schemaName: text("schema_name").notNull(),
    tableName: text("table_name").notNull(),
    lastKnownOid: bigint("last_known_oid", { mode: "number" }),
  },
  (t) => [unique().on(t.rdbId, t.schemaName, t.tableName)],
);
export const tableRowAnchors = internalSchema.table("table_row_anchors", {
  threadId: text("thread_id")
    .primaryKey()
    .references(() => threads.id, { onDelete: "cascade" }),
  anchor: jsonb("anchor")
    .$type<{ columns: { name: string; type: string }[]; values: string[] }>()
    .notNull(),
});

export const dataChannelDisplay = internalSchema.table(
  "data_channel_display",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    mode: text("mode", { enum: ["events", "threads", "hidden"] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.memberId] })],
);
