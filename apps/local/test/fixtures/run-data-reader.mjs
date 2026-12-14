// Control the real Runtime's stdio harness through the existing test-only socket.

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
export async function startReadHarness(t, dir) {
  const server = createServer(),
    path = join(dir, "read.sock");
  server.listen(path);
  await once(server, "listening");
  const before = {
    WORK_SYSTEM_CODEX_PATH: process.env.WORK_SYSTEM_CODEX_PATH,
    WS_FIXTURE_ISSUE_SOCKET: process.env.WS_FIXTURE_ISSUE_SOCKET,
  };
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./codex.mjs", import.meta.url),
  );
  process.env.WS_FIXTURE_ISSUE_SOCKET = path;
  t.after(() => {
    server.close();
    for (const [k, v] of Object.entries(before))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
  return async (
    runtime,
    channelId,
    projectId,
    type = projectId ? "project" : "dm",
    mcpToken,
    agentName,
    { name = "local.agent.start", input = {} } = {},
  ) => {
    const connected = once(server, "connection", {
      signal: AbortSignal.timeout(10000),
    });
    const [[socket], { threadId }] = await Promise.all([
      connected,
      runtime.command(name, {
        channelId,
        projectId,
        mcpToken,
        agentName,
        channelDisplay: { name: "QA", type, folderPath: "" },
        harness: "codex",
        connectionId: runtime.agents.connection("codex"),
        prompt: "Inspect the local changes.",
        ...input,
      }),
    ]);
    const lines = createInterface({ input: socket });
    const packets = lines[Symbol.asyncIterator]();
    t.after(() => socket.destroy());
    let id = 0;
    return {
      threadId,
      finish() {
        socket.end('{"finish":true}\n');
      },
      async notify(method, params) {
        const serial = randomUUID();
        socket.write(
          JSON.stringify({ serial, notification: { method, params } }) + "\n",
        );
        const packet = JSON.parse((await packets.next()).value);
        if (packet.serial !== serial) throw Error("Missing harness response");
      },
      async rpc(method, params = {}, requestId = ++id) {
        const serial = randomUUID();
        socket.write(
          JSON.stringify({
            serial,
            message: { id: requestId, jsonrpc: "2.0", method, params },
          }) + "\n",
        );
        const packet = JSON.parse((await packets.next()).value);
        if (packet.serial !== serial || !packet.body?.result)
          throw Error("Missing harness response");
        return packet.body.result;
      },
    };
  };
}

// Keep the registration origin fixed while disconnecting only this device.
export async function deviceConnection(t, origin) {
  const { connect } = await import("node:net");
  const target = new URL(origin),
    peers = new Set();
  let online = true;
  const server = createServer((client) => {
    if (!online) {
      client.destroy();
      return;
    }
    const upstream = connect({
      host: target.hostname,
      port: Number(target.port),
    });
    const close = () => {
      client.destroy();
      upstream.destroy();
      peers.delete(client);
    };
    peers.add(client);
    client.once("error", close).once("close", close);
    upstream.once("error", close).once("close", close);
    client.pipe(upstream).pipe(client);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const c of peers) c.destroy();
    server.close();
  });
  return {
    origin: "http://127.0.0.1:" + server.address().port,
    set online(value) {
      online = value;
      if (!online) for (const c of peers) c.destroy();
    },
  };
}
