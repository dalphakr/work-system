import { sql } from "drizzle-orm";
import { check, text } from "drizzle-orm/pg-core";
import { session } from "./account.ts";
import { internalSchema } from "./namespace.ts";

export const sessionRegistrations = internalSchema.table(
  "ws_session_registration",
  {
    sessionId: text("session_id")
      .primaryKey()
      .references(() => session.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
  },
  (t) => [
    check(
      "ws_session_registration_device_id_check",
      sql`${t.deviceId} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);
