import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Database, Transaction } from "@work-system/db";
import { lockTarget } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import { agentMentionReplies as mentions } from "@work-system/db/schema/agent-mention-replies";
import {
  cloudAgentEventDeliveries as deliveries,
  cloudAgentEventSubscriptions as subscriptions,
} from "@work-system/db/schema/cloud-agent-events";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import { channels, threads } from "@work-system/db/schema/conversations";
import { and, asc, count, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { context } from "../../context.ts";
import { CloudAgentActor } from "../../registry.ts";
import { decrypt, encrypt } from "../../sealed-value.ts";
import { cloudAgentCanRead } from "../conversations/cloud-agent-access.ts";
import { cloudAgentRole } from "./index.ts";
import {
  PublicHttpsError,
  publicHttpsRequest,
  publicHttpsUrl,
} from "./public-https.ts";
import { mentionView } from "./runtime.ts";

// MCP Events for a cloud Agent's service (04 9-17, P-271). The service
// subscribes through the read-only MCP with a webhook address and secret. Work
// System checks the address once with a signed challenge, then sends each new
// mention of that Agent there, signed the Standard Webhooks way. A delivery
// re-checks that the mention still waits and the Agent may still read it.
export const mentionEvent = "mention.requested";
const defaultTtlMs = 6 * 3_600_000;
const minTtlMs = 60_000;
const subscriptionsPerAgent = 5;
// The wait after each failed attempt. The last failure ends the delivery;
// the Agent's scheduled CLI check still finds the mention.
const retryDelaysMs = [10_000, 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
const leaseMs = 60_000;
const timeoutMs = 10_000;

const mentionPayload = {
  type: "object",
  properties: {
    requestId: { type: "string" },
    followUp: { type: "boolean" },
    threadId: { type: "string" },
    channel: {
      type: "object",
      properties: { id: { type: "string" }, name: { type: "string" } },
      required: ["id", "name"],
    },
    mentionedBy: {
      type: "object",
      properties: { id: { type: "string" }, name: { type: "string" } },
      required: ["id", "name"],
    },
    createdAt: { type: "string" },
    excerpt: { type: "string" },
  },
  required: [
    "requestId",
    "threadId",
    "channel",
    "mentionedBy",
    "createdAt",
    "excerpt",
  ],
};

export const eventDefinitions = [
  {
    name: mentionEvent,
    title: "New mention or thread follow-up",
    description:
      "Read the discussion with read_discussion. A follow-up may need a reply, a reaction, another requested action or no response. Use the Work System CLI to finish the request.",
    delivery: ["webhook"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    payloadSchema: mentionPayload,
  },
];

export class EventsError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly reason?: string,
  ) {
    super(message);
  }
}

const subscribeParams = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).nullish(),
  delivery: z.object({
    mode: z.literal("webhook"),
    url: z.string(),
    secret: z.string(),
  }),
  ttlMs: z.number().nullish(),
});
const unsubscribeParams = subscribeParams
  .pick({ name: true, arguments: true })
  .extend({
    delivery: z.object({ url: z.string() }),
  });

function signingKey(secret: string) {
  const key = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice("whsec_".length), "base64")
    : Buffer.alloc(0);
  if (key.length < 24 || key.length > 64)
    throw new EventsError(-32602, "Invalid webhook secret.");
  return key;
}

function subscriptionId(agentId: string, name: string, url: string) {
  const canonical = JSON.stringify({
    agent: agentId,
    name,
    arguments: {},
    url,
  });
  return (
    "sub_" + createHash("sha256").update(canonical).digest("hex").slice(0, 32)
  );
}

function checkEvent(
  name: string,
  args: Record<string, unknown> | null | undefined,
) {
  if (name !== mentionEvent || Object.keys(args ?? {}).length > 0)
    throw new EventsError(-32602, "Unknown event or arguments.");
}

// A Standard Webhooks request: the ID stays the same across retries so the
// receiver can drop duplicates.
async function signedPost(
  url: string,
  secret: string,
  messageId: string,
  body: string,
  subscription: string,
) {
  const stamp = Math.floor(Date.now() / 1000).toString();
  const signature = createHmac("sha256", signingKey(secret))
    .update(`${messageId}.${stamp}.${body}`)
    .digest("base64");
  return publicHttpsRequest(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "Work-System-Events/0.1",
      "webhook-id": messageId,
      "webhook-timestamp": stamp,
      "webhook-signature": "v1," + signature,
      "x-mcp-subscription-id": subscription,
    },
    body,
    timeoutMs,
    maxBytes: 65_536,
  });
}

