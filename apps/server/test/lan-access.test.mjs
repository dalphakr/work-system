import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// A non-loopback address of this machine. Connecting to it from here gives the
// server a peer address that is not loopback, like a teammate on the LAN.
const lanAddress = Object.values(networkInterfaces())
  .flat()
  .find((nic) => nic && !nic.internal && nic.family === "IPv4")?.address;

test("02 A-61 local network access is judged by the socket address and turning it off disconnects LAN peers only", {
  skip: lanAddress ? false : "No non-loopback IPv4 interface",
}, async (t) => {
  process.env.WORK_SYSTEM_INTEGRATED = "1";
  const network = await import("../src/integrated-network.ts");
  const dir = await mkdtemp(join(tmpdir(), "lan-access-"));
  const server = createServer((request, response) =>
    response.end(request.socket.remoteAddress),
  );
  server.on("connection", network.admitConnection);
  server.listen(0, "0.0.0.0");
  await once(server, "listening");
  const { port } = server.address();
  network.startIntegratedNetwork(dir, "0.0.0.0", port);
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  // Resolves to "open" while the server keeps the socket, "closed" when it drops it.
  const openSocket = async (host) => {
    const socket = connect(port, host);
    await once(socket, "connect");
    const state = { socket, closed: false };
    socket.on("close", () => {
      state.closed = true;
    });
    socket.on("error", () => {});
    return state;
  };
  const settle = () => new Promise((done) => setTimeout(done, 200));
  const get = async (host, headers = {}) =>
    (
      await fetch(`http://${host}:${port}/`, {
        headers,
        signal: AbortSignal.timeout(2000),
      })
    ).text();

  assert.equal(network.integratedSettings().lanAccess, true);
  assert.notEqual(await get(lanAddress), "");
  const lanPeer = await openSocket(lanAddress);
  const hostPeer = await openSocket("127.0.0.1");

  const off = network.setLanAccess(false);
  assert.equal(off.lanEnabled, false);
  assert.equal(off.shareOrigin, null);
  await settle();
  assert.equal(lanPeer.closed, true, "LAN connection is closed");
  assert.equal(hostPeer.closed, false, "loopback connection stays open");
  // A forwarding header from a LAN peer doesn't make it local.
  await assert.rejects(
    get(lanAddress, {
      "x-forwarded-for": "127.0.0.1",
      host: "127.0.0.1",
    }),
  );
  assert.match(await get("127.0.0.1"), /127\.0\.0\.1$/);
  assert.equal(
    JSON.parse(await readFile(join(dir, "shared-address.json"), "utf8"))
      .lanAccess,
    false,
  );

  assert.equal(network.setLanAccess(true).lanAccess, true);
  assert.notEqual(await get(lanAddress), "");
  hostPeer.socket.destroy();
});
