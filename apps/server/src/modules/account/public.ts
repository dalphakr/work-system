import type { Transaction } from "@work-system/db";
import {
  account,
  invitations,
  members,
  passwordResets,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { sessionRegistrations } from "@work-system/db/schema/session-registration";
import {
  accountCommands as a,
  settingsCommands as s,
} from "@work-system/protocol";
import { APIError } from "better-auth/api";
import { hashPassword } from "better-auth/crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { context } from "../../context.js";
import { integratedSettings } from "../../integrated-network.ts";
import { sharedLinkOrigin } from "../../public-origin.js";
import { CommandError, type Registry } from "../../registry.js";
import { serverPluginCapabilityInfo } from "../plugins/runtime.ts";
import { auth, cookies, hash, isLocal, type RequestState } from "./auth.js";
import { findInvitation, view } from "./invitations.js";
import { mailEnabled, resetLink } from "./mail.js";
import { getMember, getWorkspace, identityFor } from "./members.js";
import { workspaceHasModel } from "./model.js";
import { releaseInfo } from "./release-info.ts";

// Failed attempts per key. Ten failures within a minute of the first one block
// the key for a minute.
const failures = new Map<
  string,
  { count: number; start: number; blockedUntil: number }
>();
function checkAttempts(keys: string[], now: number) {
  for (const [key, attempt] of failures)
    if (Math.max(attempt.start + 60000, attempt.blockedUntil) <= now)
      failures.delete(key);
  if (keys.some((key) => (failures.get(key)?.blockedUntil ?? 0) > now))
    throw new CommandError(
      "rate_limited",
      "Too many attempts. Try again in a minute.",
      429,
    );
}
function recordFailure(keys: string[], now: number) {
  for (const key of keys) {
    const failure = failures.get(key) ?? {
      count: 0,
      start: now,
      blockedUntil: 0,
    };
    failure.count++;
    if (failure.count >= 10) failure.blockedUntil = now + 60000;
    failures.set(key, failure);
  }
}
async function recordSessionDevice(
  db: Transaction,
  state: RequestState,
  token: string,
  input: { client?: "web" | "desktop"; deviceName?: string },
) {
  const client = input.client ?? "web";
  const [row] = await db
    .update(session)
    .set({ client, deviceName: input.deviceName ?? null })
    .where(eq(session.token, token))
    .returning({ id: session.id });
  const deviceId = state.headers.get("x-work-system-registration-device");
  if (
    row &&
    client === "desktop" &&
    !state.headers.has("sec-fetch-site") &&
    deviceId &&
    /^[a-f0-9]{64}$/.test(deviceId)
  ) {
    await db
      .insert(sessionRegistrations)
      .values({ sessionId: row.id, deviceId });
  }
}
async function signIn(
  db: Transaction,
  state: RequestState,
  input: {
    email: string;
    password: string;
    deviceName?: string;
    client?: "web" | "desktop";
  },
) {
  // Limit both the client address and the account, so neither many accounts
  // from one address nor many addresses against one account get through.
  const keys = [
    `account:${input.email.trim().toLowerCase()}`,
    `address:${state.address}`,
  ];
  for (const key of keys)
    await db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${key}, 914))`,
    );
  const now = Date.now();
  checkAttempts(keys, now);
  try {
    const result = await auth(db, state).api.signInEmail({
      body: { email: input.email, password: input.password },
      headers: state.headers,
      returnHeaders: true,
    });
    const identity = await identityFor(db, result.response.user.id);
    if (!identity.member.active)
      throw new CommandError(
        "member_deactivated",
        "This account has been deactivated.",
        403,
      );
    cookies(state, result.headers);
    await recordSessionDevice(db, state, result.response.token, input);
    for (const key of keys) failures.delete(key);
    return identity;
  } catch (error) {
    if (!(error instanceof APIError) || error.statusCode !== 401) throw error;
    recordFailure(keys, now);
    throw new CommandError(
      "invalid_credentials",
      "Incorrect email or password.",
      401,
    );
  }
}
export async function readServerInfo(
  db: Transaction,
  includeShareOrigin: boolean | undefined,
  local: boolean,
) {
  const workspace = await getWorkspace(db);
  const network = includeShareOrigin ? integratedSettings() : undefined;
  const model = workspace && (await workspaceHasModel(db));
  return a.getInfo.output.parse({
    setupRequired: !workspace,
    setup_state: !workspace
      ? "owner_required"
      : model
        ? "ready"
        : "model_required",
    setupCodeRequired: !workspace && !local,
    workspace,
    ...(await releaseInfo()),
    ...(network ? { shareOrigin: network.shareOrigin } : {}),
    emailEnabled: mailEnabled,
    workspaceModelRequired: !!workspace && !model,
    serverPlugins: await serverPluginCapabilityInfo(),
  });
}

export async function publicCommand(
  name: string,
  raw: unknown,
  db: Transaction,
  state: RequestState,
  registry: Registry,
) {
  if (name === a.getInfo.name) {
    const { includeShareOrigin } = a.getInfo.input.parse(raw);
    return readServerInfo(db, includeShareOrigin, isLocal(state));
  }
  const workspace = await getWorkspace(db);
  if (name === a.createOwner.name || name === a.acceptInvite.name) {
    const isOwner = name === a.createOwner.name;
    if (!isOwner && !workspace)
      throw new CommandError(
        "setup_required",
        "Set up this workspace first.",
        409,
      );
    const owner = isOwner ? a.createOwner.input.parse(raw) : null;
    let workspaceId = workspace?.id;
    let role: "owner" | "admin" | "member" = "owner";
    let invite: typeof invitations.$inferSelect | undefined;
    let body: { email: string; name: string; password: string };
    if (owner) {
      await db.execute(sql`select pg_advisory_xact_lock(916538184)`);
      if (await getWorkspace(db))
        throw new CommandError(
          "setup_already_completed",
          "Workspace already set up. Sign in.",
          409,
        );
      if (!isLocal(state)) {
        // The setup lock above serializes these attempts.
        const keys = ["setup", `setup:${state.address}`];
        const now = Date.now();
        checkAttempts(keys, now);
        if (owner.setupCode !== state.setupCode) {
          recordFailure(keys, now);
          throw new CommandError(
            "invalid_setup_code",
            "Incorrect setup code.",
            403,
          );
        }
      }
      const [row] = await db
        .insert(workspaces)
        .values({ name: owner.workspaceName })
        .returning();
      workspaceId = row?.id;
      body = { name: owner.name, email: owner.email, password: owner.password };
    } else {
      const input = a.acceptInvite.input.parse(raw);
      invite = await findInvitation(db, input.token, state, true);
      const status = view(invite, state).status;
      if (status !== "pending")
        throw new CommandError(
          `invitation_${status}`,
          `This invitation has been ${status}.`,
          409,
        );
      role = invite.role;
      body = {
        email: invite.email,
        name: input.name,
        password: input.password,
      };
    }
    if (!workspaceId) throw new Error("Missing workspace");
    const result = await auth(db, state).api.signUpEmail({
      body,
      headers: state.headers,
      returnHeaders: true,
    });
    if (result.response.token) {
      const device = owner ?? a.acceptInvite.input.parse(raw);
      await recordSessionDevice(db, state, result.response.token, device);
    }
    const memberId = result.response.user.id;
    await db.insert(members).values({ id: memberId, workspaceId, role });
    const ctx = context(db, { memberId, workspaceId, role });
    for (const join of registry.memberJoined) await join(ctx);
    if (invite) {
      await db
        .update(invitations)
        .set({ status: "accepted", updatedAt: new Date() })
        .where(eq(invitations.id, invite.id));
      await ctx.emit("member.joined", await getMember(db, memberId), {
        type: "workspace",
      });
      await ctx.emit(
        "invitation.updated",
        { id: invite.id },
        { type: "admins" },
      );
    }
    cookies(state, result.headers);
    return a.createOwner.output.parse(await identityFor(db, memberId));
  }
  if (!workspace)
    throw new CommandError(
      "setup_required",
      "Set up this workspace first.",
      409,
    );
  if (name === a.signIn.name)
    return signIn(db, state, a.signIn.input.parse(raw));
  if (name === s.requestReset.name) {
    const { email } = s.requestReset.input.parse(raw);
    if (!mailEnabled)
      throw new CommandError(
        "email_disabled",
        "Contact an administrator for a reset link.",
        409,
      );
    const origin = sharedLinkOrigin(state.origin);
    const [target] = await db
      .select({ id: user.id })
      .from(user)
      .innerJoin(members, eq(members.id, user.id))
      .where(and(eq(user.email, email), eq(members.active, true)));
    if (target) {
      const [recent] = await db
        .select({ hash: passwordResets.hash })
        .from(passwordResets)
        .where(
          and(
            eq(passwordResets.memberId, target.id),
            gt(
              passwordResets.expiresAt,
              new Date(Date.now() + 86400000 - 60000),
            ),
          ),
        );
      if (!recent)
        state.resetEmail = {
          email,
          link: await resetLink(db, target.id, origin),
        };
    }
    return { ok: true };
  }
  if (name === a.getInvite.name) {
    const row = await findInvitation(
      db,
      a.getInvite.input.parse(raw).token,
      state,
    );
    const inviter = await getMember(db, row.creatorId);
    return a.getInvite.output.parse({
      ...view(row, state),
      workspaceName: workspace.name,
      inviterName: inviter.name,
    });
  }
  if (name === s.reset.name || name === s.getReset.name) {
    const { token } = s.getReset.input.parse(raw);
    const [reset] = await db
      .select()
      .from(passwordResets)
      .where(
        and(
          eq(passwordResets.hash, hash(token)),
          gt(passwordResets.expiresAt, new Date()),
        ),
      )
      .for("update");
    if (!reset)
      throw new CommandError(
        "invalid_reset",
        "This password reset link is invalid or expired.",
        404,
      );
    if (name === s.getReset.name)
      return { email: (await getMember(db, reset.memberId)).email };
    const { newPassword } = s.reset.input.parse(raw);
    await db
      .update(account)
      .set({ password: await hashPassword(newPassword) })
      .where(
        and(
          eq(account.userId, reset.memberId),
          eq(account.providerId, "credential"),
        ),
      );
    await db
      .delete(passwordResets)
      .where(eq(passwordResets.memberId, reset.memberId));
    await db.delete(session).where(eq(session.userId, reset.memberId));
    return { ok: true };
  }
  return undefined;
}
