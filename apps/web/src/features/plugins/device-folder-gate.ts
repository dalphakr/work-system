import type { DefaultFileViews } from "./default-views.ts";

export interface DeviceFolderTreeState {
  isPending: boolean;
  isSuccess: boolean;
  local?: boolean;
}

export function deviceFolderTreeState(query: {
  isPending: boolean;
  isSuccess: boolean;
  errorUpdatedAt: number;
  data?: { local?: boolean };
}): DeviceFolderTreeState {
  return {
    // After a lookup error, a subsequent refetch (for example when a child
    // PluginSurface mounts) stays on the fallthrough path instead of looping.
    isPending: query.isPending && query.errorUpdatedAt === 0,
    isSuccess: query.isSuccess,
    local: query.data?.local,
  };
}

export type DeviceFolderGate = "skip" | "checking" | "link-folder" | "allow";

export interface DeviceFolderCheckInput {
  /** True for an installed `runOn: "device"` plugin. */
  device: boolean;
  /** True when opening a project file (not Global, Thread, or an attachment). */
  projectFile: boolean;
  /** True when the desktop local runtime is connected. */
  localRuntime: boolean;
  /** True when an open view already exists or the plugin is blocked/unavailable. */
  bypass?: boolean;
}

/**
 * 06 FM-10, 07 CF-26: a device-run plugin opening a project file checks whether
 * this device has linked the project's local folder before checking device
 * permission.
 */
export function needsDeviceFolderCheck(input: DeviceFolderCheckInput): boolean {
  return (
    input.device && input.projectFile && input.localRuntime && !input.bypass
  );
}

export function deviceFolderGate(
  input: DeviceFolderCheckInput & { tree: DeviceFolderTreeState },
): DeviceFolderGate {
  if (!needsDeviceFolderCheck(input)) return "skip";
  if (input.tree.isPending) return "checking";
  if (input.tree.isSuccess && input.tree.local === false) return "link-folder";
  // Linked (`local === true`) or lookup failed: keep the permission check path.
  return "allow";
}

export interface PluginSurfaceDeviceFolderInput {
  device: boolean;
  projectFile: boolean;
  localRuntime: boolean;
  existing: boolean;
  missing: boolean;
  unavailable: boolean;
  tree: DeviceFolderTreeState;
  viewFolderRequired: boolean;
}

/**
 * Coordinates `fileTreeQuery`, `useDevicePermission`, and CF-26 link-folder
 * state for `PluginSurface` (direct file tabs, compare tabs, and diff previews).
 */
export function pluginSurfaceDeviceFolder(
  input: PluginSurfaceDeviceFolderInput,
) {
  const checkInput: DeviceFolderCheckInput = {
    device: input.device,
    projectFile: input.projectFile,
    localRuntime: input.localRuntime,
    bypass: input.existing || input.missing || input.unavailable,
  };
  const checkFolder = needsDeviceFolderCheck(checkInput);
  const folderGate = deviceFolderGate({ ...checkInput, tree: input.tree });
  const checkPermission =
    input.device &&
    (!input.missing || input.existing) &&
    !input.unavailable &&
    folderGate !== "checking" &&
    folderGate !== "link-folder";
  const folderRequired =
    folderGate === "link-folder" ||
    (input.existing && input.viewFolderRequired);
  return {
    checkFolder,
    folderGate,
    checkPermission,
    folderRequired,
  };
}

export interface DefaultPreviewCatalogState {
  isPending: boolean;
  isSuccess: boolean;
  runOn?: string | null;
}

export type DefaultPreviewMode =
  | "loading"
  | "error"
  | "fallback"
  | "chip"
  | "surface";

export interface DefaultPreviewQueryPlanInput {
  views: DefaultFileViews | null | undefined;
  projectFile: boolean;
  localRuntime: boolean;
  catalog?: DefaultPreviewCatalogState;
  folderRequired?: boolean;
}

export function defaultPreviewQueries(input: DefaultPreviewQueryPlanInput) {
  const preview = input.views?.preview;
  const installedProjectPreview =
    input.projectFile && input.localRuntime && preview?.source === "installed";
  const needsCatalog =
    installedProjectPreview && input.views?.device === undefined;
  const device = installedProjectPreview
    ? input.views?.device !== undefined
      ? input.views.device
      : !!input.catalog?.isSuccess && input.catalog.runOn === "device"
    : false;
  const checkFolder = needsDeviceFolderCheck({
    device,
    projectFile: input.projectFile,
    localRuntime: input.localRuntime,
    bypass: !preview || !!input.folderRequired,
  });
  return { needsCatalog, device, checkFolder };
}

export interface DefaultPreviewDecisionInput {
  resolution: { views: DefaultFileViews | null } | { error: true } | undefined;
  projectFile: boolean;
  localRuntime: boolean;
  catalog: DefaultPreviewCatalogState;
  tree: DeviceFolderTreeState;
  folderRequired?: boolean;
}

/**
 * Decides whether a thread/attachment `DefaultPluginPreview` is loading,
 * errored, falling back, showing a file chip (06 FM-10, 07 CF-26), or mounting
 * `PluginSurface`.
 */
export function defaultPreviewStep(input: DefaultPreviewDecisionInput): {
  needsCatalog: boolean;
  checkFolder: boolean;
  folderGate: DeviceFolderGate;
  mode: DefaultPreviewMode;
} {
  const views =
    input.resolution && "views" in input.resolution
      ? input.resolution.views
      : undefined;
  const preview = views?.preview;
  const { needsCatalog, device, checkFolder } = defaultPreviewQueries({
    views,
    projectFile: input.projectFile,
    localRuntime: input.localRuntime,
    catalog: input.catalog,
    folderRequired: input.folderRequired,
  });
  const folderGate = deviceFolderGate({
    device,
    projectFile: input.projectFile,
    localRuntime: input.localRuntime,
    bypass: !preview || !!input.folderRequired,
    tree: input.tree,
  });

  if (!input.resolution)
    return { needsCatalog, checkFolder, folderGate, mode: "loading" };
  if ("error" in input.resolution)
    return { needsCatalog, checkFolder, folderGate, mode: "error" };
  if (!views)
    return { needsCatalog, checkFolder, folderGate, mode: "fallback" };
  if (!preview || input.folderRequired)
    return { needsCatalog, checkFolder, folderGate, mode: "chip" };
  if (needsCatalog && input.catalog.isPending)
    return { needsCatalog, checkFolder, folderGate, mode: "loading" };
  if (folderGate === "checking")
    return { needsCatalog, checkFolder, folderGate, mode: "loading" };
  if (folderGate === "link-folder")
    return { needsCatalog, checkFolder, folderGate, mode: "chip" };
  return { needsCatalog, checkFolder, folderGate, mode: "surface" };
}
