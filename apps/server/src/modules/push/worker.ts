import { createHash } from "node:crypto";
import type { Database } from "@work-system/db";
import { members, session } from "@work-system/db/schema/account";
import {
  conversationPreferences,
  notifications,
} from "@work-system/db/schema/conversations";
import {
  pushDevices as devices,
  pushDeliveries as jobs,
} from "@work-system/db/schema/push";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { and, asc, eq, gt, isNull, lt, lte, sql } from "drizzle-orm";
import { context } from "../../context.ts";
import type { ListenEvents } from "../../realtime.ts";
import { CommandError, type Registry } from "../../registry.ts";
import { decrypt } from "../../sealed-value.ts";
import { membership } from "../conversations/access.ts";
import { allowsBanner, paused, pushContent } from "./alert.ts";
import type { DeliveryResult, PushTransport } from "./transport.ts";

type Job = typeof jobs.$inferSelect;
type Device = typeof devices.$inferSelect;
type Options = {
  db: Database;
  registry: Registry;
  secret: string;
  transport: PushTransport;
};
const lifetime = 10 * 60_000;
const batch = 6;
const retryDelays = [2000, 10000, 30000, 60000, 120000, 180000];

function match(job: Job) {
  return and(
    eq(jobs.deviceId, job.deviceId),
    eq(jobs.noticeId, job.noticeId),
    job.lease ? eq(jobs.lease, job.lease) : isNull(jobs.lease),
  );
}

// One claim per destination, even with multiple server replicas. A crashed
// worker's lease becomes due again. Provider calls hold no database locks.
async function claim(db: Database) {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(jobs)
      .where(lte(jobs.dueAt, sql`now()`))
      .orderBy(asc(jobs.dueAt))
      .limit(batch)
      .for("update", { skipLocked: true });
    if (!rows.length) return [];
    return tx
      .update(jobs)
      .set({
        lease: sql`gen_random_uuid()`,
        attempts: sql`${jobs.attempts}+1`,
        dueAt: sql`now()+interval '60 seconds'`,
      })
      .where(
        sql`(${jobs.deviceId},${jobs.noticeId}) in (${sql.join(
          rows.map((row) => sql`(${row.deviceId}::uuid,${row.noticeId})`),
          sql`,`,
        )})`,
      )
      .returning();
  });
}

async function load({ db, registry, transport }: Options, job: Job) {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({
        device: devices,
        workspaceId: members.workspaceId,
        role: members.role,
        level: conversationPreferences.banner,
      })
      .from(jobs)
      .innerJoin(devices, eq(devices.id, jobs.deviceId))
      .innerJoin(
        session,
        and(
          eq(session.id, devices.sessionId),
          eq(session.userId, devices.memberId),
        ),
      )
      .innerJoin(members, eq(members.id, devices.memberId))
      .innerJoin(
        notifications,
        and(
          eq(notifications.id, jobs.noticeId),
          eq(notifications.userId, devices.memberId),
        ),
      )
      .leftJoin(
        conversationPreferences,
        eq(conversationPreferences.userId, devices.memberId),
      )
      .where(
        and(
          match(job),
          gt(session.expiresAt, sql`now()`),
          eq(members.active, true),
          eq(notifications.read, false),
        ),
      );
    if (!target) return;
    const { device, workspaceId, role, level } = target;
    if (
      !transport.status(device).available ||
      paused(device.preferences, new Date()) ||
      paused(job.preferences, job.enqueuedAt)
    )
      return;
    const ctx = context(tx, { workspaceId, memberId: device.memberId, role });
    // Use the exact inbox projection, including per-thread, project, RDB,
    // group history and private-link filtering. Do not trust an event payload.
    const command = registry.commands.get(c.getNotice.name);
    if (!command) throw new Error("Notification reader is unavailable.");
    const raw = await command.run(
      { id: job.noticeId, excludeRunEvents: device.platform !== "ipad" },
      ctx,
    );
    const note = c.getNotice.output.parse(raw);
    if (note.read || note.thread.deletedAt) return;
    const channel = await membership(
      tx,
      device.memberId,
      note.thread.channelId,
    );
    if (
      !allowsBanner(note.type, job.banner, job.muted) ||
      !allowsBanner(
        note.type,
        level ?? "all",
        channel?.notificationLevel === "muted",
      )
    )
      return;
    // NT-13. A phone can compare the currently visible conversation without
    // sending the provider a reusable channel or parent identifier.
    const view = note.thread.parentThreadId
      ? `thread:${note.thread.parentThreadId}`
      : `channel:${note.thread.channelId}`;
    const viewDigest =
      device.platform === "ipad"
        ? undefined
        : createHash("sha256").update(`${note.id}\n${view}`).digest("hex");
    return {
      device,
      viewDigest,
      content: pushContent(
        note,
        device.preferences.previews && job.preferences.previews,
      ),
    };
  });
}

