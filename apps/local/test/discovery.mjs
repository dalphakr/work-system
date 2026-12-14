import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";

test("native discovery, authenticated requests and parent EOF", async (t) => {
  const origin = "tauri://localhost";
  const proc = spawn(process.execPath, ["src/main.ts"], {
    env: { ...process.env, WORK_SYSTEM_LOCAL_ORIGIN: origin },
    stdio: ["pipe", "pipe", "inherit"],
  });
  t.after(() => proc.kill());
  const lines = createInterface({ input: proc.stdout });
  const [line] = await Promise.race([
    once(lines, "line"),
    once(proc, "exit").then(() => {
      throw Error("Exited before ready");
    }),
  ]);
  const { type, version, baseUrl, token } = JSON.parse(line);
  assert.equal(type, "ready");
  assert.equal(version, 1);
  assert.equal(new URL(baseUrl).hostname, "127.0.0.1");
  const call = (name, extra = {}) =>
    fetch(`${baseUrl}/api/commands/${name}`, {
      method: "POST",
      headers: {
        Origin: origin,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...extra,
      },
      body: "{}",
    });
  assert.deepEqual(await (await call("local.ping")).json(), { version: 1 });
  assert.equal((await call("local.ping", { Authorization: "" })).status, 401);
  assert.equal(
    (await call("local.ping", { Origin: "https://untrusted.invalid" })).status,
    403,
  );
  assert.equal((await call("local.unknown")).status, 404);
  const exited = once(proc, "exit");
  proc.stdin.end();
  assert.deepEqual(await exited, [0, null]);
});

test("chunked oversized requests deliver the JSON error and preserve HTTP keep-alive", async (t) => {
  const { listen } = await import("../src/http.ts");
  const { request, Agent } = await import("node:http");
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  let calls = 0;
  const { server, discovery } = await listen("tauri://localhost", async () => {
    calls++;
    return { version: 1 };
  });
  let sockets = 0;
  server.on("connection", () => sockets++);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const send = (oversized) =>
    new Promise((resolve, reject) => {
      const req = request(
        new URL("/api/commands/local.ping", discovery.baseUrl),
        {
          agent,
          method: "POST",
          headers: {
            Origin: "tauri://localhost",
            Authorization: `Bearer ${discovery.token}`,
            "Content-Type": "application/json",
          },
        },
        (res) => {
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (v) => {
            data += v;
          });
          res.on("end", () => resolve([res.statusCode, JSON.parse(data)]));
        },
      );
      req.on("error", reject);
      if (oversized)
        for (let i = 0; i < 35; i++) req.write(Buffer.alloc(65536, 32));
      req.end(oversized ? undefined : "{}");
    });
  assert.deepEqual(await send(true), [
    413,
    { error: { code: "too_large", message: "Request too large." } },
  ]);
  assert.equal(calls, 0);
  assert.deepEqual(await send(false), [200, { version: 1 }]);
  assert.equal(calls, 1);
  assert.equal(sockets, 1);
});
