import {
  type Bundle,
  checkSandboxAvailability,
  inspectRuntime as inspect,
  PluginProcess,
  type SandboxAvailability,
  type SandboxEnvironment,
} from "@work-system/plugin-runtime";
import { CommandError } from "../../registry.ts";
import { pluginError } from "./package.ts";
import { runtimeRoot } from "./sandbox.ts";

let capability: Promise<SandboxAvailability> | undefined;

// 07 PX-03, P-153: server plugins can't reach the host and link-local
// addresses unless the operator knowingly turns the block off in the server
// settings. Without the block, a Linux server runs them without a blocking
// network and macOS drops the loopback rule.
export const allowLocalNetworkSetting =
  "WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK";
export function blocksLocalNetwork(env: NodeJS.ProcessEnv = process.env) {
  return env[allowLocalNetworkSetting] !== "1";
}

export function initializeServerPluginRuntime(
  options?: SandboxEnvironment,
): Promise<SandboxAvailability> {
  capability = checkSandboxAvailability({
    blockLocalNetwork: blocksLocalNetwork(options?.env),
    ...options,
  });
  return capability;
}

export function resetServerPluginRuntime() {
  capability = undefined;
}

export function getServerPluginRuntime(): Promise<SandboxAvailability> {
  capability ??= checkSandboxAvailability({
    blockLocalNetwork: blocksLocalNetwork(),
  });
  return capability;
}

export async function serverPluginCapabilityInfo() {
  const state = await getServerPluginRuntime();
  return state.available
    ? { available: true, reason: null }
    : { available: false, reason: state.reason };
}

export async function assertServerPluginRuntime() {
  const state = await getServerPluginRuntime();
  if (!state.available)
    throw new CommandError("plugin_unavailable", state.reason, 503);
}

export async function inspectRuntime(
  bundle: Bundle,
  env: Record<string, string>,
) {
  if (bundle.server) await assertServerPluginRuntime();
  try {
    return await inspect(bundle, {
      root: runtimeRoot(),
      env,
      blockLocalNetwork: blocksLocalNetwork(),
    });
  } catch (error) {
    throw pluginError(error);
  }
}

type Running = {
  process: Promise<PluginProcess>;
  pluginId: string;
  timer?: NodeJS.Timeout;
  busy: number;
};
const active = new Map<string, Running>(),
  failures = new Map<string, number[]>();
export function inError(id: string) {
  return (failures.get(id)?.length ?? 0) >= 3;
}
export async function stopPlugin(id: string) {
  failures.delete(id);
  const matches = [...active].filter(([, r]) => r.pluginId === id);
  await Promise.all(
    matches.map(async ([k, r]) => {
      active.delete(k);
      clearTimeout(r.timer);
      await r.process.then(
        (p) => p.close(),
        () => {},
      );
    }),
  );
}
export async function withRuntime<T>(
  id: string,
  version: string,
  load: () => Promise<{ bundle: Bundle; env: Record<string, string> }>,
  fn: (p: PluginProcess) => Promise<T>,
) {
  await assertServerPluginRuntime();
  if (inError(id))
    throw new CommandError(
      "plugin_unavailable",
      "The isolated plugin server could not complete this request.",
      503,
    );
  const key = `${id}:${version}`;
  let item = active.get(key);
  if (!item) {
    const crash = () => {
      if (active.get(key) !== item) return;
      active.delete(key);
      clearTimeout(item?.timer);
      const now = Date.now();
      failures.set(id, [
        ...(failures.get(id) ?? []).filter((t) => now - t < 300000),
        now,
      ]);
    };
    const process = load().then(({ bundle, env }) =>
      PluginProcess.open(bundle, {
        root: runtimeRoot(),
        pluginId: id,
        env,
        onCrash: crash,
        blockLocalNetwork: blocksLocalNetwork(),
      }),
    );
    item = { process, pluginId: id, busy: 0 };
    active.set(key, item);
    process.catch(crash);
  }
  const running = item;
  clearTimeout(running.timer);
  running.busy++;
  try {
    return await fn(await running.process);
  } catch (error) {
    throw pluginError(error);
  } finally {
    if (--running.busy === 0 && active.get(key) === running) {
      running.timer = setTimeout(() => {
        active.delete(key);
        void running.process.then(
          (p) => p.close(),
          () => {},
        );
      }, 600000);
      running.timer.unref();
    }
  }
}

export async function stopAllPlugins() {
  await Promise.all(
    [...new Set([...active.values()].map((r) => r.pluginId))].map(stopPlugin),
  );
}
