import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createDockerStreamDemuxer,
  parseRunArgs,
  runCli,
} from "../../../ops/compose/plugin-oci.mjs";
import {
  createPluginProxyServer,
  loadProxyConfig,
  parseEngineVersionSupport,
  validateCreateRequest,
} from "../../../ops/compose/plugin-proxy.mjs";
import { createOriginPolicy } from "../src/public-origin.ts";

const repo = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const VALID_IMAGE =
  "node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb";
const VALID_NETWORK = "work-system-plugin-isolated";
const VALID_VOLUME = "work-system-plugin-runtime";
const VALID_UUID = "11111111-2222-3333-4444-555555555555";
const VALID_NAME = `work-system-plugin-${VALID_UUID}`;
const LINK_UUID = "66666666-7777-8888-9999-000000000000";
const INTRA_LINK_UUID = "77777777-8888-9999-0000-111111111111";

// plugin-proxy inspects the read-only plugin-runtime volume mount to reject
// symlinks before forwarding, so create a fixture volume directory on disk.
const DATA = realpathSync(mkdtempSync(join(tmpdir(), "ws-plugin-data-")));
const RUNTIME_DIR = join(DATA, "plugin-runtime");
for (const dir of [
  "release-abc123/package",
  "release-xyz/package",
  "release-xyz/data",
  "release-a/package",
  "release-1/package",
  `data/${VALID_UUID}`,
]) {
  mkdirSync(join(RUNTIME_DIR, dir), { recursive: true });
}
symlinkSync(tmpdir(), join(RUNTIME_DIR, "data", LINK_UUID));
symlinkSync(
  "../release-abc123/package",
  join(RUNTIME_DIR, "data", INTRA_LINK_UUID),
);
symlinkSync(tmpdir(), join(RUNTIME_DIR, "release-sym"));
process.on("exit", () => rmSync(DATA, { recursive: true, force: true }));

function frameDockerStream(streamType, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const header = Buffer.alloc(8);
  header[0] = streamType;
  header.writeUInt32BE(data.length, 4);
  return Buffer.concat([header, data]);
}

function makeVolumeMount(target, subpath, readOnly, overrides = {}) {
  return {
    Type: "volume",
    Source: VALID_VOLUME,
    Target: target,
    ReadOnly: readOnly,
    VolumeOptions: { Subpath: subpath },
    ...overrides,
  };
}

function makeValidCreatePayload(overrides = {}) {
  return {
    Image: VALID_IMAGE,
    Entrypoint: ["/usr/bin/env"],
    Cmd: ["-S", "-i", "node", "server.mjs"],
    Env: ["WS_PLUGIN_VALUE_0=secret"],
    User: "1000:1000",
    WorkingDir: "/package",
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    OpenStdin: true,
    StdinOnce: true,
    Tty: false,
    HostConfig: {
      AutoRemove: true,
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
      PidsLimit: 64,
      Memory: 256 * 1024 * 1024,
      NetworkMode: VALID_NETWORK,
      Mounts: [
        makeVolumeMount("/package", "release-abc123/package", true),
        makeVolumeMount("/data", `data/${VALID_UUID}`, false),
      ],
      ...(overrides.HostConfig ?? {}),
    },
    ...Object.fromEntries(
      Object.entries(overrides).filter(([k]) => k !== "HostConfig"),
    ),
  };
}

