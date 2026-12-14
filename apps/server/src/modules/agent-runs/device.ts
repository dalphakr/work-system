import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
export const deviceHash = (key: string) =>
  createHash("sha256").update(key).digest("hex");
export const matchesDevice = (digest: string, key: string | undefined) =>
  !!key &&
  timingSafeEqual(
    Buffer.from(digest, "hex"),
    Buffer.from(deviceHash(key), "hex"),
  );

export function lockQueue(ctx: CommandContext, threadId: string) {
  return ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${threadId},1409))`,
  );
}
