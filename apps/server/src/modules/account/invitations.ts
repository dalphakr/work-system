import type { Transaction } from "@work-system/db";
import { invitations, members, user } from "@work-system/db/schema/account";
import { accountCommands as commands } from "@work-system/protocol";
import { and, desc, eq, gte, or, sql } from "drizzle-orm";
import { optionalShareOrigin } from "../../integrated-network.ts";
import { externalLinkOrigin, sharedLinkOrigin } from "../../public-origin.js";
import { CommandError, type Registry, requireRole } from "../../registry.js";
import { invitationId, invitationToken, type RequestState } from "./auth.js";
import { mailEnabled } from "./mail.ts";
import { currentRequest } from "./request.js";
export function view(
  row: typeof invitations.$inferSelect,
  state: RequestState,
  origin: string | null = optionalShareOrigin(externalLinkOrigin(state.origin)),
): import("zod").input<typeof commands.createInvite.output> {
  // Reissuing frees the unique pending slot by marking its old row revoked.
  // If it had already expired, preserve the original reason for the recipient.
  const expired =
    (row.status === "pending" && row.expiresAt.getTime() <= Date.now()) ||
    (row.status === "revoked" && row.expiresAt <= row.updatedAt);
  const status = expired ? "expired" : row.status;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expiresAt.toISOString(),
    status,
    link:
      status === "pending" && origin
        ? `${origin}/invite/${invitationToken(row.id, state.secret)}`
        : null,
  };
}
export async function lockEmail(db: Transaction, email: string) {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${email}, 913))`,
  );
}
export async function findInvitation(
  db: Transaction,
  token: string,
  state: RequestState,
  lock = false,
) {
  const id = invitationId(token, state.secret);
  const query = () =>
    db.select().from(invitations).where(eq(invitations.id, id));
  let [row] = await query();
  if (row && lock) {
    await lockEmail(db, row.email);
    [row] = await query().for("update");
  }
  if (!row) throw new CommandError("not_found", "Invitation not found.", 404);
  return row;
}
export function registerInvitations(registry: Registry) {
  registry.register(
    commands.createInvite,
    async ({ email, role, request_id: requestId }, ctx) => {
      const [member] = await ctx.db
        .select()
        .from(members)
        .where(
          and(
            eq(members.id, ctx.actor.memberId),
            eq(members.workspaceId, ctx.actor.workspaceId),
          ),
        )
        .for("share");
      if (!member?.active)
        throw new CommandError("forbidden", "Permission denied.", 403);
      requireRole({ ...ctx.actor, role: member.role }, "owner", "admin");
      if (role === "admin" && member.role !== "owner")
        throw new CommandError(
          "forbidden",
          "Only the owner may invite an admin.",
          403,
        );
      if (requestId) {
        await ctx.db.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${ctx.actor.memberId + ":" + requestId},914))`,
        );
      }
      await lockEmail(ctx.db, email);
      if (requestId) {
        const [previous] = await ctx.db
          .select()
          .from(invitations)
          .where(
            and(
              eq(invitations.creatorId, member.id),
              eq(invitations.requestId, requestId),
              eq(invitations.workspaceId, member.workspaceId),
            ),
          )
          .for("update");
        if (previous) {
          if (previous.email !== email || previous.role !== role)
            throw new CommandError(
              "conflict",
              "This invitation request was used for different details.",
              409,
            );
          return view(
            previous,
            currentRequest(),
            previous.requestOrigin ?? undefined,
          );
        }
      }
      const [existing] = await ctx.db
        .select({ active: members.active })
        .from(user)
        .innerJoin(members, eq(user.id, members.id))
        .where(eq(user.email, email));
      if (existing)
        throw new CommandError(
          existing.active ? "already_a_member" : "member_deactivated",
          existing.active
            ? "Already a workspace member."
            : "Reactivate this member instead.",
          409,
        );
      const [pending] = await ctx.db
        .select()
        .from(invitations)
        .where(
          and(
            eq(invitations.workspaceId, member.workspaceId),
            eq(invitations.email, email),
            eq(invitations.status, "pending"),
          ),
        )
        .for("update");
      if (
        pending?.role === "admin" &&
        pending.expiresAt.getTime() > Date.now() &&
        member.role !== "owner"
      )
        throw new CommandError(
          "forbidden",
          "Only the owner may replace an admin invitation.",
          403,
        );
      const origin = sharedLinkOrigin(currentRequest().origin);
      if (pending)
        await ctx.db
          .update(invitations)
          .set({ status: "revoked", updatedAt: new Date() })
          .where(eq(invitations.id, pending.id));
      const [row] = await ctx.db
        .insert(invitations)
        .values({
          email,
          role,
          requestId,
          requestOrigin: requestId ? origin : null,
          emailDelivery: mailEnabled ? "pending" : "disabled",
          creatorId: ctx.actor.memberId,
          workspaceId: ctx.actor.workspaceId,
          expiresAt: new Date(Date.now() + 7 * 86400000),
        })
        .returning();
      if (!row) throw new Error("Invitation was not created");
      await ctx.emit("invitation.updated", { id: row.id }, { type: "admins" });
      const request = currentRequest();
      const created = view(row, request, origin);
      request.createdInvitationId = row.id;
      request.createdInvitation = {
        id: created.id,
        email: created.email,
        link: created.link,
      };
      return created;
    },
  );
  registry.register(commands.listInvites, async (_, ctx) => {
    requireRole(ctx.actor, "owner", "admin");
    const cutoff = new Date(Date.now() - 30 * 86400000);
    const rows = await ctx.db
      .select({ invitation: invitations, inviterName: user.name })
      .from(invitations)
      .innerJoin(user, eq(invitations.creatorId, user.id))
      .where(
        and(
          eq(invitations.workspaceId, ctx.actor.workspaceId),
          // Keep history for 30 days from acceptance, revocation or expiry.
          // A replacement must not put an expired invite back on the list.
          or(
            eq(invitations.status, "pending"),
            gte(invitations.updatedAt, cutoff),
          ),
          or(
            eq(invitations.status, "accepted"),
            gte(invitations.expiresAt, cutoff),
          ),
        ),
      )
      .orderBy(desc(invitations.updatedAt), desc(invitations.id));
    return {
      invites: rows.map(({ invitation, inviterName }) => {
        const item = view(invitation, currentRequest());
        return {
          ...item,
          inviterName,
          link:
            ctx.actor.role === "admin" && item.role === "admin"
              ? null
              : item.link,
        };
      }),
    };
  });
  registry.register(commands.revokeInvite, async ({ id }, ctx) => {
    requireRole(ctx.actor, "owner", "admin");
    const [row] = await ctx.db
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.id, id),
          eq(invitations.workspaceId, ctx.actor.workspaceId),
        ),
      )
      .for("update");
    if (!row) throw new CommandError("not_found", "Invitation not found.", 404);
    if (row.role === "admin") requireRole(ctx.actor, "owner");
    if (view(row, currentRequest()).status !== "pending")
      throw new CommandError(
        "invalid_invitation",
        "Invitation is no longer pending.",
        409,
      );
    await ctx.db
      .update(invitations)
      .set({ status: "revoked", updatedAt: new Date() })
      .where(eq(invitations.id, id));
    await ctx.emit("invitation.updated", { id }, { type: "admins" });
    return { ok: true as const };
  });
}
