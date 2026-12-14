import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { test as base } from "@playwright/test";

const repository = fileURLToPath(new URL("../../", import.meta.url));

export const test = base.extend<{
  workspaceURL: string;
  workspaceDataDir: string;
  serverCodexPath: string | undefined;
  serverEnv: Record<string, string>;
  hostBootProof: string | undefined;
  modelProvider: { url: string; key: string };
}>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a fixture dependency list.
  modelProvider: async ({}, use) => {
    const key = randomUUID();
    const server = createServer((request, response) => {
      request.resume();
      if (request.headers.authorization !== `Bearer ${key}`) {
        response.writeHead(401).end();
        return;
      }
      if (request.method === "GET" && request.url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "integration-model" }] }));
        return;
      }
      if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
    });
    server.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected a TCP port.");
      await use({ url: `http://127.0.0.1:${address.port}/v1`, key });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
  serverCodexPath: [undefined, { option: true }],
  serverEnv: [{}, { option: true }],
  hostBootProof: async ({ serverEnv }, use) => {
    await use(
      serverEnv.WORK_SYSTEM_INTEGRATED === "1"
        ? randomBytes(32).toString("base64url")
        : undefined,
    );
  },
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a fixture dependency list.
  workspaceDataDir: async ({}, use) => {
    const data = await mkdtemp(join(tmpdir(), "work-system-e2e-"));
    try {
      await use(data);
    } finally {
      await rm(data, { recursive: true, force: true });
    }
  },
  workspaceURL: async (
    { request, workspaceDataDir, serverCodexPath, serverEnv, hostBootProof },
    use,
  ) => {
    const env = { ...process.env, ...serverEnv };
    delete env.DATABASE_URL;
    if (serverCodexPath) env.WORK_SYSTEM_SERVER_CODEX_PATH = serverCodexPath;
    // Start the integrated child directly so the inherited pipe reaches the server.
    const server = spawn(
      hostBootProof ? process.execPath : "pnpm",
      hostBootProof
        ? ["--import", "tsx", "src/start.ts"]
        : ["--filter", "@work-system/server", "start"],
      {
        cwd: hostBootProof ? join(repository, "apps/server") : repository,
        env: {
          ...env,
          ...(hostBootProof && { WORK_SYSTEM_HOST_PROOF_FD: "3" }),
          HOST: "127.0.0.1",
          PORT: "0",
          WORK_SYSTEM_DATA_DIR: workspaceDataDir,
          // Browser tests drive the web client that the server keeps for development.
          WORK_SYSTEM_BROWSER_CLIENT: "1",
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe", hostBootProof ? "pipe" : "ignore"],
      },
    );
    if (hostBootProof) {
      const pipe = server.stdio[3];
      if (!(pipe instanceof Writable))
        throw new Error("Missing integrated launcher pipe");
      pipe.end(hostBootProof);
    }
    if (!server.stderr || !server.stdout)
      throw new Error("Missing server output pipes");
    const diagnostics = createInterface({ input: server.stderr });
    diagnostics.on("line", (line) => {
      if (!line.startsWith("WORK_SYSTEM_SETUP_CODE="))
        process.stderr.write(`${line}\n`);
    });
    const exit = new Promise<void>((resolve) => {
      server.once("close", () => resolve());
    });
    const output = createInterface({ input: server.stdout });
    const ready = new Promise<string>((resolve, reject) => {
      server.once("error", reject);
      server.once("exit", (code, signal) => {
        reject(new Error(`Server exited before startup (${signal ?? code}).`));
      });
      output.on("line", (line) => {
        const match = /^WORK_SYSTEM_URL=(http:\/\/127\.0\.0\.1:\d+)\s*$/.exec(
          line,
        );
        if (match?.[1]) resolve(match[1]);
      });
    });
    const deadline = AbortSignal.timeout(60_000);
    const startupTimeout = new Promise<never>((_, reject) =>
      deadline.addEventListener(
        "abort",
        () => reject(new Error("Server startup timed out.")),
        { once: true },
      ),
    );

    try {
      const address = await Promise.race([ready, startupTimeout]);
      const response = await request.get(new URL("/healthz", address).href);
      if (!response.ok())
        throw new Error(`Server health check returned ${response.status()}.`);
      await use(address);
    } finally {
      output.close();
      diagnostics.close();
      if (
        server.pid &&
        server.exitCode === null &&
        server.signalCode === null
      ) {
        const group = -server.pid;
        const signalGroup = (signal: NodeJS.Signals) => {
          try {
            process.kill(group, signal);
          } catch (error) {
            if (
              !(
                error instanceof Error &&
                "code" in error &&
                error.code === "ESRCH"
              )
            )
              throw error;
          }
        };
        signalGroup("SIGTERM");
        // SIGQUIT is PostgreSQL's immediate shutdown, which still removes the
        // postmaster's SysV segment. SIGKILL leaves it behind and fills the
        // Mac's 32-segment limit, so it is only the last resort.
        const quit = setTimeout(() => signalGroup("SIGQUIT"), 8_000);
        const kill = setTimeout(() => signalGroup("SIGKILL"), 30_000);
        try {
          await exit;
        } finally {
          clearTimeout(quit);
          clearTimeout(kill);
        }
      }
    }
  },
});
