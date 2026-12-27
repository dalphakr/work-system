import {
  folderAssetPath,
  type pluginFileItem,
} from "@work-system/protocol/plugins";
import type { z } from "zod";
import type { PluginView } from "./gateway.ts";
import type { PluginTarget } from "./location.ts";

// Only a current local folder File can offer external regular files. Its
// document members keep using the original folder grant.
export function localFolderDocument(view: PluginView, target: PluginTarget) {
  const file = view.hostContext.file;
  if (
    target.source === "installed" &&
    target.fileSource === "local" &&
    target.entrypoint === "file" &&
    view.entrypoint === "file" &&
    target.pluginId === view.pluginId &&
    !target.ref &&
    !target.refOrigin &&
    file &&
    !file.attachment &&
    file.kind === "folder" &&
    !file.ref &&
    !file.refOrigin &&
    file.path === target.filePath &&
    file.projectId === target.projectId
  )
    return file;
}

// A list on its own is not a grant. For a plugin's own native picker, match
// the option captured before the button handler to one exact local row.
// Other files require the host's Project Files dialog.
export function folderAssetPicker(now: () => number) {
  const options = new Map<string, string | null>();
  let chosen: { uri: string; at: number } | undefined;
  return {
    list(rows: z.output<typeof pluginFileItem>[]) {
      options.clear();
      chosen = undefined;
      for (const row of rows) {
        if (
          row.kind !== "file" ||
          row.source !== "local" ||
          !folderAssetPath(row.path, [])
        )
          continue;
        for (const label of [
          row.resourceUri,
          row.path,
          `${row.path} · ${row.source}`,
          `${row.projectName} / ${row.path} · ${row.source}`,
        ])
          options.set(label, options.has(label) ? null : row.resourceUri);
      }
    },
    click(values: unknown) {
      chosen = undefined;
      if (!Array.isArray(values) || values.length > 16) return;
      for (const value of values) {
        if (typeof value !== "string") return;
        const uri = options.get(value);
        if (!uri) continue;
        if (chosen) {
          chosen = undefined;
          return;
        }
        chosen = { uri, at: now() };
      }
    },
    take(uri: string) {
      const proof = chosen;
      chosen = undefined;
      return proof?.uri === uri && now() - proof.at <= 1500;
    },
  };
}
