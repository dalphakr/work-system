import type { openDatabase } from "@work-system/db/connection";
import { currentRequest } from "./modules/account/request.ts";
import type { CommandContext } from "./registry.ts";

// Called inside the authenticated command dispatcher. No viewer fields are
// accepted from a command payload or from SQL.
export function readMemberDirectory(
  pool: Awaited<ReturnType<typeof openDatabase>>["userSql"],
  ctx: CommandContext,
) {
  return pool.readMembers({
    db: ctx.db,
    actor: ctx.actor,
    sessionId: currentRequest().sessionId,
  });
}

export function readProjectDirectory(
  pool: Awaited<ReturnType<typeof openDatabase>>["userSql"],
  ctx: CommandContext,
  source: "member" | "plugin",
) {
  return pool.readProjectDirectory(
    {
      db: ctx.db,
      actor: ctx.actor,
      sessionId: currentRequest().sessionId,
    },
    source,
  );
}
