import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepare } from "@work-system/plugin-runtime";
import {
  initializeServerPluginRuntime,
  inspectRuntime,
  resetServerPluginRuntime,
  serverPluginCapabilityInfo,
  stopPlugin,
  withRuntime,
} from "../src/modules/plugins/runtime.ts";

// 07 PX-03, P-153: the operator can knowingly turn off the block of host and
// link-local addresses for server plugins in the server settings.
const setting = "WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK";
const image = `ghcr.io/example/plugin-runtime@sha256:${"a".repeat(64)}`;
const oci = {
  WORK_SYSTEM_PLUGIN_OCI: "/usr/bin/docker",
  WORK_SYSTEM_PLUGIN_IMAGE: image,
};
const linux = (env) =>
  initializeServerPluginRuntime({
    platform: "linux",
    env,
    isExecutable: async (path) => path === "/usr/bin/docker",
  });

// Sets process.env for one test and restores the previous values afterwards.
function useEnv(t, values) {
  const previous = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function allowLocalNetwork(allowed) {
  if (allowed) process.env[setting] = "1";
  else delete process.env[setting];
  resetServerPluginRuntime();
}

function serverBundle(server) {
  return prepare(
    Object.entries({
      "plugin.json": JSON.stringify({
        name: "network-probe",
        version: "1.0.0",
        description: "Network probe",
        mcpServers: { probe: { command: "node", args: ["server.mjs"] } },
      }),
      "server.mjs": server,
    }).map(([path, text]) => ({ path, bytes: Buffer.from(text) })),
  );
}

async function callProbe(bundle, env) {
  const pluginId = randomUUID();
  try {
    return await withRuntime(
      pluginId,
      "1.0.0",
      async () => ({ bundle, env }),
      (plugin) => plugin.rpc("tools/call", { name: "probe", arguments: {} }),
    );
  } finally {
    await stopPlugin(pluginId);
  }
}

test("Linux runs server plugins without a blocking network only when the operator allows it", async (t) => {
  t.after(resetServerPluginRuntime);
  await linux(oci);
  const blocked = await serverPluginCapabilityInfo();
  assert.equal(blocked.available, false);
  assert.match(blocked.reason, /WORK_SYSTEM_PLUGIN_OCI_NETWORK/);
  for (const value of ["0", "true", ""]) {
    await linux({ ...oci, [setting]: value });
    assert.equal((await serverPluginCapabilityInfo()).available, false);
  }
  await linux({ ...oci, [setting]: "1" });
  assert.deepEqual(await serverPluginCapabilityInfo(), {
    available: true,
    reason: null,
  });
  // The setting never replaces OS isolation itself.
  await linux({ [setting]: "1" });
  const isolated = await serverPluginCapabilityInfo();
  assert.equal(isolated.available, false);
  assert.match(isolated.reason, /no isolated plugin runtime/);
});

test("a server plugin reaches loopback services only when the operator allows it", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "ws-plugin-network-"));
  const listener = createServer((socket) => socket.end()).listen(
    0,
    "127.0.0.1",
  );
  await once(listener, "listening");
  useEnv(t, { WORK_SYSTEM_DATA_DIR: dataDir, [setting]: "" });
  t.after(async () => {
    listener.close();
    resetServerPluginRuntime();
    await rm(dataDir, { recursive: true, force: true });
  });
  const bundle = serverBundle(`import { connect } from "node:net";
import { createInterface } from "node:readline";
const reach = () => new Promise((done) => {
  const s = connect({ host: "127.0.0.1", port: Number(process.env.TARGET_PORT) });
  s.once("connect", () => { s.destroy(); done("connected"); });
  s.once("error", (e) => done(e.code));
});
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  const result =
    method === "initialize"
      ? { protocolVersion: "2025-11-25", serverInfo: { name: "probe", version: "1.0.0" } }
      : method === "tools/call"
        ? { reached: await reach() }
        : {};
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}`);
  const env = { TARGET_PORT: String(listener.address().port) };
  allowLocalNetwork(false);
  assert.deepEqual(await callProbe(bundle, env), { reached: "EPERM" });
  allowLocalNetwork(true);
  assert.deepEqual(await callProbe(bundle, env), { reached: "connected" });
});

