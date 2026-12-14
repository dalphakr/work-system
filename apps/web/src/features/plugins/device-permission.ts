import { pluginMetadata } from "@work-system/protocol/plugins";
import { z } from "zod";
import { localCommand } from "../local/client.ts";

const status = z.object({
  pluginId: z.string().min(1),
  releaseId: z.string().min(1),
  pluginName: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()),
  // Older runtimes did not report it. They ran from the package root.
  cwd: z.string().default(""),
  source: z.string(),
  addedBy: z.string(),
  globalStatus: pluginMetadata.shape.globalStatus,
  allowed: z.boolean(),
  missingEnv: z.array(z.string()),
});
export type DeviceStatus = z.output<typeof status>;
export type DevicePrompt = { status: DeviceStatus; allow(): void };
export function displayCommand({ command, args }: DeviceStatus) {
  return [command, ...args]
    .map((arg) =>
      /^[A-Za-z0-9_.:/=+-]+$/.test(arg) ? arg : JSON.stringify(arg),
    )
    .join(" ");
}

/** The folder shown with the command (PX-14): under the project folder it came from, else inside the package. */
export function runFolder(cwd: string, projectFolder: string | undefined) {
  return [projectFolder, cwd].filter(Boolean).join("/");
}

/** The project folder a device plugin comes from. A development folder names it, an installed one stores it as its source. */
export function projectFolderOf(
  item: { source: string; sourceFolder?: string } | undefined,
  status: DeviceStatus,
) {
  if (item?.sourceFolder !== undefined) return item.sourceFolder;
  return item?.source === "project" ? status.source : undefined;
}

export async function readDeviceStatus(
  pluginId: string,
  expectedMemberId: string,
  rpc = localCommand,
) {
  const current = status.parse(
    await rpc("local.plugin.deviceStatus", { pluginId, expectedMemberId }),
  );
  if (current.pluginId !== pluginId) throw Error("The plugin has changed.");
  return current;
}

/** Permission belongs to the sidecar. Each human confirmation names the displayed release. */
export async function reviewDevicePermission(
  pluginId: string,
  signal: AbortSignal,
  show: (prompt: DevicePrompt | undefined) => void,
  expectedMemberId: string,
  rpc = localCommand,
): Promise<DeviceStatus> {
  let current = await readDeviceStatus(pluginId, expectedMemberId, rpc);
  signal.throwIfAborted();
  while (!current.allowed) {
    const shown = current;
    await new Promise<void>((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      show({
        status: shown,
        allow() {
          signal.removeEventListener("abort", cancel);
          resolve();
        },
      });
    });
    signal.throwIfAborted();
    show(undefined);
    try {
      const granted = status.parse(
        await rpc("local.plugin.allow", {
          pluginId,
          expectedMemberId,
          releaseId: shown.releaseId,
        }),
      );
      if (
        granted.pluginId !== pluginId ||
        granted.releaseId !== shown.releaseId ||
        !granted.allowed
      )
        throw Error("The plugin release has changed.");
      signal.throwIfAborted();
      return granted;
    } catch (error) {
      signal.throwIfAborted();
      current = await readDeviceStatus(pluginId, expectedMemberId, rpc);
      signal.throwIfAborted();
      if (current.releaseId === shown.releaseId) throw error;
    }
  }
  return current;
}