test("plugin-proxy validates create payloads with volume Subpath mounts and rejects host binds and bad subpaths", () => {
  const config = loadProxyConfig({
    DOCKER_SOCKET_PATH: "/tmp/unused.sock",
    ALLOWED_PLUGIN_IMAGE: VALID_IMAGE,
    ALLOWED_PLUGIN_NETWORK: VALID_NETWORK,
    ALLOWED_PLUGIN_DATA_VOLUME: VALID_VOLUME,
    PLUGIN_DATA_VOLUME_DIR: RUNTIME_DIR,
  });

  const sanitized = validateCreateRequest(
    VALID_NAME,
    makeValidCreatePayload(),
    config,
  );
  assert.equal(sanitized.HostConfig.Binds, undefined);
  assert.deepEqual(sanitized.HostConfig.Mounts, [
    {
      Type: "volume",
      Source: VALID_VOLUME,
      Target: "/package",
      ReadOnly: true,
      VolumeOptions: { Subpath: "release-abc123/package" },
    },
    {
      Type: "volume",
      Source: VALID_VOLUME,
      Target: "/data",
      ReadOnly: false,
      VolumeOptions: { Subpath: `data/${VALID_UUID}` },
    },
  ]);
  assert.equal(sanitized.HostConfig.NetworkMode, VALID_NETWORK);
  assert.equal(sanitized.HostConfig.ReadonlyRootfs, true);

  // Inspection scratch data path (release-*/data) is also permitted.
  const inspectPayload = makeValidCreatePayload({
    HostConfig: {
      Mounts: [
        makeVolumeMount("/package", "release-xyz/package", true),
        makeVolumeMount("/data", "release-xyz/data", false),
      ],
    },
  });
  const sanitizedInspect = validateCreateRequest(
    VALID_NAME,
    inspectPayload,
    config,
  );
  assert.deepEqual(sanitizedInspect.HostConfig.Mounts[1], {
    Type: "volume",
    Source: VALID_VOLUME,
    Target: "/data",
    ReadOnly: false,
    VolumeOptions: { Subpath: "release-xyz/data" },
  });

  const rejectedCases = [
    ["non-plugin name", "postgres", makeValidCreatePayload()],
    [
      "privileged",
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { Privileged: true } }),
    ],
    [
      "writable rootfs",
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { ReadonlyRootfs: false } }),
    ],
    [
      "missing cap-drop ALL",
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { CapDrop: ["NET_RAW"] } }),
    ],
    [
      "cap-add present",
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { CapAdd: ["NET_ADMIN"] } }),
    ],
    [
      "missing no-new-privileges",
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { SecurityOpt: [] } }),
    ],
    [
      "excessive memory",
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { Memory: 512 * 1024 * 1024 } }),
    ],
    [
      "excessive pids",
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { PidsLimit: 128 } }),
    ],
    [
      "host network",
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { NetworkMode: "host" } }),
    ],
    [
      "internal network",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: { NetworkMode: "work-system-internal" },
      }),
    ],
    [
      "unpinned image",
      VALID_NAME,
      makeValidCreatePayload({ Image: "node:22-bookworm-slim" }),
    ],
    ["root user", VALID_NAME, makeValidCreatePayload({ User: "0:0" })],
    ["other group", VALID_NAME, makeValidCreatePayload({ User: "1000:992" })],
    [
      "devices present",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: { Devices: [{ PathOnHost: "/dev/null" }] },
      }),
    ],
    [
      "host Binds only",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: undefined,
          Binds: [
            `${DATA}/plugin-runtime/release-abc123/package:/package:ro`,
            `${DATA}/plugin-runtime/data/${VALID_UUID}:/data:rw`,
          ],
        },
      }),
    ],
    [
      "host Binds alongside valid Mounts",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Binds: ["/etc:/host-etc:ro"],
        },
      }),
    ],
    [
      "Mounts type bind",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            {
              Type: "bind",
              Source: `${DATA}/plugin-runtime/release-abc123/package`,
              Target: "/package",
              ReadOnly: true,
            },
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "Mounts type tmpfs",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-abc123/package", true),
            { Type: "tmpfs", Target: "/data" },
          ],
        },
      }),
    ],
    [
      "unexpected volume name",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-abc123/package", true, {
              Source: "other-volume",
            }),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "host path in volume Source",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-abc123/package", true, {
              Source: "/mnt/work-system-data/server/plugin-runtime",
            }),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "path traversal Subpath (..)",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-a/../../auth.secret", true),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "leading .. Subpath",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "../auth.secret", true),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "absolute Subpath",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "/release-abc123/package", true),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "empty Subpath",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "", true),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "backslash in Subpath",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-abc123\\package", true),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "symlink Subpath escaping volume",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-abc123/package", true),
            makeVolumeMount("/data", `data/${LINK_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "symlink Subpath staying inside volume",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-abc123/package", true),
            makeVolumeMount("/data", `data/${INTRA_LINK_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "parent segment symlink Subpath",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-sym/package", true),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "anonymous volume Source",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-abc123/package", true, {
              Source: "",
            }),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "dot segment in Subpath",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "./release-abc123/package", true),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "writable /package volume mount",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-a/package", false),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
    [
      "read-only /data volume mount",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-a/package", true),
            makeVolumeMount("/data", `data/${VALID_UUID}`, true),
          ],
        },
      }),
    ],
    [
      "VolumeOptions.DriverConfig present",
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: {
          Mounts: [
            makeVolumeMount("/package", "release-abc123/package", true, {
              VolumeOptions: {
                Subpath: "release-abc123/package",
                DriverConfig: { Name: "local" },
              },
            }),
            makeVolumeMount("/data", `data/${VALID_UUID}`, false),
          ],
        },
      }),
    ],
  ];

  for (const [label, name, body] of rejectedCases) {
    assert.throws(
      () => validateCreateRequest(name, body, config),
      `Expected policy rejection for: ${label}`,
    );
  }

  // Default config rejects omitted NetworkMode; P-153 opt-in (WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK=1)
  // allows omitted/bridge NetworkMode while still rejecting host/internal networks.
  assert.throws(() =>
    validateCreateRequest(
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { NetworkMode: "" } }),
      config,
    ),
  );
  const optInConfig = loadProxyConfig({
    DOCKER_SOCKET_PATH: "/tmp/unused.sock",
    ALLOWED_PLUGIN_IMAGE: VALID_IMAGE,
    ALLOWED_PLUGIN_NETWORK: VALID_NETWORK,
    ALLOWED_PLUGIN_DATA_VOLUME: VALID_VOLUME,
    PLUGIN_DATA_VOLUME_DIR: RUNTIME_DIR,
    WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK: "1",
  });
  const unblockedSanitized = validateCreateRequest(
    VALID_NAME,
    makeValidCreatePayload({ HostConfig: { NetworkMode: "" } }),
    optInConfig,
  );
  assert.equal(unblockedSanitized.HostConfig.NetworkMode, undefined);
  assert.throws(() =>
    validateCreateRequest(
      VALID_NAME,
      makeValidCreatePayload({ HostConfig: { NetworkMode: "host" } }),
      optInConfig,
    ),
  );
  assert.throws(() =>
    validateCreateRequest(
      VALID_NAME,
      makeValidCreatePayload({
        HostConfig: { NetworkMode: "work-system-internal" },
      }),
      optInConfig,
    ),
  );
});

// Darwin truncates Unix socket paths after 103 bytes. On long external
// TMPDIR paths even two different socket names can then bind to the same path.
async function socketDirectory(t, work) {
  if (Buffer.byteLength(join(work, "docker-err.sock")) <= 103) return work;
  const dir = await mkdtemp("/tmp/ws-uds-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const alias = join(dir, "s");
  symlinkSync(resolve(work), alias, "dir");
  return alias;
}

test("plugin-proxy keeps Docker transport diagnostics local", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "ws-proxy-offline-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const proxy = createPluginProxyServer(
    loadProxyConfig({
      DOCKER_SOCKET_PATH: join(work, "unavailable.sock"),
      ALLOWED_PLUGIN_IMAGE: VALID_IMAGE,
      ALLOWED_PLUGIN_NETWORK: VALID_NETWORK,
      PLUGIN_DATA_VOLUME_DIR: RUNTIME_DIR,
    }),
    { logger: { log() {}, warn() {}, error() {} } },
  );
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const origin = `http://127.0.0.1:${proxy.address().port}`;
  const ping = await fetch(origin + "/_ping");
  assert.equal(ping.status, 502);
  assert.deepEqual(await ping.json(), {
    message: "Could not complete the Docker Engine request.",
  });
  const create = await fetch(`${origin}/containers/create?name=${VALID_NAME}`, {
    method: "POST",
    body: JSON.stringify(makeValidCreatePayload()),
  });
  assert.equal(create.status, 503);
  assert.deepEqual(await create.json(), {
    message: "Could not verify Docker Engine support for volume Subpath.",
  });
});

