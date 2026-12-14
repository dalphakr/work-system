import { afterTransaction, type Database } from "@work-system/db";
import {
  members,
  models,
  serverLogins,
  workspaces,
} from "@work-system/db/schema/account";
import {
  serverCodexCommands as commands,
  type serverCodexStatus,
} from "@work-system/protocol/server-codex";
import { and, eq, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { context } from "../../../context.ts";
import {
  type Actor,
  type CommandContext,
  CommandError,
  type Registry,
  requireRole,
} from "../../../registry.ts";
import { ProviderFailure } from "../model-health.ts";
import { requests } from "../request.ts";
import { account, serverModels } from "./index.ts";
import {
  Connection,
  homeKey,
  removeSubscriptionDirectory,
  serverBinary,
  stopConnections,
  withConnection,
} from "./rpc.ts";

type Row = typeof serverLogins.$inferSelect;
type Status = z.output<typeof serverCodexStatus>;
type Selector = { aiModelId?: string; loginId?: string };
const missing = () =>
  new CommandError("not_found", "Subscription login not found.", 404);
const busy = () =>
  new CommandError(
    "login_in_progress",
    "A login is already in progress for this subscription.",
    409,
  );
const day = 86400000;
const empty = (state: Status["state"]): Status => ({
  state,
  installed: true,
  loginId: null,
  userCode: null,
  verificationUrl: null,
  accountEmail: null,
  applied: false,
  aiModelId: null,
  previousAccountEmail: null,
  plan: null,
});
const live = new Map<
  string,
  {
    conn: Connection;
    providerId: string;
    status: Status;
    timer: NodeJS.Timeout;
  }
>();
function forget(id: string) {
  const current = live.get(id);
  if (current) {
    live.delete(id);
    clearTimeout(current.timer);
    current.conn.onClose = () => {};
    current.conn.close();
  }
}
export function stopServerCodex() {
  for (const id of live.keys()) forget(id);
  stopConnections();
}
async function lock(ctx: CommandContext) {
  await ctx.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.actor.workspaceId))
    .for("update");
}
async function target(ctx: CommandContext, id: string) {
  const [row] = await ctx.db
    .select()
    .from(models)
    .where(
      and(
        eq(models.workspaceId, ctx.actor.workspaceId),
        eq(models.id, id),
        eq(models.serverCodex, true),
        eq(models.scope, "workspace"),
      ),
    );
  if (!row) throw missing();
  return row;
}
// P-148: any member may sign the server in for a new workspace subscription.
// An existing registration is managed by its creator, Owners and Admins.
function manages(
  actor: Pick<Actor, "memberId" | "role">,
  model: { creatorId: string },
) {
  return model.creatorId === actor.memberId || actor.role !== "member";
}
async function managedTarget(ctx: CommandContext, id: string) {
  const row = await target(ctx, id);
  if (!manages(ctx.actor, row)) requireRole(ctx.actor, "owner", "admin");
  return row;
}
async function registered(ctx: CommandContext) {
  return ctx.db
    .select()
    .from(models)
    .where(
      and(
        eq(models.workspaceId, ctx.actor.workspaceId),
        eq(models.serverCodex, true),
        eq(models.scope, "workspace"),
      ),
    );
}
async function own(ctx: CommandContext, selector: Selector) {
  const where = selector.loginId
    ? eq(serverLogins.id, selector.loginId)
    : selector.aiModelId
      ? and(
          eq(serverLogins.targetId, selector.aiModelId),
          eq(serverLogins.succeeded, false),
        )
      : isNull(serverLogins.targetId);
  const [r] = await ctx.db
    .select()
    .from(serverLogins)
    .where(
      and(
        where,
        eq(serverLogins.workspaceId, ctx.actor.workspaceId),
        eq(serverLogins.memberId, ctx.actor.memberId),
      ),
    );
  return r && (!selector.aiModelId || selector.aiModelId === r.targetId)
    ? r
    : undefined;
}
function fromRow(r: Row): Status {
  if (!r.succeeded) {
    const active = live.get(r.id);
    return active
      ? active.status
      : { ...empty("pending"), loginId: r.id, aiModelId: r.targetId };
  }
  return {
    ...empty("signed_in"),
    loginId: r.id,
    aiModelId: r.targetId,
    applied: r.targetId !== null,
    accountEmail: r.accountEmail,
    plan: r.plan,
    previousAccountEmail: r.previousEmail,
  };
}
export async function listServerLogins(ctx: CommandContext) {
  if (ctx.actor.agentId) return [];
  const list = await ctx.db
    .select()
    .from(serverLogins)
    .where(
      and(
        eq(serverLogins.workspaceId, ctx.actor.workspaceId),
        eq(serverLogins.memberId, ctx.actor.memberId),
        isNull(serverLogins.targetId),
        eq(serverLogins.succeeded, true),
      ),
    );
  return list
    .filter((r) => !r.expiresAt || r.expiresAt > new Date())
    .map((r) => ({
      loginId: r.id,
      accountEmail: r.accountEmail,
      plan: r.plan,
      models: r.choices,
    }));
}
export async function creationLogin(ctx: CommandContext, loginId?: string) {
  const r = await own(ctx, { loginId });
  if (
    !r ||
    r.targetId ||
    !r.succeeded ||
    (r.expiresAt && r.expiresAt <= new Date())
  )
    throw missing();
  return r;
}
// The filesystem operation follows a committed removal. A rollback leaves its home in place.
export function discardHome(id: string, logout = false, home = id) {
  afterTransaction(async (db) => {
    const [model] = await db
      .select({ id: models.id })
      .from(models)
      .where(and(eq(models.id, id), eq(models.serverCodex, true)));
    const [login] = await db
      .select({ id: serverLogins.id })
      .from(serverLogins)
      .where(eq(serverLogins.id, id));
    if (model || login) return;
    if (logout) {
      stopConnections(home);
      await withConnection(home, (c) => c.rpc("account/logout", {})).catch(
        () => {},
      );
    }
    await removeSubscriptionDirectory(home);
  });
}
async function removeAttempt(ctx: CommandContext, r: Row) {
  await ctx.db.delete(serverLogins).where(eq(serverLogins.id, r.id));
  if (!r.targetId) discardHome(r.id);
}
async function observeModel(
  ctx: CommandContext,
  id: string,
  state: Status["state"],
) {
  const { reconcileServerLogin } = await import("../model.ts");
  await reconcileServerLogin(ctx, id, state);
}
async function observed(ctx: CommandContext, id: string) {
  // 04 Models Server sign-in: every workspace member can read status and Retry
  // failed checks; sign-in/sign-out mutations stay limited to managedTarget.
  const row = await target(ctx, id);
  if (!(await serverBinary()))
    return { ...empty("unavailable"), installed: false, aiModelId: id };
  if (!row.subscriptionBound) return { ...empty("signed_out"), aiModelId: id };
  const profile = await withConnection(homeKey(row), account).then(
    (value) => ({ value, failed: false }),
    (error: unknown) => ({
      value: null,
      failed: !(
        error instanceof ProviderFailure && error.reason === "signed_out"
      ),
    }),
  );
  const status = profile.failed
    ? "unavailable"
    : profile.value
      ? "signed_in"
      : "signed_out";
  await observeModel(ctx, id, status);
  return {
    ...empty(status),
    aiModelId: id,
    accountEmail: profile.value?.email ?? null,
    plan: profile.value?.planType ?? null,
  };
}
async function status(ctx: CommandContext, s: Selector): Promise<Status> {
  const row = await own(ctx, s);
  if (row) {
    if (
      (row.expiresAt && row.expiresAt <= new Date()) ||
      (!row.succeeded && !live.has(row.id))
    )
      throw missing();
    return fromRow(row);
  }
  if (s.loginId) throw missing();
  if (s.aiModelId) return observed(ctx, s.aiModelId);
  const list = (await registered(ctx)).filter((m) => manages(ctx.actor, m));
  if (list.length === 1 && list[0]) {
    const pending = await own(ctx, { aiModelId: list[0].id });
    return pending ? fromRow(pending) : observed(ctx, list[0].id);
  }
  const installed = !!(await serverBinary());
  return { ...empty(installed ? "signed_out" : "unavailable"), installed };
}
// The Codex home a pending attempt signs in to, or null once it was settled.
async function attemptHome(ctx: CommandContext, id: string) {
  const [r] = await ctx.db
    .select()
    .from(serverLogins)
    .where(eq(serverLogins.id, id));
  if (!r || r.succeeded) return null;
  return r.targetId ? homeKey(await target(ctx, r.targetId)) : r.id;
}
async function signedInProfile(home: string, success: boolean) {
  if (!success) return { profile: null, choices: [] };
  try {
    const profile = await withConnection(home, account);
    return { profile, choices: profile ? await serverModels(home) : [] };
  } catch {
    return { profile: null, choices: [] };
  }
}
async function finish(
  db: Database,
  actor: Actor,
  id: string,
  success: boolean,
) {
  // Read the account over Codex RPC before taking the workspace lock; the locked step only re-reads it if the target home changed meanwhile.
  const home = await db.transaction((tx) =>
    attemptHome(context(tx, actor), id),
  );
  if (home === null) return;
  const read = await signedInProfile(home, success);
  await db.transaction(async (tx) => {
    const ctx = context(tx, actor);
    await lock(ctx);
    const [r] = await tx
      .select()
      .from(serverLogins)
      .where(eq(serverLogins.id, id));
    if (!r || r.succeeded) return;
    const [member] = await tx
      .select()
      .from(members)
      .where(
        and(eq(members.id, r.memberId), eq(members.workspaceId, r.workspaceId)),
      );
    const model = r.targetId ? await target(ctx, r.targetId) : undefined;
    if (
      !member?.active ||
      (model && !manages({ memberId: member.id, role: member.role }, model))
    ) {
      await removeAttempt(ctx, r);
      return;
    }
    const current = model ? homeKey(model) : r.id;
    const { profile, choices } =
      current === home ? read : await signedInProfile(current, success);
    if (profile) {
      const { workspaceHasModel, applySubscriptionLogin } = await import(
        "../model.ts"
      );
      const expiresAt =
        r.targetId || (await workspaceHasModel(tx))
          ? new Date(Date.now() + day)
          : null;
      if (r.targetId)
        await applySubscriptionLogin(
          ctx,
          r.targetId,
          profile.email ?? null,
          profile.planType ?? null,
          choices.map((m) => m.id),
        );
      await tx
        .update(serverLogins)
        .set({
          succeeded: true,
          accountEmail: profile.email,
          choices,
          plan: profile.planType ?? null,
          expiresAt,
        })
        .where(eq(serverLogins.id, id));
    } else await removeAttempt(ctx, r);
    await ctx.emit(
      "aiModel.serverLoginFinished",
      {
        loginId: r.id,
        aiModelId: r.targetId,
        success: !!profile,
        accountEmail: profile?.email ?? null,
        previousAccountEmail: r.previousEmail,
        plan: profile?.planType ?? null,
        models: choices,
        message: profile ? null : "Server sign-in did not complete.",
      },
      { type: "adminSession", id: r.sessionId },
    );
  });
}
export function requireSubscriptionConsent(acceptedRisk?: boolean) {
  if (acceptedRisk !== true)
    throw new CommandError(
      "invalid_input",
      "Accept the subscription responsibility notice before connecting.",
      400,
    );
}

