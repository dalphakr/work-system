#!/usr/bin/env node
// Minimal zero-dependency OCI CLI shim for Work System server-run plugins.
// Implements the `run` and `rm` subcommands invoked by
// packages/plugin-runtime/src/sandbox.ts against the policy-enforcing plugin-proxy,
// translating plugin-runtime mounts into Docker Engine 26+ volume Subpath Mounts.

import { realpathSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_PROXY_URL = "http://plugin-proxy:2375";
const DEFAULT_DATA_DIR = "/data";
const DEFAULT_DATA_VOLUME = "work-system-plugin-runtime";

const trimSlash = (v) => (v.length > 1 ? v.replace(/\/+$/, "") : v);

function validateSubpathToken(subpath) {
  if (
    typeof subpath !== "string" ||
    subpath.length === 0 ||
    subpath.includes("\0") ||
    subpath.includes("\\") ||
    subpath.startsWith("/") ||
    subpath.split("/").some((s) => s === "" || s === "." || s === "..")
  ) {
    throw new Error(`Invalid volume Subpath: ${subpath}`);
  }
  return subpath;
}

function volumeSpecToMount(rawSpec, dataDir, dataVolume) {
  if (typeof rawSpec !== "string" || rawSpec.includes("\0")) {
    throw new Error(`Invalid volume specification: ${rawSpec}`);
  }
  const parts = rawSpec.split(":");
  if (parts.length !== 3) {
    throw new Error(`Volume must use source:target:mode format: ${rawSpec}`);
  }
  const [rawSource, target, mode] = parts;
  if (mode !== "ro" && mode !== "rw") {
    throw new Error(`Unsupported volume mode: ${mode}`);
  }
  if (
    !rawSource.startsWith("/") ||
    rawSource.includes("\\") ||
    rawSource.split("/").includes("..")
  ) {
    throw new Error(`Invalid volume source path: ${rawSource}`);
  }
  const source = trimSlash(posix.normalize(rawSource));
  const prefix = `${dataDir}/plugin-runtime/`;
  if (!source.startsWith(prefix)) {
    throw new Error(
      `Volume source is outside ${dataDir}/plugin-runtime: ${rawSource}`,
    );
  }
  const subpath = validateSubpathToken(source.slice(prefix.length));
  return {
    Type: "volume",
    Source: dataVolume,
    Target: target,
    ReadOnly: mode === "ro",
    VolumeOptions: { Subpath: subpath },
  };
}

function mountFlagToMount(rawSpec) {
  let type = "";
  let source = "";
  let target = "";
  let subpath = "";
  let readOnly = false;
  for (const token of String(rawSpec).split(",")) {
    if (!token) continue;
    const eq = token.indexOf("=");
    const key = (eq === -1 ? token : token.slice(0, eq)).trim();
    const val = eq === -1 ? "" : token.slice(eq + 1).trim();
    if (key === "type") type = val;
    else if (key === "src" || key === "source") source = val;
    else if (key === "dst" || key === "destination" || key === "target")
      target = val;
    else if (key === "volume-subpath") subpath = val;
    else if (key === "ro" || key === "readonly")
      readOnly = eq === -1 || val === "true" || val === "1";
    else throw new Error(`Unsupported --mount option: ${key}`);
  }
  if (type !== "volume") {
    throw new Error(`Only type=volume is allowed for --mount: ${rawSpec}`);
  }
  if (!source || !target) {
    throw new Error(`Missing source or target in --mount: ${rawSpec}`);
  }
  return {
    Type: "volume",
    Source: source,
    Target: target,
    ReadOnly: readOnly,
    VolumeOptions: { Subpath: validateSubpathToken(subpath) },
  };
}

export function parseMemoryBytes(raw) {
  const m = String(raw)
    .trim()
    .match(/^(\d+)([kmgKMG]?)$/);
  if (!m) throw new Error(`Invalid memory value: ${raw}`);
  const units = { "": 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 };
  return Number(m[1]) * units[m[2].toLowerCase()];
}

export function parseRunArgs(argv, env = process.env) {
  const dataDir = trimSlash(
    posix.normalize(env.WORK_SYSTEM_DATA_DIR || DEFAULT_DATA_DIR),
  );
  const dataVolume = env.WORK_SYSTEM_PLUGIN_DATA_VOLUME || DEFAULT_DATA_VOLUME;
  const spec = {
    name: "",
    autoRemove: false,
    interactive: false,
    readonlyRootfs: false,
    capDrop: [],
    securityOpt: [],
    pidsLimit: 0,
    memory: 0,
    network: "",
    user: "",
    mounts: [],
    workdir: "/package",
    envList: [],
    entrypoint: "",
    image: "",
    cmd: [],
  };
  const addEnv = (token) => {
    if (token.includes("=")) spec.envList.push(token);
    else if (Object.hasOwn(env, token))
      spec.envList.push(`${token}=${env[token]}`);
  };
  const valueHandlers = {
    "--pull": () => {},
    "--name": (v) => {
      spec.name = v;
    },
    "--cap-drop": (v) => {
      spec.capDrop.push(v);
    },
    "--security-opt": (v) => {
      spec.securityOpt.push(v);
    },
    "--pids-limit": (v) => {
      spec.pidsLimit = Number(v);
    },
    "--memory": (v) => {
      spec.memory = parseMemoryBytes(v);
    },
    "--network": (v) => {
      spec.network = v;
    },
    "--user": (v) => {
      spec.user = v;
    },
    "--volume": (v) => {
      spec.mounts.push(volumeSpecToMount(v, dataDir, dataVolume));
    },
    "-v": (v) => {
      spec.mounts.push(volumeSpecToMount(v, dataDir, dataVolume));
    },
    "--mount": (v) => {
      spec.mounts.push(mountFlagToMount(v));
    },
    "--workdir": (v) => {
      spec.workdir = v;
    },
    "-w": (v) => {
      spec.workdir = v;
    },
    "--env": addEnv,
    "-e": addEnv,
    "--entrypoint": (v) => {
      spec.entrypoint = v;
    },
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("-")) {
      spec.image = arg;
      spec.cmd = argv.slice(i + 1);
      break;
    }
    if (arg === "--rm") {
      spec.autoRemove = true;
      continue;
    }
    if (arg === "-i" || arg === "--interactive") {
      spec.interactive = true;
      continue;
    }
    if (arg === "--read-only") {
      spec.readonlyRootfs = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const handler = valueHandlers[flag];
    if (!handler) throw new Error(`Unsupported OCI flag: ${arg}`);
    handler(eq === -1 ? (argv[++i] ?? "") : arg.slice(eq + 1));
  }
  if (!spec.image) throw new Error("Missing container image argument.");
  return spec;
}

export function createDockerStreamDemuxer(onStdout, onStderr) {
  let buf = Buffer.alloc(0);
  return {
    push(chunk) {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= 8) {
        const type = buf[0];
        const size = buf.readUInt32BE(4);
        if (buf.length < 8 + size) break;
        const payload = buf.subarray(8, 8 + size);
        if (type === 1) onStdout(payload);
        else if (type === 2) onStderr(payload);
        buf = buf.subarray(8 + size);
      }
    },
  };
}