test("plugin-proxy probes /version once at startup and rejects container creation with 503 below Docker Engine 26", async (t) => {
  assert.equal(
    parseEngineVersionSupport({ Version: "25.0.16", ApiVersion: "1.44" })
      .supported,
    false,
  );
  assert.equal(
    parseEngineVersionSupport({ Version: "26.0.0", ApiVersion: "1.44" })
      .supported,
    false,
  );
  assert.equal(
    parseEngineVersionSupport({ Version: "26.0.0", ApiVersion: "1.45" })
      .supported,
    true,
  );
  assert.equal(
    parseEngineVersionSupport({ Version: "28.1.1", ApiVersion: "1.48" })
      .supported,
    true,
  );
  assert.equal(parseEngineVersionSupport({}).supported, false);

  const work = await mkdtemp(join(tmpdir(), "ws-plugin-proxy-v25-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  await writeFile(join(work, "boot-id"), "boot-current\n");
  await writeFile(join(work, "firewall-ready"), "boot-current\n");

  const sockets = await socketDirectory(t, work);
  const sockPath = join(sockets, "docker.sock");
  let versionHits = 0;
  let createHits = 0;
  const mockDocker = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://docker");
    if (req.method === "GET" && url.pathname === "/version") {
      versionHits++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ Version: "25.0.8", ApiVersion: "1.44" }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/containers/create") {
      createHits++;
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ Id: "b".repeat(64), Warnings: [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => mockDocker.listen(sockPath, r));
  t.after(() => new Promise((r) => mockDocker.close(() => r())));

  const logs = [];
  const logger = {
    log: (m) => logs.push(String(m)),
    warn: (m) => logs.push(String(m)),
    error: (m) => logs.push(String(m)),
  };

  const proxy = createPluginProxyServer(
    loadProxyConfig({
      DOCKER_SOCKET_PATH: sockPath,
      PROXY_BIND_HOST: "127.0.0.1",
      PROXY_PORT: "0",
      ALLOWED_PLUGIN_IMAGE: VALID_IMAGE,
      ALLOWED_PLUGIN_NETWORK: VALID_NETWORK,
      ALLOWED_PLUGIN_DATA_VOLUME: VALID_VOLUME,
      PLUGIN_DATA_VOLUME_DIR: RUNTIME_DIR,
      PLUGIN_FIREWALL_READY_FILE: join(work, "firewall-ready"),
      BOOT_ID_FILE: join(work, "boot-id"),
    }),
    { logger },
  );
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => proxy.close(() => r())));
  const addr = proxy.address();
  assert.ok(addr && typeof addr !== "string");
  const proxyUrl = `http://127.0.0.1:${addr.port}`;

  // Two create attempts must both fail closed with 503 while /version is probed only once.
  for (let i = 0; i < 2; i++) {
    const res = await fetch(
      `${proxyUrl}/containers/create?name=${VALID_NAME}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(makeValidCreatePayload()),
      },
    );
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.match(body.message, /26\+|Subpath/i);
  }
  assert.equal(versionHits, 1);
  assert.equal(createHits, 0);
  assert.ok(
    logs.some((line) => line.includes("25.0.8") && /Subpath|26\+/i.test(line)),
    `Expected startup /version log entry, got: ${JSON.stringify(logs)}`,
  );

  // /version error also fails closed with 503.
  const errSockPath = join(sockets, "docker-err.sock");
  let errVersionHits = 0;
  const errDocker = http.createServer((_req, res) => {
    errVersionHits++;
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "engine error" }));
  });
  await new Promise((r) => errDocker.listen(errSockPath, r));
  t.after(() => new Promise((r) => errDocker.close(() => r())));

  const errProxy = createPluginProxyServer(
    loadProxyConfig({
      DOCKER_SOCKET_PATH: errSockPath,
      PROXY_BIND_HOST: "127.0.0.1",
      PROXY_PORT: "0",
      ALLOWED_PLUGIN_IMAGE: VALID_IMAGE,
      ALLOWED_PLUGIN_NETWORK: VALID_NETWORK,
      ALLOWED_PLUGIN_DATA_VOLUME: VALID_VOLUME,
      PLUGIN_DATA_VOLUME_DIR: RUNTIME_DIR,
      PLUGIN_FIREWALL_READY_FILE: join(work, "firewall-ready"),
      BOOT_ID_FILE: join(work, "boot-id"),
    }),
    { logger: { log() {}, warn() {}, error() {} } },
  );
  await new Promise((r) => errProxy.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => errProxy.close(() => r())));
  const errAddr = errProxy.address();
  assert.ok(errAddr && typeof errAddr !== "string");
  const createOnErrProxy = () =>
    fetch(
      `http://127.0.0.1:${errAddr.port}/containers/create?name=${VALID_NAME}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(makeValidCreatePayload()),
      },
    );
  const errRes = await createOnErrProxy();
  assert.equal(errRes.status, 503);
  const hitsAfterFirstCreate = errVersionHits;
  assert.ok(hitsAfterFirstCreate >= 1);
  // A failed /version query is not cached: the next create queries the engine again.
  const retryRes = await createOnErrProxy();
  assert.equal(retryRes.status, 503);
  assert.ok(
    errVersionHits > hitsAfterFirstCreate,
    `Expected /version to be queried again after a failed probe (hits: ${errVersionHits}).`,
  );
});

