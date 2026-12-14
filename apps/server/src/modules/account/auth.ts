import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { Transaction } from "@work-system/db";
import * as tables from "@work-system/db/schema/account";
import { pluginRunCredentials } from "@work-system/db/schema/plugins";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq, gt, lt } from "drizzle-orm";
import { z } from "zod";
import { type Actor, CommandError } from "../../registry.js";
import { deriveSecretKey } from "../../secret-key.ts";

export interface RequestState {
  origin: string;
  headers: Headers;
  responseHeaders: Headers;
  address: string;
  secret: string;
  setupCode: string;
  hostVerified?: boolean;
  resetEmail?: { email: string; link: string };
}
export function auth(db: Transaction, state: RequestState) {
  // Keep Better Auth on auth.secret directly so active session cookies stay valid.
  return betterAuth({
    baseURL: state.origin,
    secret: state.secret,
    database: drizzleAdapter(db, { provider: "pg", schema: tables }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    advanced: {
      database: { generateId: () => randomUUID() },
      cookiePrefix: `ws-${hash(state.secret).slice(0, 10)}`,
      useSecureCookies: state.origin.startsWith("https:"),
    },
    session: { expiresIn: 30 * 86400, updateAge: 86400 },
    logger: { disabled: true },
    telemetry: { enabled: false },
  });
}
export const hash = (input: string) =>
  createHash("sha256").update(input).digest("hex");
export function cookies(state: RequestState, headers: Headers) {
  for (const cookie of headers.getSetCookie())
    state.responseHeaders.append("set-cookie", cookie);
}
function legacyInvitationToken(id: string, secret: string) {
  return (
    id +
    "." +
    createHmac("sha256", secret).update(`invitation/${id}`).digest("base64url")
  );
}
export function invitationToken(id: string, secret: string) {
  return (
    id +
    "." +
    createHmac("sha256", deriveSecretKey(secret, "invitation-token"))
      .update(`invitation/${id}`)
      .digest("base64url")
  );
}
function matchesToken(token: string, expected: string) {
  const given = Buffer.from(token);
  return (
    given.length === Buffer.byteLength(expected) &&
    timingSafeEqual(given, Buffer.from(expected))
  );
}
export function invitationId(token: string, secret: string) {
  const id = token.split(".")[0];
  if (
    id &&
    z.uuid().safeParse(id).success &&
    (matchesToken(token, invitationToken(id, secret)) ||
      matchesToken(token, legacyInvitationToken(id, secret)))
  )
    return id;
  throw new CommandError("not_found", "This invitation does not exist.", 404);
}
export const unauthorized = () =>
  new CommandError(
    "unauthenticated",
    "Your session has ended. Sign in again.",
    401,
  );
export async function principal(
  db: Transaction,
  state: RequestState,
  agentOnly = false,
) {
  const bearer = state.headers
    .get("authorization")
    ?.match(/^Bearer (.+)$/i)?.[1];
  let sessionId: string,
    memberId: string,
    agentId: string | undefined,
    runId: string | null | undefined;
  if (bearer) {
    const [row] = await db
      .select({
        sessionId: tables.session.id,
        memberId: tables.session.userId,
        agentId: tables.delegatedSessions.agentId,
        runId: pluginRunCredentials.runId,
      })
      .from(tables.delegatedSessions)
      .leftJoin(
        pluginRunCredentials,
        eq(pluginRunCredentials.tokenHash, tables.delegatedSessions.tokenHash),
      )
      .innerJoin(
        tables.session,
        eq(tables.delegatedSessions.sessionId, tables.session.id),
      )
      .where(
        and(
          eq(tables.delegatedSessions.tokenHash, hash(bearer)),
          gt(tables.session.expiresAt, new Date()),
          gt(tables.delegatedSessions.expiresAt, new Date()),
        ),
      );
    if (!row) throw unauthorized();
    ({ sessionId, memberId, agentId, runId } = row);
  } else {
    if (agentOnly) throw unauthorized();
    const result = await auth(db, state).api.getSession({
      headers: state.headers,
      returnHeaders: true,
    });
    cookies(state, result.headers);
    if (!result.response) throw unauthorized();
    sessionId = result.response.session.id;
    memberId = result.response.user.id;
  }
  const [member] = await db
    .select()
    .from(tables.members)
    .where(eq(tables.members.id, memberId));
  if (!member?.active) throw unauthorized();
  const actor: Actor = {
    memberId,
    workspaceId: member.workspaceId,
    role: member.role,
    ...(agentId ? { agentId } : {}),
    ...(runId ? { runId } : {}),
  };
  await db
    .update(tables.session)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(tables.session.id, sessionId),
        lt(tables.session.lastUsedAt, new Date(Date.now() - 60000)),
      ),
    );
  return { actor, sessionId };
}
export function isLocal(state: RequestState) {
  if (
    process.env.WORK_SYSTEM_INTEGRATED === "1" &&
    (!state.hostVerified ||
      [
        "forwarded",
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-proto",
      ].some((h) => state.headers.has(h)))
  )
    return false;
  const addr = state.address.replace(/^::ffff:/, "");
  const host = new URL(state.origin).hostname;
  return (
    (addr === "::1" || /^127\./.test(addr)) &&
    (host === "localhost" ||
      host === "[::1]" ||
      /^127\.\d+\.\d+\.\d+$/.test(host))
  );
}
