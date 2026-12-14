import type { PluginItem, Source } from "./gateway.ts";

export type GlobalStatus = NonNullable<PluginItem["globalStatus"]>;
type Metadata = Pick<PluginItem, "globalStatus" | "entrypoints" | "runOn"> & {
  source?: string;
};

// Older servers can still prove a declared Global or a complete static screen list.
export function declaredHome(metadata: Metadata): GlobalStatus {
  if (metadata.globalStatus) return metadata.globalStatus;
  if (metadata.entrypoints.some((entry) => entry.type === "global"))
    return "present";
  return metadata.runOn === null && metadata.source !== "remote"
    ? "absent"
    : "unverified";
}

export function installedHome(
  item: Metadata,
  source: Source,
  device?: GlobalStatus,
): GlobalStatus {
  return source === "installed" && item.runOn === "device"
    ? (device ?? "unverified")
    : declaredHome(item);
}

/**
 * Whether opening the plugin goes to its Global. This device learns a device plugin's
 * entrypoints only after the member allows it and it starts here (07 PX-14, P-125), so until
 * then its Global opens and asks for permission first. That needs a local runtime to ask on.
 * A confirmed absence, or no way to find out on this client, opens details (PE-09).
 */
export function opensGlobal(
  item: Metadata,
  source: Source,
  device: GlobalStatus | undefined,
  localRuntime: boolean,
) {
  const home = installedHome(item, source, device);
  return (
    home === "present" ||
    (home === "unverified" &&
      localRuntime &&
      source === "installed" &&
      item.runOn === "device")
  );
}

export function missingHomeWarning(
  status: GlobalStatus,
  fileTypes: PluginItem["fileTypes"],
) {
  const extension = fileTypes[0]?.extension;
  if (status === "absent" && extension)
    return `This plugin has no home screen, so members can't browse all .${extension} files.`;
}