async function verifyCallback(
  url: string,
  secret: string,
  subscription: string,
) {
  const challenge = randomBytes(24).toString("base64url");
  let response: Awaited<ReturnType<typeof publicHttpsRequest>>;
  try {
    response = await signedPost(
      url,
      secret,
      "msg_verification_" + randomBytes(16).toString("hex"),
      JSON.stringify({ type: "verification", challenge }),
      subscription,
    );
  } catch (error) {
    if (error instanceof PublicHttpsError)
      throw new EventsError(-32015, "Callback endpoint error.", error.reason);
    throw error;
  }
  if (response.status >= 300 && response.status < 400)
    throw new EventsError(-32015, "Callback endpoint error.", "redirect");
  if (response.status < 200 || response.status >= 300)
    throw new EventsError(-32015, "Callback endpoint error.", "http_status");
  let echoed: string | undefined;
  try {
    echoed = z
      .object({ challenge: z.string() })
      .safeParse(JSON.parse(response.body)).data?.challenge;
  } catch {
    echoed = undefined;
  }
  if (echoed !== challenge)
    throw new EventsError(
      -32015,
      "Callback endpoint error.",
      "challenge_failed",
    );
}

type Agent = typeof cloudAgents.$inferSelect;

// events/subscribe. The same Agent, event and address keep one subscription:
// subscribing again extends it and takes the new secret without another
// challenge. Only a new address is challenged.
export async function subscribe(
  db: Database,
  authSecret: string,
  agent: Agent,
  raw: unknown,
) {
  const parsed = subscribeParams.safeParse(raw);
  if (!parsed.success) throw new EventsError(-32602, "Invalid params.");
  const { name, delivery, ttlMs } = parsed.data;
  checkEvent(name, parsed.data.arguments);
  signingKey(delivery.secret);
  try {
    publicHttpsUrl(delivery.url);
  } catch {
    throw new EventsError(-32015, "Callback endpoint error.", "invalid_url");
  }
  const id = subscriptionId(agent.id, name, delivery.url);
  const ttl = Math.max(minTtlMs, Math.min(ttlMs ?? defaultTtlMs, defaultTtlMs));
  const [existing] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(eq(subscriptions.id, id), eq(subscriptions.cloudAgentId, agent.id)),
    );
  if (!existing) {
    const [live] = await db
      .select({ n: count() })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.cloudAgentId, agent.id),
          gt(subscriptions.expiresAt, new Date().toISOString()),
        ),
      );
    if ((live?.n ?? 0) >= subscriptionsPerAgent)
      throw new EventsError(-32602, "Subscription limit reached.");
    await verifyCallback(delivery.url, delivery.secret, id);
  }
  const expiresAt = new Date(Date.now() + ttl).toISOString();
  const sealed = encrypt(
    delivery.secret,
    authSecret,
    "cloud-agent-event-secret",
  );
  await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(subscriptions)
      .values({
        id,
        workspaceId: agent.workspaceId,
        cloudAgentId: agent.id,
        event: mentionEvent,
        url: delivery.url,
        secret: sealed,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: subscriptions.id,
        set: { secret: sealed, expiresAt },
      })
      .returning({ created: sql<boolean>`xmax = 0` });
    // A new subscription also gets the mentions already waiting, so nothing
    // asked before it subscribed is missed.
    if (saved?.created)
      await tx.execute(sql`
        insert into ${deliveries} (subscription_id, request_id)
        select ${id}, request_id from ${mentions}
        where agent_id = ${agent.id} and completed = false and cancelled_at is null
        on conflict do nothing`);
  });
  return { id, refreshBefore: expiresAt, cursor: null, truncated: false };
}

export async function unsubscribe(db: Database, agent: Agent, raw: unknown) {
  const parsed = unsubscribeParams.safeParse(raw);
  if (!parsed.success) throw new EventsError(-32602, "Invalid params.");
  const { name, delivery } = parsed.data;
  await db
    .delete(subscriptions)
    .where(
      and(
        eq(subscriptions.id, subscriptionId(agent.id, name, delivery.url)),
        eq(subscriptions.cloudAgentId, agent.id),
      ),
    );
  return {};
}

// Queues a new mention for the Agent's live subscriptions in the mention's
// transaction, so it goes out only if the post is saved.
export async function queueMentionEvent(
  db: Transaction,
  agentId: string,
  requestId: string,
) {
  await db.execute(sql`
    insert into ${deliveries} (subscription_id, request_id)
    select id, ${requestId} from ${subscriptions}
    where cloud_agent_id = ${agentId} and expires_at > now()
    on conflict do nothing`);
}

// A disconnected Agent's service gets nothing more.
export async function endCloudAgentSubscriptions(
  db: Transaction,
  agentId: string,
) {
  await db.delete(subscriptions).where(eq(subscriptions.cloudAgentId, agentId));
}

type Due = {
  subscription: typeof subscriptions.$inferSelect;
  delivery: typeof deliveries.$inferSelect;
};

