import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { PluginRuntimeError } from "./error.ts";
import type { Bundle } from "./package.ts";

const unavailable = (message: string) =>
  new PluginRuntimeError("plugin_unavailable", message);
const ociImagePattern = /^[-a-zA-Z0-9./:_]+@sha256:[a-f0-9]{64}$/;
const ociNetworkPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
async function binaries(path: string) {
  return (
    isAbsolute(path) &&
    (await access(path, constants.X_OK).then(
      () => true,
      () => false,
    ))
  );
}
export type SandboxAvailability =
  | { available: true; mode: "macos-sandbox" | "oci" }
  | { available: false; reason: string };
export type SandboxEnvironment = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  blockLocalNetwork?: boolean;
  isExecutable?: (path: string) => Promise<boolean>;
};
export async function checkSandboxAvailability({
  platform = process.platform,
  env = process.env,
  blockLocalNetwork = true,
  isExecutable = binaries,
}: SandboxEnvironment = {}): Promise<SandboxAvailability> {
  const image = env.WORK_SYSTEM_PLUGIN_IMAGE;
  const binary = env.WORK_SYSTEM_PLUGIN_OCI;
  if (!image && platform === "darwin") {
    if (await isExecutable("/usr/bin/sandbox-exec")) {
      return { available: true, mode: "macos-sandbox" };
    }
    if (!binary) {
      return {
        available: false,
        reason:
          "Server-run plugins are unavailable because neither macOS sandbox-exec nor an isolated OCI plugin runtime is configured. Run plugins on each member's computer instead.",
      };
    }
  }
  if (!binary && !image) {
    return {
      available: false,
      reason:
        "Server-run plugins are unavailable in this deployment because no isolated plugin runtime is configured. Run plugins on each member's computer instead.",
    };
  }
  if (!binary || !(await isExecutable(binary))) {
    return {
      available: false,
      reason:
        "Server-run plugins are unavailable because WORK_SYSTEM_PLUGIN_OCI does not point to an executable OCI plugin runtime.",
    };
  }
  if (!image || !ociImagePattern.test(image)) {
    return {
      available: false,
      reason:
        "Server-run plugins are unavailable because WORK_SYSTEM_PLUGIN_IMAGE must be pinned to a sha256 digest.",
    };
  }
  const network = env.WORK_SYSTEM_PLUGIN_OCI_NETWORK;
  if (blockLocalNetwork && (!network || !ociNetworkPattern.test(network))) {
    return {
      available: false,
      reason:
        "Server-run plugins are unavailable because WORK_SYSTEM_PLUGIN_OCI_NETWORK is not configured to block host and link-local addresses.",
    };
  }
  return { available: true, mode: "oci" };
}
function profile(
  bundle: string,
  data: string,
  node: string,
  blockLocalNetwork: boolean,
) {
  const literal = (p: string) => `(literal ${JSON.stringify(p)})`;
  const parents = new Set<string>();
  for (const path of [bundle, data, node]) {
    let p = dirname(path);
    while (!parents.has(p)) {
      parents.add(p);
      if (p === "/") break;
      p = dirname(p);
    }
  }
  // SBPL host filters accept only "*" or "localhost", so this rule covers the
  // loopback interface. Link-local ranges cannot be expressed in a profile.
  const local = blockLocalNetwork
    ? '\n (deny network-outbound (remote ip "localhost:*"))'
    : "";
  return `(version 1)
 (deny default)
 (import "dyld-support.sb")
 (allow process-exec ${literal("/usr/bin/env")} ${literal(node)})
 (allow file-map-executable ${literal(node)} (subpath "/usr/lib") (subpath "/System/Library") (subpath ${JSON.stringify(bundle)}))
 (allow file-read-metadata ${[...parents].map(literal).join(" ")})
 (allow file-read* ${literal("/usr/bin/env")} ${literal(node)} (subpath "/usr/lib") (subpath "/System/Library") (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/null") (subpath ${JSON.stringify(bundle)}) (subpath ${JSON.stringify(data)}))
 (allow file-write* (subpath ${JSON.stringify(data)}))
 (allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name "kern.osrelease") (sysctl-name "kern.osversion") (sysctl-name "kern.ostype"))
 (allow network-outbound (remote tcp) (remote udp))${local}`;
}
async function materialize(bundle: Bundle, folder: string) {
  for (const [path, bytes] of bundle.content) {
    const out = join(folder, path);
    await mkdir(dirname(out), { recursive: true, mode: 0o700 });
    await writeFile(out, bytes, { flag: "wx", mode: 0o400 });
  }
}
// env expands each quoted reference after the OS boundary. The launcher gets
// neutral variable names, and command arguments never contain their values.
function isolatedEnvironment(
  values: Record<string, string>,
  dataDirectory: string,
  preservePath = false,
) {
  const relay: Record<string, string> = {};
  const assignments = Object.entries({
    HOME: dataDirectory,
    ...values,
    WORK_SYSTEM_PLUGIN_DATA_DIR: dataDirectory,
  }).map(([name, value], index) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      throw unavailable("Invalid plugin environment variable name.");
    const alias = `WS_PLUGIN_VALUE_${index}`;
    relay[alias] = value;
    return name + '="${' + alias + '}"';
  });
  // OCI launches execute the plugin's declared command name (such as "node")
  // rather than an absolute host path. Preserve the container image's PATH
  // across `env -i` so binaries in /usr/local/bin remain resolvable unless the
  // plugin explicitly supplies PATH.
  const preserved =
    preservePath && !Object.hasOwn(values, "PATH") ? ['PATH="${PATH}"'] : [];
  return {
    relay,
    split: ["-S", ["-i", ...preserved, ...assignments].join(" ")],
  };
}
export type Sandboxed = {
  proc: ChildProcessWithoutNullStreams;
  dispose: () => Promise<void>;
};
export type SandboxOptions = {
  // Server plugins must not reach services that only trust the host itself,
  // such as the tunnel inspector, or cloud metadata endpoints.
  blockLocalNetwork?: boolean;
};
export async function launchSandbox(
  bundle: Bundle,
  root: string,
  pluginId: string | null,
  secrets: Record<string, string>,
  { blockLocalNetwork = false }: SandboxOptions = {},
): Promise<Sandboxed> {
  if (!bundle.server) throw unavailable("This package has no plugin server.");
  if (!isAbsolute(root))
    throw unavailable("Plugin runtime root must be absolute.");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(root, "release-"));
  const cleanup = () => rm(scratch, { recursive: true, force: true });
  try {
    const folder = join(scratch, "package");
    await mkdir(folder, { mode: 0o700 });
    await materialize(bundle, folder);
    if (pluginId && !/^[a-f0-9-]{36}$/.test(pluginId))
      throw unavailable("Invalid plugin data identity.");
    const data = pluginId
      ? join(root, "data", pluginId)
      : join(scratch, "data");
    await mkdir(data, { recursive: true, mode: 0o700 });
    const canonicalRoot = await realpath(root),
      canonicalData = await realpath(data);
    if (pluginId && canonicalData !== join(canonicalRoot, "data", pluginId))
      throw unavailable("Invalid plugin data directory.");
    const pkg = await realpath(folder);
    const env = { ...bundle.server.env, ...secrets };
    delete env.WORK_SYSTEM_PLUGIN_DATA_DIR;
    const args = bundle.server.args.map((v) =>
      v
        .replaceAll("${PLUGIN_ROOT}", ".")
        .replaceAll("${CLAUDE_PLUGIN_ROOT}", ".")
        .replaceAll("${CODEX_PLUGIN_ROOT}", "."),
    );
    const image = process.env.WORK_SYSTEM_PLUGIN_IMAGE;
    if (
      !image &&
      process.platform === "darwin" &&
      bundle.server.command === "node" &&
      (await binaries("/usr/bin/sandbox-exec"))
    ) {
      const node = await realpath(process.execPath);
      const vars = isolatedEnvironment(env, canonicalData);
      const proc = spawn(
        "/usr/bin/sandbox-exec",
        [
          "-p",
          profile(pkg, canonicalData, node, blockLocalNetwork),
          "/usr/bin/env",
          ...vars.split,
          node,
          ...args,
        ],
        { cwd: join(pkg, bundle.server.cwd), env: vars.relay, stdio: "pipe" },
      );
      return { proc, dispose: cleanup };
    }
    const binary = process.env.WORK_SYSTEM_PLUGIN_OCI;
    if (
      !image ||
      !ociImagePattern.test(image) ||
      !binary ||
      !(await binaries(binary))
    )
      throw unavailable(
        "An OS-isolated plugin runtime is unavailable for this command.",
      );
    // A container bridge still reaches the host gateway and link-local
    // metadata addresses. The operator supplies a network whose egress rules
    // drop those destinations; without it the plugin does not start.
    const network = process.env.WORK_SYSTEM_PLUGIN_OCI_NETWORK;
    if (blockLocalNetwork && (!network || !ociNetworkPattern.test(network)))
      throw unavailable(
        "A plugin network that blocks host and link-local addresses is not configured.",
      );
    if ([pkg, canonicalData].some((p) => p.includes(":")))
      throw unavailable("Unsupported container mount path.");
    const name = `work-system-plugin-${randomUUID()}`;
    const vars = isolatedEnvironment(env, "/data", true);
    const cliEnv = {
      PATH: process.env.PATH,
      HOME: homedir(),
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    };
    const proc = spawn(
      binary,
      [
        "run",
        "--rm",
        "-i",
        "--name",
        name,
        "--pull=never",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--pids-limit=64",
        "--memory=256m",
        ...(blockLocalNetwork ? [`--network=${network}`] : []),
        "--user",
        `${process.getuid?.() ?? 65534}:${process.getgid?.() ?? 65534}`,
        "--volume",
        `${pkg}:/package:ro`,
        "--volume",
        `${canonicalData}:/data:rw`,
        "--workdir",
        join("/package", bundle.server.cwd),
        ...Object.keys(vars.relay).flatMap((key) => ["--env", key]),
        "--entrypoint",
        "/usr/bin/env",
        image,
        ...vars.split,
        bundle.server.command,
        ...args,
      ],
      { cwd: scratch, env: { ...cliEnv, ...vars.relay }, stdio: "pipe" },
    );
    return {
      proc,
      dispose: async () => {
        await new Promise<void>((done) => {
          const child = spawn(binary, ["rm", "-f", name], {
            env: cliEnv,
            stdio: "ignore",
            timeout: 5000,
          });
          child.once("error", () => done());
          child.once("exit", () => done());
        });
        await cleanup();
      },
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
