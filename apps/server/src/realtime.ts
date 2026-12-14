import type { Server } from "node:http";
import type { Database } from "@work-system/db";
import { events, members, session } from "@work-system/db/schema/account";
import { runChanged } from "@work-system/protocol/agent-runs";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import { WebSocket, WebSocketServer } from "ws";
import {
  principal,
  type RequestState,
  unauthorized,
} from "./modules/account/auth.js";
import { checkBrowserOrigin, requestOrigin } from "./public-origin.js";
import { CommandError, type Registry } from "./registry.js";

import { workspaceReadStamp } from "./workspace-read-stamp.js";

const publicRunEvent = runChanged.strip();
// Sockets wake on each committed event; this check also ends expired sessions and covers notifications missed while LISTEN reconnects.
const recheckMs = 2000;
// Keep idle WebSocket connections alive through CloudFront (60s origin read timeout),
// ALB, and NAT firewalls, and reap unresponsive half-open sockets.
export const websocketHeartbeatMs = 25_000;
const batchSize = 128;

export type ListenEvents = (
  channel: string,
  onNotify: (workspaceId: string) => void,
  onListen: () => void,
) => Promise<{ unlisten: () => Promise<void> }>;

export function attachEvents(
  server: Server,
  db: Database,
  registry: Registry,
  secret: string,
  listen: ListenEvents,
  options?: { heartbeatMs?: number },
) {
  const heartbeatMs = options?.heartbeatMs ?? websocketHeartbeatMs;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 2048 });
  const wakers = new Map<string, Set<() => void>>();
  const wakeAll = () => {
    for (const group of wakers.values()) for (const wake of group) wake();
  };
  const listening = listen(
    "ws_events",
    (workspaceId) => {
      for (const wake of wakers.get(workspaceId) ?? []) wake();
    },
    wakeAll,
  );
  listening.catch(() =>
    console.error("Event notifications are unavailable; sockets poll instead."),
  );
  server.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => {});
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (url.pathname !== "/ws" && url.pathname !== "/api/events")
        throw new CommandError("not_found", "Unknown socket", 404);
      const origin = requestOrigin(
        url,
        req.socket.remoteAddress,
        req.headers["x-forwarded-host"],
      );
      checkBrowserOrigin(
        origin,
        req.headers.origin,
        req.headers["sec-fetch-site"],
      );
      const after = Number(url.searchParams.get("after") ?? "0");
      if (!Number.isSafeInteger(after) || after < 0)
        throw new CommandError("invalid_input", "Invalid cursor");
      // A first connection already reads current state, so it can start at the
      // newest event instead of replaying the workspace history.
      const fromLatest =
        after === 0 && url.searchParams.get("from") === "latest";
      const state: RequestState = {
        origin,
        headers: new Headers({ cookie: req.headers.cookie ?? "" }),
        responseHeaders: new Headers(),
        address: req.socket.remoteAddress ?? "",
        secret,
        setupCode: "",
      };
      const {
        actor: initial,
        sessionId,
        start,
        latestType,
      } = await db.transaction(async (tx) => {
        const found = await principal(tx, state);
        if (!fromLatest)
          return { ...found, start: after, latestType: undefined };
        // Read before the upgrade so state the client reads after it opens
        // includes every event up to this sequence.
        const [latest] = await tx
          .select({ sequence: events.sequence, type: events.type })
          .from(events)
          .where(eq(events.workspaceId, found.actor.workspaceId))
          .orderBy(desc(events.sequence))
          .limit(1);
        return {
          ...found,
          start: latest?.sequence ?? 0,
          latestType: latest?.type,
        };
      });
      sockets.handleUpgrade(req, socket, head, (ws) => {
        let cursor = start,
          running = false,
          again = false;
        // Clients keep this sequence as their reconnect cursor.
        if (fromLatest)
          ws.send(
            JSON.stringify({
              sequence: start,
              type: "events.ready",
              payload: {
                initialReadStamp: workspaceReadStamp(
                  initial,
                  sessionId,
                  start,
                  latestType,
                ),
              },
            }),
          );
        async function deliver() {
          if (ws.readyState !== WebSocket.OPEN) return;
          // A wake during a delivery runs one more pass so its event is not left for the next recheck.
          if (running) {
            again = true;
            return;
          }
          running = true;
          try {
            do {
              again = false;
              await db.transaction(async (tx) => {
                const [actor] = await tx
                  .select({
                    memberId: members.id,
                    role: members.role,
                    workspaceId: members.workspaceId,
                  })
                  .from(session)
                  .innerJoin(members, eq(members.id, session.userId))
                  .where(
                    and(
                      eq(session.id, sessionId),
                      eq(members.active, true),
                      gt(session.expiresAt, new Date()),
                    ),
                  );
                if (!actor || actor.memberId !== initial.memberId)
                  throw unauthorized();
                const batch = await tx
                  .select()
                  .from(events)
                  .where(
                    and(
                      eq(events.workspaceId, actor.workspaceId),
                      gt(events.sequence, cursor),
                    ),
                  )
                  .orderBy(asc(events.sequence))
                  .limit(batchSize);
                if (batch.length === batchSize) again = true;
                for (const event of batch) {
                  const a = event.audience;
                  const visible =
                    a.type === "workspace" ||
                    (a.type === "admins" && actor.role !== "member") ||
                    (a.type === "adminSession" &&
                      actor.role !== "member" &&
                      a.id === sessionId) ||
                    (a.type === "member" && a.id === actor.memberId) ||
                    ((a.type === "channel" ||
                      a.type === "project" ||
                      a.type === "rdb" ||
                      a.type === "rdbTable" ||
                      a.type === "agentRun" ||
                      a.type === "aiThreadOwner" ||
                      a.type === "thread") &&
                      (await registry.visibility.get(a.type)?.(
                        tx,
                        actor,
                        a.id,
                      )));
                  if (visible) {
                    if (ws.bufferedAmount > 1048576) {
                      ws.close(1013, "Reconnect with your cursor.");
                      break;
                    }
                    const payload =
                      event.type === "agentRun.updated"
                        ? publicRunEvent.safeParse(event.payload).data
                        : event.payload;
                    if (payload)
                      ws.send(
                        JSON.stringify({
                          sequence: event.sequence,
                          type: event.type,
                          payload,
                        }),
                      );
                  }
                  cursor = event.sequence;
                }
              });
            } while (again && ws.readyState === WebSocket.OPEN);
          } catch (error) {
            if (
              error instanceof CommandError &&
              error.code === "unauthenticated"
            )
              ws.close(4401, "unauthenticated");
            else ws.close(1011, "Event stream interrupted.");
          } finally {
            running = false;
          }
        }
        const wake = () => void deliver();
        const group = wakers.get(initial.workspaceId) ?? new Set();
        group.add(wake);
        wakers.set(initial.workspaceId, group);
        const timer = setInterval(wake, recheckMs);
        timer.unref();
        let alive = true;
        ws.on("pong", () => {
          alive = true;
        });
        const heartbeat = setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (!alive) {
            ws.terminate();
            return;
          }
          alive = false;
          ws.ping();
        }, heartbeatMs);
        heartbeat.unref();
        ws.on("close", () => {
          clearInterval(timer);
          clearInterval(heartbeat);
          group.delete(wake);
          if (!group.size) wakers.delete(initial.workspaceId);
        });
        ws.on("error", () => ws.terminate());
        void deliver();
      });
    } catch (error) {
      const status = error instanceof CommandError ? error.status : 400;
      socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\n\r\n`);
    }
  });
  return () => {
    // During shutdown PostgreSQL may already have terminated the connection (57P01).
    void listening.then((meta) => meta.unlisten()).catch(() => {});
    for (const client of sockets.clients) client.terminate();
    sockets.close();
  };
}
