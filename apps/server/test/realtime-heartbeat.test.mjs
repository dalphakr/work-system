import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { accountCommands } from "@work-system/protocol";
import { WebSocket } from "ws";
import { execute, makeRegistry } from "../src/commands.ts";
import { attachEvents, websocketHeartbeatMs } from "../src/realtime.ts";

test("realtime WebSocket sends periodic pings and terminates unresponsive sockets", async (t) => {
  assert.ok(
    Number.isInteger(websocketHeartbeatMs) &&
      websocketHeartbeatMs >= 10_000 &&
      websocketHeartbeatMs <= 30_000,
    `Expected default websocketHeartbeatMs between 10s and 30s (under 60s CloudFront/NAT idle limits), got ${websocketHeartbeatMs}`,
  );

  const dir = await mkdtemp(join(tmpdir(), "ws-realtime-heartbeat-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const database = await openDatabase(dir);
  t.after(() => database.close());

  const registry = makeRegistry();
  const secret = randomBytes(32).toString("hex");
  const server = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;

  const closeSockets = attachEvents(
    server,
    database.db,
    registry,
    secret,
    database.listen,
    { heartbeatMs: 60 },
  );
  t.after(async () => {
    closeSockets();
    await new Promise((resolve) => server.close(() => resolve()));
  });

  const responseHeaders = new Headers();
  await execute(
    database.db,
    registry,
    accountCommands.createOwner.name,
    {
      workspaceName: "Heartbeat Workspace",
      name: "Owner",
      email: "owner@example.test",
      password: "password-1234",
      client: "desktop",
    },
    {
      origin,
      headers: new Headers(),
      responseHeaders,
      address: "127.0.0.1",
      secret,
      setupCode: "",
    },
  );
  const cookie = responseHeaders
    .getSetCookie()
    .find((v) => v.includes("session_token="))
    ?.split(";")[0];
  assert.ok(cookie, "Expected owner session cookie");

  // 1. Healthy client automatically responds with pong and stays open across multiple heartbeats.
  const healthy = new WebSocket(
    `ws://127.0.0.1:${address.port}/ws?after=0&from=latest`,
    { headers: { origin, cookie } },
  );
  let pings = 0;
  healthy.on("ping", () => {
    pings += 1;
  });
  await once(healthy, "open");
  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.ok(
    pings >= 2,
    `Expected at least 2 WebSocket ping frames in 220ms, got ${pings}`,
  );
  assert.equal(healthy.readyState, WebSocket.OPEN);
  healthy.close();
  await once(healthy, "close");

  // 2. Half-open client that stops replying with pong is terminated by the server.
  const silent = new WebSocket(
    `ws://127.0.0.1:${address.port}/ws?after=0&from=latest`,
    { headers: { origin, cookie }, autoPong: false },
  );
  await once(silent, "open");
  const closed = await Promise.race([
    once(silent, "close").then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 600)),
  ]);
  assert.equal(
    closed,
    true,
    "Expected unresponsive WebSocket to be terminated",
  );
});