test("plugin-oci translates --volume and --mount arguments to volume Subpath Mounts and demuxes frames", () => {
  const parsed = parseRunArgs(
    [
      "--rm",
      "-i",
      "--name",
      VALID_NAME,
      "--pull=never",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--pids-limit=64",
      "--memory=256m",
      `--network=${VALID_NETWORK}`,
      "--user",
      "1000:1000",
      "--volume",
      `${DATA}/plugin-runtime/release-a/package:/package:ro`,
      "--volume",
      `${DATA}/plugin-runtime/data/${VALID_UUID}:/data:rw`,
      "--workdir",
      "/package",
      "--env",
      "WS_PLUGIN_VALUE_0",
      "--entrypoint",
      "/usr/bin/env",
      VALID_IMAGE,
      "-S",
      '-i FOO="$' + '{WS_PLUGIN_VALUE_0}"',
      "node",
      "server.mjs",
    ],
    {
      WS_PLUGIN_VALUE_0: "hello-secret",
      WORK_SYSTEM_DATA_DIR: DATA,
      WORK_SYSTEM_PLUGIN_DATA_VOLUME: VALID_VOLUME,
    },
  );

  assert.equal(parsed.name, VALID_NAME);
  assert.equal(parsed.autoRemove, true);
  assert.equal(parsed.interactive, true);
  assert.equal(parsed.readonlyRootfs, true);
  assert.deepEqual(parsed.capDrop, ["ALL"]);
  assert.deepEqual(parsed.securityOpt, ["no-new-privileges"]);
  assert.equal(parsed.pidsLimit, 64);
  assert.equal(parsed.memory, 256 * 1024 * 1024);
  assert.equal(parsed.network, VALID_NETWORK);
  assert.deepEqual(parsed.envList, ["WS_PLUGIN_VALUE_0=hello-secret"]);
  assert.equal(parsed.entrypoint, "/usr/bin/env");
  assert.equal(parsed.image, VALID_IMAGE);
  assert.deepEqual(parsed.cmd.slice(-2), ["node", "server.mjs"]);
  assert.deepEqual(parsed.mounts, [
    {
      Type: "volume",
      Source: VALID_VOLUME,
      Target: "/package",
      ReadOnly: true,
      VolumeOptions: { Subpath: "release-a/package" },
    },
    {
      Type: "volume",
      Source: VALID_VOLUME,
      Target: "/data",
      ReadOnly: false,
      VolumeOptions: { Subpath: `data/${VALID_UUID}` },
    },
  ]);

  // Direct --mount type=volume,...,volume-subpath=... syntax is also supported.
  const parsedMount = parseRunArgs([
    "--rm",
    "-i",
    "--name",
    VALID_NAME,
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--pids-limit=64",
    "--memory=256m",
    `--network=${VALID_NETWORK}`,
    "--user",
    "1000:1000",
    "--mount",
    `type=volume,src=${VALID_VOLUME},dst=/package,volume-subpath=release-a/package,readonly`,
    "--mount",
    `type=volume,src=${VALID_VOLUME},dst=/data,volume-subpath=data/${VALID_UUID}`,
    VALID_IMAGE,
    "node",
    "server.mjs",
  ]);
  assert.deepEqual(parsedMount.mounts, parsed.mounts);

  // Rejects host paths outside plugin-runtime and bind --mount flags.
  assert.throws(() =>
    parseRunArgs(["--volume", "/etc:/package:ro", VALID_IMAGE, "node"], {
      WORK_SYSTEM_DATA_DIR: DATA,
    }),
  );
  assert.throws(() =>
    parseRunArgs(
      [
        "--mount",
        `type=bind,src=${DATA}/plugin-runtime/release-a/package,dst=/package`,
        VALID_IMAGE,
        "node",
      ],
      { WORK_SYSTEM_DATA_DIR: DATA },
    ),
  );

  const outChunks = [];
  const errChunks = [];
  const demuxer = createDockerStreamDemuxer(
    (b) => outChunks.push(b),
    (b) => errChunks.push(b),
  );
  const combined = Buffer.concat([
    frameDockerStream(1, "hello "),
    frameDockerStream(2, "warn"),
    frameDockerStream(1, "world"),
  ]);
  for (let i = 0; i < combined.length; i += 3) {
    demuxer.push(combined.subarray(i, i + 3));
  }
  assert.equal(Buffer.concat(outChunks).toString("utf8"), "hello world");
  assert.equal(Buffer.concat(errChunks).toString("utf8"), "warn");
});