// The event's data, or null when the mention no longer waits, the Agent was
// disconnected, its member left, or it can no longer read the post.
async function eventData(db: Transaction, { subscription, delivery }: Due) {
  if (Date.parse(subscription.expiresAt) <= Date.now()) return null;
  const [row] = await db
    .select({
      request: mentions,
      thread: threads,
      agent: cloudAgents,
      member: members,
    })
    .from(mentions)
    .innerJoin(threads, eq(threads.id, mentions.threadId))
    .innerJoin(cloudAgents, eq(cloudAgents.id, subscription.cloudAgentId))
    .innerJoin(members, eq(members.id, cloudAgents.memberId))
    .where(
      and(
        eq(mentions.requestId, delivery.requestId),
        eq(mentions.agentId, subscription.cloudAgentId),
        eq(mentions.memberId, cloudAgents.memberId),
        eq(mentions.workspaceId, subscription.workspaceId),
        eq(cloudAgents.workspaceId, subscription.workspaceId),
        eq(mentions.completed, false),
        isNull(mentions.cancelledAt),
        eq(cloudAgents.status, "connected"),
        eq(members.active, true),
        eq(members.workspaceId, cloudAgents.workspaceId),
      ),
    );
  if (!row) return null;
  const ctx = context(
    db,
    new CloudAgentActor(
      row.agent,
      cloudAgentRole(row.member.role, row.agent.permission),
    ),
  );
  if (!(await cloudAgentCanRead(ctx, row.agent, row.thread, true))) return null;
  const [channel] = await db
    .select({ id: channels.id, name: channels.name })
    .from(channels)
    .where(eq(channels.id, row.thread.channelId));
  if (!channel) return null;
  return mentionView(ctx, row.request, row.thread, channel);
}

async function finish(
  db: Database,
  { delivery }: Due,
  values: Partial<typeof deliveries.$inferInsert>,
) {
  await db
    .update(deliveries)
    .set(values)
    .where(
      and(
        eq(deliveries.subscriptionId, delivery.subscriptionId),
        eq(deliveries.requestId, delivery.requestId),
      ),
    );
}

async function deliver(db: Database, authSecret: string, due: Due) {
  const now = new Date().toISOString();
  const data = await db.transaction((tx) => eventData(tx, due));
  if (!data) return finish(db, due, { outcome: "dropped", finishedAt: now });
  const eventId =
    "evt_" +
    createHash("sha256")
      .update(`${due.subscription.id}/${due.delivery.requestId}`)
      .digest("hex")
      .slice(0, 32);
  const body = JSON.stringify({
    eventId,
    name: mentionEvent,
    timestamp: now,
    data,
    cursor: null,
  });
  const attempts = due.delivery.attempts + 1;
  let status: number | null = null;
  try {
    const secret = decrypt(
      due.subscription.secret,
      authSecret,
      "cloud-agent-event-secret",
    );
    status = (
      await signedPost(
        due.subscription.url,
        secret,
        eventId,
        body,
        due.subscription.id,
      )
    ).status;
  } catch (error) {
    if (!(error instanceof PublicHttpsError)) throw error;
  }
  if (status !== null && status >= 200 && status < 300)
    return finish(db, due, {
      attempts,
      lastStatus: status,
      outcome: "delivered",
      finishedAt: now,
    });
  // 410: the receiver ended this subscription.
  if (status === 410) {
    await db
      .delete(subscriptions)
      .where(eq(subscriptions.id, due.subscription.id));
    return;
  }
  const wait = retryDelaysMs[attempts - 1];
  if (wait === undefined || status === 413)
    return finish(db, due, {
      attempts,
      lastStatus: status,
      outcome: "failed",
      finishedAt: now,
    });
  return finish(db, due, {
    attempts,
    lastStatus: status,
    nextAttemptAt: new Date(Date.now() + wait).toISOString(),
  });
}

export async function deliverDueEvents(
  db: Database,
  authSecret: string,
  stopping: () => boolean = () => false,
) {
  // Leases the due rows so another server process sharing the database
  // skips them, then sends outside the transaction.
  const due = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ subscription: subscriptions, delivery: deliveries })
      .from(deliveries)
      .innerJoin(subscriptions, eq(subscriptions.id, deliveries.subscriptionId))
      .where(
        and(
          isNull(deliveries.outcome),
          lte(deliveries.nextAttemptAt, new Date().toISOString()),
        ),
      )
      .orderBy(asc(deliveries.nextAttemptAt))
      .limit(20)
      .for("update", { of: lockTarget(deliveries), skipLocked: true });
    for (const { delivery } of rows)
      await tx
        .update(deliveries)
        .set({ nextAttemptAt: new Date(Date.now() + leaseMs).toISOString() })
        .where(
          and(
            eq(deliveries.subscriptionId, delivery.subscriptionId),
            eq(deliveries.requestId, delivery.requestId),
          ),
        );
    return rows;
  });
  for (const row of due) {
    if (stopping()) return;
    await deliver(db, authSecret, row);
  }
  // Subscriptions a service stopped refreshing a day ago, with their history.
  await db
    .delete(subscriptions)
    .where(
      lte(
        subscriptions.expiresAt,
        new Date(Date.now() - 86_400_000).toISOString(),
      ),
    );
}

export function startCloudAgentEvents(db: Database, authSecret: string) {
  let stopped = false;
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (running) return;
    running = deliverDueEvents(db, authSecret, () => stopped)
      .catch((error) =>
        console.error(
          "Cloud agent event delivery failed",
          error instanceof Error ? error.name : "unknown",
        ),
      )
      .finally(() => {
        running = undefined;
      });
  }, 2000);
  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}