async function finish(
  db: Database,
  job: Job,
  result: DeliveryResult,
  device?: Device,
) {
  if (result.state === "invalid" && device) {
    // A registration refreshed after this request was sent is still valid.
    const removed = await db
      .delete(devices)
      .where(
        and(
          eq(devices.id, device.id),
          eq(devices.revision, device.revision),
          result.invalidSince === undefined
            ? undefined
            : lte(devices.updatedAt, new Date(result.invalidSince)),
        ),
      )
      .returning({ id: devices.id });
    if (removed.length) return;
    result = { state: "retry" };
  }
  const delay = retryDelays[job.attempts - 1];
  if (result.state === "retry" && delay !== undefined) {
    const dueAt = new Date(
      Date.now() +
        Math.max(delay, result.afterMs ?? 0) +
        Math.floor(Math.random() * 500),
    );
    if (dueAt.getTime() < job.enqueuedAt.getTime() + lifetime) {
      await db.update(jobs).set({ dueAt, lease: null }).where(match(job));
      return;
    }
  }
  await db.delete(jobs).where(match(job));
}

async function deliver(options: Options, job: Job, signal: AbortSignal) {
  const { db, secret, transport } = options;
  const expiresAt = job.enqueuedAt.getTime() + lifetime;
  if (expiresAt <= Date.now() || job.attempts > retryDelays.length + 1)
    return finish(db, job, { state: "drop" });
  let result: DeliveryResult = { state: "drop" };
  let candidate: Device | undefined;
  try {
    const message = await load(options, job);
    if (message) {
      const { device, content } = message;
      candidate = device;
      const address = decrypt(device.sealedToken, secret, "push-device-token");
      // A fresh sign-in, a read, or a device preference change can race
      // building the preview. Never address a replacement registration.
      const [current] = await db
        .select({ id: devices.id })
        .from(jobs)
        .innerJoin(devices, eq(devices.id, jobs.deviceId))
        .innerJoin(notifications, eq(notifications.id, jobs.noticeId))
        .innerJoin(members, eq(members.id, devices.memberId))
        .innerJoin(session, eq(session.id, devices.sessionId))
        .where(
          and(
            match(job),
            eq(devices.revision, device.revision),
            eq(notifications.read, false),
            eq(members.active, true),
            gt(session.expiresAt, sql`now()`),
          ),
        );
      if (!current) result = { state: "retry" };
      else if (!signal.aborted && expiresAt > Date.now()) {
        result = await transport.send(
          {
            platform: device.platform,
            environment: device.environment,
            address,
            binding: device.binding,
            noticeId: job.noticeId,
            viewDigest: message.viewDigest,
            ...content,
            sound: device.preferences.sound && job.preferences.sound,
            expiresAt,
          },
          AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        );
      } else if (signal.aborted) result = { state: "retry" };
    }
  } catch (error) {
    result =
      error instanceof CommandError && [401, 403, 404].includes(error.status)
        ? { state: "drop" }
        : { state: "retry" };
  }
  await finish(db, job, result, candidate);
}

export async function deliverDuePush(options: Options, signal: AbortSignal) {
  if (signal.aborted) return false;
  const due = await claim(options.db);
  const results = await Promise.allSettled(
    due.map((job) => deliver(options, job, signal)),
  );
  if (results.some((r) => r.status === "rejected"))
    throw new Error("Push delivery could not be recorded.");
  return due.length === batch;
}

// A provider may be temporarily removed after devices have enrolled. Keep
// already committed alerts available for another replica for their normal
// lifetime, without accumulating an unbounded queue on a disabled server.
export async function expirePushBacklog(db: Database) {
  const [registered] = await db
    .select({ id: devices.id })
    .from(devices)
    .limit(1);
  if (!registered) return async () => {};
  let pending: Promise<void> | undefined;
  function prune() {
    pending ??= db
      .delete(jobs)
      .where(lt(jobs.dueAt, new Date(Date.now() - lifetime)))
      .then(() => {})
      .catch(() => console.warn("Expired notification cleanup will retry."))
      .finally(() => {
        pending = undefined;
      });
  }
  prune();
  const timer = setInterval(prune, lifetime);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await pending;
  };
}

export function startPushJobs(options: Options, listen: ListenEvents) {
  const lifetime = new AbortController();
  let busy: Promise<void> | undefined;
  let requested = false;
  const wake = () => {
    if (lifetime.signal.aborted) return;
    requested = true;
    if (busy) return;
    busy = (async () => {
      while (requested && !lifetime.signal.aborted) {
        requested = false;
        if (await deliverDuePush(options, lifetime.signal)) requested = true;
      }
    })()
      .catch(() =>
        console.warn(
          "Notification dispatch interrupted. Pending deliveries will resume.",
        ),
      )
      .finally(() => {
        busy = undefined;
        if (requested) wake();
      });
  };
  const listener = listen("ws_mobile_push", wake, wake).catch(() => {
    console.warn(
      "Notification wakeups are unavailable. Using the retry timer.",
    );
  });
  const timer = setInterval(wake, 2000);
  timer.unref();
  wake();
  return async () => {
    lifetime.abort();
    clearInterval(timer);
    options.transport.close();
    await busy;
    await listener.then((l) => l?.unlisten());
  };
}
