import { sql } from "drizzle-orm";
import type { Transaction } from "../index.js";

export const dropProjectRootStatement =
  'ALTER TABLE "work_system_internal"."projects" DROP COLUMN "root_path";';

export async function removeEmptyProjectRoot(tx: Transaction) {
  // Keep concurrent writers out between the value check and the DDL.
  await tx.execute(
    sql`lock table "work_system_internal"."projects" in access exclusive mode`,
  );
  const rows = await tx.execute(sql`
    select 1 from "work_system_internal"."projects" where "root_path" is distinct from '' limit 1
  `);
  if (rows.length) {
    throw new Error(
      "Cannot remove projects.root_path while a project has a nonempty or null path. Resolve legacy project paths before upgrading.",
    );
  }
  await tx.execute(
    sql`alter table "work_system_internal"."projects" drop column "root_path" restrict`,
  );
}
