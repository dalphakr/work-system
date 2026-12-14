import {
  matchingProjectFileTypes,
  pluginCommands,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { callCommand } from "../../api.ts";
import type { ScreenLocation } from "../../feature";
import { resolveDefaultFileViews } from "../plugins/default-views.ts";
import { type FileResource, pluginFileViews } from "../plugins/entries.ts";
import { decodePlugin, pluginLocation } from "../plugins/location.ts";
import { LocalCommandError, localCommand } from "./client.ts";
import { type FileTypeChoice, readFileTypes } from "./dev-file-types.ts";
import type { FilePosition } from "./file-navigation.ts";

export const fileName = (r: FileResource) =>
  "name" in r ? r.name : (r.filePath.split("/").at(-1) ?? r.filePath);
export function selectedBuiltin(
  location: ScreenLocation,
  choice: "builtin" | "retry",
) {
  return {
    ...location,
    id: JSON.stringify({
      ...JSON.parse(location.id ?? "{}"),
      fileViewer: choice,
    }),
  };
}
export function fileViewer(location: ScreenLocation) {
  try {
    const choice = JSON.parse(location.id ?? "{}").fileViewer;
    return choice === "builtin" || choice === "retry" ? choice : undefined;
  } catch {
    return undefined;
  }
}
export function eligibleViews(
  resource: Extract<FileResource, { projectId: string }>,
  types: readonly FileTypeChoice[],
  paths: readonly string[],
) {
  return matchingProjectFileTypes(
    types.map((type) => ({ ...type, required: [...type.required] })),
    resource.filePath,
    resource.kind,
    paths,
  );
}
export function currentFilePlugin(
  resource: Extract<FileResource, { projectId: string }>,
  location?: ScreenLocation,
) {
  const current = location && decodePlugin(location);
  if (
    current?.entrypoint !== "file" ||
    current.projectId !== resource.projectId ||
    current.filePath !== resource.filePath ||
    current.ref !== resource.ref ||
    (current.fileSource ?? "remote") !== resource.fileSource ||
    current.refOrigin?.kind !== resource.refOrigin?.kind
  )
    return;
  if (
    current.refOrigin?.kind === "pull" &&
    resource.refOrigin?.kind === "pull" &&
    current.refOrigin.pullId !== resource.refOrigin.pullId
  )
    return;
  return current.pluginId;
}
// Codes of local.files.info for a path or commit that a pinned read can't find.
const missingAtCommit = new Set(["not_found", "commit_unavailable"]);
const pinnedInfo = z.object({ regular: z.boolean() });
// 06 FS-16, 07 CF-01: the view of a pinned commit is decided by that commit's
// tree. A device with a linked folder reads it from its own Git (06 FS-03), so
// a file that isn't in the working tree still finds its view.
async function pinnedTree(
  resource: Extract<FileResource, { projectId: string }>,
  types: readonly FileTypeChoice[],
) {
  const regular = (path: string) =>
    localCommand("local.files.info", {
      projectId: resource.projectId,
      path,
      ref: resource.ref,
    }).then(
      (info) => pinnedInfo.parse(info).regular,
      (e: unknown) => {
        if (e instanceof LocalCommandError && missingAtCommit.has(e.code))
          return undefined;
        throw e;
      },
    );
  const { filePath } = resource;
  const entry = await regular(filePath);
  if (entry === undefined) return { resource, paths: [] };
  if (entry)
    return {
      resource: { ...resource, kind: "file" as const },
      paths: [filePath],
    };
  const children = new Set(
    types
      .filter(
        (type) =>
          type.kind === "folder" &&
          filePath.toLowerCase().endsWith(`.${type.extension}`),
      )
      .flatMap((type) => type.required.map((child) => `${filePath}/${child}`)),
  );
  const present = await Promise.all(
    [...children].map(async (child) => ((await regular(child)) ? [child] : [])),
  );
  return {
    resource: { ...resource, kind: "folder" as const },
    // Git lists the path as an entry other than a regular file. The trailing
    // slash records it as the folder itself.
    paths: [`${filePath}/`, ...present.flat()],
  };
}
export async function chooseFile(
  resource: FileResource,
  signal?: AbortSignal,
  paths?: readonly string[],
  memberId?: string,
) {
  if (
    "attachmentId" in resource ||
    (!paths && resource.fileSource === "remote")
  )
    return (await resolveDefaultFileViews(resource, signal))?.file ?? null;
  const pinned = !!resource.ref && resource.fileSource === "local";
  if (!pinned && !paths) return null;
  const { types } = await readFileTypes(resource.projectId, signal, memberId);
  const observed = pinned
    ? await pinnedTree(resource, types)
    : { resource, paths: paths ?? [] };
  signal?.throwIfAborted();
  const eligible = eligibleViews(observed.resource, types, observed.paths);
  const choice = eligible.find((t) => t.isDefault) ?? eligible[0];
  if (!choice) return null;
  const item =
    choice.dev ??
    (await callCommand(
      pluginCommands.get,
      { pluginId: choice.pluginId },
      signal,
    ));
  const views = pluginFileViews(
    item,
    observed.resource,
    choice.dev ? "dev" : "installed",
  );
  if (!views) throw Error("This file view is unavailable.");
  return views.file;
}
export async function newFileLocation(
  resource: FileResource,
  fallback: ScreenLocation,
  signal?: AbortSignal,
  paths?: readonly string[],
  memberId?: string,
) {
  try {
    const view = await chooseFile(resource, signal, paths, memberId);
    signal?.throwIfAborted();
    return view
      ? pluginLocation(view, fileName(resource))
      : selectedBuiltin(fallback, "builtin");
  } catch (e) {
    if (signal?.aborted) throw e;
    return selectedBuiltin(fallback, "retry");
  }
}
export function projectResource(
  projectId: string,
  path: string,
  local: boolean,
  position: FilePosition = {},
  kind: "file" | "folder" = "file",
): Extract<FileResource, { projectId: string }> {
  return {
    projectId,
    filePath: path,
    kind,
    // 06 FS-03: a linked folder also serves pinned commits from its own Git.
    fileSource: local ? "local" : "remote",
    ref: position.ref,
    ...(position.ref &&
      position.refOrigin && { refOrigin: position.refOrigin }),
    page: position.page,
    ...(position.heading && { heading: position.heading }),
    ...(position.block && { block: position.block }),
    ...(position.line
      ? {
          lines: {
            start: position.line,
            end: position.endLine ?? position.line,
          },
        }
      : {}),
  };
}
