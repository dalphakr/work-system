import type { Transaction } from "@work-system/db";
import { sql } from "drizzle-orm";

// A pending promotion changes whether Join may provision GitHub access.
// Serialize just that member, before either path locks projects or emits.
export async function lockPromotion(db: Transaction, memberId: string) {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${memberId}, 937))`,
  );
}