test("plugin-oci and plugin-proxy round-trip container lifecycle with volume Subpath and block forbidden endpoints", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "ws-plugin-proxy-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const sockets = await socketDirectory(t, work);
  const sockPath = join(sockets, "docker.sock");
  const containerId = "a".repeat(64);
  let lastCreatedBody = null;
  let attachSocket = null;
  let waitResPending = null;
  let receivedStdin = "";
  let versionHits = 0;

  const mockDocker = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://docker");
    if (req.method === "GET" && url.pathname === "/version") {
      versionHits++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ Version: "27.5.1", ApiVersion: "1.47" }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/containers/create") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        lastCreatedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ Id: containerId, Warnings: [] }));
      });
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname === `/containers/${containerId}/wait`
    ) {
      waitResPending = res;
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname === `/containers/${containerId}/start`
    ) {
      res.writeHead(204);
      res.end();
      setTimeout(() => {
        if (attachSocket) {
          attachSocket.write(frameDockerStream(1, `echo:${receivedStdin}`));
          attachSocket.write(frameDockerStream(2, "stderr-line\n"));
          attachSocket.end();
        }
        if (waitResPending) {
          waitResPending.writeHead(200, { "content-type": "application/json" });
          waitResPending.end(JSON.stringify({ StatusCode: 0 }));
          waitResPending = null;
        }
      }, 30);
      return;
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/containers/")) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "not found" }));
  });

  mockDocker.on("upgrade", (req, socket) => {
    assert.match(
      req.url || "",
      new RegExp(`^/containers/${containerId}/attach`),
    );
    attachSocket = socket;
    socket.write(
      "HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.raw-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n",
    );
    socket.on("data", (chunk) => {
      receivedStdin += chunk.toString("utf8");
    });
  });

  await new Promise((r) => mockDocker.listen(sockPath, r));
  t.after(() => new Promise((r) => mockDocker.close(() => r())));

  const logs = [];
  const proxy = createPluginProxyServer(
    loadProxyConfig({
      DOCKER_SOCKET_PATH: sockPath,
      PROXY_BIND_HOST: "127.0.0.1",
      PROXY_PORT: "0",
      ALLOWED_PLUGIN_IMAGE: VALID_IMAGE,
      ALLOWED_PLUGIN_NETWORK: VALID_NETWORK,
      ALLOWED_PLUGIN_DATA_VOLUME: VALID_VOLUME,
      PLUGIN_DATA_VOLUME_DIR: RUNTIME_DIR,
      PLUGIN_FIREWALL_READY_FILE: join(work, "firewall-ready"),
      BOOT_ID_FILE: join(work, "boot-id"),
    }),
    {
      logger: {
        log: (m) => logs.push(String(m)),
        warn: (m) => logs.push(String(m)),
        error: (m) => logs.push(String(m)),
      },
    },
  );
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => proxy.close(() => r())));
  const addr = proxy.address();
  assert.ok(addr && typeof addr !== "string");
  const proxyUrl = `http://127.0.0.1:${addr.port}`;

  // Healthz passes.
  const healthRes = await fetch(`${proxyUrl}/healthz`);
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), { ok: true });

  // Forbidden Docker Engine API endpoints return 403.
  for (const [method, path] of [
    ["GET", "/containers/json"],
    ["POST", `/containers/${containerId}/exec`],
    ["POST", "/images/create?fromImage=alpine"],
    ["DELETE", `/networks/${VALID_NETWORK}`],
    ["DELETE", "/containers/work-system-postgres?force=1"],
  ]) {
    const blocked = await fetch(`${proxyUrl}${path}`, { method });
    assert.equal(blocked.status, 403, `Expected 403 for ${method} ${path}`);
  }

  // Host Binds and Mounts type=bind are rejected with 403 before reaching Docker.
  await writeFile(join(work, "boot-id"), "boot-current\n");
  await writeFile(join(work, "firewall-ready"), "boot-current\n");
  const hostBindRes = await fetch(
    `${proxyUrl}/containers/create?name=${VALID_NAME}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        makeValidCreatePayload({
          HostConfig: {
            Mounts: undefined,
            Binds: [
              `${DATA}/plugin-runtime/release-1/package:/package:ro`,
              `${DATA}/plugin-runtime/data/${VALID_UUID}:/data:rw`,
            ],
          },
        }),
      ),
    },
  );
  assert.equal(hostBindRes.status, 403);
  assert.equal(lastCreatedBody, null);

  // A marker from an earlier boot means the firewall rules are gone, so the
  // proxy refuses to create a container and Docker never sees the request.
  await writeFile(join(work, "firewall-ready"), "boot-previous\n");
  const staleFirewall = await fetch(
    `${proxyUrl}/containers/create?name=${VALID_NAME}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(makeValidCreatePayload()),
    },
  );
  assert.equal(staleFirewall.status, 503);
  assert.equal(lastCreatedBody, null);
  await writeFile(join(work, "firewall-ready"), "boot-current\n");

  // Full plugin-oci CLI run round-trip.
  const stdin = new PassThrough();
  const stdoutChunks = [];
  const stderrChunks = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (c) => stdoutChunks.push(c));
  stderr.on("data", (c) => stderrChunks.push(c));
  stdin.end("ping-mcp");

  const code = await runCli(
    [
      "run",
      "--rm",
      "-i",
      "--name",
      VALID_NAME,
      "--pull=never",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--pids-limit=64",
      "--memory=256m",
      `--network=${VALID_NETWORK}`,
      "--user",
      "1000:1000",
      "--volume",
      `${DATA}/plugin-runtime/release-1/package:/package:ro`,
      "--volume",
      `${DATA}/plugin-runtime/data/${VALID_UUID}:/data:rw`,
      "--workdir",
      "/package",
      "--env",
      "WS_PLUGIN_VALUE_0",
      "--entrypoint",
      "/usr/bin/env",
      VALID_IMAGE,
      "-S",
      "-i",
      "node",
      "server.mjs",
    ],
    {
      env: {
        WS_PLUGIN_VALUE_0: "token",
        WORK_SYSTEM_DATA_DIR: DATA,
        WORK_SYSTEM_PLUGIN_DATA_VOLUME: VALID_VOLUME,
        WORK_SYSTEM_PLUGIN_PROXY_URL: proxyUrl,
      },
      stdin,
      stdout,
      stderr,
      proxyUrl,
    },
  );
  assert.equal(code, 0);
  assert.equal(Buffer.concat(stdoutChunks).toString("utf8"), "echo:ping-mcp");
  assert.equal(Buffer.concat(stderrChunks).toString("utf8"), "stderr-line\n");
  assert.equal(lastCreatedBody?.HostConfig?.Binds, undefined);
  assert.deepEqual(lastCreatedBody?.HostConfig?.Mounts, [
    {
      Type: "volume",
      Source: VALID_VOLUME,
      Target: "/package",
      ReadOnly: true,
      VolumeOptions: { Subpath: "release-1/package" },
    },
    {
      Type: "volume",
      Source: VALID_VOLUME,
      Target: "/data",
      ReadOnly: false,
      VolumeOptions: { Subpath: `data/${VALID_UUID}` },
    },
  ]);
  assert.equal(versionHits, 1);
  assert.ok(
    logs.some((line) => line.includes("27.5.1") && line.includes("1.47")),
    `Expected startup /version log entry, got: ${JSON.stringify(logs)}`,
  );

  const rmCode = await runCli(["rm", "-f", VALID_NAME], { proxyUrl, stderr });
  assert.equal(rmCode, 0);
});

