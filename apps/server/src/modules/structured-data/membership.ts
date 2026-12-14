import { workspaces } from "@work-system/db/schema/account";
import { builtinRdbMembers } from "@work-system/db/schema/builtin-rdb";
import { rdbCommands } from "@work-system/protocol/rdb";
import { eq } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  lockRdbNotifications,
  revokeRdbNotifications,
} from "../conversations/revoked-notifications.ts";
import {
  registerMembershipManagement,
  selfMembership,
} from "./external-membership.ts";
import { readableBuiltin } from "./rdb.ts";

async function membershipTarget(
  ctx: CommandContext,
  rdbId: string,
  leaving: boolean,
) {
  const target = await readableBuiltin(ctx, rdbId, false);
  if (!target) throw new CommandError("not_found", "Database not found.", 404);
  if (leaving && target.summary.my_role === "owner")
    throw new CommandError("forbidden", "The database owner can't leave.", 403);
  return target.summary;
}

export function registerRdbMembership(registry: Registry) {
  registerMembershipManagement(registry);
  for (const command of [rdbCommands.join, rdbCommands.leave]) {
    const leaving = command === rdbCommands.leave;
    registry.onAgentAction(command.name, async (raw, ctx, mode) => {
      const input = command.input.parse(raw);
      // A successful private leave can only replay its own stored receipt.
      if (mode !== "replay" || !leaving) {
        if (input.rdbId === ctx.actor.workspaceId)
          await membershipTarget(ctx, input.rdbId, leaving);
        else await selfMembership(ctx, input.rdbId, leaving, false);
      }
      return {
        requiresApproval: true,
        effect: { command: command.name, input },
      };
    });
    registry.register(command, async ({ rdbId }, ctx) => {
      if (rdbId !== ctx.actor.workspaceId)
        return selfMembership(ctx, rdbId, leaving, true);
      if (leaving) {
        const precheck = await membershipTarget(ctx, rdbId, true);
        if (precheck.my_role !== null)
          await lockRdbNotifications(ctx, rdbId, {
            kind: "member",
            userId: ctx.actor.memberId,
          });
      }
      // Serialize membership with workspace ownership transfer and event sequence updates.
      await ctx.db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, rdbId))
        .for("no key update");
      const target = await membershipTarget(ctx, rdbId, leaving);
      if (
        (leaving && target.my_role === null) ||
        (!leaving && target.my_role !== null)
      )
        return { rdbId, my_role: target.my_role, changed: false };
      const memberId = ctx.actor.memberId;
      if (leaving) {
        await ctx.db
          .delete(builtinRdbMembers)
          .where(eq(builtinRdbMembers.memberId, memberId));
        if (target.visibility === "private")
          await revokeRdbNotifications(ctx, rdbId, {
            kind: "member",
            userId: memberId,
          });
      } else await ctx.db.insert(builtinRdbMembers).values({ memberId });
      const role = leaving ? null : ("member" as const);
      await ctx.emit(
        "rdb.memberChanged",
        { rdbId, memberId, role },
        { type: "rdb", id: rdbId },
      );
      if (leaving && target.visibility === "private")
        await ctx.emit(
          "rdb.accessRevoked",
          { rdbId },
          { type: "member", id: memberId },
        );
      return { rdbId, my_role: role, changed: true };
    });
  }
}
