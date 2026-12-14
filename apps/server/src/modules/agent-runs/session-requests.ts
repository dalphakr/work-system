import { isDeepStrictEqual } from "node:util";
import { notifications } from "@work-system/db/schema/conversations";
import {
  sessionRequests as cards,
  harnessSessions as sessions,
} from "@work-system/db/schema/session-requests";
import {
  sessionRequestCommands as c,
  sessionRequestDisplay,
  sessionRequestRef,
} from "@work-system/protocol/session-requests";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { z } from "zod";
import { context } from "../../context.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { findThread, requireThread } from "../conversations/access.ts";
import { matchesDevice } from "./device.ts";

type Session = typeof sessions.$inferSelect;
type Card = typeof cards.$inferSelect;
type Binding = z.output<typeof c.end.input>;
const missing = () =>
  new CommandError("not_found", "AI session not found.", 404);
const wrongDevice = () =>
  new CommandError(
    "forbidden",
    "Only the original session device may synchronize this card.",
    403,
  );
const closed = () =>
  new CommandError("session_expired", "This harness session has ended.", 409);

export async function ownsThread(ctx: CommandContext, id: string) {
  if (ctx.actor.agentId) return false;
  const thread = await findThread(ctx, id);
  return (
    !!thread &&
    !thread.deletedAt &&
    thread.agentPostKind === "thread" &&
    thread.authorId === ctx.actor.memberId
  );
}
async function lockThread(ctx: CommandContext, i: Binding) {
  if (!(await ownsThread(ctx, i.aiThreadId))) throw missing();
  if (!matchesDevice(i.deviceId, i.deviceKey)) throw wrongDevice();
  // Serialize changes for an AI thread so cursor order also follows commit order.
  await requireThread(ctx, i.aiThreadId, "author");
}
const sameSession = (i: Binding) =>
  and(
    eq(sessions.aiThreadId, i.aiThreadId),
    eq(sessions.sessionRef, i.sessionRef),
  );
async function originSession(ctx: CommandContext, i: Binding) {
  const [session] = await ctx.db.select().from(sessions).where(sameSession(i));
  if (!session) throw missing();
  if (session.deviceId !== i.deviceId) throw wrongDevice();
  return session;
}
function binding(s: Session) {
  return {
    aiThreadId: s.aiThreadId,
    deviceId: s.deviceId,
    sessionRef: s.sessionRef,
    ended: s.ended,
  };
}
function changed(s: Session, row: Card) {
  return {
    aiThreadId: s.aiThreadId,
    deviceId: s.deviceId,
    sessionRef: s.sessionRef,
    requestId: sessionRequestRef.shape.requestId.parse(
      JSON.parse(row.requestKey),
    ),
    revision: row.revision,
    state: row.state,
    cursor: row.cursor,
  };
}
async function signal(ctx: CommandContext, s: Session, row: Card) {
  const payload = changed(s, row);
  await ctx.emit("aiThread.sessionRequestUpdated", payload, {
    type: "aiThreadOwner",
    id: s.aiThreadId,
  });
  return payload;
}
export function registerSessionRequests(registry: Registry) {
  registry.onVisibility("aiThreadOwner", (tx, actor, id) =>
    ownsThread(context(tx, actor), id),
  );
  registry.register(c.bind, async (i, ctx) => {
    await lockThread(ctx, i);
    await ctx.db
      .insert(sessions)
      .values({
        aiThreadId: i.aiThreadId,
        sessionRef: i.sessionRef,
        deviceId: i.deviceId,
        deviceName: i.deviceName,
      })
      .onConflictDoNothing();
    return binding(await originSession(ctx, i));
  });
  registry.register(c.update, async (i, ctx) => {
    await lockThread(ctx, i);
    const s = await originSession(ctx, i);
    // Native request 7 and native request "7" are distinct RPCs.
    const requestKey = JSON.stringify(i.requestId);
    const key = and(
      eq(cards.sessionId, s.id),
      eq(cards.requestKey, requestKey),
    );
    const [previous] = await ctx.db.select().from(cards).where(key);
    if (previous && i.revision <= previous.revision)
      return changed(s, previous);
    if (s.ended) throw closed();
    if (previous && previous.state !== "pending") return changed(s, previous);
    if (previous) {
      const earlier = sessionRequestDisplay.parse(previous.display);
      if (
        earlier.mode !== i.display.mode ||
        earlier.serverName !== i.display.serverName ||
        !isDeepStrictEqual(earlier.fields ?? [], i.display.fields ?? [])
      ) {
        throw new CommandError(
          "conflict",
          "The form definition differs from the original request.",
          409,
        );
      }
    }
    const values = { revision: i.revision, state: i.state, display: i.display };
    const [row] = previous
      ? await ctx.db
          .update(cards)
          .set({ ...values, cursor: sql`default` })
          .where(key)
          .returning()
      : await ctx.db
          .insert(cards)
          .values({ ...values, sessionId: s.id, requestKey })
          .returning();
    if (!row) throw missing();
    if (!previous && row.state === "pending") {
      const ref = {
        aiThreadId: s.aiThreadId,
        deviceId: s.deviceId,
        sessionRef: s.sessionRef,
        requestId: i.requestId,
      };
      await ctx.db.insert(notifications).values({
        id: crypto.randomUUID(),
        threadId: s.aiThreadId,
        actorId: ctx.actor.memberId,
        userId: ctx.actor.memberId,
        type: "agent_run",
        eventData: {
          type: "agent_run",
          state: "waiting_input",
          sessionRequest: ref,
        },
      });
      await ctx.emit(
        "notification.created",
        {},
        { type: "aiThreadOwner", id: s.aiThreadId },
      );
    }
    return signal(ctx, s, row);
  });
  registry.register(c.end, async (i, ctx) => {
    await lockThread(ctx, i);
    const s = await originSession(ctx, i);
    if (s.ended) return binding(s);
    await ctx.db
      .update(sessions)
      .set({ ended: true })
      .where(eq(sessions.id, s.id));
    const expired = await ctx.db
      .update(cards)
      .set({
        state: "expired",
        revision: sql`${cards.revision}+1`,
        cursor: sql`default`,
      })
      .where(and(eq(cards.sessionId, s.id), eq(cards.state, "pending")))
      .returning();
    for (const row of expired.sort((a, b) => a.cursor - b.cursor))
      await signal(ctx, s, row);
    return { ...binding(s), ended: true };
  });
  registry.register(c.list, async (i, ctx) => {
    if (!(await ownsThread(ctx, i.aiThreadId))) throw missing();
    const rows = await ctx.db
      .select({ s: sessions, row: cards })
      .from(sessions)
      .innerJoin(cards, eq(cards.sessionId, sessions.id))
      .where(
        and(eq(sessions.aiThreadId, i.aiThreadId), gt(cards.cursor, i.after)),
      )
      .orderBy(asc(cards.cursor))
      .limit(i.limit + 1);
    const items = rows.slice(0, i.limit).map(({ s, row }) => ({
      ...changed(s, row),
      deviceName: s.deviceName,
      display: sessionRequestDisplay.parse(row.display),
    }));
    return {
      items,
      nextCursor: items.at(-1)?.cursor ?? i.after,
      hasMore: rows.length > i.limit,
    };
  });
}
