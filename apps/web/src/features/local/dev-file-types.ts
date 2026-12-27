import { pluginCommands, type pluginItem } from "@work-system/protocol/plugins";
import type { ProjectFileType } from "@work-system/protocol/projects";
import type { z } from "zod";
import { callCommand } from "../../api.ts";
import { editorSession, recentCatalog } from "../plugins/editor-session.ts";
import { fileSurfaces } from "../plugins/entries.ts";
import { projectTypes } from "../plugins/file-handlers.ts";
import { hasLocalRuntime, localCommand } from "./client.ts";

type Item = z.output<typeof pluginItem>;
export type FileTypeChoice = ProjectFileType & { dev?: Item };

export async function devicePlugins(member?: string, refresh?: AbortSignal) {
  if (!hasLocalRuntime()) return [];
  const session = editorSession(member);
  const read = async (signal?: AbortSignal) => {
    const input = session
      ? {
          expectedMemberId: session.member,
          expectedWorkspaceId: session.workspace,
          recheck: true,
        }
      : member
        ? { expectedMemberId: member }
        : {};
    return pluginCommands.list.output.parse(
      await localCommand("local.plugin.listDev", input, signal),
    ).plugins;
  };
  // Prefer the live 500 ms catalog poll. If no observer is mounted, share
  // the fallback read for at most one poll interval.
  const plugins = refresh
    ? await read(refresh)
    : session
      ? (recentCatalog(session, "dev") ??
        (await session.client.fetchQuery<Item[]>({
          queryKey: [
            "plugins",
            session.workspace,
            session.member,
            "dev",
            "file-handlers",
            session.origin,
          ],
          queryFn: ({ signal }) => read(signal),
          staleTime: 500,
        })))
      : await read();
  session?.signal.throwIfAborted();
  return plugins.filter(
    (p) => p.status === "enabled" && (!session || p.addedBy === session.member),
  );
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
          !row.explicitDefault &&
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
        template: type.template,
        preferred: type.preferred,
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
  refresh = false,
) {
  const current = editorSession(member);
  const [{ types }, dev] = await Promise.all([
    projectTypes(projectId, signal, member, refresh),
    devicePlugins(member, refresh ? signal : undefined),
  ]);
  signal?.throwIfAborted();
  current?.signal.throwIfAborted();
  if (!dev.length) return { types: mergeFileTypes(types, [], new Set()) };
  const overlap = types.some((t) => dev.some((d) => d.name === t.pluginName));
  const official = overlap
    ? (
        (current && recentCatalog(current, "installed")) ??
        (await callCommand(pluginCommands.list, {}, signal)).plugins
      )
        .filter((p) => p.builtIn)
        .map((p) => p.id)
    : [];
  current?.signal.throwIfAborted();
  signal?.throwIfAborted();
  return { types: mergeFileTypes(types, dev, new Set(official)) };
}
