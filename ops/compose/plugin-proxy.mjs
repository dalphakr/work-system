// Policy-enforcing Docker socket proxy for Work System server-run plugins.
// Holds /var/run/docker.sock exclusively and restricts the server container to
// creating, attaching, waiting on, and removing sandboxed work-system-plugin-*
// containers mounted via Docker Engine 26+ named volume Subpaths (no host binds).

import { lstatSync, readFileSync, realpathSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_NAME_RE = /^work-system-plugin-[a-f0-9-]{36}$/;
const IMAGE_DIGEST_RE = /^[-a-zA-Z0-9./:_]+@sha256:[a-f0-9]{64}$/;
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const CONTAINER_ID_RE = /^[a-f0-9]{12,64}$/;
const NON_ROOT_USER_RE = /^([1-9][0-9]*):([1-9][0-9]*)$/;
const PACKAGE_SUBPATH_RE = /^release-[A-Za-z0-9._-]+\/package$/;
const DATA_SUBPATH_RE =
  /^(?:data\/[a-f0-9-]{36}|release-[A-Za-z0-9._-]+\/data)$/;
const MAX_CREATE_BODY_BYTES = 256 * 1024;
const MAX_VERSION_BODY_BYTES = 64 * 1024;
const ENGINE_ERROR = "Could not complete the Docker Engine request.";
const FORBIDDEN_MSG = "Forbidden by Work System plugin socket proxy policy.";
const SUBPATH_REQ_MSG =
  "Requires Docker Engine 26+ (API >= 1.45) for volume Subpath.";

const trimSlash = (v) => (v.length > 1 ? v.replace(/\/+$/, "") : v);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const assertRule = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

export function loadProxyConfig(env = process.env) {
  const port = Number(env.PROXY_PORT || "2375");
  assertRule(
    Number.isInteger(port) && port >= 0 && port <= 65535,
    `Invalid PROXY_PORT: ${env.PROXY_PORT}`,
  );
  const allowedImage = env.ALLOWED_PLUGIN_IMAGE || "";
  assertRule(
    IMAGE_DIGEST_RE.test(allowedImage),
    "ALLOWED_PLUGIN_IMAGE must be pinned to a sha256 digest.",
  );
  const allowedNetwork = env.ALLOWED_PLUGIN_NETWORK || "";
  assertRule(
    NAME_RE.test(allowedNetwork),
    "ALLOWED_PLUGIN_NETWORK must be a valid network name.",
  );
  const allowedDataVolume =
    env.ALLOWED_PLUGIN_DATA_VOLUME || "work-system-plugin-runtime";
  assertRule(
    NAME_RE.test(allowedDataVolume),
    "ALLOWED_PLUGIN_DATA_VOLUME must be a valid volume name.",
  );
  // The server image runs as node (1000:1000); plugins run as the same user so
  // a create request cannot pick a host group such as docker.
  const pluginUser = env.ALLOWED_PLUGIN_USER || "1000:1000";
  assertRule(
    NON_ROOT_USER_RE.test(pluginUser),
    "ALLOWED_PLUGIN_USER must be a non-root uid:gid.",
  );
  const volumeMountDir = trimSlash(
    posix.normalize(env.PLUGIN_DATA_VOLUME_DIR || "/plugin-runtime"),
  );
  assertRule(
    volumeMountDir.startsWith("/"),
    "PLUGIN_DATA_VOLUME_DIR must be absolute.",
  );
  return {
    socketPath: env.DOCKER_SOCKET_PATH || "/var/run/docker.sock",
    bindHost: env.PROXY_BIND_HOST || "0.0.0.0",
    port,
    allowedImage,
    allowedNetwork,
    allowedDataVolume,
    volumeMountDir,
    pluginUser,
    allowLocalNetwork: env.WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK === "1",
    firewallReadyFile:
      env.PLUGIN_FIREWALL_READY_FILE ||
      "/run/work-system-plugin-firewall/ready",
    bootIdFile: env.BOOT_ID_FILE || "/proc/sys/kernel/random/boot_id",
    maxMemoryBytes: Number(env.MAX_MEMORY_BYTES || String(256 * 1024 * 1024)),
    maxPidsLimit: Number(env.MAX_PIDS_LIMIT || "64"),
  };
}

export function parseEngineVersionSupport(payload) {
  const version =
    typeof payload?.Version === "string" ? payload.Version.trim() : "";
  const apiVersion =
    typeof payload?.ApiVersion === "string" ? payload.ApiVersion.trim() : "";
  const verMatch = version.match(/^(\d+)\.(\d+)/);
  const apiMatch = apiVersion.match(/^(\d+)\.(\d+)/);
  const engineMajor = verMatch ? Number(verMatch[1]) : 0;
  const apiMajor = apiMatch ? Number(apiMatch[1]) : 0;
  const apiMinor = apiMatch ? Number(apiMatch[2]) : 0;
  const ok =
    Boolean(verMatch) &&
    engineMajor >= 26 &&
    (apiMajor > 1 || (apiMajor === 1 && apiMinor >= 45));
  return {
    supported: ok,
    version: version || "unknown",
    apiVersion: apiVersion || "unknown",
    reason: ok
      ? null
      : `Docker Engine ${version || "unknown"} (API ${apiVersion || "unknown"}) does not support volume Subpath. ${SUBPATH_REQ_MSG}`,
  };
}

export async function probeDockerEngineSupport(socketPath) {
  try {
    const up = await forwardToDocker(socketPath, "GET", "/version", null);
    const body = await readBody(up, MAX_VERSION_BODY_BYTES);
    assertRule(up.statusCode === 200, `HTTP ${up.statusCode || 0}`);
    return parseEngineVersionSupport(JSON.parse(body.toString("utf8")));
  } catch {
    return {
      supported: false,
      probeFailed: true,
      version: "unknown",
      apiVersion: "unknown",
      reason: `Failed to query Docker Engine /version. ${SUBPATH_REQ_MSG}`,
    };
  }
}

function validateSubpathOnVolume(subpath, config) {
  let baseReal;
  try {
    baseReal = trimSlash(realpathSync(config.volumeMountDir));
  } catch {
    throw new Error("Plugin data volume mount directory is not accessible.");
  }
  let cur = baseReal;
  for (const seg of subpath.split("/")) {
    cur = `${cur}/${seg}`;
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      throw new Error("Volume Subpath does not exist inside plugin volume.");
    }
    assertRule(
      !st.isSymbolicLink() && st.isDirectory(),
      "Volume Subpath must be an existing non-symlink directory.",
    );
  }
  assertRule(
    trimSlash(realpathSync(cur)) === `${baseReal}/${subpath}`,
    "Volume Subpath resolved outside expected path.",
  );
}

