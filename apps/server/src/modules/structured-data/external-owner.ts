import { members } from "@work-system/db/schema/account";
import {
  externalRdbs as connections,
  externalRdbMembers as roster,
} from "@work-system/db/schema/external-rdb";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";

export async function lockActiveRegistrant(ctx: CommandContext) {
  const [active] = await ctx.db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.id, ctx.actor.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    )
    .for("share");
  if (!active) throw new CommandError("not_found", "Member not found.", 404);
}

type Ownership = { id: string; ownerId: string; createdAt: Date };
async function transfer(
  ctx: CommandContext,
  rdb: Ownership,
  successor: string,
) {
  // An original registrant joined on creation. Later owners keep their original membership timestamp.
  await ctx.db
    .insert(roster)
    .values({ rdbId: rdb.id, memberId: rdb.ownerId, joinedAt: rdb.createdAt })
    .onConflictDoUpdate({
      target: [roster.rdbId, roster.memberId],
      set: { admin: false },
    });
  await ctx.db
    .update(connections)
    .set({ ownerId: successor })
    .where(eq(connections.id, rdb.id));
}
async function announce(
  ctx: CommandContext,
  rdbId: string,
  oldId: string,
  newId: string,
) {
  const audience = { type: "rdb" as const, id: rdbId };
  for (const [memberId, role] of [
    [oldId, "member"],
    [newId, "owner"],
  ] as const)
    await ctx.emit("rdb.memberChanged", { rdbId, memberId, role }, audience);
}
// Serialize elections so a concurrent deactivation sees any ownership just transferred to its member.
// Take all database row locks before project or database events advance the workspace sequence.
export async function prepareExternalTransfers(
  ctx: CommandContext,
  memberId: string,
) {
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('external-rdb-owner:' || ${ctx.actor.workspaceId}::text,0))`,
  );
  const owned = await ctx.db
    .select({
      id: connections.id,
      ownerId: connections.ownerId,
      createdAt: connections.createdAt,
    })
    .from(connections)
    .where(
      and(
        eq(connections.workspaceId, ctx.actor.workspaceId),
        eq(connections.ownerId, memberId),
      ),
    )
    .orderBy(asc(connections.id))
    .for("no key update");
  const changes: { id: string; successor: string }[] = [];
  for (const rdb of owned) {
    const [next] = await ctx.db
      .select({ id: members.id })
      .from(roster)
      .innerJoin(members, eq(members.id, roster.memberId))
      .where(
        and(
          eq(roster.rdbId, rdb.id),
          eq(members.workspaceId, ctx.actor.workspaceId),
          eq(members.active, true),
        ),
      )
      .orderBy(desc(roster.admin), asc(roster.joinedAt), asc(roster.memberId))
      .limit(1);
    if (next) {
      await transfer(ctx, rdb, next.id);
      changes.push({ id: rdb.id, successor: next.id });
    }
  }
  return async () => {
    for (const { id, successor } of changes)
      await announce(ctx, id, memberId, successor);
  };
}
// The joining account and RDB row are locked by the caller. A public join may
// take ownership only while the previous owner is still inactive.
export async function claimOnPublicJoin(ctx: CommandContext, rdb: Ownership) {
  const [owner] = await ctx.db
    .select({ active: members.active })
    .from(members)
    .where(
      and(
        eq(members.id, rdb.ownerId),
        eq(members.workspaceId, ctx.actor.workspaceId),
      ),
    );
  if (!owner || owner.active) return false;
  await transfer(ctx, rdb, ctx.actor.memberId);
  await announce(ctx, rdb.id, rdb.ownerId, ctx.actor.memberId);
  return true;
}
