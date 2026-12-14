import {
  type ChildProcessWithoutNullStreams,
  execFile,
  spawn,
} from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { stopProcessGroup } from "./lifetime.ts";
import { store } from "./projects.ts";

type Harness = "codex" | "claude";
const executablePreference = (dir: string, name: Harness) =>
  join(dir, "harness-executables", `${name}.json`);
async function isExecutableFile(path: string) {
  if (!isAbsolute(path)) return false;
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
export async function chooseExecutable(
  dir: string,
  name: Harness,
  path: string,
) {
  if (!(await isExecutableFile(path)))
    throw new LocalError(
      "invalid_executable",
      "Choose an executable file.",
      400,
    );
  await store(executablePreference(dir, name), path);
  return { ok: true };
}
export async function executable(name: Harness, dir?: string) {
  const override =
    name === "codex"
      ? process.env.WORK_SYSTEM_CODEX_PATH
      : process.env.WORK_SYSTEM_CLAUDE_PATH;
  const candidates = [
    dir
      ? await readFile(executablePreference(dir, name), "utf8")
          .then((raw) => z.string().parse(JSON.parse(raw)))
          .catch(() => undefined)
      : undefined,
    override,
    ...(process.env.PATH ?? "")
      .split(":")
      .filter(isAbsolute)
      .map((p) => join(p, name)),
  ];
  if (name === "codex")
    candidates.push(
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    );
  if (name === "claude") {
    const releases = join(
      homedir(),
      "Library",
      "Application Support",
      "Claude",
      "claude-code",
    );
    for (const version of (await readdir(releases).catch(() => []))
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
      for (const build of (
        await readdir(join(releases, version)).catch(() => [])
      ).filter((v) => /^[a-f0-9]+$/.test(v))) {
        candidates.push(
          join(
            releases,
            version,
            build,
            "claude.app",
            "Contents",
            "MacOS",
            "claude",
          ),
        );
      }
    }
  }
  for (const candidate of candidates) {
    if (candidate && (await isExecutableFile(candidate))) return candidate;
  }
  throw new LocalError(
    "not_found",
    `${name === "codex" ? "Codex" : "Claude Code"} not found.`,
    404,
  );
}
// Probe the same executable in the selected cwd. Older CLIs can omit the
// feature (or the command), and continue with their original launch options.
const personalFeatures = [
  "request_permissions_tool",
  "default_mode_request_user_input",
] as const;
export type PersonalFeature = (typeof personalFeatures)[number];
export function personalFeatureOverrides(
  path: string,
  cwd: string,
  signal: AbortSignal,
) {
  return new Promise<PersonalFeature[]>((resolve) => {
    const child = execFile(
      path,
      ["features", "list"],
      { cwd, signal, timeout: 5000, maxBuffer: 256 * 1024, encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          resolve([]);
          return;
        }
        const disabled = new Set(
          [
            ...stdout.matchAll(
              /^(\S+)[ \t]+(?:under development|experimental|stable)[ \t]+false[ \t]*\r?$/gm,
            ),
          ].map((match) => match[1]),
        );
        resolve(personalFeatures.filter((name) => disabled.has(name)));
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end();
  });
}

const versionBody =
  "\\d+\\.\\d+(?:\\.\\d+)?(?:-[0-9A-Za-z]+(?:\\.[0-9A-Za-z-]+)*)?(?:\\+[0-9A-Za-z]+(?:\\.[0-9A-Za-z-]+)*)?";
const versionPattern = new RegExp(`\\bv?(${versionBody})\\b`);
const userAgentVersionPattern = new RegExp(
  `^[^/\\s]+\\/v?(${versionBody})(?:\\s|$)`,
);

export function parseHarnessVersion(raw: string): string | undefined {
  const line = raw
    .split(/\r?\n/u)
    .map((part) => part.trim())
    .find(Boolean);
  if (!line) return undefined;
  return versionPattern.exec(line)?.[1];
}

export function initializeVersion(result: Fields): string | undefined {
  if (typeof result.version === "string")
    return parseHarnessVersion(result.version);
  const serverVersion = z
    .object({ version: z.string() })
    .safeParse(result.serverInfo).data?.version;
  if (serverVersion) return parseHarnessVersion(serverVersion);
  if (typeof result.userAgent === "string")
    return userAgentVersionPattern.exec(result.userAgent.trim())?.[1];
  return undefined;
}

const versionReads = new Map<string, Promise<string | undefined>>();

function readVersionOnce(
  path: string,
  cwd: string,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = execFile(
      path,
      ["--version"],
      { cwd, timeout: 5000, maxBuffer: 64 * 1024, encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          resolve(undefined);
          return;
        }
        resolve(parseHarnessVersion(stdout));
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end();
  });
}

/**
 * Reads a harness executable's version via --version once per file path and
 * modification time (04 1-2). Failures are not cached so later inspects retry.
 */
export async function readHarnessVersion(
  path: string,
  cwd: string,
): Promise<string | undefined> {
  const file = await stat(path).catch(() => undefined);
  if (!file) return undefined;
  const key = `${path}\0${file.mtimeMs}`;
  let read = versionReads.get(key);
  if (!read) {
    read = readVersionOnce(path, cwd).then((version) => {
      if (!version) {
        versionReads.delete(key);
        return undefined;
      }
      return version;
    });
    versionReads.set(key, read);
  }
  return read;
}

export const fields = z.record(z.string(), z.unknown());
export type Fields = z.infer<typeof fields>;
export type RpcId = number | string;
export type Mcp = { url: string; token: string };
export class Codex {
  proc: ChildProcessWithoutNullStreams;
  next = 0;
  pending = new Map<
    number,
    { resolve: (result: Fields) => void; reject: (error: Error) => void }
  >();
  handle: (method: string, params: Fields, id?: RpcId) => void = () => {};
  onExit: () => void = () => {};
  constructor(
    path: string,
    cwd: string,
    mcp?: Mcp,
    overrides: readonly PersonalFeature[] = [],
    provider?: { baseUrl: string; apiKey?: string },
  ) {
    const args = ["app-server", "--listen", "stdio://"];
    for (const feature of overrides)
      args.push("-c", `features.${feature}=true`);
    if (mcp)
      args.push(
        "-c",
        `mcp_servers.work_system.url=${JSON.stringify(mcp.url)}`,
        "-c",
        'mcp_servers.work_system.bearer_token_env_var="WORK_SYSTEM_RUN_TOKEN"',
      );
    if (provider)
      args.push(
        "-c",
        'model_provider="work_system"',
        "-c",
        'model_providers.work_system.name="Work System"',
        "-c",
        `model_providers.work_system.base_url=${JSON.stringify(provider.baseUrl)}`,
        "-c",
        'model_providers.work_system.wire_api="responses"',
        "-c",
        "model_providers.work_system.requires_openai_auth=false",
        "-c",
        "model_providers.work_system.supports_websockets=false",
        ...(provider.apiKey
          ? [
              "-c",
              'model_providers.work_system.env_key="WORK_SYSTEM_MODEL_API_KEY"',
            ]
          : []),
      );
    if (mcp || provider)
      args.push(
        "-c",
        'shell_environment_policy.exclude=["WORK_SYSTEM_RUN_TOKEN","WORK_SYSTEM_MODEL_API_KEY"]',
      );
    this.proc = spawn(path, args, {
      cwd,
      env: {
        ...process.env,
        ...(mcp ? { WORK_SYSTEM_RUN_TOKEN: mcp.token } : {}),
        ...(provider ? { WORK_SYSTEM_MODEL_API_KEY: provider.apiKey } : {}),
      },
      stdio: "pipe",
      // Own process group so close() can also stop the commands it started.
      detached: true,
    });
    this.proc.stderr.resume();
    this.proc.stdin.on("error", () => this.close());
    const lines = createInterface({ input: this.proc.stdout });
    lines.on("line", (line) => {
      try {
        const m = fields.parse(JSON.parse(line));
        if (typeof m.method === "string") {
          const params = fields.parse(m.params ?? {});
          const id =
            typeof m.id === "string" || typeof m.id === "number"
              ? m.id
              : undefined;
          this.handle(m.method, params, id);
        } else if (typeof m.id === "number") {
          const call = this.pending.get(m.id);
          if (!call) return;
          this.pending.delete(m.id);
          if (m.error)
            call.reject(
              new LocalError(
                "harness_error",
                z.object({ message: z.string() }).safeParse(m.error).data
                  ?.message ?? "Codex request failed.",
                400,
                z.object({ code: z.literal(-32601) }).safeParse(m.error).success
                  ? "method_not_found"
                  : undefined,
              ),
            );
          else call.resolve(fields.parse(m.result ?? {}));
        }
      } catch {
        this.close();
      }
    });
    const ended = () => {
      for (const call of this.pending.values())
        call.reject(new Error("Codex stopped unexpectedly."));
      this.pending.clear();
      this.onExit();
    };
    this.proc.once("error", ended);
    this.proc.once("exit", ended);
  }
  write(value: unknown) {
    if (this.proc.stdin.writable)
      this.proc.stdin.write(`${JSON.stringify(value)}\n`);
  }
  async rpc(
    method: string,
    params: Fields,
    timeoutMs = 30_000,
  ): Promise<Fields> {
    const id = ++this.next;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`Codex timed out during ${method}.`));
        }, timeoutMs);
        this.pending.set(id, { resolve, reject });
        this.write({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
    }
  }
  async collaborationModes() {
    const response = await this.rpc("collaborationMode/list", {});
    return z
      .array(
        z.object({
          mode: z.string().nullish(),
          reasoning_effort: z.string().nullish(),
        }),
      )
      .parse(response.data);
  }
  async turnMode(
    mode: "plan" | "default",
    model: string | undefined,
    effort?: string,
  ) {
    const available = (await this.collaborationModes()).find(
      (entry) => entry.mode === mode,
    );
    if (!available || !model)
      throw new LocalError(
        "plan_unavailable",
        "The selected Agent mode or model is unavailable.",
      );
    return {
      mode,
      settings: {
        model,
        reasoning_effort: effort ?? available.reasoning_effort ?? null,
        developer_instructions: null,
      },
    };
  }
  async initialize() {
    const result = await this.rpc("initialize", {
      clientInfo: {
        name: "work_system",
        title: "Work System",
        version: "0.1.0",
      },
      capabilities: { experimentalApi: true, requiredHumanApproval: true },
    });
    this.write({ method: "initialized" });
    return result;
  }
  async releaseWriter() {
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return;
    // EOF follows any queued form response. Wait for this process to release
    // the session even when a harness does not exit on EOF by itself.
    await new Promise<void>((resolve) => {
      const stop = setTimeout(() => this.close(), 1000);
      this.proc.once("close", () => {
        clearTimeout(stop);
        resolve();
      });
      this.proc.stdin.end();
    });
  }
  close() {
    this.proc.stdin.end();
    stopProcessGroup(this.proc);
  }
}
