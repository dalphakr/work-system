import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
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
export const test = base.extend<{ readFiles: undefined }>({
  readFiles: [
    async ({ projectFlow }, use) => {
      const previous = process.env.WORK_SYSTEM_E2E_GITHUB_URL;
      const server = createServer(async (req, res) => {
        if (
          req.url?.includes("/git/trees/") ||
          req.url?.includes("/git/blobs/")
        ) {
          const data = await readFile(
            join(projectFlow.repository.worktree, selectedPath),
          );
          const sha = createHash("sha1").update(data).digest("hex");
          const body = req.url.includes("/trees/")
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
        const next = request(
          new URL(req.url ?? "/", projectFlow.github.url),
          { method: req.method, headers: req.headers },
          (r) => {
            res.writeHead(r.statusCode ?? 502, r.headers);
            r.pipe(res);
          },
        );
        next.on("error", () => res.writeHead(502).end());
        req.pipe(next);
      });
      try {
        process.env.WORK_SYSTEM_E2E_GITHUB_URL = await bind(
          server,
          "127.0.0.1",
        );
        await use();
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
  const srv = createServer((req, res) => {
    if (req.socket.remoteAddress !== host) {
      res.writeHead(403).end();
      return;
    }
    const next = request(
      new URL(req.url ?? "/", upstream),
      { method: req.method, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    next.on("error", () => res.writeHead(502).end());
    req.pipe(next);
  });
  const sockets = new Set<import("node:stream").Duplex>();
  srv.on("upgrade", (req, socket, head) => {
    if (req.socket.remoteAddress !== host) {
      socket.destroy();
      return;
    }
    socket.on("error", () => socket.destroy());
    const remote = request(new URL(req.url ?? "/ws", upstream), {
      headers: req.headers,
    });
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
    remote.on("response", () => socket.destroy());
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
