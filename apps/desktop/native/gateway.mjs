// Only bundled assets execute in the privileged window. Forward the API and socket to its workspace.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { pipeline } from "node:stream";

import { GitHubAppSetup, setupPath } from "./github-app-setup.mjs";

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

const runReadPaths = new Set([
  "/api/commands/agentRun.list",
  "/api/commands/agentRun.get",
  "/api/commands/agentRun.listQueued",
  "/api/commands/aiThread.getPromptSettings",
]);
const runHarnessHeader = "x-work-system-run-harness";

const serverMediaPath =
  /^\/api\/plugin-media\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const avatarPath = /^\/api\/avatars\/[\w-]+(?:\?v=[0-9a-f]+)?$/;

async function writeMediaTicket(incoming, res, upstream, origin) {
  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of incoming) {
      length += chunk.length;
      if (length > 8192) throw Error("Invalid media ticket");
      chunks.push(chunk);
    }
    const { url, expiresAt } = JSON.parse(Buffer.concat(chunks).toString());
    const path = new URL(url).pathname;
    if (
      !serverMediaPath.test(path) ||
      url !== upstream.origin + path ||
      !Number.isFinite(Date.parse(expiresAt))
    )
      throw Error("Invalid media ticket");
    res.end(JSON.stringify({ url: origin + path, expiresAt }));
  } catch {
    res.statusCode = 502;
    res.end(
      JSON.stringify({
        error: {
          code: "invalid_media_ticket",
          message: "The workspace returned an invalid media URL.",
        },
      }),
    );
  }
}

// The request can select a validated asset path, never the connection origin.
function streamMedia(res, address, mediaPath, method, headers, signal) {
  const transport = address.protocol === "https:" ? https : http;
  const peer = transport.request(address, {
    path: mediaPath,
    method,
    headers,
    signal,
  });
  peer.once("response", (incoming) => {
    if (
      mediaPath.startsWith("/api/avatars/") &&
      (incoming.statusCode !== 200 ||
        incoming.headers["content-type"]?.split(";")[0] !== "image/webp")
    ) {
      incoming.destroy();
      return res
        .writeHead(incoming.statusCode >= 400 ? incoming.statusCode : 502)
        .end();
    }
    const headers = {
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "referrer-policy": "no-referrer",
    };
    for (const key of [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
    ]) {
      if (incoming.headers[key] !== undefined)
        headers[key] = incoming.headers[key];
    }
    res.writeHead(incoming.statusCode, headers);
    pipeline(incoming, res, () => peer.destroy());
  });
  peer.once("error", () => {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) res.writeHead(502).end();
  });
  res.once("close", () => peer.destroy());
  peer.end();
}

export function cookiePrefix(upstream, slot) {
  return (
    "desktop-" +
    createHash("sha256")
      .update(
        slot === "legacy"
          ? upstream.origin
          : JSON.stringify([upstream.origin, slot]),
      )
      .digest("hex")
      .slice(0, 24) +
    "-"
  );
}
function registrationChanged(res) {
  return res
    .writeHead(409, {
      "content-type": "application/json",
      "cache-control": "no-store",
    })
    .end(
      JSON.stringify({
        error: {
          code: "account_changed",
          message:
            "Open the workspace registration for this account and try again.",
        },
      }),
    );
}

