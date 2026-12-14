import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { threads } from "./conversations.ts";
import { internalSchema } from "./namespace.ts";
export const harnessSessions = internalSchema.table(
  "ws_harness_session",
  {
    id: uuid().primaryKey().defaultRandom(),
    aiThreadId: text("ai_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    sessionRef: uuid("session_ref").notNull(),
    deviceName: text("device_name").notNull(),
    ended: boolean().notNull().default(false),
  },
  (t) => [unique().on(t.aiThreadId, t.sessionRef)],
);
export const sessionRequests = internalSchema.table(
  "ws_session_request",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => harnessSessions.id, { onDelete: "cascade" }),
    requestKey: text("request_key").notNull(),
    revision: integer().notNull(),
    state: text({
      enum: ["pending", "answered", "declined", "canceled", "expired"],
    }).notNull(),
    display: jsonb().notNull(),
    cursor: bigserial({ mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.requestKey] }),
    index().on(t.sessionId, t.cursor),
  ],
);
