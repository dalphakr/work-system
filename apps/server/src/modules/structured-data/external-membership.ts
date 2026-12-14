import { members, workspaces } from "@work-system/db/schema/account";
import { builtinRdbMembers } from "@work-system/db/schema/builtin-rdb";
import { externalRdbMembers as roster } from "@work-system/db/schema/external-rdb";
import { rdbCommands } from "@work-system/protocol/rdb";
import { and, eq, inArray } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  lockRdbNotifications,
  revokeRdbNotifications,
} from "../conversations/revoked-notifications.ts";
import { readableBuiltin } from "./builtin-access.ts";
import { claimOnPublicJoin, lockActiveRegistrant } from "./external-owner.ts";
import { externalMembershipTarget } from "./external-rdb.ts";

type Target = Pick<
  Awaited<ReturnType<typeof externalMembershipTarget>>,
  "id" | "role" | "private"
> & { ownerId: string | null };
async function managementTarget(
  ctx: CommandContext,
  rdbId: string,
  write: boolean,
): Promise<Target> {
  if (rdbId !== ctx.actor.workspaceId)
    return externalMembershipTarget(ctx, rdbId, write);
  if (write)
    await ctx.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, rdbId))
      .for("no key update");
  const target = await readableBuiltin(ctx, rdbId, false);
  if (!target) throw new CommandError("not_found", "Database not found.", 404);
  const [owner] = await ctx.db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, rdbId),
        eq(members.role, "owner"),
        eq(members.active, true),
      ),
    );
  return {
    id: rdbId,
    role: target.summary.my_role,
    private: target.summary.visibility === "private",
    ownerId: owner?.id ?? null,
  };
}
function builtinMemberKey(ctx: CommandContext, memberId: string) {
  return and(
    eq(builtinRdbMembers.memberId, memberId),
    inArray(
      builtinRdbMembers.memberId,
      ctx.db
        .select({ id: members.id })
        .from(members)
        .where(eq(members.workspaceId, ctx.actor.workspaceId)),
    ),
  );
}
function requireManager(target: Target, ownerOnly = false) {
  if (target.role !== "owner" && (ownerOnly || target.role !== "admin"))
    throw new CommandError("forbidden", "Permission denied.", 403);
}
function memberKey(rdbId: string, memberId: string) {
  return and(eq(roster.rdbId, rdbId), eq(roster.memberId, memberId));
}
async function changed(
  ctx: CommandContext,
  target: Target,
  memberId: string,
  role: "member" | "admin" | null,
) {
  const rdbId = target.id;
  await ctx.emit(
    "rdb.memberChanged",
    { rdbId, memberId, role },
    { type: "rdb", id: rdbId },
  );
  if (role === null && target.private)
    await ctx.emit(
      "rdb.accessRevoked",
      { rdbId },
      { type: "member", id: memberId },
    );
}
export async function selfMembership(
  ctx: CommandContext,
  rdbId: string,
  leaving: boolean,
  write: boolean,
) {
  if (write && leaving) {
    const pre = await externalMembershipTarget(ctx, rdbId, false);
    if (pre.private && pre.role && pre.role !== "owner")
      await lockRdbNotifications(ctx, pre.id, {
        kind: "member",
        userId: ctx.actor.memberId,
      });
  }
  if (write && !leaving) await lockActiveRegistrant(ctx);
  const target = await externalMembershipTarget(ctx, rdbId, write);
  if (leaving && target.role === "owner")
    throw new CommandError("forbidden", "The database owner can't leave.", 403);
  if (!write || (leaving ? target.role === null : target.role !== null))
    return { rdbId, my_role: target.role, changed: false };
  const memberId = ctx.actor.memberId;
  if (leaving) {
    await ctx.db.delete(roster).where(memberKey(rdbId, memberId));
    if (target.private) {
      const affected = await revokeRdbNotifications(ctx, rdbId, {
        kind: "member",
        userId: memberId,
      });
      for (const userId of affected)
        await ctx.emit(
          "notification.updated",
          {},
          { type: "member", id: userId },
        );
    }
  } else {
    await ctx.db.insert(roster).values({ rdbId, memberId });
    if (!target.private && (await claimOnPublicJoin(ctx, target)))
      return { rdbId, my_role: "owner" as const, changed: true };
  }
  const role = leaving ? null : ("member" as const);
  await changed(ctx, target, memberId, role);
  return { rdbId, my_role: role, changed: true };
}

