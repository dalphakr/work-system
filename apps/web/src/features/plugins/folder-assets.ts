import {
  folderAssetPath,
  type pluginFileItem,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError } from "../../api.ts";
import { localCommand } from "../local/client.ts";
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

// A choice belongs to the most recently requested list. Starting another
// request invalidates both the previous rows and any unused activation.
export function folderAssetPicker(now: () => number) {
  let revision = 0;
  const labels = new Map<string, string | null>();
  const duplicates = new Set<string>();
  let chosen: { uri: string; at: number } | undefined;
  return {
    begin() {
      const current = ++revision;
      labels.clear();
      duplicates.clear();
      chosen = undefined;
      return (rows: z.output<typeof pluginFileItem>[]) => {
        if (current !== revision) return;
        const seen = new Set<string>();
        for (const row of rows) {
          if (
            row.kind !== "file" ||
            row.source !== "local" ||
            !folderAssetPath(row.path, [])
          )
            continue;
          const { resourceUri, path, source, projectName } = row;
          if (seen.has(resourceUri)) duplicates.add(resourceUri);
          seen.add(resourceUri);
          for (const label of [
            path,
            `${path} · ${source}`,
            `${projectName} / ${path} · ${source}`,
            resourceUri,
          ]) {
            // One presentation can also be another row's literal path.
            labels.set(label, labels.has(label) ? null : resourceUri);
          }
        }
      };
    },
    click(uri: unknown, label?: unknown) {
      chosen =
        typeof uri === "string" &&
        typeof label === "string" &&
        !duplicates.has(uri) &&
        labels.get(label) === uri
          ? { uri, at: now() }
          : undefined;
    },
    take(uri: string) {
      const proof = chosen;
      chosen = undefined;
      return proof?.uri === uri && now() - proof.at <= 1500;
    },
  };
}

// Only the host can supply these candidates. Recheck at confirmation too,
// since a row can become ignored or linked while the picker is open.
export async function eligibleFolderAssets(
  view: PluginView,
  uris: string[],
  signal: AbortSignal,
) {
  const file = view.hostContext.file;
  if (
    !file ||
    file.attachment ||
    file.kind !== "folder" ||
    file.ref ||
    !file.writable
  )
    throw new CommandError("forbidden", "Open the local folder document.", 403);
  const visible = new Set<string>();
  for (let offset = 0; offset < uris.length; offset += 64) {
    const batch = uris.slice(offset, offset + 64);
    const reply = z.strictObject({ uris: z.array(z.string()) }).parse(
      await localCommand(
        "local.plugin.filterFolderAssets",
        {
          viewId: view.hostViewId ?? view.viewId,
          uri: file.resourceUri,
          expectedMemberId: view.hostContext.member.id,
          expectedWorkspaceId: view.hostContext.workspace.id,
          uris: batch,
        },
        signal,
      ),
    );
    for (const uri of reply.uris) if (batch.includes(uri)) visible.add(uri);
  }
  signal.throwIfAborted();
  return visible;
}

export async function confirmFolderAssets(
  view: PluginView,
  uris: string[],
  signal: AbortSignal,
) {
  const visible = await eligibleFolderAssets(view, uris, signal);
  if (uris.some((uri) => !visible.has(uri)))
    throw new CommandError(
      "not_found",
      "The selected file is no longer available.",
      404,
    );
}