async function signInBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 64 * 1024) {
      req.resume();
      return;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

export async function gateway(
  upstream,
  assets,
  authorizeMedia,
  logout,
  slot = "legacy",
  connectedGitHub = () => {},
  approvedGitHub = () => {},
  restoreShell = async () => null,
  sessionLost = () => {},
  integratedServer = false,
  hostHeaders = () => ({}),
  registrationAuth,
  initialVerifiedOrigins = [],
) {
  const prefix = cookiePrefix(upstream, slot);
  const appSetup = new GitHubAppSetup();
  function cookies(value = "") {
    return (
      value
        .split(";")
        .map((v) => v.trim())
        .filter((v) => v.startsWith(prefix))
        .map((v) => v.slice(prefix.length))
        // WebKit's cookie store and HTTP header may enumerate distinct names in different orders.
        .sort((a, b) => a.split("=", 1)[0].localeCompare(b.split("=", 1)[0]))
        .join("; ")
    );
  }
  const proxyPath = "/__desktop/plugin-proxy.html";
  const embedPath = "/plugin-embed.html";
  const originalIndex = await readFile(path.join(assets, "index.html"), "utf8");
  const escapeAttr = (value) =>
    value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const normalizeOrigins = (values) =>
    Array.isArray(values)
      ? [
          ...new Set(
            values.filter(
              (v) => typeof v === "string" && /^https?:\/\//.test(v),
            ),
          ),
        ]
      : [];
  let verifiedOrigins = normalizeOrigins(initialVerifiedOrigins);
  function renderIndex() {
    const verifiedMeta = verifiedOrigins.length
      ? '<meta name="work-system-verified-origins" content="' +
        escapeAttr(JSON.stringify(verifiedOrigins)) +
        '">'
      : "";
    const meta =
      '<meta name="work-system-server-origin" content="' +
      escapeAttr(upstream.origin) +
      '">' +
      verifiedMeta +
      (integratedServer
        ? '<meta name="work-system-integrated-server" content="true">'
        : "") +
      '<meta name="work-system-plugin-proxy" content="' +
      proxyPath +
      '">';
    return originalIndex.includes("</head>")
      ? originalIndex.replace("</head>", meta + "</head>")
      : meta + originalIndex;
  }
  let index = renderIndex();
  const transport = upstream.protocol === "https:" ? https : http;
  let origin;
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(origin).host)
        return res.writeHead(403).end();
      const url = new URL(req.url, origin);
      if (url.origin !== origin) return res.writeHead(403).end();
      if (url.pathname.startsWith(setupPath))
        return appSetup.respond(req, res, url);
      // Profile and member images use the same origin as the bundled app.
      // Resolve them before the extensionless shell fallback.
      if (url.pathname.startsWith("/api/avatars/")) {
        res.setHeader("cache-control", "no-store");
        const path = url.pathname + url.search;
        if (!avatarPath.test(path)) return res.writeHead(404).end();
        if (req.method !== "GET" && req.method !== "HEAD")
          return res.writeHead(405, { allow: "GET, HEAD" }).end();
        const cookie = cookies(req.headers.cookie);
        if (!cookie) return res.writeHead(403).end();
        return streamMedia(res, upstream, path, req.method, { cookie });
      }
      if (
        url.pathname.startsWith("/api/local-media/") ||
        url.pathname.startsWith("/api/plugin-media/")
      ) {
        res.setHeader("cache-control", "no-store");
        const remote = serverMediaPath.test(url.pathname);
        if (
          url.search ||
          (!remote &&
            !/^\/api\/local-media\/[A-Za-z0-9_-]{43}$/.test(url.pathname))
        )
          return res.writeHead(404).end();
        if (req.method !== "GET" && req.method !== "HEAD")
          return res.writeHead(405, { allow: "GET, HEAD" }).end();
        const headers = {};
        if (req.headers.range) headers.range = req.headers.range;
        if (remote) {
          headers.cookie = cookies(req.headers.cookie);
          if (!headers.cookie) return res.writeHead(403).end();
          return streamMedia(res, upstream, url.pathname, req.method, headers);
        }
        const connection = await authorizeMedia(req.headers.cookie ?? "");
        if (res.destroyed) return;
        if (!connection) return res.writeHead(403).end();
        headers.origin = origin;
        headers.authorization = `Bearer ${connection.token}`;
        const local = new URL(connection.baseUrl);
        if (
          local.protocol !== "http:" ||
          local.hostname !== "127.0.0.1" ||
          !local.port ||
          connection.baseUrl !== local.origin
        )
          return res.writeHead(403).end();
        return streamMedia(
          res,
          local,
          url.pathname,
          req.method,
          headers,
          connection.signal,
        );
      }
      if (
        req.method === "POST" &&
        /^\/api\/commands\/[\w.]+$/.test(url.pathname)
      ) {
        if (
          req.headers.origin !== origin ||
          req.headers["content-type"]?.split(";")[0] !== "application/json"
        )
          return res.writeHead(403).end();
        const command = url.pathname.slice("/api/commands/".length);
        let body, email;
        if (registrationAuth && command === "auth.signIn") {
          body = await signInBody(req);
          if (!body) return res.writeHead(413).end();
          try {
            email = JSON.parse(body).email;
          } catch {
            // Forward the original payload for the authentication API to validate.
          }
        }
        const auth = registrationAuth?.begin(command, email);
        if (auth?.accountChanged) return registrationChanged(res);
        const observeSetup = appSetup.observer(
          url.pathname,
          cookies(req.headers.cookie),
        );
        const outgoing = transport.request(
          new URL(url.pathname, upstream),
          {
            method: "POST",
            headers: {
              ...hostHeaders(command, req.headers["x-work-system-host-ticket"]),
              ...auth?.header,
              accept: req.headers.accept ?? "application/json",
              ...(runReadPaths.has(url.pathname) &&
                req.headers[runHarnessHeader] === "work-system" && {
                  [runHarnessHeader]: "work-system",
                }),
              "content-type": "application/json",
              origin: upstream.origin,
              cookie: cookies(req.headers.cookie),
            },
          },
          async (incoming) => {
            incoming.on("error", () => res.destroy());
            const rawCookies = incoming.headers["set-cookie"] ?? [];
            if (auth && incoming.statusCode === 200) {
              try {
                await registrationAuth.complete(auth, rawCookies);
              } catch {
                incoming.resume();
                return registrationChanged(res);
              }
            }
            if (res.destroyed) {
              incoming.destroy();
              return;
            }
            const rewritten = rawCookies.map((line) => {
              const [pair, ...attrs] = line.split(";");
              return [
                prefix + pair,
                ...attrs.filter((a) => !/^\s*(domain\s*=|secure\s*$)/i.test(a)),
                " Secure",
              ].join(";");
            });
            if (
              incoming.statusCode === 200 &&
              (url.pathname === "/api/commands/projects.github.authorize" ||
                observeSetup)
            ) {
              const chunks = [];
              let length = 0;
              incoming.on("data", (chunk) => {
                length += chunk.length;
                if (length <= 16384) chunks.push(chunk);
              });
              incoming.once("end", () => {
                if (length > 16384) return;
                try {
                  const result = JSON.parse(Buffer.concat(chunks).toString());
                  if (observeSetup) observeSetup(result);
                  else if (typeof result.url === "string")
                    approvedGitHub(result.url, cookies(req.headers.cookie));
                } catch {
                  /* Invalid JSON cannot authorize a browser handoff. */
                }
              });
            }
            if (
              incoming.statusCode === 200 &&
              /^\/api\/commands\/(auth\.(signIn|signOut)|setup\.createOwner|invitation\.accept)$/.test(
                url.pathname,
              )
            )
              logout(url.pathname.split("/").pop());
            if (incoming.statusCode === 401) sessionLost();
            const responseHeaders = {
              "content-type":
                incoming.headers["content-type"]?.split(";")[0] ===
                "application/x-ndjson"
                  ? "application/x-ndjson; charset=utf-8"
                  : "application/json",
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
              "set-cookie": rewritten,
            };
            if (
              incoming.statusCode === 200 &&
              url.pathname === "/api/commands/plugin.mediaUrl"
            ) {
              for (const [name, value] of Object.entries(responseHeaders))
                res.setHeader(name, value);
              void writeMediaTicket(incoming, res, upstream, origin);
              return;
            }
            res.writeHead(incoming.statusCode ?? 502, responseHeaders);
            if (
              incoming.statusCode === 200 &&
              url.pathname === "/api/commands/projects.github.connect"
            )
              incoming.once("end", connectedGitHub);
            incoming.pipe(res);
          },
        );
        outgoing.on("error", () => res.destroy());
        res.on("close", () => outgoing.destroy());
        if (body) outgoing.end(body);
        else req.pipe(outgoing);
        return;
      }
      if (req.method !== "GET") return res.writeHead(405).end();
      if (url.pathname === proxyPath || url.pathname === embedPath) {
        const destination = req.headers["sec-fetch-dest"];
        if (destination && destination !== "iframe")
          return res.writeHead(403).end();
        const proxy = url.pathname === proxyPath;
        const file = proxy
          ? path.join(path.dirname(assets), "plugin-proxy.html")
          : path.join(assets, "plugin-embed.html");
        const html = await readFile(file);
        // These passive relays use an opaque origin, also on direct navigation.
        // The guest receives its own manifest CSP from the authenticated bridge.
        // https: lets the bundled Markdown plugin and thread bodies show an
        // `{% iframe %}` page (06 FM-02). Each guest's own CSP narrows it.
        const policy = [
          "sandbox allow-scripts",
          "object-src 'none'",
          "form-action 'none'",
          "base-uri 'none'",
          `frame-src about: https: ${origin}${embedPath}`,
        ];
        if (proxy) policy.push(`frame-ancestors ${origin}`);
        res.writeHead(200, {
          "cache-control": "no-store",
          "content-type": "text/html; charset=utf-8",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "content-security-policy": policy.join("; "),
        });
        return res.end(html);
      }
      if (url.pathname === "/__desktop/restore-shell.js") {
        res.writeHead(200, {
          "content-type": "application/javascript",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        return res.end(
          `(()=>{const m=document.querySelector('meta[name="work-system-saved-shell"]');if(!m)return;try{const bytes=Uint8Array.from(atob(m.content),c=>c.charCodeAt(0));const {key,value}=JSON.parse(new TextDecoder().decode(bytes));if(localStorage.getItem(key)===null)localStorage.setItem(key,value);}finally{m.remove();}})();`,
        );
      }
      // An account token belongs to the workspace, even if it contains a
      // dot or an incomplete escape. Never decode it as a bundled asset path.
      const accountLink = /^\/(?:invite|reset)\/[^/]+\/?$/.test(url.pathname);
      const rel = accountLink ? "" : decodeURIComponent(url.pathname).slice(1);
      const appRoute =
        accountLink ||
        /^\/projects\/[^/]+\/(?:files|comments|local-changes)\/.+/.test(
          url.pathname,
        );
      const file = path.resolve(
        assets,
        appRoute || !path.extname(rel) ? "index.html" : rel,
      );
      if (!file.startsWith(assets + path.sep)) return res.writeHead(404).end();
      if (!(await stat(file)).isFile()) return res.writeHead(404).end();
      res.writeHead(200, {
        "cache-control":
          file === path.join(assets, "index.html") ? "no-store" : "private",
        "content-type": types[path.extname(file)] ?? "application/octet-stream",
        "x-content-type-options": "nosniff",
        "content-security-policy": /^speech-worker-[A-Za-z0-9_-]+\.js$/.test(
          path.basename(file),
        )
          ? "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' blob:; worker-src 'none'"
          : `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:*; frame-src ${origin}${proxyPath}; frame-ancestors 'none'; object-src 'none'; base-uri 'none'`,
      });
      if (file === path.join(assets, "index.html")) {
        const saved = await restoreShell(cookies(req.headers.cookie));
        if (!saved) return res.end(index);
        const content = Buffer.from(JSON.stringify(saved)).toString("base64");
        return res.end(
          index.replace(
            "</head>",
            `<meta name="work-system-saved-shell" content="${content}"><script src="/__desktop/restore-shell.js"></script></head>`,
          ),
        );
      }
      createReadStream(file)
        .on("error", () => res.destroy())
        .pipe(res);
    } catch {
      res.writeHead(404).end();
    }
  });
  const connections = new Set();
  server.on("connection", (s) => {
    connections.add(s);
    s.on("close", () => connections.delete(s));
  });
  server.on("upgrade", (req, socket, head) => {
    if (
      req.headers.host !== new URL(origin).host ||
      req.headers.origin !== origin ||
      !/^\/(ws|api\/events)(\?|$)/.test(req.url)
    )
      return socket.destroy();
    const headers = {
      origin: upstream.origin,
      cookie: cookies(req.headers.cookie),
      connection: "Upgrade",
      upgrade: "websocket",
    };
    for (const name of [
      "sec-websocket-key",
      "sec-websocket-version",
      "sec-websocket-protocol",
      "sec-websocket-extensions",
    ]) {
      if (req.headers[name]) headers[name] = req.headers[name];
    }
    const peer = transport.request(new URL(req.url, upstream), { headers });
    peer.on("upgrade", (response, stream, rest) => {
      const lines = [
        "HTTP/1.1 101 Switching Protocols",
        "Connection: upgrade",
        "Upgrade: websocket",
      ];
      for (const key of [
        "sec-websocket-accept",
        "sec-websocket-protocol",
        "sec-websocket-extensions",
      ]) {
        if (response.headers[key])
          lines.push(`${key}: ${response.headers[key]}`);
      }
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (rest.length) socket.write(rest);
      if (head.length) stream.write(head);
      socket
        .on("error", () => stream.destroy())
        .on("close", () => stream.destroy());
      stream
        .on("error", () => socket.destroy())
        .on("close", () => {
          // The server ends an event stream when its session is revoked.
          if (!socket.destroyed) sessionLost();
          socket.destroy();
        });
      socket.pipe(stream).pipe(socket);
    });
    peer.on("response", (r) => {
      if (r.statusCode === 401) sessionLost();
      r.resume();
      socket.destroy();
    });
    peer.on("error", () => socket.destroy());
    socket.on("error", () => peer.destroy());
    peer.end();
  });
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    appSetup,
    cookies,
    prefix,
    setVerifiedOrigins(values) {
      verifiedOrigins = normalizeOrigins(values);
      index = renderIndex();
    },
    close() {
      server.close();
      for (const s of connections) s.destroy();
    },
  };
}
