import {
  folderAssetPath,
  listedFileExtension,
} from "@work-system/protocol/plugins";
import { type CommandContext, isAgentActor } from "../../registry.ts";
import { requireProject } from "../projects/access.ts";
import type { FileScope } from "./bridge.ts";
import { forbidden, listActiveFileTypes } from "./releases.ts";

// Listing a regular asset is a metadata query. The host still has to select
// an exact file, and this policy is checked again on each sibling read.
export async function folderAssetScope(
  ctx: CommandContext,
  scope: FileScope & { activeReleaseId?: string },
  assetPath?: string,
) {
  const { input, t, fileTypes } = scope;
  const file = t.file;
  if (
    !file?.folder ||
    !file.writable ||
    isAgentActor(ctx.actor) ||
    "deviceSession" in input ||
    !input.originSession ||
    !input.instanceId ||
    input.releaseId !== scope.activeReleaseId ||
    input.entrypoint !== "file" ||
    input.fileSource !== "local" ||
    input.ref ||
    input.refOrigin ||
    input.referenceId ||
    input.remoteFileEmbed ||
    input.remoteFolderEmbed ||
    input.ancestors?.length ||
    input.projectId !== file.projectId ||
    input.filePath !== file.path
  )
    throw forbidden();
  const declaration = fileTypes.find(
    (type) =>
      type.kind === "folder" &&
      type.extension === listedFileExtension(file.path),
  );
  if (!declaration?.required.length) throw forbidden();
  const project = await requireProject(ctx, file.projectId, true);
  const extensions = [
    ...new Set(
      (await listActiveFileTypes(ctx))
        .filter((type) => type.kind === "folder")
        .map((type) => type.extension),
    ),
  ].sort();
  if (
    !extensions.includes(declaration.extension) ||
    (assetPath && !folderAssetPath(assetPath, extensions))
  )
    throw forbidden();
  return {
    uri: file.resourceUri,
    path: file.path,
    projectId: project.id,
    repository: project.repository,
    required: declaration.required,
    extensions,
  };
}
