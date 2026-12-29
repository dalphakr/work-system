import {
  fileFragmentPosition,
  fileReference,
  resolveFile,
  resolveWikiFile,
} from "@work-system/markdown/syntax";
import {
  pluginCommands as c,
  type pluginOpenResult,
} from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import type { z } from "zod";
import { CommandError, callCommand } from "../../api.ts";
import type { ScreenLocation } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { fileLoc } from "../local/file-navigation.ts";
import { resolveDefaultFileViews } from "./default-views.ts";
import type { DocumentLink, DocumentReference } from "./document-reference.ts";
import type { FileResource } from "./entries.ts";
import { iPadCatalog } from "./ipad-gateway.ts";
import {
  classify,
  fileMetadataTarget,
  localLinkMetadata,
} from "./link-metadata.ts";
import { pluginLocation } from "./location.ts";

type File = z.output<typeof pluginOpenResult>["hostContext"]["file"];
export type ReferenceDestination =
  | { location: ScreenLocation; resource?: FileResource }
  | { external: URL };
function missing(): never {
  throw new CommandError("not_found", "Reference unavailable.", 404);
}
export function filePosition(raw: string) {
  const anchor = raw.match(/#([^|\]]+)/)?.[1] ?? "";
  const lines = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(anchor);
  const page = /^page=([1-9]\d*)$/.exec(anchor);
  return lines
    ? { lines: { start: Number(lines[1]), end: Number(lines[2] ?? lines[1]) } }
    : page
      ? { page: Number(page[1]) }
      : anchor.startsWith("^")
        ? { block: anchor.slice(1) }
        : anchor
          ? { heading: anchor }
          : {};
}
type ProjectFile = Extract<NonNullable<File>, { path: string }>;

export function documentLinkAddress(raw: string) {
  const wiki = /^\[\[([^[\]\n|]+)\]\]$/u.exec(raw);
  const address = wiki?.[1] ?? raw;
  const file = fileReference(address);
  return file && { wiki: !!wiki, address, file };
}

export class MissingWikiName extends CommandError {
  readonly fileName: string;
  constructor(fileName: string) {
    super("not_found", "Reference unavailable.", 404);
    this.fileName = fileName;
  }
}

// Called only after the supplier confirmed the current parent declaration.
export function documentLinkDestination(
  address: NonNullable<ReturnType<typeof documentLinkAddress>>,
  link: DocumentLink,
  project: ProjectFile,
  local: boolean,
): Extract<ReferenceDestination, { location: ScreenLocation }> {
  const context = { documentPath: project.path };
  const path = link.found
    ? link.filePath
    : (address.wiki
        ? resolveWikiFile(address.address, context)
        : resolveFile(address.address, context)
      )?.path;
  if (!path && address.wiki && !address.file.path.includes("/"))
    throw new MissingWikiName(address.file.path);
  if (!path || !relativeFilePath.safeParse(path).success) return missing();
  const { line, endLine, heading, block, page } = {
    ...address.file,
    ...fileFragmentPosition(address.address, path),
  };
  const { projectId, ref, refOrigin } = project;
  const location = fileLoc(projectId, path, {
    ref,
    refOrigin,
    line,
    endLine,
    heading,
    block,
    page,
  });
  if (!link.found) return { location };
  return {
    location: { ...location, title: link.name },
    resource: {
      projectId,
      filePath: path,
      fileSource: local ? "local" : "remote",
      ref,
      refOrigin,
      kind: link.kind,
      heading,
      block,
      page,
      ...(line && { lines: { start: line, end: endLine ?? line } }),
    },
  };
}

export async function referenceDestination(
  raw: string,
  file: File,
  local: boolean,
  viewId: string,
  origin: string,
  signal: AbortSignal,
  lookup: typeof callCommand = callCommand,
  declared?: DocumentReference,
): Promise<ReferenceDestination> {
  if (!file) return missing();
  const project = "path" in file ? file : undefined;
  if (declared && (!local || !project)) return missing();
  const target = declared
    ? { kind: "file" as const, id: declared.uri }
    : (classify(raw, origin) ?? fileMetadataTarget(raw, project, false));
  if (
    isIPad() &&
    !("found" in target) &&
    target.kind === "app" &&
    !(await iPadCatalog(signal)).some((item) => item.id === target.id)
  )
    return missing();
  if ("found" in target) {
    if (!target.found || target.kind !== "link") return missing();
    // Even external navigation needs a live, readable parent grant.
    const status = await lookup(c.viewStatus, { viewId }, signal);
    if (status.state !== "active") return missing();
    return { external: new URL(raw, origin) };
  }
  let name: string;
  if (declared && local && project) {
    name = declared.name;
  } else if (local && !project?.ref && target.kind === "file") {
    if (!project) return missing();
    const found = await localLinkMetadata(
      viewId,
      target.id,
      project.projectId,
      signal,
    );
    if (!found.found) return missing();
    name = found.name;
  } else {
    const { items } = await lookup(
      c.resolveLinks,
      { viewId, targets: [target] },
      signal,
    );
    const found = items[0];
    if (!found?.found) return missing();
    name = found.name;
  }
  signal.throwIfAborted();
  const title = name;
  if (target.kind === "thread")
    return { location: { kind: "thread", id: target.id, title } };
  if (target.kind === "app")
    return {
      location: {
        kind: "plugin-details",
        id: JSON.stringify(["installed", target.id]),
        title: `${name} details`,
      },
    };
  const position = filePosition(raw);
  if (target.kind === "attachment") {
    const resource = { attachmentId: target.id, name, ...position };
    return {
      resource,
      location: {
        kind: "file",
        id: JSON.stringify({ attachmentId: target.id }),
        title,
      },
    };
  }
  if (target.kind !== "file" || !project) return missing();
  const uri = new URL(target.id),
    parent = new URL(project.resourceUri);
  if (uri.host !== parent.host || uri.search !== parent.search)
    return missing();
  const path = uri.pathname
    .slice(1)
    .split("/")
    .map(decodeURIComponent)
    .join("/");
  const resource: FileResource = {
    ...position,
    projectId: project.projectId,
    filePath: path,
    fileSource: local ? "local" : "remote",
    ref: project.ref,
    refOrigin: project.refOrigin,
    kind: declared?.kind ?? "file",
  };
  const fallback = fileLoc(project.projectId, path, {
    ...position,
    ref: project.ref,
    refOrigin: project.refOrigin,
    line: position.lines?.start,
    endLine: position.lines?.end,
  });
  return { resource, location: { ...fallback, title } };
}

export async function referenceLocation(
  destination: Extract<ReferenceDestination, { location: ScreenLocation }>,
  signal: AbortSignal,
) {
  if (!destination.resource) return destination.location;
  const views = await resolveDefaultFileViews(destination.resource, signal);
  signal.throwIfAborted();
  return views
    ? pluginLocation(views.file, destination.location.title)
    : destination.location;
}
