import { pluginCommands } from "@work-system/protocol/plugins";
import { projectFileTypesCommand } from "@work-system/protocol/projects";
import { CommandError, callCommand, refusedInput } from "../../api.ts";
import { type FileResource, fileTargets, pluginFileViews } from "./entries.ts";
import type { PluginTarget } from "./location.ts";

export interface DefaultFileViews {
  releaseId: string;
  device?: boolean;
  displayName?: string;
  file: PluginTarget;
  preview?: PluginTarget;
  previewHeader?: boolean;
}

/** Only an opened File requests contents. Preview and menu callers remain selection-only. */
export async function resolveAttachmentOpening(
  resource: Extract<FileResource, { attachmentId: string }>,
  signal: AbortSignal,
) {
  const { attachmentId } = resource;
  const command = pluginCommands.resolveAttachment;
  try {
    const { viewer, opening } = await callCommand(
      command,
      { attachmentId, includeSmallText: true },
      signal,
    );
    signal.throwIfAborted();
    return viewer
      ? { view: fileTargets(viewer.pluginId, resource, !!viewer.preview).file }
      : {
          view: null,
          opening: opening?.file.id === attachmentId ? opening : undefined,
        };
  } catch (error) {
    signal.throwIfAborted();
    if (
      !(
        error instanceof CommandError &&
        error.code === "invalid_input" &&
        /unrecognized key[^\n]*includeSmallText/i.test(refusedInput(error))
      )
    )
      throw error;
    return {
      view: (await resolveDefaultFileViews(resource, signal))?.file ?? null,
    };
  }
}

/** Resolve when opening a new file instance. An already open frame owns its selection. */
export async function resolveDefaultFileViews(
  resource: FileResource,
  signal?: AbortSignal,
  parentViewId?: string,
): Promise<DefaultFileViews | null> {
  if (
    "attachmentId" in resource ||
    resource.ref ||
    resource.fileSource === "remote"
  ) {
    const { viewer } =
      "attachmentId" in resource
        ? await callCommand(
            pluginCommands.resolveAttachment,
            { attachmentId: resource.attachmentId },
            signal,
          )
        : await callCommand(
            pluginCommands.resolveProjectFile,
            {
              projectId: resource.projectId,
              filePath: resource.filePath,
              kind: resource.kind,
              ref: resource.ref,
              refOrigin: resource.refOrigin,
              parentViewId,
            },
            signal,
          );
    if (!viewer) return null;
    return {
      releaseId: viewer.releaseId,
      ...fileTargets(viewer.pluginId, resource, !!viewer.preview),
      ...(viewer.preview ? { previewHeader: viewer.preview.header } : {}),
    };
  }
  const { types } = await callCommand(
    projectFileTypesCommand,
    { projectId: resource.projectId },
    signal,
  );
  const extension = /\.([a-z0-9]+)$/i
    .exec(resource.filePath)?.[1]
    ?.toLowerCase();
  const selected = types.find(
    (row) =>
      row.isDefault &&
      row.kind === resource.kind &&
      row.extension === extension,
  );
  if (!selected) return null;
  const item = await callCommand(
    pluginCommands.get,
    { pluginId: selected.pluginId },
    signal,
  );
  const views = pluginFileViews(item, resource);
  if (!views) return null;
  const preview = item.entrypoints.find(
    (entry) =>
      entry.type === "preview" &&
      entry.extensions.some(
        (ext) => ext.replace(/^\./, "").toLowerCase() === extension,
      ),
  );
  return {
    releaseId: item.activeReleaseId,
    displayName: item.displayName,
    device: item.runOn === "device",
    ...views,
    ...(views.preview ? { previewHeader: preview?.header ?? true } : {}),
  };
}