function proxyRequest(proxyUrl, method, pathWithQuery, jsonBody) {
  return new Promise((resOk, resErr) => {
    const target = new URL(pathWithQuery, proxyUrl);
    const payload =
      jsonBody !== undefined ? Buffer.from(JSON.stringify(jsonBody)) : null;
    const req = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port || (target.protocol === "https:" ? 443 : 80)),
        path: `${target.pathname}${target.search}`,
        method,
        headers: payload
          ? {
              "content-type": "application/json",
              "content-length": String(payload.length),
            }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resOk({
            status: res.statusCode || 0,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", resErr);
    if (payload) req.write(payload);
    req.end();
  });
}

function openAttachStream(proxyUrl, containerId, onStdout, onStderr) {
  return new Promise((resolveAttach, rejectAttach) => {
    const target = new URL(proxyUrl);
    const host = target.hostname;
    const port = Number(target.port || 80);
    const socket = net.connect({ host, port });
    const demuxer = createDockerStreamDemuxer(onStdout, onStderr);
    let headerDone = false;
    let headerBuf = Buffer.alloc(0);
    let settled = false;
    let resolveClosed;
    const closed = new Promise((r) => {
      resolveClosed = r;
    });

    socket.once("connect", () => {
      const p = `/containers/${encodeURIComponent(containerId)}/attach?stream=1&stdin=1&stdout=1&stderr=1`;
      socket.write(
        `POST ${p} HTTP/1.1\r\nHost: ${host}:${port}\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n`,
      );
    });
    socket.on("data", (chunk) => {
      if (headerDone) {
        demuxer.push(chunk);
        return;
      }
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const sep = headerBuf.indexOf("\r\n\r\n");
      if (sep === -1) return;
      const statusLine = headerBuf
        .subarray(0, sep)
        .toString("utf8")
        .split("\r\n")[0];
      const remainder = headerBuf.subarray(sep + 4);
      headerBuf = Buffer.alloc(0);
      if (!statusLine.includes(" 101 ")) {
        settled = true;
        socket.destroy();
        rejectAttach(new Error(`Container attach failed: ${statusLine}`));
        return;
      }
      headerDone = true;
      if (remainder.length > 0) demuxer.push(remainder);
      settled = true;
      resolveAttach({ socket, closed });
    });
    socket.on("end", () => resolveClosed());
    socket.on("close", () => resolveClosed());
    socket.on("error", (err) => {
      resolveClosed();
      if (!settled) {
        settled = true;
        rejectAttach(err);
      }
    });
  });
}

export async function runCli(
  argv,
  {
    env = process.env,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    proxyUrl = env.WORK_SYSTEM_PLUGIN_PROXY_URL || DEFAULT_PROXY_URL,
  } = {},
) {
  const [subcommand, ...rest] = argv;
  if (subcommand === "rm") {
    for (const name of rest.filter((t) => !t.startsWith("-"))) {
      const res = await proxyRequest(
        proxyUrl,
        "DELETE",
        `/containers/${encodeURIComponent(name)}?force=1`,
      );
      if (res.status >= 400 && res.status !== 404) {
        stderr.write(`plugin-oci rm failed (${res.status}): ${res.text}\n`);
        return 1;
      }
    }
    return 0;
  }
  if (subcommand !== "run") {
    stderr.write(`Unsupported plugin-oci subcommand: ${subcommand ?? ""}\n`);
    return 1;
  }

  const spec = parseRunArgs(rest, env);
  const createRes = await proxyRequest(
    proxyUrl,
    "POST",
    `/containers/create?name=${encodeURIComponent(spec.name)}`,
    {
      Image: spec.image,
      Entrypoint: spec.entrypoint ? [spec.entrypoint] : undefined,
      Cmd: spec.cmd,
      Env: spec.envList,
      User: spec.user,
      WorkingDir: spec.workdir,
      AttachStdin: spec.interactive,
      AttachStdout: true,
      AttachStderr: true,
      OpenStdin: spec.interactive,
      StdinOnce: spec.interactive,
      Tty: false,
      HostConfig: {
        AutoRemove: spec.autoRemove,
        ReadonlyRootfs: spec.readonlyRootfs,
        CapDrop: spec.capDrop,
        SecurityOpt: spec.securityOpt,
        PidsLimit: spec.pidsLimit,
        Memory: spec.memory,
        ...(spec.network ? { NetworkMode: spec.network } : {}),
        Mounts: spec.mounts,
      },
    },
  );
  if (createRes.status !== 201) {
    stderr.write(
      `plugin-oci create failed (${createRes.status}): ${createRes.text}\n`,
    );
    return 1;
  }
  const { Id: containerId } = JSON.parse(createRes.text);
  const cleanup = () =>
    proxyRequest(
      proxyUrl,
      "DELETE",
      `/containers/${encodeURIComponent(containerId)}?force=1`,
    ).catch(() => {});

  let attach;
  try {
    attach = await openAttachStream(
      proxyUrl,
      containerId,
      (b) => stdout.write(b),
      (b) => stderr.write(b),
    );
  } catch (err) {
    await cleanup();
    stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  const onStdinData = (chunk) => {
    if (!attach.socket.destroyed) attach.socket.write(chunk);
  };
  const onStdinEnd = () => {
    if (!attach.socket.destroyed) attach.socket.end();
  };
  if (spec.interactive) {
    stdin.on("data", onStdinData);
    stdin.on("end", onStdinEnd);
    stdin.resume();
  }
  const onSignal = () => {
    void proxyRequest(
      proxyUrl,
      "POST",
      `/containers/${encodeURIComponent(containerId)}/kill`,
    ).catch(() => {});
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);

  try {
    const waitPromise = proxyRequest(
      proxyUrl,
      "POST",
      `/containers/${encodeURIComponent(containerId)}/wait?condition=next-exit`,
    );
    const startRes = await proxyRequest(
      proxyUrl,
      "POST",
      `/containers/${encodeURIComponent(containerId)}/start`,
    );
    if (startRes.status !== 204 && startRes.status !== 304) {
      attach.socket.destroy();
      await cleanup();
      stderr.write(
        `plugin-oci start failed (${startRes.status}): ${startRes.text}\n`,
      );
      return 1;
    }
    const [waitRes] = await Promise.all([waitPromise, attach.closed]);
    if (waitRes.status === 200) {
      const parsed = JSON.parse(waitRes.text);
      return typeof parsed.StatusCode === "number" ? parsed.StatusCode : 0;
    }
    return 0;
  } finally {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    if (spec.interactive) {
      stdin.off("data", onStdinData);
      stdin.off("end", onStdinEnd);
      if (typeof stdin.pause === "function") stdin.pause();
    }
  }
}

function isMainEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) ===
      realpathSync(resolve(process.argv[1]))
    );
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

if (isMainEntrypoint()) {
  runCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(
        `${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    });
}