test("an OCI server plugin joins the blocking network unless the operator allows local network access", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-plugin-oci-"));
  const launches = join(dir, "launches.ndjson");
  // Stands in for docker: records its arguments and answers as the plugin.
  const runtime = join(dir, "oci");
  await writeFile(
    runtime,
    `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
appendFileSync(${JSON.stringify(launches)}, JSON.stringify(process.argv.slice(2)) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result =
    method === "initialize"
      ? { protocolVersion: "2025-11-25", serverInfo: { name: "probe", version: "1.0.0" } }
      : method === "tools/list"
        ? { tools: [] }
        : {};
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`,
    { mode: 0o755 },
  );
  useEnv(t, {
    WORK_SYSTEM_DATA_DIR: dir,
    WORK_SYSTEM_PLUGIN_OCI: runtime,
    WORK_SYSTEM_PLUGIN_IMAGE: image,
    WORK_SYSTEM_PLUGIN_OCI_NETWORK: "ws-plugins",
    [setting]: "",
  });
  t.after(async () => {
    resetServerPluginRuntime();
    await rm(dir, { recursive: true, force: true });
  });
  const bundle = serverBundle("");
  for (const allowed of [false, true]) {
    allowLocalNetwork(allowed);
    await inspectRuntime(bundle, {});
    await callProbe(bundle, {});
  }
  // Each stop also calls "rm -f"; only the "run" launches carry the network.
  const runLaunches = (await readFile(launches, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((args) => args[0] === "run");
  const networks = runLaunches.map((args) =>
    args.filter((arg) => arg.startsWith("--network")),
  );
  // plugin.add/checkForUpdates inspection, then a running plugin, per setting.
  assert.deepEqual(networks, [
    ["--network=ws-plugins"],
    ["--network=ws-plugins"],
    [],
    [],
  ]);
  for (const args of runLaunches) {
    const splitIndex = args.indexOf("-S");
    assert.ok(splitIndex >= 0, `Expected -S in OCI args: ${JSON.stringify(args)}`);
    assert.match(args[splitIndex + 1] ?? "", /(?:^|\s)PATH="\$\{PATH\}"(?:\s|$)/);
  }
});

test(
  "a Linux OCI server plugin reaches host services only when the operator allows it",
  {
    skip:
      process.platform !== "linux" ||
      process.env.WORK_SYSTEM_TEST_LINUX_OCI !== "1",
  },
  async (t) => {
    const hostIp = process.env.WORK_SYSTEM_TEST_HOST_IP;
    const blockedNetwork = process.env.WORK_SYSTEM_PLUGIN_OCI_NETWORK;
    assert.ok(hostIp, "WORK_SYSTEM_TEST_HOST_IP must be set");
    assert.ok(blockedNetwork, "WORK_SYSTEM_PLUGIN_OCI_NETWORK must be set");
    assert.ok(
      process.env.WORK_SYSTEM_PLUGIN_OCI,
      "WORK_SYSTEM_PLUGIN_OCI must be set",
    );
    assert.ok(
      process.env.WORK_SYSTEM_PLUGIN_IMAGE,
      "WORK_SYSTEM_PLUGIN_IMAGE must be set",
    );

    const dataDir = await mkdtemp(join(tmpdir(), "ws-plugin-linux-oci-"));
    const listener = createServer((socket) => socket.end()).listen(
      0,
      "0.0.0.0",
    );
    await once(listener, "listening");
    useEnv(t, {
      WORK_SYSTEM_DATA_DIR: dataDir,
      WORK_SYSTEM_PLUGIN_OCI_NETWORK: blockedNetwork,
      [setting]: "",
    });
    t.after(async () => {
      listener.close();
      resetServerPluginRuntime();
      await rm(dataDir, { recursive: true, force: true });
    });

    const bundle = serverBundle(`import { connect } from "node:net";
import { createInterface } from "node:readline";
const reach = () => new Promise((done) => {
  const s = connect({ host: process.env.TARGET_HOST, port: Number(process.env.TARGET_PORT) });
  let settled = false;
  const finish = (value) => {
    if (settled) return;
    settled = true;
    s.destroy();
    done(value);
  };
  s.setTimeout(2500, () => finish("timeout"));
  s.once("connect", () => finish("connected"));
  s.once("error", (e) => finish(e.code || e.message));
});
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  const result =
    method === "initialize"
      ? { protocolVersion: "2025-11-25", serverInfo: { name: "probe", version: "1.0.0" } }
      : method === "tools/list"
        ? { tools: [] }
        : method === "tools/call"
          ? { reached: await reach() }
          : {};
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}`);
    const env = {
      TARGET_HOST: hostIp,
      TARGET_PORT: String(listener.address().port),
    };

    // 1. Default (setting unset) with blocked OCI network: plugin cannot reach host.
    allowLocalNetwork(false);
    const blockedInspect = await inspectRuntime(bundle, env);
    assert.deepEqual(blockedInspect.tools, []);
    const blockedResult = await callProbe(bundle, env);
    assert.notEqual(
      blockedResult.reached,
      "connected",
      `Expected host port to be blocked, got: ${JSON.stringify(blockedResult)}`,
    );

    // 2. Setting="1" with WORK_SYSTEM_PLUGIN_OCI_NETWORK still configured:
    //    runtime omits --network so container uses default bridge and reaches host.
    allowLocalNetwork(true);
    const allowedInspect = await inspectRuntime(bundle, env);
    assert.deepEqual(allowedInspect.tools, []);
    assert.deepEqual(await callProbe(bundle, env), { reached: "connected" });

    // 3. Setting="1" without WORK_SYSTEM_PLUGIN_OCI_NETWORK configured:
    //    serverPlugins stays available and container reaches host.
    delete process.env.WORK_SYSTEM_PLUGIN_OCI_NETWORK;
    allowLocalNetwork(true);
    assert.deepEqual(await serverPluginCapabilityInfo(), {
      available: true,
      reason: null,
    });
    assert.deepEqual(await callProbe(bundle, env), { reached: "connected" });

    // 4. Setting unset without WORK_SYSTEM_PLUGIN_OCI_NETWORK configured:
    //    serverPlugins is unavailable and callProbe is rejected.
    allowLocalNetwork(false);
    const missingNet = await serverPluginCapabilityInfo();
    assert.equal(missingNet.available, false);
    assert.match(missingNet.reason, /WORK_SYSTEM_PLUGIN_OCI_NETWORK/);
    await assert.rejects(callProbe(bundle, env), {
      code: "plugin_unavailable",
    });
  },
);
