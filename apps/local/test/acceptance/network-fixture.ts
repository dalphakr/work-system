import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type RequestOptions,
  request,
  type Server,
  type ServerResponse,
} from "node:http";
import { join } from "node:path";
import { test as base } from "../../../../tests/e2e/project-flow/fixture";
import { selectedPath } from "../../../../tests/e2e/project-flow/repository";

async function bind(server: Server, host: string) {
  server.listen(0, host);
  await once(server, "listening");
  const a = server.address();
  if (!a || typeof a === "string") throw Error("Missing fixture listener.");
  return `http://${host}:${a.port}`;
}
async function stop(s: Server) {
  s.closeAllConnections();
  await new Promise<void>((resolve) => s.close(() => resolve()));
}

function loopbackPort(origin: string) {
  const { port } = new URL(origin);
  if (!Number(port) || origin !== `http://127.0.0.1:${port}`)
    throw Error("Expected an HTTP fixture on a loopback port.");
  return Number(port);
}

function fixtureTarget(req: IncomingMessage, port: number) {
  const { url: path, headers, socket } = req;
  // Keep the browser-facing Host for the workspace's same-origin checks.
  if (
    headers.host !== `${socket.localAddress}:${socket.localPort}` ||
    headers["x-forwarded-host"] !== undefined ||
    !path?.startsWith("/") ||
    path.startsWith("//") ||
    /[\\#\s]/.test(path)
  )
    return;
  return { hostname: "127.0.0.1", port, path, method: req.method, headers };
}

function forward(
  req: IncomingMessage,
  res: ServerResponse,
  target: RequestOptions | undefined,
) {
  if (!target) {
    res.writeHead(400).end();
    return;
  }
  const next = request(target, (r) => {
    const status = r.statusCode ?? 502;
    // Do not pass an upstream redirect on to the browser or GitHub client.
    if ([301, 302, 303, 307, 308].includes(status)) {
      r.resume();
      res.writeHead(502).end();
      return;
    }
    res.writeHead(status, r.headers);
    r.pipe(res);
  });
  next.on("error", () => res.writeHead(502).end());
  req.pipe(next);
}

export const test = base.extend<{ readFiles: undefined }>({
  readFiles: [
    async ({ projectFlow }, use) => {
      const previous = process.env.WORK_SYSTEM_E2E_GITHUB_URL;
      const port = loopbackPort(projectFlow.github.url);
      const server = createServer(async (req, res) => {
        const target = fixtureTarget(req, port);
        if (
          target &&
          (target.path.includes("/git/trees/") ||
            target.path.includes("/git/blobs/"))
        ) {
          const data = await readFile(
            join(projectFlow.repository.worktree, selectedPath),
          );
          const sha = createHash("sha1").update(data).digest("hex");
          const body = target.path.includes("/trees/")
            ? {
                sha,
                truncated: false,
                tree: [
                  { path: selectedPath, type: "blob", mode: "100644", sha },
                ],
              }
            : {
                content: data.toString("base64"),
                encoding: "base64",
                size: data.length,
              };
          res
            .writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify(body));
          return;
        }
        forward(req, res, target);
      });
      try {
        process.env.WORK_SYSTEM_E2E_GITHUB_URL = await bind(
          server,
          "127.0.0.1",
        );
        await use(undefined);
      } finally {
        if (previous) process.env.WORK_SYSTEM_E2E_GITHUB_URL = previous;
        else delete process.env.WORK_SYSTEM_E2E_GITHUB_URL;
        await stop(server);
      }
    },
    { auto: true },
  ],
});
export async function lanView(host: string, upstream: string) {
  const port = loopbackPort(upstream);
  const srv = createServer((req, res) => {
    if (req.socket.remoteAddress !== host) {
      res.writeHead(403).end();
      return;
    }
    forward(req, res, fixtureTarget(req, port));
  });
  const sockets = new Set<import("node:stream").Duplex>();
  srv.on("upgrade", (req, socket, head) => {
    const target = fixtureTarget(req, port);
    if (req.socket.remoteAddress !== host || req.method !== "GET" || !target) {
      socket.destroy();
      return;
    }
    socket.on("error", () => socket.destroy());
    const remote = request(target);
    remote.on("upgrade", (r, s, h) => {
      sockets.add(socket);
      sockets.add(s);
      s.on("error", () => s.destroy());
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join("\r\n")}\r\n\r\n`,
      );
      if (head.length) s.write(head);
      if (h.length) socket.write(h);
      s.pipe(socket).pipe(s);
      socket.on("close", () => s.destroy());
      s.on("close", () => socket.destroy());
    });
    remote.on("response", (response) => {
      response.resume();
      socket.destroy();
    });
    remote.on("error", () => socket.destroy());
    remote.end();
  });
  return {
    url: await bind(srv, host),
    close: async () => {
      for (const s of sockets) s.destroy();
      await stop(srv);
    },
  };
}
