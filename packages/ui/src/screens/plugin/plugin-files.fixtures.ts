import { fileNameOf } from "@work-system/ui/patterns/files/file-format";
import type { ProjectFilesProject } from "@work-system/ui/patterns/files/project-switcher";
import type { PluginFileSource, PluginListFile } from "./plugin-files-screen";

export function createPluginListFile(
  {
    id: projectId,
    key: projectIdentifier,
    name: projectName,
    source,
  }: ProjectFilesProject,
  path: string,
  modifiedAt: string,
  thumbnail?: PluginListFile["thumbnail"],
): PluginListFile {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  return {
    projectId,
    projectIdentifier,
    projectName,
    path,
    name: fileNameOf(path),
    kind: "file",
    source,
    resourceUri: `ws-file://${projectIdentifier}/${encodedPath}`,
    location: { type: "file", projectId, path, source },
    modifiedAt,
    thumbnail,
  };
}

export function createProjectSourceGrant(
  project: ProjectFilesProject,
  signal = new AbortController().signal,
): PluginFileSource {
  return { projectId: project.id, source: project.source, signal };
}
