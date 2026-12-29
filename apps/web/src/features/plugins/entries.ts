import type {
  pluginItem,
  pluginOpenResult,
} from "@work-system/protocol/plugins";
import type { z } from "zod";
import { iPadBuiltin, iPadScreen } from "../../ipad/builtins.ts";
import { isIPad } from "../../ipad/platform.ts";
import { type PluginTarget, pluginTarget } from "./location.ts";

type PluginItem = z.output<typeof pluginItem>;

// A File entrypoint can run an opening tool. Its host grant identifies the
// document independently of the tool's result or anything sent by the guest.
export function isProjectFileScreen(
  target: PluginTarget,
  view: z.output<typeof pluginOpenResult>,
) {
  const file = view.hostContext.file;
  return (
    target.entrypoint === "file" &&
    view.entrypoint === "file" &&
    view.pluginId === target.pluginId &&
    !target.modal &&
    !!file &&
    "projectId" in file &&
    file.projectId === target.projectId &&
    file.path === target.filePath &&
    file.ref === target.ref
  );
}

/**
 * A device installation lists its entrypoints only on a member's device after Allow (07 PX-14),
 * so every declared file type offers File and Preview, as in the server's fileTypeEntrypoints.
 * The device rejects a view it doesn't provide when it opens (PE-09).
 */
export function fileSurfaces(
  plugin: PluginItem,
  path: string,
  kind?: "file" | "folder",
  source: PluginTarget["source"] = "installed",
) {
  if (isIPad() && (source !== "installed" || !iPadBuiltin(plugin)))
    return { file: false, preview: false };
  const name = path.split("/").at(-1) ?? "",
    dot = name.lastIndexOf(".");
  if (dot < 1) return { file: false, preview: false };
  const extension = name.slice(dot + 1).toLowerCase();
  const registered = plugin.fileTypes.some(
    (f) =>
      f.extension.toLowerCase() === extension && (!kind || f.kind === kind),
  );
  const declaredOnly = source === "installed" && plugin.runOn === "device";
  const matches = (type: "file" | "preview") =>
    declaredOnly ||
    plugin.entrypoints.some(
      (e) =>
        e.type === type &&
        e.extensions.some(
          (ext) => ext.replace(/^\./, "").toLowerCase() === extension,
        ),
    );
  const file = registered && matches("file");
  return { file, preview: file && matches("preview") };
}
export function hasEntry(plugin: PluginItem, target: PluginTarget) {
  if (
    isIPad() &&
    (target.source !== "installed" || !iPadScreen(plugin, target))
  )
    return false;
  if (target.attachmentId) {
    // The server resolves the attachment name, extension and read scope when opening.
    return (
      plugin.entrypoints.some((entry) => entry.type === "file") &&
      plugin.entrypoints.some((entry) => entry.type === target.entrypoint)
    );
  }
  if (target.entrypoint === "file" || target.entrypoint === "preview")
    return fileSurfaces(
      plugin,
      target.filePath ?? "",
      undefined,
      target.source,
    )[target.entrypoint];
  return plugin.entrypoints.some((entry) => entry.type === target.entrypoint);
}

export type FileResource = Pick<
  PluginTarget,
  "lines" | "heading" | "block" | "page"
> &
  (
    | {
        projectId: string;
        filePath: string;
        fileSource: "local" | "remote";
        ref?: string;
        refOrigin?: PluginTarget["refOrigin"];
        kind: "file" | "folder";
      }
    | { attachmentId: string; name: string }
  );

/** Resolve both surfaces from the workspace registration chosen for this file. */
export function pluginFileViews(
  plugin: PluginItem,
  resource: FileResource,
  source: PluginTarget["source"] = "installed",
): { file: PluginTarget; preview?: PluginTarget } | undefined {
  if (plugin.status !== "enabled") return;
  const attachment = "attachmentId" in resource;
  const { file, preview } = fileSurfaces(
    plugin,
    attachment ? resource.name : resource.filePath,
    attachment ? "file" : resource.kind,
    source,
  );
  if (!file) return;
  return fileTargets(plugin.id, resource, preview, source);
}

export function fileTargets(
  pluginId: string,
  resource: FileResource,
  preview: boolean,
  source: PluginTarget["source"] = "installed",
): { file: PluginTarget; preview?: PluginTarget } {
  const address =
    "attachmentId" in resource
      ? { attachmentId: resource.attachmentId }
      : {
          projectId: resource.projectId,
          filePath: resource.filePath,
          fileSource: resource.fileSource,
          ...(resource.ref && { ref: resource.ref }),
          ...(resource.ref &&
            resource.refOrigin && { refOrigin: resource.refOrigin }),
        };
  const common = {
    pluginId,
    source,
    ...address,
    ...(resource.page !== undefined && { page: resource.page }),
    ...(resource.lines && { lines: resource.lines }),
    ...(resource.heading && { heading: resource.heading }),
    ...(resource.block && { block: resource.block }),
  };
  const file = pluginTarget.parse({
    ...common,
    entrypoint: "file",
  });
  return {
    file,
    ...(preview
      ? { preview: pluginTarget.parse({ ...common, entrypoint: "preview" }) }
      : {}),
  };
}
