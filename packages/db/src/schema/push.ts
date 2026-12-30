import type {
  PushDestination,
  PushPreferences,
} from "@work-system/protocol/push";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { session } from "./account.ts";
import { notifications } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";

const time = (key: string) => timestamp(key, { withTimezone: true });

export const pushDevices = internalSchema.table(
  "ws_push_device",
  {
    id: uuid().primaryKey().defaultRandom(),
    sessionId: text("session_id")
      .references(() => session.id, { onDelete: "cascade" })
      .notNull()
      .unique(),
    memberId: text("member_id").notNull(),
    platform: text().$type<PushDestination["platform"]>().notNull(),
    environment: text().$type<PushDestination["environment"]>().notNull(),
    binding: uuid().notNull(),
    tokenHash: text("token_hash").notNull(),
    sealedToken: text("sealed_token").notNull(),
    preferences: jsonb().$type<PushPreferences>().notNull(),
    revision: uuid().notNull().defaultRandom(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("ws_push_device_member").on(t.memberId),
    uniqueIndex("ws_push_device_destination").on(
      t.platform,
      t.environment,
      t.tokenHash,
    ),
    check(
      "ws_push_device_platform",
      sql`${t.platform} in ('iphone','ipad','android')`,
    ),
    check(
      "ws_push_device_environment",
      sql`${t.environment} = 'production' or (${t.platform} <> 'android' and ${t.environment} = 'sandbox')`,
    ),
  ],
);

// A job stores references and the policy in effect at arrival. Resolve
// content with current permissions and apply both policies on every retry.
export const pushDeliveries = internalSchema.table(
  "ws_push_delivery",
  {
    deviceId: uuid("device_id")
      .references(() => pushDevices.id, { onDelete: "cascade" })
      .notNull(),
    noticeId: text("notice_id")
      .references(() => notifications.id, { onDelete: "cascade" })
      .notNull(),
    preferences: jsonb("preferences").$type<PushPreferences>().notNull(),
    banner: text("banner", {
      enum: ["all", "mentions_replies_dms", "off"],
    }).notNull(),
    muted: boolean().notNull(),
    enqueuedAt: time("enqueued_at").notNull().defaultNow(),
    dueAt: time("due_at").notNull().defaultNow(),
    attempts: integer().notNull().default(0),
    lease: uuid(),
  },
  (t) => [
    primaryKey({
      name: "ws_push_delivery_pk",
      columns: [t.deviceId, t.noticeId],
    }),
    index("ws_push_delivery_due").on(t.dueAt),
    index("ws_push_delivery_notice").on(t.noticeId),
  ],
);
