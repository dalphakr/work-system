import { members } from "@work-system/db/schema/account";
import { eq } from "drizzle-orm";
import { openInstalledDatabase } from "./installed-database.ts";
import { resetLink } from "./modules/account/mail.js";

const origin = new URL(
  process.env.WORK_SYSTEM_PUBLIC_URL ??
    `http://127.0.0.1:${process.env.PORT ?? 3000}`,
).origin;
const database = await openInstalledDatabase();
try {
  const link = await database.db.transaction(async (db) => {
    const [owner] = await db
      .select({ id: members.id })
      .from(members)
      .where(eq(members.role, "owner"));
    if (!owner) throw new Error("This workspace has no owner.");
    return resetLink(db, owner.id, origin);
  });
  console.log(link);
} finally {
  await database.close();
}