async function begin(
  ctx: CommandContext,
  selector: Selector & { acceptedRisk?: boolean },
  legacy = false,
): Promise<Status> {
  if (!selector.loginId) requireSubscriptionConsent(selector.acceptedRisk);
  await lock(ctx);
  if (selector.loginId) return status(ctx, selector);
  let model = selector.aiModelId
    ? await managedTarget(ctx, selector.aiModelId)
    : undefined;
  if (legacy && !model && !(await own(ctx, {}))) {
    const candidates = (await registered(ctx)).filter((m) =>
      manages(ctx.actor, m),
    );
    if (candidates.length === 1 && candidates[0]) model = candidates[0];
  }
  const existing = await own(ctx, { aiModelId: model?.id });
  if (
    existing &&
    (!existing.expiresAt || existing.expiresAt > new Date()) &&
    (existing.succeeded || live.has(existing.id))
  )
    return fromRow(existing);
  if (existing) await removeAttempt(ctx, existing);
  if (model) {
    const [other] = await ctx.db
      .select({ id: serverLogins.id })
      .from(serverLogins)
      .where(
        and(
          eq(serverLogins.targetId, model.id),
          eq(serverLogins.succeeded, false),
        ),
      );
    if (other) throw busy();
  }
  if (!(await serverBinary()))
    throw new CommandError(
      "codex_unavailable",
      "Codex is not installed on the server.",
      503,
    );
  const sessionId = requests.getStore()?.sessionId;
  if (!sessionId) throw missing();
  const [r] = await ctx.db
    .insert(serverLogins)
    .values({
      workspaceId: ctx.actor.workspaceId,
      memberId: ctx.actor.memberId,
      sessionId,
      targetId: model?.id,
      previousEmail: model?.subscriptionEmail,
      expiresAt: new Date(Date.now() + 900000),
    })
    .returning();
  if (!r) throw missing();
  const loginId = r.id;
  const home = model ? homeKey(model) : r.id;
  if (!r.targetId) discardHome(r.id);
  if (model) {
    await ctx.db
      .update(models)
      .set({ subscriptionBound: false })
      .where(eq(models.id, model.id));
    await observeModel(ctx, model.id, "signed_out");
  }
  const conn = await Connection.open(home);
  try {
    const db = new Promise<Database>((resolve) =>
      afterTransaction(async (db) => resolve(db)),
    );
    let completion: boolean | undefined;
    let armed = false;
    let providerId: string | undefined;
    function complete(ok: boolean) {
      if (completion !== undefined) return;
      completion = ok;
      if (armed)
        void db
          .then((database) => finish(database, ctx.actor, loginId, ok))
          .catch(() => console.error("Subscription login completion failed"))
          .finally(() => forget(loginId));
    }
    let early: { id: unknown; success: boolean } | undefined;
    conn.onNotice = (method, params) => {
      if (method !== "account/login/completed") return;
      if (!providerId) {
        early = { id: params.loginId, success: params.success === true };
        return;
      }
      if (params.loginId === providerId) complete(params.success === true);
    };
    const result = z
      .object({
        type: z.literal("chatgptDeviceCode"),
        verificationUrl: z.url({ protocol: /^https$/ }),
        userCode: z.string().min(1),
        loginId: z.string().min(1),
      })
      .parse(
        await conn.rpc("account/login/start", { type: "chatgptDeviceCode" }),
      );
    providerId = result.loginId;
    const host = new URL(result.verificationUrl).hostname;
    if (!/^(?:[a-z0-9-]+\.)*(?:openai\.com|chatgpt\.com)$/.test(host))
      throw new CommandError(
        "invalid_login_url",
        "Unexpected verification address.",
        502,
      );
    const reply = {
      ...empty("pending"),
      loginId: r.id,
      aiModelId: r.targetId,
      verificationUrl: result.verificationUrl,
      userCode: result.userCode,
      previousAccountEmail: r.previousEmail,
    };
    const timer = setTimeout(() => complete(false), 900000);
    timer.unref();
    live.set(r.id, { status: reply, providerId, conn, timer });
    armed = true;
    if (early?.id === providerId) complete(early.success);
    if (conn.closed) complete(false);
    conn.onClose = () => complete(false);
    return reply;
  } catch (error) {
    conn.close();
    throw error;
  }
}
async function cancel(ctx: CommandContext, id: string) {
  await lock(ctx);
  const r = z.uuid().safeParse(id).success
    ? await own(ctx, { loginId: id })
    : undefined;
  if (!r || (r.targetId && r.succeeded)) throw missing();
  const active = live.get(id);
  if (active) {
    try {
      await active.conn
        .rpc("account/login/cancel", {
          loginId: active.providerId,
        })
        .catch(() => {});
    } finally {
      forget(id);
    }
  }
  await removeAttempt(ctx, r);
  return { ...empty("signed_out"), aiModelId: r.targetId };
}
async function implicitModel(ctx: CommandContext) {
  const list = await registered(ctx);
  if (list.length !== 1 || !list[0]) throw missing();
  return list[0].id;
}
export function registerServerCodex(registry: Registry) {
  registry.register(commands.startServerLogin, (i, ctx) => begin(ctx, i));
  registry.register(commands.login, (i, ctx) => begin(ctx, i, true));
  registry.register(commands.cancelServerLogin, (i, ctx) =>
    cancel(ctx, i.loginId),
  );
  registry.register(commands.cancel, (i, ctx) => cancel(ctx, i.loginId));
  registry.register(commands.status, (i, ctx) => status(ctx, i));
  registry.register(commands.logout, async (i, ctx) => {
    await lock(ctx);
    if (i.loginId) throw missing();
    const id = i.aiModelId ?? (await implicitModel(ctx));
    const home = homeKey(await managedTarget(ctx, id));
    const [pending] = await ctx.db
      .select()
      .from(serverLogins)
      .where(
        and(eq(serverLogins.targetId, id), eq(serverLogins.succeeded, false)),
      );
    if (pending) throw busy();
    await withConnection(home, (c) => c.rpc("account/logout", {}));
    stopConnections(home);
    await ctx.db
      .update(models)
      .set({ subscriptionBound: false })
      .where(eq(models.id, id));
    await observeModel(ctx, id, "signed_out");
    return { ...empty("signed_out"), aiModelId: id };
  });
  registry.register(commands.listModels, async (s, ctx) => {
    const r = await own(ctx, s);
    if (r && r.succeeded && (!r.expiresAt || r.expiresAt > new Date()))
      return { models: r.choices };
    if (s.loginId || r) throw missing();
    const id = s.aiModelId ?? (await implicitModel(ctx));
    const m = await managedTarget(ctx, id);
    return { models: await serverModels(homeKey(m)) };
  });
}
export async function purgeServerLogins(db: Database, now: Date) {
  const expired = await db
    .select()
    .from(serverLogins)
    .where(lt(serverLogins.expiresAt, now));
  for (const row of expired)
    await db.transaction(async (tx) => {
      const ctx = context(tx, {
        workspaceId: row.workspaceId,
        memberId: row.memberId,
        role: "member",
      });
      await lock(ctx);
      const [r] = await tx
        .select()
        .from(serverLogins)
        .where(
          and(eq(serverLogins.id, row.id), lt(serverLogins.expiresAt, now)),
        );
      if (r) {
        forget(r.id);
        await removeAttempt(ctx, r);
      }
    });
}