export function registerMembershipManagement(registry: Registry) {
  for (const command of [
    rdbCommands.addMembers,
    rdbCommands.setMemberRole,
    rdbCommands.removeMember,
  ]) {
    registry.onAgentAction(command.name, async (raw, ctx) => {
      const input = command.input.parse(raw);
      const target = await managementTarget(ctx, input.rdbId, false);
      requireManager(target, command === rdbCommands.setMemberRole);
      return {
        requiresApproval: true,
        effect: { command: command.name, input },
      };
    });
  }
  registry.register(
    rdbCommands.addMembers,
    async ({ rdbId, memberIds }, ctx) => {
      const target = await managementTarget(ctx, rdbId, true);
      requireManager(target);
      const ids = [...new Set(memberIds)]
        .filter((id) => id !== target.ownerId)
        .sort();
      if (!ids.length) return { rdbId, changed: false };
      const eligible = await ctx.db
        .select({ id: members.id })
        .from(members)
        .where(
          and(
            eq(members.workspaceId, ctx.actor.workspaceId),
            eq(members.active, true),
            inArray(members.id, ids),
          ),
        );
      if (eligible.length !== ids.length)
        throw new CommandError("not_found", "Member not found.", 404);
      const added =
        rdbId === ctx.actor.workspaceId
          ? await ctx.db
              .insert(builtinRdbMembers)
              .values(ids.map((memberId) => ({ memberId })))
              .onConflictDoNothing()
              .returning({ id: builtinRdbMembers.memberId })
          : await ctx.db
              .insert(roster)
              .values(ids.map((memberId) => ({ rdbId, memberId })))
              .onConflictDoNothing()
              .returning({ id: roster.memberId });
      for (const { id } of added) await changed(ctx, target, id, "member");
      return { rdbId, changed: added.length > 0 };
    },
  );
  registry.register(
    rdbCommands.removeMember,
    async ({ rdbId, memberId }, ctx) => {
      const precheck = await managementTarget(ctx, rdbId, false);
      requireManager(precheck);
      if (memberId === precheck.ownerId)
        throw new CommandError(
          "forbidden",
          "The database owner can't be removed.",
          403,
        );
      await lockRdbNotifications(ctx, precheck.id, {
        kind: "member",
        userId: memberId,
      });
      const target = await managementTarget(ctx, rdbId, true);
      requireManager(target);
      if (memberId === target.ownerId)
        throw new CommandError(
          "forbidden",
          "The database owner can't be removed.",
          403,
        );
      const removed =
        rdbId === ctx.actor.workspaceId
          ? await ctx.db
              .delete(builtinRdbMembers)
              .where(builtinMemberKey(ctx, memberId))
              .returning({ id: builtinRdbMembers.memberId })
          : await ctx.db
              .delete(roster)
              .where(memberKey(rdbId, memberId))
              .returning({ id: roster.memberId });
      if (removed.length) {
        if (target.private) {
          const affected = await revokeRdbNotifications(ctx, rdbId, {
            kind: "member",
            userId: memberId,
          });
          for (const userId of affected)
            await ctx.emit(
              "notification.updated",
              {},
              { type: "member", id: userId },
            );
        }
        await changed(ctx, target, memberId, null);
      }
      return { rdbId, changed: removed.length > 0 };
    },
  );
  registry.register(
    rdbCommands.setMemberRole,
    async ({ rdbId, memberId, role }, ctx) => {
      const target = await managementTarget(ctx, rdbId, true);
      requireManager(target, true);
      if (memberId === target.ownerId)
        throw new CommandError(
          "forbidden",
          "The database owner's role can't be changed.",
          403,
        );
      const builtin = rdbId === ctx.actor.workspaceId;
      const table = builtin ? builtinRdbMembers : roster;
      const key = builtin
        ? builtinMemberKey(ctx, memberId)
        : memberKey(rdbId, memberId);
      const [current] = await ctx.db
        .select({ admin: table.admin })
        .from(table)
        .innerJoin(members, eq(members.id, table.memberId))
        .where(
          and(
            key,
            eq(members.workspaceId, ctx.actor.workspaceId),
            eq(members.active, true),
          ),
        );
      if (!current)
        throw new CommandError("not_found", "Member not found.", 404);
      const admin = role === "admin";
      if (current.admin === admin) return { rdbId, changed: false };
      await ctx.db.update(table).set({ admin }).where(key);
      await changed(ctx, target, memberId, role);
      return { rdbId, changed: true };
    },
  );
}
