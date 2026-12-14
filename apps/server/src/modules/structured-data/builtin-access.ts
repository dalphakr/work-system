import { members } from "@work-system/db/schema/account";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import type { RdbSummary } from "@work-system/protocol/rdb";
import { and, eq, exists, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";

export function activeParticipant(ctx: Pick<CommandContext, "db">) {
  return and(
    eq(members.active, true),
    or(
      eq(members.role, "owner"),
      exists(
        ctx.db
          .select({ id: builtinRdbMembers.memberId })
          .from(builtinRdbMembers)
          .where(eq(builtinRdbMembers.memberId, members.id)),
      ),
    ),
  );
}

export function builtinReader(
  ctx: Pick<CommandContext, "db" | "actor">,
  id: string,
  includeCount: boolean,
) {
  // Workspace ownership is authoritative even immediately after a transfer.
  const { workspaceId, memberId } = ctx.actor;
  return ctx.db
    .select({
      workspaceId: sql<string>`${members.workspaceId}`.as(
        "reader_workspace_id",
      ),
      memberCount: includeCount
        ? ctx.db.$count(
            members,
            and(eq(members.workspaceId, workspaceId), activeParticipant(ctx)),
          )
        : sql<number>`0`,
      workspaceRole: members.role,
      explicitMember: builtinRdbMembers.memberId,
      admin: builtinRdbMembers.admin,
      settings: builtinRdbSettings,
    })
    .from(members)
    .leftJoin(builtinRdbMembers, eq(builtinRdbMembers.memberId, members.id))
    .leftJoin(
      builtinRdbSettings,
      eq(builtinRdbSettings.workspaceId, members.workspaceId),
    )
    .where(
      and(
        eq(members.workspaceId, workspaceId),
        eq(members.id, memberId),
        eq(members.active, true),
        eq(members.workspaceId, id),
        or(
          isNull(builtinRdbSettings.workspaceId),
          eq(builtinRdbSettings.private, false),
          eq(members.role, "owner"),
          isNotNull(builtinRdbMembers.memberId),
        ),
      ),
    );
}

export async function readableBuiltin(
  ctx: Pick<CommandContext, "db" | "actor">,
  id: string,
  includeCount: boolean,
) {
  const [row] = await builtinReader(ctx, id, includeCount);
  if (!row) return null;
  const role =
    row.workspaceRole === "owner"
      ? "owner"
      : row.explicitMember
        ? row.admin
          ? "admin"
          : "member"
        : null;

  const summary: RdbSummary = {
    id,
    name: "workspace",
    display_name: row.settings?.displayName ?? "Workspace",
    kind: "builtin",
    status: "available",
    visibility: row.settings?.private ? "private" : "public",
    my_role: role,
    // Connection capability (DX-05). Editing also requires RDB membership.
    can_write: true,
    require_review: row.settings?.requireReview ?? true,
  };
  return { summary, memberCount: row.memberCount };
}