function validateVolumeMount(mount, config) {
  assertRule(isObj(mount), "Each Mount entry must be an object.");
  assertRule(
    mount.Type === "volume",
    "Only volume mounts are allowed; host bind mounts are forbidden.",
  );
  assertRule(
    mount.Source === config.allowedDataVolume,
    "Volume Source must match ALLOWED_PLUGIN_DATA_VOLUME.",
  );
  for (const k of [
    "BindOptions",
    "TmpfsOptions",
    "ImageOptions",
    "ClusterOptions",
    "Consistency",
  ])
    assertRule(mount[k] === undefined, `Mount.${k} is forbidden.`);
  const vo = mount.VolumeOptions;
  assertRule(isObj(vo), "VolumeOptions with Subpath is required.");
  for (const key of Object.keys(vo))
    assertRule(
      key === "Subpath" || key === "NoCopy",
      `VolumeOptions.${key} is forbidden.`,
    );
  const subpath = vo.Subpath;
  assertRule(
    typeof subpath === "string" &&
      subpath.length > 0 &&
      !subpath.includes("\0") &&
      !subpath.includes("\\") &&
      !subpath.startsWith("/") &&
      !posix.isAbsolute(subpath) &&
      !subpath.split("/").some((s) => s === "" || s === "." || s === ".."),
    "Invalid VolumeOptions.Subpath.",
  );
  let readOnly;
  if (mount.Target === "/package") {
    assertRule(mount.ReadOnly === true, "Package mount must be read-only.");
    assertRule(
      PACKAGE_SUBPATH_RE.test(subpath),
      "Package Subpath is not allowed.",
    );
    readOnly = true;
  } else if (mount.Target === "/data") {
    assertRule(
      mount.ReadOnly === false || mount.ReadOnly === undefined,
      "Data mount must be read-write.",
    );
    assertRule(DATA_SUBPATH_RE.test(subpath), "Data Subpath is not allowed.");
    readOnly = false;
  } else {
    throw new Error(`Volume mount target is not allowed: ${mount.Target}`);
  }
  validateSubpathOnVolume(subpath, config);
  return {
    Type: "volume",
    Source: config.allowedDataVolume,
    Target: mount.Target,
    ReadOnly: readOnly,
    VolumeOptions: { Subpath: subpath },
  };
}