test("AWS CloudFormation template, official Compose stack, and docs satisfy spec and stay in sync", async () => {
  const templatePath = join(repo, "ops/aws/work-system-ec2.yaml");
  const templateStat = await stat(templatePath);
  assert.ok(
    templateStat.size <= 51200,
    `CloudFormation template (${templateStat.size} bytes) exceeds 51,200-byte direct CLI limit.`,
  );

  const compose = await readFile(
    join(repo, "ops/compose/docker-compose.yml"),
    "utf8",
  );
  assert.match(compose, /profiles:\s*\["local-db"\]/);
  assert.match(compose, /WORK_SYSTEM_TRUSTED_PROXIES:/);
  assert.match(
    compose,
    /WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS:\s*\$\{WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS:-false\}/,
  );
  assert.match(compose, /WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK:-0/);
  assert.match(
    compose,
    /WORK_SYSTEM_PLUGIN_OCI:\s*\/usr\/local\/bin\/work-system-plugin-oci/,
  );
  assert.match(compose, /work-system-plugin-isolated/);
  assert.match(compose, /br-ws-plugin/);
  assert.match(compose, /ALLOWED_PLUGIN_DATA_VOLUME:/);
  assert.match(compose, /plugin-runtime-data:/);
  assert.doesNotMatch(compose, /^\s*HOST_DATA_DIR:/m);

  const unblocked = await readFile(
    join(repo, "ops/compose/docker-compose.unblocked-plugins.yml"),
    "utf8",
  );
  assert.match(unblocked, /WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK:\s*"1"/);

  // Verify embedded cfn-init files and helper archive inside work-system-ec2.yaml
  // match ops/compose/* byte-for-byte, and verify key CloudFormation invariants.
  const verificationScript = `
import base64, gzip, io, json, os, tarfile, yaml

class CfnLoader(yaml.SafeLoader):
    pass

for tag in ["!Ref","!Sub","!GetAtt","!If","!Not","!Equals","!And","!Or","!Condition","!Select","!GetAZs","!Cidr","!Join","!Split","!Base64"]:
    CfnLoader.add_constructor(tag, lambda l, n, t=tag: {t: l.construct_scalar(n) if isinstance(n, yaml.ScalarNode) else l.construct_sequence(n) if isinstance(n, yaml.SequenceNode) else l.construct_mapping(n)})

repo = os.environ["REPO_ROOT"]
with open(os.path.join(repo, "ops/aws/work-system-ec2.yaml"), "r", encoding="utf-8") as f:
    raw_template = f.read()
    doc = yaml.load(raw_template, Loader=CfnLoader)

import re
assert not re.search(r"\\bpl-[0-9a-f]{8,}\\b", raw_template), "Prefix list IDs differ by region and must not be hardcoded in template"

params = doc["Parameters"]
conditions = doc["Conditions"]
resources = doc["Resources"]
for required_param in [
    "InstanceType", "KeyName", "DomainName", "HostedZoneId", "ServerSecretsArn",
    "ServerImageRepository", "ServerImageTag", "RegistryAuthSecretArn",
    "DataVolumeSizeGb", "DataVolumeSnapshotId", "AllowUnblockedPluginNetwork"
]:
    assert required_param in params, f"Missing parameter {required_param}"
assert not [k for k, v in params.items() if v.get("NoEcho")], "Secrets must come from Secrets Manager, not parameters"
assert params["ServerImageRepository"]["Default"].startswith("ghcr.io/"), "ServerImageRepository must default to ghcr.io"
assert params["AllowUnblockedPluginNetwork"]["Default"] == "false", "P-153 default must be false"

vol = resources["DataVolume"]
assert vol["DeletionPolicy"] == "Retain"
assert vol["UpdateReplacePolicy"] == "Retain"
assert vol["Properties"]["Encrypted"] is True

inst = resources["ServerInstance"]
meta_opts = inst["Properties"]["MetadataOptions"]
assert meta_opts["HttpTokens"] == "required"
assert meta_opts["HttpPutResponseHopLimit"] == 1

user_data_sub = inst["Properties"]["UserData"]["Fn::Base64"]["!Sub"]
assert "docker-ce" in user_data_sub, "UserData must install Docker CE 26+ on Amazon Linux 2023"
assert "docker-compose-plugin" in user_data_sub, "UserData must install docker-compose-plugin"
assert "060A61C51B558A7F742B77AAC52FEB6B621E9F35" in user_data_sub, "UserData must verify Docker CE GPG key fingerprint"
assert "resolve:secretsmanager" not in user_data_sub, "UserData must not contain resolved secret values"
assert "WORK_SYSTEM_ORIGIN_GUARD" not in user_data_sub, "UserData must not contain origin guard value"

assert "WorkspaceUrl" in doc["Outputs"]
assert "SetupCodeCommand" in doc["Outputs"]

# Verify CloudFront origin-facing prefix list custom resource and port 80 ingress restriction.
for cr_res in ["CloudFrontPrefixListRole", "CloudFrontPrefixListFunction", "CloudFrontPrefixList"]:
    assert cr_res in resources, f"Missing {cr_res}"
    assert resources[cr_res].get("Condition") == "UseCloudFront", f"{cr_res} must only exist in CloudFront mode"

pl_fn_code = resources["CloudFrontPrefixListFunction"]["Properties"]["Code"]["ZipFile"]
assert "com.amazonaws.global.cloudfront.origin-facing" in pl_fn_code
assert "\\nimport cfnresponse\\n" in ("\\n" + pl_fn_code + "\\n"), "Inline Lambda must have standalone import cfnresponse"
assert "describe_managed_prefix_lists" in pl_fn_code

# Execute the embedded Lambda handler with mocked boto3 and cfnresponse.
import sys, types
sent_calls = []
fake_cfnresponse = types.ModuleType("cfnresponse")
fake_cfnresponse.SUCCESS = "SUCCESS"
fake_cfnresponse.FAILED = "FAILED"
fake_cfnresponse.send = lambda e, c, status, data, pid=None, noEcho=False: sent_calls.append((status, data, pid))
fake_boto3 = types.ModuleType("boto3")
lookup_lists = [{"PrefixListId": "pl-22a6434b"}]
class FakeEc2:
    def describe_managed_prefix_lists(self, Filters):
        assert Filters == [{"Name": "prefix-list-name", "Values": ["com.amazonaws.global.cloudfront.origin-facing"]}]
        return {"PrefixLists": lookup_lists}
fake_boto3.client = lambda svc: FakeEc2() if svc == "ec2" else (_ for _ in ()).throw(AssertionError(svc))
prev_boto3, prev_cfn = sys.modules.get("boto3"), sys.modules.get("cfnresponse")
sys.modules["boto3"] = fake_boto3
sys.modules["cfnresponse"] = fake_cfnresponse
try:
    ns = {}
    exec(pl_fn_code, ns)
    ns["handler"]({"RequestType": "Create"}, None)
    assert sent_calls[-1] == ("SUCCESS", {"PrefixListId": "pl-22a6434b"}, "pl-22a6434b")
    ns["handler"]({"RequestType": "Delete", "PhysicalResourceId": "pl-22a6434b"}, None)
    assert sent_calls[-1] == ("SUCCESS", {}, "pl-22a6434b")
    lookup_lists = []
    ns["handler"]({"RequestType": "Create"}, None)
    assert sent_calls[-1][0] == "FAILED"
finally:
    if prev_boto3 is None: sys.modules.pop("boto3", None)
    else: sys.modules["boto3"] = prev_boto3
    if prev_cfn is None: sys.modules.pop("cfnresponse", None)
    else: sys.modules["cfnresponse"] = prev_cfn

sg_ingress = resources["ServerSecurityGroup"]["Properties"].get("SecurityGroupIngress", [])
def eval_sg_rules(has_custom_domain):
    conds = {"HasCustomDomain": has_custom_domain, "UseCloudFront": not has_custom_domain}
    rules = []
    for item in sg_ingress:
        if "!If" in item:
            c, t_val, f_val = item["!If"]
            chosen = t_val if conds[c] else f_val
            if chosen != {"!Ref": "AWS::NoValue"}:
                rules.append(chosen)
        else:
            rules.append(item)
    for r in resources.values():
        if r["Type"] == "AWS::EC2::SecurityGroupIngress" and r["Properties"].get("GroupId") == {"!Ref": "ServerSecurityGroup"}:
            cond = r.get("Condition")
            if cond is None or conds.get(cond, False):
                rules.append(r["Properties"])
    return rules

cf_sg_rules = eval_sg_rules(False)
cf_port80 = [r for r in cf_sg_rules if r.get("FromPort") == 80 and r.get("ToPort") == 80]
assert len(cf_port80) == 1, f"Expected single port 80 rule in CloudFront mode, got {cf_port80}"
assert cf_port80[0].get("SourcePrefixListId") == {"!GetAtt": "CloudFrontPrefixList.PrefixListId"}
assert "CidrIp" not in cf_port80[0], "CloudFront mode port 80 must not allow 0.0.0.0/0"
assert not any(r.get("CidrIp") == "0.0.0.0/0" for r in cf_sg_rules), f"CloudFront mode must not open 0.0.0.0/0: {cf_sg_rules}"

domain_sg_rules = eval_sg_rules(True)
domain_port80 = [r for r in domain_sg_rules if r.get("FromPort") == 80 and r.get("ToPort") == 80]
domain_port443 = [r for r in domain_sg_rules if r.get("FromPort") == 443 and r.get("ToPort") == 443]
assert len(domain_port80) == 1 and domain_port80[0].get("CidrIp") == "0.0.0.0/0"
assert len(domain_port443) == 1 and domain_port443[0].get("CidrIp") == "0.0.0.0/0"

# Verify Origin Guard uses random Secrets Manager secret (never AWS::StackId) and narrow IAM.
guard_secret = resources["OriginGuardSecret"]
assert guard_secret["Type"] == "AWS::SecretsManager::Secret"
assert guard_secret.get("Condition") == "UseCloudFront"
gen = guard_secret["Properties"]["GenerateSecretString"]
assert gen["GenerateStringKey"] == "guard"
assert gen["PasswordLength"] >= 32
assert gen["ExcludePunctuation"] is True
assert not [k for k, r in resources.items() if r["Type"] == "AWS::SecretsManager::RotationSchedule"]

cf_cfg = resources["CloudFrontDistribution"]["Properties"]["DistributionConfig"]
cf_behavior = cf_cfg["DefaultCacheBehavior"]
assert cf_behavior["CachePolicyId"] == "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
assert cf_behavior["OriginRequestPolicyId"] == "33f36d7e-f396-46d9-90e0-52428a34d9dc"
cf_guard = cf_cfg["Origins"][0]["OriginCustomHeaders"][0]
assert cf_guard["HeaderName"] == "X-Work-System-Origin-Guard"
assert "AWS::StackId" not in json.dumps(cf_guard["HeaderValue"]), "Origin guard must not use AWS::StackId"
assert cf_guard["HeaderValue"] == {"!Sub": "{{resolve:secretsmanager:" + "$" + "{OriginGuardSecret}:SecretString:guard}}"}

# Verify ServerRole IAM grants secretsmanager:GetSecretValue only on explicit ARNs (including OriginGuardSecret).
role_policies = resources["ServerRole"]["Properties"]["Policies"]
secret_policy_stmts = []
for p in role_policies:
    pol = p["!If"][1] if "!If" in p else p
    for s in pol["PolicyDocument"]["Statement"]:
        acts = s["Action"] if isinstance(s["Action"], list) else [s["Action"]]
        if "secretsmanager:GetSecretValue" in acts:
            secret_policy_stmts.append(s)
if "StackSecretsPolicy" in resources:
    for s in resources["StackSecretsPolicy"]["Properties"]["PolicyDocument"]["Statement"]:
        acts = s["Action"] if isinstance(s["Action"], list) else [s["Action"]]
        if "secretsmanager:GetSecretValue" in acts:
            secret_policy_stmts.append(s)
assert len(secret_policy_stmts) == 1
secret_resources = secret_policy_stmts[0]["Resource"]
assert "*" not in secret_resources
assert {"!If": ["UseCloudFront", {"!Ref": "OriginGuardSecret"}, {"!Ref": "AWS::NoValue"}]} in secret_resources

# Verify byte-for-byte sync of plaintext Compose files.
cfn_files = inst["Metadata"]["AWS::CloudFormation::Init"]["config"]["files"]
for name in ["docker-compose.yml", "docker-compose.unblocked-plugins.yml", "Caddyfile", "Caddyfile.cloudfront"]:
    expected = open(os.path.join(repo, "ops/compose", name), "r", encoding="utf-8").read()
    actual = cfn_files[f"/opt/work-system/{name}"]["content"]
    assert actual == expected, f"Embedded {name} drifted from ops/compose/{name}"

# Verify CloudFront mode enables WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS, passes secret ARN (not value),
# and bootstrap.sh reads OriginGuardSecret from Secrets Manager.
stack_env_sub = cfn_files["/opt/work-system/stack-config.env"]["content"]["!Sub"]
stack_env_tpl, stack_env_map = stack_env_sub
assert "WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS=" in stack_env_tpl
assert "ORIGIN_GUARD_SECRET_ARN=" in stack_env_tpl
assert "WORK_SYSTEM_ORIGIN_GUARD=" not in stack_env_tpl, "stack-config.env must pass secret ARN, not guard value"
assert "resolve:secretsmanager" not in stack_env_tpl
assert "AWS::StackId" not in json.dumps(stack_env_sub)
bootstrap_sh = cfn_files["/opt/work-system/bootstrap.sh"]["content"]
compose_services = yaml.safe_load(cfn_files["/opt/work-system/docker-compose.yml"]["content"])["services"]
assert not any("/mnt/work-system-data/" in line and "downloads" in line for line in bootstrap_sh.splitlines())
assert "/downloads" not in json.dumps(compose_services["server"]["volumes"])
download_url = "WORK_SYSTEM_DESKTOP_DOWNLOAD_URL"
assert params["DesktopDownloadUrl"]["Default"] == ""
assert compose_services["server"]["environment"][download_url] == "$" + "{" + download_url + ":-}"
assert download_url + "=$" + download_url in bootstrap_sh
sql_password = "WORK_SYSTEM_SQL_SANDBOX_PASSWORD"
assert compose_services["server"]["environment"][sql_password] == "$" + "{" + sql_password + ":-}"
assert all(sql_password not in (service.get("environment") or {}) for name, service in compose_services.items() if name != "server")
assert sql_password in bootstrap_sh
anchor_password = "WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD"
assert compose_services["server"]["environment"][anchor_password] == "$" + "{" + anchor_password + ":-}"
assert all(anchor_password not in (service.get("environment") or {}) for name, service in compose_services.items() if name != "server")
assert anchor_password in bootstrap_sh
assert "WORK_SYSTEM_TRUSTED_PROXIES=172.30.241.0/24" in bootstrap_sh
assert "WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS=$WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS" in bootstrap_sh
assert "ORIGIN_GUARD_SECRET_ARN" in bootstrap_sh
assert "secretsmanager get-secret-value" in bootstrap_sh
assert "WORK_SYSTEM_ORIGIN_GUARD=$WORK_SYSTEM_ORIGIN_GUARD" in bootstrap_sh

# Verify same-account ECR images pull with the instance role and no stored token.
server_role_managed = resources["ServerRole"]["Properties"]["ManagedPolicyArns"]
assert {"!Sub": "arn:" + "$" + "{AWS::Partition}:iam::aws:policy/AmazonEC2ContainerRegistryPullOnly"} in server_role_managed
assert "amazon-ecr-credential-helper" in user_data_sub
assert '"credHelpers"' in bootstrap_sh and "ecr-login" in bootstrap_sh

def render_stack_env(has_custom_domain):
    conds = {
        "HasCustomDomain": has_custom_domain,
        "UseCloudFront": not has_custom_domain,
        "AllowLocalNetwork": False,
    }
    values = {
        "AWS::Region": "ap-northeast-2",
        "AWS::StackId": "arn:aws:cloudformation:ap-northeast-2:123456789012:stack/ws/id",
        "DataVolume": "vol-123",
        "OriginGuardSecret": "arn:aws:secretsmanager:ap-northeast-2:123456789012:secret:ws-guard-AbCdEf",
        "ServerImageRepository": "ghcr.io/jin-su-choi/work-system-server",
        "ServerImageTag": "0.1.1451",
        "RegistryAuthSecretArn": "",
        "ServerSecretsArn": "",
        "AcmeEmail": "",
        "DesktopDownloadUrl": "",
        "PluginRuntimeImage": params["PluginRuntimeImage"]["Default"],
        "SmtpFrom": "",
    }
    def eval_expr(expr):
        if isinstance(expr, str):
            return expr
        if "!Ref" in expr:
            if expr["!Ref"] == "DomainName":
                return "work.example.com" if has_custom_domain else ""
            return values.get(expr["!Ref"], "")
        if "!GetAtt" in expr:
            return "d123456.cloudfront.net"
        if "!If" in expr:
            c, t_val, f_val = expr["!If"]
            return eval_expr(t_val if conds[c] else f_val)
        raise AssertionError(f"Unsupported expr: {expr}")
    for k, v in stack_env_map.items():
        values[k] = eval_expr(v)
    rendered = stack_env_tpl
    for k, v in values.items():
        rendered = rendered.replace("$" + "{" + k + "}", v)
    out = {}
    for line in rendered.strip().splitlines():
        key, val = line.split("=", 1)
        out[key] = val
    return out

cf_env = render_stack_env(False)
domain_env = render_stack_env(True)
assert cf_env["WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS"] == "true"
assert cf_env["ORIGIN_GUARD_SECRET_ARN"].startswith("arn:aws:secretsmanager:")
assert domain_env["WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS"] != "true"
assert domain_env["ORIGIN_GUARD_SECRET_ARN"] == ""

# Verify byte-for-byte sync of helper tarball.
b64 = cfn_files["/opt/work-system/plugin-helpers.tar.gz"]["content"]
raw_tgz = base64.b64decode("".join(b64.split()))
with gzip.GzipFile(fileobj=io.BytesIO(raw_tgz), mode="rb") as gz:
    with tarfile.open(fileobj=gz, mode="r") as tf:
        extracted = {m.name: tf.extractfile(m).read() for m in tf.getmembers()}
for name in ["plugin-proxy.mjs", "plugin-oci.mjs", "setup-plugin-firewall.sh"]:
    expected = open(os.path.join(repo, "ops/compose", name), "rb").read()
    assert extracted.get(name) == expected, f"Embedded tarball {name} drifted from ops/compose/{name}"

print(json.dumps({"ok": True, "cfEnv": cf_env, "domainEnv": domain_env}))
`;
  const result = JSON.parse(
    execFileSync("python3", ["-c", verificationScript], {
      env: { ...process.env, REPO_ROOT: repo },
      encoding: "utf8",
    }).trim(),
  );
  assert.equal(result.ok, true);

  // Verify the server origin policy built from rendered EC2 Compose env resolves
  // the viewer IP behind Caddy in CloudFront mode and ignores the header in custom domain mode.
  const cfPolicy = createOriginPolicy({
    publicUrl: result.cfEnv.WORK_SYSTEM_PUBLIC_URL,
    trustedProxies: "172.30.241.0/24",
    trustCloudFrontViewerAddress:
      result.cfEnv.WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS === "true",
  });
  assert.equal(
    cfPolicy.clientAddress(
      "172.30.241.10",
      "130.176.1.2",
      "198.51.100.7:46532",
    ),
    "198.51.100.7",
  );
  assert.equal(
    cfPolicy.clientAddress(
      "172.30.241.10",
      "130.176.1.2",
      "198.51.100.8:51000",
    ),
    "198.51.100.8",
  );
  const domainPolicy = createOriginPolicy({
    publicUrl: result.domainEnv.WORK_SYSTEM_PUBLIC_URL,
    trustedProxies: "172.30.241.0/24",
    trustCloudFrontViewerAddress:
      result.domainEnv.WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS === "true",
  });
  assert.equal(
    domainPolicy.clientAddress(
      "172.30.241.10",
      "203.0.113.42",
      "198.51.100.7:46532",
    ),
    "203.0.113.42",
  );

  const awsDoc = await readFile(join(repo, "ops/aws/README.md"), "utf8");
  assert.match(awsDoc, /WORK_SYSTEM_SETUP_CODE/);
  assert.match(awsDoc, /WORK_SYSTEM_TRUSTED_PROXIES/);
  assert.match(awsDoc, /WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS/);
  assert.match(awsDoc, /AllViewerAndCloudFrontHeaders-2022-06/);
  assert.match(awsDoc, /com\.amazonaws\.global\.cloudfront\.origin-facing/);
  assert.match(awsDoc, /OriginGuardSecret/);
  assert.match(awsDoc, /ghcr\.io/);
  assert.match(awsDoc, /DeletionPolicy:\s*Retain/);
  assert.match(awsDoc, /DataVolumeSnapshotId/);
  assert.match(awsDoc, /169\.254\.169\.254/);
  assert.match(awsDoc, /AllowUnblockedPluginNetwork/);
  assert.match(awsDoc, /Docker Engine 26|Docker 26/i);
  assert.match(awsDoc, /Subpath/);
  assert.match(awsDoc, /docker-ce/);
});
