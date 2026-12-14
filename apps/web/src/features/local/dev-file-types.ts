import { pluginCommands, type pluginItem } from "@work-system/protocol/plugins";
import {
  type ProjectFileType,
  projectFileTypesCommand,
} from "@work-system/protocol/projects";
import type { z } from "zod";
import { callCommand } from "../../api.ts";
import { fileSurfaces } from "../plugins/entries.ts";
import { hasLocalRuntime, localCommand } from "./client.ts";

type Item = z.output<typeof pluginItem>;
export type FileTypeChoice = ProjectFileType & { dev?: Item };

export async function devicePlugins(member?: string) {
  if (!hasLocalRuntime()) return [];
  return pluginCommands.list.output
    .parse(
      await localCommand(
        "local.plugin.listDev",
        member ? { expectedMemberId: member } : {},
      ),
    )
    .plugins.filter((p) => p.status === "enabled");
}

// Device overrides change the initial choice in this client. Keep installed
// IDs addressable for an already open Global, an explicit choice, or a link.
export function mergeFileTypes(
  installed: readonly ProjectFileType[],
  dev: readonly Item[],
  official: ReadonlySet<string>,
): FileTypeChoice[] {
  const merged: FileTypeChoice[] = installed.map((row) => ({ ...row }));
  for (const item of dev) {
    for (const type of item.fileTypes) {
      if (!fileSurfaces(item, `file.${type.extension}`, type.kind, "dev").file)
        continue;
      const matches = merged.filter(
        (row) => row.kind === type.kind && row.extension === type.extension,
      );
      const same = matches.find(
        (row) =>
          !row.dev &&
          row.pluginName === item.name &&
          !official.has(row.pluginId),
      );
      const isDefault = same?.isDefault || !matches.some((t) => t.isDefault);
      if (same) same.isDefault = false;
      merged.push({
        pluginId: item.id,
        pluginName: item.name,
        pluginDisplayName: item.displayName,
        releaseId: item.activeReleaseId,
        extension: type.extension,
        kind: type.kind,
        name: type.name,
        required: type.required,
        isDefault,
        dev: item,
      });
    }
  }
  return merged;
}

export async function readFileTypes(
  projectId: string,
  signal?: AbortSignal,
  member?: string,
) {
  const [{ types }, dev] = await Promise.all([
    callCommand(projectFileTypesCommand, { projectId }, signal),
    devicePlugins(member),
  ]);
  signal?.throwIfAborted();
  if (!dev.length) return { types: mergeFileTypes(types, [], new Set()) };
  const overlap = types.some((t) => dev.some((d) => d.name === t.pluginName));
  const official = overlap
    ? (await callCommand(pluginCommands.list, {}, signal)).plugins
        .filter((p) => p.builtIn)
        .map((p) => p.id)
    : [];
  return { types: mergeFileTypes(types, dev, new Set(official)) };
}
