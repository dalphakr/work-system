import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Transaction } from "@work-system/db";
import {
  delegatedSessions,
  events,
  invitations,
  members,
  models,
  passwordResets,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import {
  accountCommands as a,
  settingsCommands as s,
} from "@work-system/protocol";
import { and, asc, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { sharedLinkOrigin } from "../../public-origin.js";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
  requireRole,
} from "../../registry.js";
import { workspaceReadStamp } from "../../workspace-read-stamp.js";
import {
  lockRdbNotifications,
  revokeRdbNotifications,
} from "../conversations/revoked-notifications.ts";
import { checkPins } from "../plugins/pins.ts";
import { registerRun } from "../plugins/widget-results.ts";
import { readableBuiltin } from "../structured-data/builtin-access.ts";
import { prepareExternalTransfers } from "../structured-data/external-owner.ts";
import { auth, cookies, hash } from "./auth.js";
import { lockEmail } from "./invitations.js";
import { resetLink } from "./mail.js";
import { lockPromotion } from "./ownership.ts";
import { avatar, confirmPassword } from "./profile.js";
import {
  deactivationPlan,
  directManager,
  needsOwnerTransfer,
  transferProjectOwners,
} from "./project-owners.ts";
import { currentRequest, requests } from "./request.js";
export const fields = {
  id: members.id,
  name: user.name,
  email: user.email,
  avatar: user.image,
  role: members.role,
  active: members.active,
};
export async function getMember(db: Transaction, id: string) {
  const [row] = await db
    .select(fields)
    .from(members)
    .innerJoin(user, eq(user.id, members.id))
    .where(eq(members.id, id));
  if (!row) throw new CommandError("not_found", "Member not found.", 404);
  return row;
}
export async function getWorkspace(db: Transaction) {
  const [workspace] = await db
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .limit(1);
  return workspace ?? null;
}
export async function identityFor(db: Transaction, id: string) {
  const workspace = await getWorkspace(db);
  if (!workspace)
    throw new CommandError(
      "setup_required",
      "Set up this workspace first.",
      409,
    );
  return { workspace, member: await getMember(db, id) };
}
async function manage(
  ctx: CommandContext,
  id: string,
  options: { preflight?: boolean; successors?: string[] } = {},
) {
  requireRole(ctx.actor, "owner", "admin");
  if (id === ctx.actor.memberId)
    throw new CommandError("forbidden", "Permission denied.", 403);
  // Lock the manager, target and all nominees together. A concurrent role
  // change or deactivation must finish before we check any of their roles.
  const ids = [
    ...new Set([ctx.actor.memberId, id, ...(options.successors ?? [])]),
  ];
  const query = ctx.db
    .select({ id: members.id, active: members.active, role: members.role })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, ctx.actor.workspaceId),
        inArray(members.id, ids),
      ),
    )
    .orderBy(members.id);
  const rows = await (options.preflight ? query : query.for("no key update"));
  const actor = rows.find((m) => m.id === ctx.actor.memberId);
  const target = rows.find((m) => m.id === id);
  if (!actor?.active || actor.role !== ctx.actor.role)
    throw new CommandError("forbidden", "Permission denied.", 403);
  if (!target) throw new CommandError("not_found", "Member not found.", 404);
  if (
    target.role === "owner" ||
    (ctx.actor.role === "admin" && target.role !== "member")
  )
    throw new CommandError("forbidden", "Permission denied.", 403);
  if (rows.length !== ids.length)
    throw new CommandError(
      "invalid_project_owner",
      "Choose an active project member.",
      409,
    );
  return target;
}
// The floating tab setting shares the navigation jsonb so existing profiles need no migration.
const clickOutsideKey = "floating.clickOutside";
export function memberPreferences(
  row:
    | Pick<
        typeof members.$inferSelect,
        "preferences" | "sidebarOpenMode" | "diffView" | "pinnedPlugins"
      >
    | undefined,
) {
  const { [clickOutsideKey]: clickOutside, ...navigation } =
    row?.preferences ?? {};
  return {
    navigation,
    floatingClickOutside:
      clickOutside === "minimize"
        ? ("minimize" as const)
        : ("keepOpen" as const),
    sidebarOpenMode: row?.sidebarOpenMode ?? "preview",
    diffView: row?.diffView ?? "unified",
    pinnedPlugins: row?.pinnedPlugins ?? [],
  };
}
export function registerMembers(r: Registry) {
  r.register(a.getSession, async (input, ctx) => {
    const { includeReadStamp, includeDiscussionScope } = input;
    const [row] = await ctx.db
      .select({
        member: fields,
        workspace: { id: workspaces.id, name: workspaces.name },
        sequence: workspaces.sequence,
        latestType: includeReadStamp
          ? sql<
              string | null
            >`(select ${events.type} from ${events} where ${events.workspaceId} = ${workspaces.id} and ${events.sequence} = ${workspaces.sequence})`
          : sql<null>`null`,
        preferences: members.preferences,
        sidebarOpenMode: members.sidebarOpenMode,
        diffView: members.diffView,
        pinnedPlugins: members.pinnedPlugins,
      })
      .from(members)
      .innerJoin(user, eq(user.id, members.id))
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(
        and(
          eq(members.id, ctx.actor.memberId),
          eq(workspaces.id, ctx.actor.workspaceId),
        ),
      );
    if (!row) throw new CommandError("not_found", "Member not found.", 404);
    const request = requests.getStore();
    return {
      member: row.member,
      workspace: row.workspace,
      preferences: memberPreferences(row),
      ...(includeDiscussionScope && {
        supportsDiscussionScope: true as const,
      }),
      ...(includeReadStamp &&
        !ctx.actor.agentId &&
        !ctx.actor.runId &&
        request?.sessionId && {
          initialReadStamp: workspaceReadStamp(
            ctx.actor,
            request.sessionId,
            row.sequence,
            row.latestType,
          ),
        }),
    };
  });
  r.register(a.listMembers, async (input, ctx) => {
    const rows = await ctx.db
      .select({ ...fields, needsTransfer: needsOwnerTransfer(ctx) })
      .from(members)
      .innerJoin(user, eq(user.id, members.id))
      .where(
        and(
          eq(members.workspaceId, ctx.actor.workspaceId),
          input.status === "all" || input.includeDeactivated
            ? undefined
            : eq(members.active, input.status !== "deactivated"),
        ),
      )
      .orderBy(asc(user.name), asc(members.id));
    return {
      members: rows.map(({ needsTransfer, ...row }) =>
        needsTransfer ? { ...row, needsOwnerTransfer: true as const } : row,
      ),
    };
  });
  r.register(s.getMember, ({ memberId }, ctx) => getMember(ctx.db, memberId));
  r.register(
    s.workspace,
    async (_, ctx) => (await identityFor(ctx.db, ctx.actor.memberId)).workspace,
  );
  r.register(s.rename, async ({ name }, ctx) => {
    requireRole(ctx.actor, "owner", "admin");
    await ctx.db
      .update(workspaces)
      .set({ name })
      .where(eq(workspaces.id, ctx.actor.workspaceId));
    const result = { id: ctx.actor.workspaceId, name };
    await ctx.emit("workspace.updated", result, { type: "workspace" });
    return result;
  });
  async function updated(ctx: CommandContext, id: string) {
    const result = await getMember(ctx.db, id);
    await ctx.emit("member.updated", result, { type: "workspace" });
    return result;
  }
  r.register(s.profile, async ({ name, photo }, ctx) => {
    if (photo !== undefined) await avatar(ctx.db, ctx.actor.memberId, photo);
    if (name !== undefined)
      await ctx.db
        .update(user)
        .set({ name })
        .where(eq(user.id, ctx.actor.memberId));
    return updated(ctx, ctx.actor.memberId);
  });
  r.register(s.preferences, async (input, ctx) => {
    if ("pinnedPlugins" in input && input.pinnedPlugins)
      await checkPins(ctx, input.pinnedPlugins);
    const entries =
      "reset" in input
        ? {}
        : {
            ...input.navigation,
            ...(input.floatingClickOutside && {
              [clickOutsideKey]: input.floatingClickOutside,
            }),
          };
    const [row] = await ctx.db
      .update(members)
      .set({
        preferences:
          "reset" in input
            ? {}
            : Object.keys(entries).length > 0
              ? sql`${members.preferences} || ${JSON.stringify(entries)}::jsonb`
              : undefined,
        sidebarOpenMode: "reset" in input ? "preview" : input.sidebarOpenMode,
        diffView: "reset" in input ? undefined : input.diffView,
        pinnedPlugins: "reset" in input ? undefined : input.pinnedPlugins,
      })
      .where(eq(members.id, ctx.actor.memberId))
      .returning();
    const result = s.preferences.output.parse(memberPreferences(row));
    await ctx.emit("preferences.updated", result, {
      type: "member",
      id: ctx.actor.memberId,
    });
    return result;
  });
  r.register(s.setRole, async ({ memberId, role }, ctx) => {
    requireRole(ctx.actor, "owner");
    await manage(ctx, memberId);
    await ctx.db.update(members).set({ role }).where(eq(members.id, memberId));
    return updated(ctx, memberId);
  });
  r.register(s.deactivationPlan, async ({ memberId }, ctx) => {
    if (!directManager(ctx))
      throw new CommandError("forbidden", "Permission denied.", 403);
    await manage(ctx, memberId);
    return deactivationPlan(ctx, memberId);
  });
  r.register(s.deactivate, async (input, ctx) => {
    const { memberId } = input;
    const guarded = "expectedActive" in input;
    const projectOwners = guarded ? (input.projectOwners ?? []) : [];
    if (
      !directManager(ctx) &&
      (guarded ||
        ctx.onBehalfOfCloudAgent ||
        ctx.authenticatedMentionAgent ||
        !isAgentActor(ctx.actor) ||
        ctx.approvedAction?.command !== s.deactivate.name ||
        !isDeepStrictEqual(ctx.approvedAction.effect.input, input))
    )
      throw new CommandError("forbidden", "Permission denied.", 403);
    // principal() may already hold the member's session when Join or Create
    // locks their account. Check authority without locks first so managers
    // cannot wait on each other's sessions, then recheck under member locks.
    await manage(ctx, memberId, { preflight: true });
    await ctx.db
      .select({ id: session.id })
      .from(session)
      .where(eq(session.userId, memberId))
      .orderBy(session.id)
      .for("update");
    const target = await manage(ctx, memberId, {
      successors: projectOwners.map((p) => p.memberId),
    });
    if (guarded && target.active !== input.expectedActive)
      throw new CommandError(
        "conflict",
        "Member status changed. Review the member again.",
        409,
      );
    // Repair is project-only. Never sign the member in, repeat the external
    // database election or publish a workspace-wide member change.
    if (!target.active) {
      await transferProjectOwners(ctx, memberId, projectOwners);
      return getMember(ctx.db, memberId);
    }
    await ctx.db
      .update(members)
      .set({ active: false })
      .where(eq(members.id, memberId));
    await ctx.db
      .delete(models)
      .where(and(eq(models.creatorId, memberId), eq(models.scope, "personal")));
    await ctx.db.delete(session).where(eq(session.userId, memberId));
    await ctx.db
      .delete(passwordResets)
      .where(eq(passwordResets.memberId, memberId));
    const announceTransfers = await prepareExternalTransfers(ctx, memberId);
    for (const handler of r.memberStatusChanged)
      await handler(ctx, memberId, false);
    await transferProjectOwners(ctx, memberId, projectOwners);
    await announceTransfers();
    return updated(ctx, memberId);
  });
  r.register(s.reactivate, async ({ memberId }, ctx) => {
    await manage(ctx, memberId);
    await ctx.db
      .update(members)
      .set({ active: true })
      .where(eq(members.id, memberId));
    for (const handler of r.memberStatusChanged)
      await handler(ctx, memberId, true);
    return updated(ctx, memberId);
  });
  r.register(a.signOut, async (_, ctx) => {
    const state = currentRequest();
    const result = await auth(ctx.db, state).api.signOut({
      headers: state.headers,
      returnHeaders: true,
    });
    cookies(state, result.headers);
    return { ok: true as const };
  });
  r.register(s.password, async (input, ctx) => {
    const state = currentRequest();
    const result = await auth(ctx.db, state).api.changePassword({
      headers: state.headers,
      body: { ...input, revokeOtherSessions: false },
      returnHeaders: true,
    });
    cookies(state, result.headers);
    await ctx.db
      .delete(session)
      .where(
        and(
          eq(session.userId, ctx.actor.memberId),
          ne(session.id, state.sessionId),
        ),
      );
    return { ok: true as const };
  });
  r.register(s.createReset, async ({ memberId }, ctx) => {
    await manage(ctx, memberId);
    return {
      link: await resetLink(
        ctx.db,
        memberId,
        sharedLinkOrigin(currentRequest().origin),
      ),
    };
  });
  r.register(s.email, async ({ currentPassword, email }, ctx) => {
    await confirmPassword(ctx.db, ctx.actor.memberId, currentPassword);
    await lockEmail(ctx.db, email);
    const [target] = await ctx.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email));
    if (target && target.id !== ctx.actor.memberId)
      throw new CommandError("email_taken", "Email is already in use.", 409);
    await ctx.db
      .update(user)
      .set({ email, emailVerified: false })
      .where(eq(user.id, ctx.actor.memberId));
    await ctx.db
      .delete(passwordResets)
      .where(eq(passwordResets.memberId, ctx.actor.memberId));
    await ctx.db
      .update(invitations)
      .set({ status: "revoked", updatedAt: new Date() })
      .where(
        and(eq(invitations.email, email), eq(invitations.status, "pending")),
      );
    return updated(ctx, ctx.actor.memberId);
  });
  r.register(s.transfer, async ({ memberId, password }, ctx) => {
    await lockPromotion(ctx.db, memberId);
    // Status changes lock members before publishing to the workspace.
    requireRole(ctx.actor, "owner");
    await manage(ctx, memberId);
    await lockRdbNotifications(ctx, ctx.actor.workspaceId, {
      kind: "member",
      userId: ctx.actor.memberId,
    });
    await ctx.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, ctx.actor.workspaceId))
      .for("update");
    const owner = await getMember(ctx.db, ctx.actor.memberId);
    if (owner.role !== "owner")
      throw new CommandError(
        "forbidden",
        "Only the owner can transfer ownership.",
        403,
      );
    await confirmPassword(ctx.db, owner.id, password);
    if (!(await getMember(ctx.db, memberId)).active)
      throw new CommandError(
        "member_deactivated",
        "Select an active member.",
        409,
      );
    await ctx.db
      .update(members)
      .set({ role: "admin" })
      .where(eq(members.id, owner.id));
    await ctx.db
      .update(members)
      .set({ role: "owner" })
      .where(eq(members.id, memberId));
    const lostBuiltinAccess = !(await readableBuiltin(
      {
        db: ctx.db,
        actor: {
          memberId: owner.id,
          workspaceId: ctx.actor.workspaceId,
          role: "admin",
        },
      },
      ctx.actor.workspaceId,
      false,
    ));
    if (lostBuiltinAccess)
      await revokeRdbNotifications(ctx, ctx.actor.workspaceId, {
        kind: "member",
        userId: owner.id,
      });
    const formerOwner = await updated(ctx, owner.id);
    const nextOwner = await updated(ctx, memberId);
    if (lostBuiltinAccess)
      await ctx.emit(
        "rdb.accessRevoked",
        { rdbId: ctx.actor.workspaceId },
        { type: "member", id: owner.id },
      );
    return {
      formerOwner,
      owner: nextOwner,
    };
  });
  r.register(s.sessions, async (_, ctx) => {
    const list = await ctx.db
      .select({
        id: session.id,
        client: session.client,
        deviceName: session.deviceName,
        userAgent: session.userAgent,
        lastUsedAt: session.lastUsedAt,
        expiresAt: session.expiresAt,
      })
      .from(session)
      .where(
        and(
          eq(session.userId, ctx.actor.memberId),
          gt(session.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(session.lastUsedAt));
    return {
      sessions: list.map((row) => ({
        id: row.id,
        client: row.client,
        deviceName: row.deviceName ?? row.userAgent ?? "Web browser",
        lastUsedAt: row.lastUsedAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        current: row.id === currentRequest().sessionId,
      })),
    };
  });
  r.register(s.endSession, async (input, ctx) => {
    const state = currentRequest();
    const filter =
      "sessionId" in input
        ? eq(session.id, input.sessionId)
        : ne(session.id, state.sessionId);
    const ended = await ctx.db
      .delete(session)
      .where(and(eq(session.userId, ctx.actor.memberId), filter))
      .returning({ id: session.id });
    if ("sessionId" in input && !ended.length)
      throw new CommandError("not_found", "Session not found.", 404);
    return { ok: true as const };
  });
  r.register(s.delegate, async ({ agentId, run, deviceKey }, ctx) => {
    const token = randomBytes(32).toString("base64url"),
      expiresAt = new Date(Date.now() + 3600000);
    await ctx.db.insert(delegatedSessions).values({
      tokenHash: hash(token),
      sessionId: currentRequest().sessionId,
      agentId,
      expiresAt,
    });
    if (run) await registerRun(ctx, agentId, run, hash(token), deviceKey);
    return { token, expiresAt: expiresAt.toISOString() };
  });
}
