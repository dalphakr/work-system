import { createHmac, randomUUID } from "node:crypto";
import { lockTarget } from "@work-system/db";
import { session } from "@work-system/db/schema/account";
import { pushDevices } from "@work-system/db/schema/push";
import {
  type PushRegistration,
  pushCommands,
} from "@work-system/protocol/push";
import { and, eq, gt, or, sql } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { encrypt } from "../../sealed-value.ts";
import { deriveSecretKey } from "../../secret-key.ts";
import { currentRequest } from "../account/request.ts";
import type { PushTransport } from "./transport.ts";

const stale = () =>
  new CommandError(
    "stale_registration",
    "This sign-in is no longer current.",
    409,
  );

function owner(
  ctx: CommandContext,
  input: { workspaceId: string; memberId: string },
) {
  if (
    ctx.actor.workspaceId !== input.workspaceId ||
    ctx.actor.memberId !== input.memberId
  )
    throw stale();
  return currentRequest();
}

async function subscribe(ctx: CommandContext, input: PushRegistration) {
  const { sessionId, secret } = owner(ctx, input);
  try {
    new Intl.DateTimeFormat("en", { timeZone: input.preferences.timeZone });
  } catch {
    throw new CommandError("invalid_input", "Choose a valid time zone.");
  }
  const { platform, environment, binding, memberId, preferences } = input;
  const target = input.platform === "android" ? input.fid : input.token;
  const tokenHash = createHmac(
    "sha256",
    deriveSecretKey(secret, "push-device-token"),
  )
    .update(target)
    .digest("hex");
  const match = and(
    eq(pushDevices.platform, platform),
    eq(pushDevices.environment, environment),
    eq(pushDevices.tokenHash, tokenHash),
  );
  // Serialize refreshes for the same login and transfers of the same provider
  // token. These locks never span network I/O or lock the workspace sequence.
  for (const key of [`push-session:${sessionId}`, `push-token:${tokenHash}`]) {
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${key},0))`,
    );
  }
  const [login] = await ctx.db
    .select({ createdAt: session.createdAt })
    .from(session)
    .where(
      and(
        eq(session.id, sessionId),
        eq(session.userId, memberId),
        gt(session.expiresAt, new Date()),
      ),
    )
    .for("key share");
  if (!login) throw stale();
  const others = await ctx.db
    .select({ device: pushDevices, createdAt: session.createdAt })
    .from(pushDevices)
    .innerJoin(session, eq(pushDevices.sessionId, session.id))
    .where(or(eq(pushDevices.sessionId, sessionId), match))
    .orderBy(pushDevices.id)
    .for("update", { of: lockTarget(pushDevices) });
  const values = {
    platform,
    environment,
    binding,
    memberId,
    sessionId,
    tokenHash,
    sealedToken: encrypt(target, secret, "push-device-token"),
    preferences,
  };
  let refresh: string | undefined;
  for (const { device, createdAt } of others) {
    // A late refresh from a former login must not steal the destination.
    if (device.sessionId !== sessionId && createdAt >= login.createdAt)
      throw stale();
    if (
      device.sessionId === sessionId &&
      device.binding === binding &&
      device.platform === platform &&
      device.environment === environment
    ) {
      refresh = device.id;
    } else {
      await ctx.db.delete(pushDevices).where(eq(pushDevices.id, device.id));
    }
  }
  if (refresh) {
    await ctx.db
      .update(pushDevices)
      .set({ ...values, revision: randomUUID(), updatedAt: new Date() })
      .where(eq(pushDevices.id, refresh));
  } else {
    await ctx.db.insert(pushDevices).values(values);
  }
}

export function registerPush(registry: Registry, transport?: PushTransport) {
  registry.register(
    pushCommands.status,
    async (input) => transport?.status(input) ?? { available: false },
  );
  registry.register(pushCommands.register, async (input, ctx) => {
    if (!transport?.status(input).available)
      throw new CommandError(
        "push_unavailable",
        "Push notifications are unavailable for this app.",
        503,
      );
    await subscribe(ctx, input);
    return { registered: true as const };
  });
  registry.register(pushCommands.unregister, async (input, ctx) => {
    const { sessionId } = owner(ctx, input);
    // A concurrent final registration must finish before its matching cleanup.
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`push-session:${sessionId}`},0))`,
    );
    const removed = await ctx.db
      .delete(pushDevices)
      .where(
        and(
          eq(pushDevices.sessionId, sessionId),
          eq(pushDevices.memberId, ctx.actor.memberId),
          eq(pushDevices.binding, input.binding),
        ),
      )
      .returning({ id: pushDevices.id });
    return { removed: removed.length > 0 };
  });
}
