import {
  relativeFilePath,
  selectFileTemplate,
} from "@work-system/protocol/projects";
import { z } from "zod";
import type { Session } from "../../feature";
import { pluginLocation } from "../plugins/location.ts";
import { localCommand } from "./client.ts";
import type { FileTypeChoice } from "./dev-file-types.ts";

// A macOS working copy generally folds both canonical Unicode and case.
export function pathTaken(paths: readonly string[], path: string) {
  const key = path.normalize("NFC").toLowerCase();
  return paths.some((p) => {
    const existing = p.normalize("NFC").toLowerCase();
    return existing === key || existing.startsWith(`${key}/`);
  });
}

export function templateChoices(types: readonly FileTypeChoice[]) {
  const groups = new Map<string, FileTypeChoice[]>();
  for (const type of types) {
    if (type.kind === "file" && !type.template) continue;
    const group = groups.get(type.extension);
    if (group) group.push(type);
    else groups.set(type.extension, [type]);
  }
  return [...groups].flatMap(([extension, group]) => {
    const chosen = selectFileTemplate(group, extension);
    return chosen ? [chosen] : [];
  });
}

export function templateForPath(
  types: readonly FileTypeChoice[],
  path: string,
) {
  const leaf = path.slice(path.lastIndexOf("/") + 1);
  const dot = leaf.lastIndexOf(".");
  if (dot < 1) return;
  return selectFileTemplate(types, leaf.slice(dot + 1).toLowerCase());
}

export async function createFromTemplate(
  session: Session,
  type: FileTypeChoice,
  options: {
    projectId: string;
    path: string;
    branch: string;
    head?: string | null;
    typed?: boolean;
    fromPlugin?: boolean;
    signal?: AbortSignal;
  },
) {
  const { projectId, path, branch, head, signal } = options;
  signal?.throwIfAborted();
  const parts = relativeFilePath.parse(path).split("/");
  const leaf = parts.pop() ?? "";
  const dot = leaf.lastIndexOf(".");
  if (dot < 1 || leaf.slice(dot + 1).toLowerCase() !== type.extension)
    throw Error("This file template is unavailable.");
  const created = z.object({ path: z.literal(path) }).parse(
    await localCommand(
      "local.customFile.create",
      {
        projectId,
        folder: parts.join("/"),
        name: leaf.slice(0, dot),
        extension: leaf.slice(dot + 1),
        kind: type.kind,
        pluginId: type.pluginId,
        releaseId: type.releaseId,
        source: type.dev ? "dev" : "installed",
        createParents: options.typed,
        useDefault: !options.fromPlugin && !type.dev,
        expectedBranch: branch,
        expectedHead: head,
        expectedMemberId: session.member.id,
        expectedWorkspaceId: session.workspace.id,
      },
      signal,
    ),
  );
  signal?.throwIfAborted();
  return created.path;
}

export function templateViewer(
  types: readonly FileTypeChoice[],
  template: FileTypeChoice,
) {
  if (template.kind === "folder") return template;
  return (
    types.find(
      (t) =>
        t.kind === "file" &&
        t.extension === template.extension &&
        t.explicitDefault,
    ) ?? template
  );
}

export function createdLocation(
  type: FileTypeChoice,
  projectId: string,
  path: string,
) {
  return pluginLocation(
    {
      source: type.dev ? "dev" : "installed",
      pluginId: type.pluginId,
      entrypoint: "file",
      projectId,
      fileSource: "local",
      filePath: path,
    },
    path.split("/").at(-1),
  );
}
