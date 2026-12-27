import type { CommandContext, Registry } from "../../registry.ts";
import type { FileScope } from "./bridge.ts";
import {
  fileProject,
  fileUri,
  parseFileUri,
  scopedTree,
  selectedPaths,
} from "./files.ts";
import { missing } from "./releases.ts";

type Source = "local" | "remote";
export async function readableFile(
  registry: Registry,
  ctx: CommandContext,
  view: FileScope,
  uri: string,
  source: Source,
  access: "resource" | "reference" = "resource",
) {
  const { input, t, fileTypes } = view;
  const dest = parseFileUri(uri);
  if (t.attachment || (dest.ref && input.ref !== dest.ref)) throw missing();
  const project = await fileProject(ctx, dest.identifier);
  const bound =
    t.file?.projectId === project.id &&
    (t.file.path === dest.path ||
      (input.folder === true && dest.path.startsWith(`${t.file.path}/`)));
  if (input.refOrigin?.kind === "local-head" && (!bound || source !== "local"))
    throw missing();
  if (
    (input.remoteFileEmbed ||
      ((input.referenceId || input.remoteFolderEmbed) && input.folder)) &&
    !bound
  )
    throw missing();
  // A desktop view of a pinned commit stays local and reads the device's Git (06 FS-03).
  const sameSource = (input.fileSource ?? "remote") === source;
  if (
    t.file &&
    access === "reference" &&
    (input.entrypoint === "preview" || !!input.ref) &&
    (project.id !== t.file.projectId || !sameSource)
  )
    throw missing();
  if (bound && !sameSource) throw missing();
  if (!(bound && sameSource)) {
    if (
      (input.ref || input.entrypoint === "preview") &&
      (access !== "reference" || !t.file)
    )
      throw missing();
    const selected = await selectedPaths(
      ctx,
      input.instanceId,
      project.id,
      source,
    );
    // A declared extension is enough to populate a folder editor's picker.
    // Its external assets still require an exact selection for this instance.
    if (
      t.file?.folder &&
      input.fileSource === "local" &&
      !("deviceSession" in input) &&
      input.entrypoint === "file" &&
      access === "resource" &&
      (!sameSource ||
        t.file.projectId !== project.id ||
        !selected.includes(dest.path))
    )
      throw missing();
    if (!selected.includes(dest.path)) {
      const regular = fileTypes.some(
        (t) =>
          t.kind === "file" &&
          dest.path.toLowerCase().endsWith(`.${t.extension}`),
      );
      if (!regular) {
        if (
          !fileTypes.some(
            (t) =>
              t.kind === "folder" &&
              dest.path
                .toLowerCase()
                .split("/")
                .some((p) => p.endsWith(`.${t.extension}`)),
          )
        )
          throw missing();
        const scope = await scopedTree(
          registry,
          ctx,
          project.id,
          fileTypes,
          input.ref && t.file ? { ...t.file, onlyLinked: false } : undefined,
        );
        if (!scope.paths.includes(dest.path) && !scope.allowed.has(dest.path))
          throw missing();
      }
    }
  }
  return {
    project,
    path: dest.path,
    resourceUri: fileUri(project.identifier, dest.path, input.ref),
    writable: !!(bound && t.file?.writable && sameSource),
  };
}

// A reference grants the host metadata and a separately checked child view.
// Raw reads continue to use the resource scope of the frame that requested them.
export async function readableReference(
  registry: Registry,
  ctx: CommandContext,
  view: FileScope & { parentScopes: FileScope[] },
  uri: string,
  source: Source,
) {
  for (const parent of view.parentScopes)
    await readableFile(registry, ctx, parent, uri, source, "reference");
  return readableFile(registry, ctx, view, uri, source, "reference");
}
