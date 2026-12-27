import type { Database } from "@work-system/db";
import {
  githubChallenges,
  githubReturns,
  githubSetups,
} from "@work-system/db/schema/projects";
import { githubCommands } from "@work-system/protocol/projects";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { callbackAddressKey } from "../../github-webhook-state.ts";
import {
  configuredHttpsOrigin,
  externalLinkOrigin,
} from "../../public-origin.js";
import type { CommandContext } from "../../registry.ts";
import { CommandError, type Registry } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
export async function checkedCallbackReceipt(
  ctx: CommandContext,
  state: string,
  code: string,
) {
  const key = callbackAddressKey();
  if (!key) return null;
  const [receipt] = await ctx.db
    .select({ key: githubReturns.callbackKey })
    .from(githubReturns)
    .where(
      and(
        eq(githubReturns.state, state),
        eq(githubReturns.workspaceId, ctx.actor.workspaceId),
        eq(githubReturns.memberId, ctx.actor.memberId),
        eq(githubReturns.code, code),
        eq(githubReturns.callbackKey, key),
        gt(githubReturns.expiresAt, new Date()),
      ),
    );
  return receipt?.key ?? null;
}
export function githubCallbackURL() {
  return new URL(
    "/github/callback",
    externalLinkOrigin(currentRequest().origin),
  ).href;
}
const responseHeaders = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "content-type": "text/plain; charset=utf-8",
};
export async function receiveGithubCallback(
  db: Database,
  request: Request,
  receivedOrigin = new URL(request.url).origin,
): Promise<Response> {
  const query = new URL(request.url).searchParams,
    state = query.get("state");
  if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state))
    return new Response("Invalid GitHub return. Restart from Work System.", {
      status: 400,
      headers: responseHeaders,
    });
  const code = query.get("code"),
    installationId = query.get("installation_id"),
    error = query.get("error");
  const requested = query.get("setup_action") === "request" && !error;
  if (
    (requested && (code !== null || installationId !== null)) ||
    (!requested && !error && !code && !installationId) ||
    (code && installationId) ||
    (code && !/^[A-Za-z0-9_-]{1,200}$/.test(code)) ||
    (installationId && !/^[1-9][0-9]{0,19}$/.test(installationId))
  )
    return new Response("Invalid GitHub response.", {
      status: 400,
      headers: responseHeaders,
    });
  const key = callbackAddressKey();
  const ok = await db.transaction(async (tx) => {
    const now = new Date();
    const [oauth] = await tx
      .select()
      .from(githubChallenges)
      .where(
        and(
          eq(githubChallenges.state, state),
          gt(githubChallenges.expiresAt, now),
        ),
      );
    const [setup] = oauth
      ? []
      : await tx
          .select()
          .from(githubSetups)
          .where(
            and(eq(githubSetups.state, state), gt(githubSetups.expiresAt, now)),
          );
    const challenge = oauth ?? setup;
    if (
      !challenge ||
      (!error && (installationId || requested ? !setup?.appId : !!setup?.appId))
    )
      return false;
    await tx.delete(githubReturns).where(lt(githubReturns.expiresAt, now));
    // A successful setup return without a code or installation ID is an
    // approval request. Keep its existing state, actor and expiry bindings.
    const receipt = tx.insert(githubReturns).values({
      state,
      workspaceId: challenge.workspaceId,
      memberId: challenge.memberId,
      code: error ? null : code,
      installationId: error ? null : installationId,
      callbackKey:
        code &&
        !error &&
        key &&
        challenge.addressKey === key &&
        challenge.callback === receivedOrigin + "/github/callback" &&
        configuredHttpsOrigin() === receivedOrigin
          ? key
          : null,
      error: error ? "GitHub authorization was declined." : null,
      expiresAt: challenge.expiresAt,
    });
    // Approval may return to the same setup. Only upgrade a pending receipt,
    // never replace an OAuth code or a completed installation.
    if (installationId && !error) {
      await receipt.onConflictDoUpdate({
        target: githubReturns.state,
        set: { installationId },
        setWhere: and(
          eq(githubReturns.workspaceId, challenge.workspaceId),
          eq(githubReturns.memberId, challenge.memberId),
          isNull(githubReturns.installationId),
          isNull(githubReturns.code),
          isNull(githubReturns.error),
        ),
      });
    } else await receipt.onConflictDoNothing();
    return true;
  });
  if (ok && requested)
    return new Response(
      "Installation requested. An organization owner must approve the request. You may return to Work System.",
      { status: 200, headers: responseHeaders },
    );
  return new Response(
    ok
      ? "Return to Work System to finish. You may close this window."
      : "This authorization is missing or expired. Restart from Work System.",
    { status: ok ? 200 : 400, headers: responseHeaders },
  );
}
export function registerGithubCallback(registry: Registry) {
  registry.register(githubCommands.callback, async ({ state }, ctx) => {
    const condition = and(
      eq(githubReturns.state, state),
      eq(githubReturns.workspaceId, ctx.actor.workspaceId),
      eq(githubReturns.memberId, ctx.actor.memberId),
      gt(githubReturns.expiresAt, new Date()),
    );
    const [result] = await ctx.db.select().from(githubReturns).where(condition);
    if (!result) {
      const fields = { state: githubChallenges.state };
      const setupFields = { state: githubSetups.state };
      const [oauth] = await ctx.db
        .select(fields)
        .from(githubChallenges)
        .where(
          and(
            eq(githubChallenges.state, state),
            eq(githubChallenges.workspaceId, ctx.actor.workspaceId),
            eq(githubChallenges.memberId, ctx.actor.memberId),
            gt(githubChallenges.expiresAt, new Date()),
          ),
        );
      const [setup] = oauth
        ? []
        : await ctx.db
            .select(setupFields)
            .from(githubSetups)
            .where(
              and(
                eq(githubSetups.state, state),
                eq(githubSetups.workspaceId, ctx.actor.workspaceId),
                eq(githubSetups.memberId, ctx.actor.memberId),
                gt(githubSetups.expiresAt, new Date()),
              ),
            );
      if (!oauth && !setup)
        throw new CommandError(
          "invalid_state",
          "Restart GitHub authorization.",
          404,
        );
      return { ready: false, code: null, installationId: null, error: null };
    }
    return {
      ready: true,
      code: result.code,
      installationId: result.installationId,
      ...(!result.error && !result.code && !result.installationId
        ? { installationRequested: true as const }
        : {}),
      error: result.error,
    };
  });
}
