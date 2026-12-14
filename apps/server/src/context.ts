import {
  type Database,
  separatePoolsOf,
  type Transaction,
} from "@work-system/db";
import { events, workspaces } from "@work-system/db/schema/account";
import { eq, sql } from "drizzle-orm";
import type { Actor, Audience, CommandContext } from "./registry.js";
export async function emitWorkspaceEvent(
  db: Transaction,
  workspaceId: string,
  type: string,
  payload: Record<string, unknown>,
  audience: Audience,
) {
  const [row] = await db
    .update(workspaces)
    .set({ sequence: sql`${workspaces.sequence}+1` })
    .where(eq(workspaces.id, workspaceId))
    .returning({ sequence: workspaces.sequence });
  if (!row) throw new Error("Workspace disappeared");
  await db.insert(events).values({
    workspaceId: workspaceId,
    sequence: row.sequence,
    type,
    payload,
    audience,
  });
  // Wakes this workspace's event sockets when the transaction commits.
  await db.execute(sql`select pg_notify('ws_events', ${workspaceId})`);
}
export function context(db: Transaction, actor: Actor): CommandContext {
  return {
    db,
    actor,
    emit: (type, payload, audience) =>
      emitWorkspaceEvent(db, actor.workspaceId, type, payload, audience),
  };
}
/** A command context that can publish progress before its transaction ends. */
export function commandContext(
  root: Database,
  db: Transaction,
  actor: Actor,
  rollbacks: (() => Promise<void>)[],
): CommandContext {
  const own = context(db, actor);
  const separate = separatePoolsOf(root);
  let emitted = false;
  return {
    ...own,
    emit: (type, payload, audience) => {
      emitted = true;
      return own.emit(type, payload, audience);
    },
    emitNow: async (type, payload, audience) => {
      // After an emit the command transaction holds the workspace sequence
      // row, so a separate transaction would wait for it forever.
      if (emitted)
        throw new Error("emitNow must run before the command emits an event.");
      await separate.announcements.transaction((announcement) =>
        context(announcement, actor).emit(type, payload, audience),
      );
    },
    onRollback: (task) => {
      rollbacks.push(() => {
        // Rollback tasks run after the command transaction has ended.
        emitted = false;
        return task();
      });
    },
    commitNow: (work) => separate.commits.transaction(work),
  };
}

/** Runs the rollback tasks a failed command registered, then rethrows. */
export async function afterRollback(
  error: unknown,
  rollbacks: (() => Promise<void>)[],
  command: string,
): Promise<never> {
  // A database failure becomes a bare 500, so keep which command hit which
  // SQLSTATE (for example 40P01 for a deadlock). The message can hold data.
  // Drizzle wraps the driver's PostgresError in cause.
  const cause = error instanceof Error ? error.cause : undefined;
  const sqlState = [error, cause]
    .map((value) =>
      value instanceof Error &&
      value.name === "PostgresError" &&
      "code" in value
        ? value.code
        : undefined,
    )
    .find((code) => typeof code === "string");
  if (sqlState)
    console.error(`Command ${command} failed with SQLSTATE ${sqlState}`);
  for (const task of rollbacks.splice(0))
    await task().catch((failure) =>
      console.error(`Rollback task failed for ${command}`, failure),
    );
  throw error;
}