export function validateCreateRequest(containerName, body, config) {
  assertRule(
    PLUGIN_NAME_RE.test(containerName || ""),
    "Container name must match work-system-plugin-<uuid>.",
  );
  assertRule(isObj(body), "Payload must be a JSON object.");
  assertRule(
    body.Image === config.allowedImage,
    "Image does not match ALLOWED_PLUGIN_IMAGE.",
  );
  assertRule(
    body.User === config.pluginUser,
    "User must match ALLOWED_PLUGIN_USER.",
  );
  const hc = body.HostConfig;
  assertRule(isObj(hc), "HostConfig is required.");
  assertRule(!hc.Privileged, "Privileged containers are forbidden.");
  assertRule(hc.ReadonlyRootfs === true, "ReadonlyRootfs must be true.");
  assertRule(
    Array.isArray(hc.CapDrop) && hc.CapDrop.includes("ALL"),
    "CapDrop must include ALL.",
  );
  assertRule(
    !Array.isArray(hc.CapAdd) || hc.CapAdd.length === 0,
    "CapAdd is forbidden.",
  );
  assertRule(
    Array.isArray(hc.SecurityOpt) &&
      hc.SecurityOpt.some(
        (o) => o === "no-new-privileges" || o === "no-new-privileges:true",
      ),
    "SecurityOpt must include no-new-privileges.",
  );
  assertRule(
    Number.isInteger(hc.PidsLimit) &&
      hc.PidsLimit > 0 &&
      hc.PidsLimit <= config.maxPidsLimit,
    "Invalid PidsLimit.",
  );
  assertRule(
    Number.isInteger(hc.Memory) &&
      hc.Memory > 0 &&
      hc.Memory <= config.maxMemoryBytes,
    "Invalid Memory limit.",
  );
  assertRule(hc.AutoRemove === true, "AutoRemove must be true.");
  const requestedNetwork = hc.NetworkMode || "";
  if (config.allowLocalNetwork) {
    assertRule(
      requestedNetwork === "" ||
        requestedNetwork === "bridge" ||
        requestedNetwork === config.allowedNetwork,
      "NetworkMode must be default bridge or ALLOWED_PLUGIN_NETWORK.",
    );
  } else {
    assertRule(
      requestedNetwork === config.allowedNetwork,
      "NetworkMode must match ALLOWED_PLUGIN_NETWORK.",
    );
  }
  for (const k of ["PidMode", "IpcMode", "UTSMode", "UsernsMode"])
    assertRule(!hc[k], `${k} is forbidden.`);
  assertRule(
    !hc.Devices?.length && !hc.ExtraHosts?.length,
    "Devices and ExtraHosts are forbidden.",
  );
  assertRule(
    !hc.PortBindings || Object.keys(hc.PortBindings).length === 0,
    "PortBindings are forbidden.",
  );
  assertRule(
    hc.Binds === undefined ||
      (Array.isArray(hc.Binds) && hc.Binds.length === 0),
    "Host bind mounts (Binds) are forbidden; use volume Subpath Mounts.",
  );
  assertRule(
    Array.isArray(hc.Mounts) && hc.Mounts.length === 2,
    "Exactly two validated volume Subpath Mounts are required.",
  );

  const mounts = hc.Mounts.map((m) => validateVolumeMount(m, config));
  const targets = new Set(mounts.map((m) => m.Target));
  assertRule(
    targets.has("/package") && targets.has("/data"),
    "Mounts must include /package (ro) and /data (rw).",
  );

  return {
    Image: body.Image,
    Entrypoint: body.Entrypoint,
    Cmd: body.Cmd,
    Env: Array.isArray(body.Env) ? body.Env : [],
    User: body.User,
    WorkingDir:
      typeof body.WorkingDir === "string" ? body.WorkingDir : "/package",
    AttachStdin: Boolean(body.AttachStdin),
    AttachStdout: Boolean(body.AttachStdout),
    AttachStderr: Boolean(body.AttachStderr),
    OpenStdin: Boolean(body.OpenStdin),
    StdinOnce: Boolean(body.StdinOnce),
    Tty: false,
    Labels: { "app.work-system.managed-plugin": "true" },
    HostConfig: {
      AutoRemove: true,
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
      PidsLimit: hc.PidsLimit,
      Memory: hc.Memory,
      ...(requestedNetwork ? { NetworkMode: requestedNetwork } : {}),
      Mounts: mounts,
    },
  };
}

