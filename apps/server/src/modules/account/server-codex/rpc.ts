import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { CommandError } from "../../../registry.js";
import { ProviderFailure } from "../model-health.ts";
import { codexHealthFailure, quotaReset } from "./health.ts";

const failure = () =>
  new CommandError(
    "server_codex_unavailable",
    "The server Codex installation could not complete this request.",
    503,
  );
const object = z.record(z.string(), z.unknown());
type Message = z.infer<typeof object>;
const live = new Set<Connection>();
export function stopConnections(homeId?: string) {
  for (const conn of live) if (!homeId || conn.homeId === homeId) conn.close();
}
export async function serverBinary() {
  const approved = process.env.WORK_SYSTEM_SERVER_CODEX_PATH;
  const candidates = approved
    ? [approved]
    : [
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
        ...(process.env.PATH ?? "")
          .split(delimiter)
          .filter(isAbsolute)
          .map((d) => join(d, "codex")),
      ];
  let binary: string | undefined;
  for (const candidate of candidates) {
    if (
      isAbsolute(candidate) &&
      (await access(candidate, constants.X_OK).then(
        () => true,
        () => false,
      ))
    ) {
      binary = candidate;
      break;
    }
  }

  return binary;
}
export class Connection {
  private next = 0;
  private pending = new Map<
    number,
    { ok: (v: Message) => void; fail: (e: Error) => void }
  >();
  onLimits: (params: Message) => void = () => {};
  onNotice: (method: string, params: Message) => void = () => {};
  readonly exited: Promise<void>;
  onClose = () => {};
  onClientRequest = () => {};
  closed = false;
  private constructor(
    private proc: ChildProcessWithoutNullStreams,
    readonly cwd: string,
    readonly homeId: string,
  ) {
    this.exited = new Promise<void>((resolve) =>
      proc.once("close", () => resolve()),
    ).then(() => rm(cwd, { recursive: true, force: true }));
    live.add(this);
    proc.stderr.resume();
    proc.once("error", () => this.close());
    proc.once("exit", () => this.close());
    proc.stdin.on("error", () => this.close());
    createInterface({ input: proc.stdout }).on("line", (line) => {
      try {
        const msg = object.parse(JSON.parse(line));
        if (typeof msg.method === "string") {
          if (msg.id !== undefined) {
            this.write({
              id: msg.id,
              error: { code: -32601, message: "Client tools are disabled." },
            });
            this.onClientRequest();
            return;
          }
          const params = object.parse(msg.params ?? {});
          if (msg.method === "account/rateLimits/updated")
            this.onLimits(params);
          this.onNotice(msg.method, params);
          return;
        }
        if (typeof msg.id !== "number") return;
        const waiting = this.pending.get(msg.id);
        if (!waiting) return;
        this.pending.delete(msg.id);
        if (msg.error) {
          const details = object.safeParse(msg.error);
          waiting.fail(
            (details.success && codexHealthFailure(details.data.data)) ||
              failure(),
          );
        } else waiting.ok(object.parse(msg.result ?? {}));
      } catch {
        this.close();
      }
    });
  }
  static async open(homeId: string) {
    const home = await subscriptionDirectory(homeId);
    const authDir = join(home, "credentials"),
      parent = join(home, "empty");
    for (const path of [authDir, parent]) {
      await mkdir(path, { recursive: true, mode: 0o700 });
      if ((await realpath(path)) !== path) throw failure();
    }
    const binary = await serverBinary();
    if (!binary) throw failure();
    const cwd = await mkdtemp(join(parent, "task-"));
    const proc = spawn(
      binary,
      [
        "app-server",
        "--listen",
        "stdio://",
        "-c",
        'cli_auth_credentials_store="file"',
        "-c",
        "features.apps=false",
        "-c",
        "features.plugins=false",
        "-c",
        "features.shell_tool=false",
        "-c",
        'web_search="disabled"',
      ],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          CODEX_HOME: authDir,
          LANG: "en_US.UTF-8",
          ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
        },
        stdio: "pipe",
      },
    );
    const conn = new Connection(proc, cwd, homeId);
    try {
      const init = await conn.rpc("initialize", {
        clientInfo: { name: "work_system_server", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      if (
        typeof init.codexHome !== "string" ||
        (await realpath(init.codexHome)) !== (await realpath(authDir))
      )
        throw failure();
      conn.write({ method: "initialized" });
      return conn;
    } catch (e) {
      conn.close();
      await conn.exited;
      throw e;
    }
  }
  private write(msg: unknown) {
    if (this.closed) throw failure();
    this.proc.stdin.write(`${JSON.stringify(msg)}\n`);
  }
  async rpc(method: string, params: Message, timeout = 15000) {
    const id = ++this.next;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<Message>((ok, fail) => {
        this.pending.set(id, { ok, fail });
        timer = setTimeout(() => fail(failure()), timeout);
        this.write({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.onClose();
    live.delete(this);
    for (const call of this.pending.values()) call.fail(failure());
    this.pending.clear();
    this.proc.stdin.end();
    if (this.proc.exitCode === null && this.proc.signalCode === null) {
      this.proc.kill();
      const timer = setTimeout(() => this.proc.kill("SIGKILL"), 2000);
      timer.unref();
      this.proc.once("exit", () => clearTimeout(timer));
    }
  }
}
export const sharedCodexHome = "server-codex/credentials";
export const dedicatedCodexHome = (id: string) =>
  `server-codex/subscriptions/${z.uuid().parse(id)}/credentials`;
export function homeKey(model: { id: string; codexHome: string | null }) {
  if (model.codexHome === sharedCodexHome) return sharedCodexHome;
  if (
    model.codexHome !== null &&
    model.codexHome !== dedicatedCodexHome(model.id)
  )
    throw failure();
  return model.id;
}
async function subscriptionDirectory(id: string) {
  if (id !== sharedCodexHome && !z.uuid().safeParse(id).success)
    throw failure();
  const data = await realpath(
    resolve(
      process.env.WORK_SYSTEM_DATA_DIR ?? join(homedir(), ".work-system"),
    ),
  );
  let home = data;
  for (const part of id === sharedCodexHome
    ? ["server-codex"]
    : ["server-codex", "subscriptions", id]) {
    home = join(home, part);
    await mkdir(home, { mode: 0o700, recursive: true });
    if ((await realpath(home)) !== home) throw failure();
  }
  return home;
}
export async function removeSubscriptionDirectory(id: string) {
  stopConnections(id);
  const root = await subscriptionDirectory(id);
  await rm(id === sharedCodexHome ? join(root, "credentials") : root, {
    recursive: true,
    force: true,
  });
}
export async function withConnection<T>(
  homeId: string,
  action: (conn: Connection) => Promise<T>,
) {
  const conn = await Connection.open(homeId);
  try {
    return await action(conn);
  } catch (error) {
    if (
      error instanceof ProviderFailure &&
      error.reason === "usage_limit" &&
      !conn.closed
    ) {
      const limits = await conn
        .rpc("account/rateLimits/read", {}, 2000)
        .catch(() => null);
      throw new ProviderFailure(
        "usage_limit",
        error.message,
        quotaReset(limits),
      );
    }
    throw error;
  } finally {
    conn.close();
    await conn.exited;
  }
}
