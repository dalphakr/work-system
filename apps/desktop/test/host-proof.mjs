import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect, createServer as createSocketServer } from "node:net";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { serveHostCommands, webHostTickets } from "../native/host-proof.mjs";

test("the active gateway can redeem a ticket once for its named command", () => {
  const proof = randomBytes(32).toString("base64url");
  const gateway = webHostTickets(proof);
  const remote = webHostTickets(null);
  const command = "setup.createOwner";
  assert.throws(() => remote.issue(command));
  assert.throws(() => gateway.issue("plugin.open"));
  const ticket = gateway.issue(command);
  assert.notEqual(proof, ticket);
  assert.deepEqual(remote.headers(command, ticket), {});
  assert.equal(
    gateway.headers(command, ticket)["x-work-system-host-proof"],
    proof,
  );
  assert.deepEqual(gateway.headers(command, ticket), {});
  assert.deepEqual(
    gateway.headers("server.setPublicAddress", gateway.issue(command)),
    {},
  );
});

test("bound Runtime keeps the user's approval and a delegated read on their original credentials", async (t) => {
  const proof = randomBytes(32).toString("base64url");
  const events = [];
  const http = createServer((req, res) => {
    events.push({
      path: req.url,
      hostVerified: req.headers["x-work-system-host-proof"] === proof,
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
    });
    res.setHeader("content-type", "application/json");
    res.end('{"ok":true}');
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  t.after(() => http.close());
  let member = {
    cookie: "member=fixture",
    signal: new AbortController().signal,
  };
  const unix = createSocketServer((socket) =>
    serveHostCommands(
      socket,
      new URL("http://127.0.0.1:" + http.address().port),
      proof,
      () => member,
    ),
  );
  unix.listen(0, "127.0.0.1");
  await once(unix, "listening");
  t.after(() => unix.close());
  const peer = connect(unix.address().port, "127.0.0.1");
  await once(peer, "connect");
  t.after(() => peer.destroy());
  const rows = createInterface({ input: peer })[Symbol.asyncIterator]();
  let seq = 0;
  async function call(command, input, runToken) {
    const id = String(++seq);
    peer.write(JSON.stringify({ id, command, input, runToken }) + "\n");
    const reply = JSON.parse((await rows.next()).value);
    assert.equal(reply.id, id);
    return reply.status;
  }
  assert.equal(await call("server.getNetworkSettings", {}, "fixture-run"), 200);
  assert.equal(
    await call("agentRun.approveAction", {
      command: "server.setPublicAddress",
    }),
    200,
  );
  assert.equal(
    await call(
      "agentRun.previewAction",
      { command: "server.setPublicAddress" },
      "fixture-run",
    ),
    200,
  );
  assert.equal(
    await call("server.setPublicAddress", { callId: "fixture" }, "fixture-run"),
    200,
  );
  assert.equal(
    await call("server.setLanAccess", { enabled: false }, "fixture-run"),
    200,
  );
  assert.equal(
    await call(
      "agentRun.previewAction",
      { command: "server.setLanAccess" },
      "fixture-run",
    ),
    200,
  );
  assert.equal(
    await call(
      "agentRun.previewAction",
      { command: "channel.create" },
      "fixture-run",
    ),
    403,
  );
  assert.equal(await call("server.setPublicAddress", {}), 403);
  member = null;
  assert.equal(await call("server.getNetworkSettings", {}, "fixture-run"), 403);
  assert.equal(events.length, 6);
  assert.ok(events.every((e) => e.hostVerified));
  assert.deepEqual(
    events.map((e) => [e.cookie, e.authorization]),
    [
      [undefined, "Bearer fixture-run"],
      ["member=fixture", undefined],
      [undefined, "Bearer fixture-run"],
      [undefined, "Bearer fixture-run"],
      [undefined, "Bearer fixture-run"],
      [undefined, "Bearer fixture-run"],
    ],
  );
});