const stripApiVersion = (p) => p.replace(/^\/v\d+\.\d+(?=\/)/, "");

// plugin-firewall writes the current boot id after installing its rules.
// iptables rules do not survive a reboot, while Docker restarts this proxy
// before Compose reruns plugin-firewall, so creation waits for a fresh marker.
function firewallReady(config) {
  try {
    const marker = readFileSync(config.firewallReadyFile, "utf8").trim();
    const bootId = readFileSync(config.bootIdFile, "utf8").trim();
    return marker !== "" && marker === bootId;
  } catch {
    return false;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((ok, fail) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > limit) {
        fail(new Error("Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

function forwardToDocker(
  socketPath,
  method,
  pathWithQuery,
  bodyBuffer,
  headers = {},
) {
  return new Promise((ok, fail) => {
    const req = http.request(
      {
        socketPath,
        method,
        path: pathWithQuery,
        headers: {
          host: "docker",
          ...headers,
          ...(bodyBuffer
            ? { "content-length": String(bodyBuffer.length) }
            : {}),
        },
      },
      ok,
    );
    req.on("error", fail);
    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

export function createPluginProxyServer(config, { logger = console } = {}) {
  const ownedIds = new Set();
  const isOwned = (t) =>
    PLUGIN_NAME_RE.test(t) || (CONTAINER_ID_RE.test(t) && ownedIds.has(t));

  let engineSupportPromise = null;
  const getEngineSupport = () => {
    if (!engineSupportPromise) {
      engineSupportPromise = probeDockerEngineSupport(config.socketPath).then(
        (support) => {
          if (support.supported) {
            logger.log(
              `[plugin-proxy] Docker Engine ${support.version} (API ${support.apiVersion}): volume Subpath supported.`,
            );
          } else {
            logger.error(
              `[plugin-proxy] ERROR: ${support.reason} Container creation will return 503.`,
            );
          }
          // Cache the engine's answer, but query again after a transient failure.
          if (support.probeFailed) engineSupportPromise = null;
          return support;
        },
      );
    }
    return engineSupportPromise;
  };

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "GET").toUpperCase();
      const url = new URL(req.url || "/", "http://plugin-proxy");
      const path = stripApiVersion(url.pathname);

      if (method === "GET" && path === "/healthz")
        return sendJson(res, 200, { ok: true });
      if ((method === "GET" || method === "HEAD") && path === "/_ping") {
        const up = await forwardToDocker(
          config.socketPath,
          method,
          `${url.pathname}${url.search}`,
          null,
        );
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
        return;
      }
      if (method === "POST" && path === "/containers/create") {
        const name = url.searchParams.get("name") || "";
        let parsed;
        try {
          parsed = JSON.parse(
            (await readBody(req, MAX_CREATE_BODY_BYTES)).toString("utf8"),
          );
        } catch {
          return sendJson(res, 400, { message: "Malformed JSON body." });
        }
        let sanitized;
        try {
          sanitized = validateCreateRequest(name, parsed, config);
        } catch {
          return sendJson(res, 403, { message: FORBIDDEN_MSG });
        }
        const engineSupport = await getEngineSupport();
        if (!engineSupport.supported)
          return sendJson(res, 503, {
            message: engineSupport.probeFailed
              ? "Could not verify Docker Engine support for volume Subpath."
              : SUBPATH_REQ_MSG,
          });
        if (!firewallReady(config))
          return sendJson(res, 503, {
            message:
              "Plugin network firewall is not installed for the current boot.",
          });
        const up = await forwardToDocker(
          config.socketPath,
          "POST",
          `/containers/create?name=${encodeURIComponent(name)}`,
          Buffer.from(JSON.stringify(sanitized)),
          { "content-type": "application/json" },
        );
        const chunks = [];
        up.on("data", (c) => chunks.push(c));
        up.on("end", () => {
          const buf = Buffer.concat(chunks);
          if (up.statusCode === 201) {
            try {
              const { Id } = JSON.parse(buf.toString("utf8"));
              if (typeof Id === "string" && CONTAINER_ID_RE.test(Id)) {
                ownedIds.add(Id);
                ownedIds.add(Id.slice(0, 12));
              }
            } catch {}
          }
          res.writeHead(up.statusCode || 502, {
            "content-type": up.headers["content-type"] || "application/json",
            "content-length": String(buf.length),
          });
          res.end(buf);
        });
        up.on("error", () => sendJson(res, 502, { message: ENGINE_ERROR }));
        return;
      }
      const action = path.match(
        /^\/containers\/([^/]+)\/(start|wait|stop|kill)$/,
      );
      if (method === "POST" && action) {
        if (!isOwned(action[1]))
          return sendJson(res, 403, { message: FORBIDDEN_MSG });
        const up = await forwardToDocker(
          config.socketPath,
          "POST",
          `${url.pathname}${url.search}`,
          null,
        );
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
        return;
      }
      const del = path.match(/^\/containers\/([^/]+)$/);
      if (method === "DELETE" && del) {
        if (!isOwned(del[1]))
          return sendJson(res, 403, { message: FORBIDDEN_MSG });
        const up = await forwardToDocker(
          config.socketPath,
          "DELETE",
          `${url.pathname}${url.search}`,
          null,
        );
        ownedIds.delete(del[1]);
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
        return;
      }
      sendJson(res, 403, { message: FORBIDDEN_MSG });
    } catch {
      if (!res.headersSent) sendJson(res, 502, { message: ENGINE_ERROR });
      else res.end();
    }
  });

  server.on("listening", () => {
    void getEngineSupport();
  });

  server.on("upgrade", (req, clientSocket, head) => {
    const method = (req.method || "GET").toUpperCase();
    const url = new URL(req.url || "/", "http://plugin-proxy");
    const m = stripApiVersion(url.pathname).match(
      /^\/containers\/([^/]+)\/attach$/,
    );
    if (method !== "POST" || !m || !isOwned(m[1])) {
      clientSocket.end(
        `HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"message":"${FORBIDDEN_MSG}"}\n`,
      );
      return;
    }
    const dockerSocket = net.connect({ path: config.socketPath });
    dockerSocket.once("connect", () => {
      dockerSocket.write(
        `POST ${url.pathname}${url.search} HTTP/1.1\r\nHost: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n`,
      );
      if (head?.length) dockerSocket.write(head);
      dockerSocket.pipe(clientSocket);
      clientSocket.pipe(dockerSocket);
    });
    dockerSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => dockerSocket.destroy());
  });
  return server;
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  const config = loadProxyConfig(process.env);
  if (config.allowLocalNetwork) {
    console.warn(
      "[plugin-proxy] WARNING: WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK=1 (P-153 opt-in). Host/link-local isolation is disabled.",
    );
  }
  const server = createPluginProxyServer(config);
  server.listen(config.port, config.bindHost, () => {
    console.log(
      `[plugin-proxy] Listening on ${config.bindHost}:${config.port} (network=${config.allowedNetwork}, volume=${config.allowedDataVolume})`,
    );
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
