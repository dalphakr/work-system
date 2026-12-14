import {
  pluginCommitSha,
  pluginRefOrigin,
} from "@work-system/protocol/plugins";
import {
  projectCommands,
  projectIdentifier,
  relativeFilePath,
} from "@work-system/protocol/projects";
import { z } from "zod";
import { callCommand } from "./api.ts";
import type { ScreenLocation } from "./feature";
import { fileLoc } from "./features/local/file-navigation.ts";
import { withFileOrigin } from "./pinned-file.ts";
import { workspaceOrigin } from "./registered-workspaces.ts";

const positive = z.number().int().positive();
const fileAddress = z.object({
  projectId: z.string().min(1),
  path: relativeFilePath,
  ref: pluginCommitSha.optional(),
  refOrigin: pluginRefOrigin.optional(),
  line: positive.optional(),
  endLine: positive.optional(),
  page: positive.optional(),
});

const changeAddress = z.object({
  projectId: z.uuid().optional(),
  threadId: z.uuid().optional(),
  runId: z.never().optional(),
  answerId: z.never().optional(),
  path: relativeFilePath.optional(),
  paths: z.array(relativeFilePath).optional(),
});

/**
 * The compare tab of a changed file (07 CF-21): Before at `base`, After at
 * `head` or the working copy. `basePath` is Before's original path of a
 * Renamed file, and `pullId` binds a PR's head commit to that PR. `view` is
 * the File chosen with Open with for both sides. It stays with the frame and
 * is left out of the link.
 */
const compareAddress = z
  .strictObject({
    projectId: z.string().min(1),
    path: relativeFilePath,
    base: pluginCommitSha,
    head: z.union([pluginCommitSha, z.literal("working")]),
    basePath: relativeFilePath.optional(),
    pullId: z.string().min(1).max(180).optional(),
    view: z
      .strictObject({
        pluginId: z.string().min(1),
        source: z.enum(["dev", "installed"]),
      })
      .optional(),
  })
  .refine((address) => !(address.pullId && address.head === "working"));
export type FileCompareAddress = z.output<typeof compareAddress>;

export function fileCompareLocation(
  address: FileCompareAddress,
): ScreenLocation {
  const parsed = compareAddress.parse(address);
  return {
    kind: "fileCompare",
    id: JSON.stringify(parsed),
    title: parsed.path.split("/").at(-1),
  };
}

export function fileCompareAddressOf(location: ScreenLocation) {
  if (location.kind !== "fileCompare" || !location.id) return;
  try {
    return compareAddress.safeParse(JSON.parse(location.id)).data;
  } catch {
    return;
  }
}

export function isRunChangesLink(location: ScreenLocation) {
  if (location.kind !== "project-change-diff" || !location.id) return false;
  try {
    return z
      .object({ threadId: z.uuid(), runId: z.uuid(), answerId: z.uuid() })
      .strict()
      .safeParse(JSON.parse(location.id)).success;
  } catch {
    return false;
  }
}

export function localChangeAddressOf(location: ScreenLocation) {
  if (location.kind !== "project-change-diff" || !location.id) return;
  try {
    const change = changeAddress.parse(JSON.parse(location.id));
    const path =
      change.path ?? (change.paths?.length === 1 ? change.paths[0] : undefined);
    if (path && (change.projectId || change.threadId))
      return { projectId: change.projectId, threadId: change.threadId, path };
  } catch {}
}

export function fileAddressOf(location: ScreenLocation) {
  if (
    (location.kind !== "file" && location.kind !== "fileComments") ||
    !location.id
  )
    return;
  try {
    return fileAddress.safeParse(JSON.parse(location.id)).data;
  } catch {
    return;
  }
}

// FV-08: a shared commit link carries no device binding. Only a reload
// of the same focused address can reuse the saved, device-checked HEAD.
export function reloadsLocalHead(
  saved: ScreenLocation,
  requested: ScreenLocation,
) {
  if (saved.kind !== "file" || requested.kind !== "file") return false;
  const previous = fileAddressOf(saved);
  if (!previous?.ref || previous.refOrigin?.kind !== "local-head") return false;
  const target = fileAddressOf(requested);
  return (
    target?.refOrigin?.kind === "project" &&
    target.projectId === previous.projectId &&
    target.path === previous.path &&
    target.ref === previous.ref &&
    target.line === previous.line &&
    target.endLine === previous.endLine &&
    target.page === previous.page
  );
}

export function fileUrl(
  location: ScreenLocation,
  identifier: string,
  origin = workspaceOrigin(),
) {
  const change = localChangeAddressOf(location);
  if (change) {
    const path = change.path.split("/").map(encodeURIComponent).join("/");
    const url = new URL(
      `/projects/${encodeURIComponent(identifier)}/local-changes/${path}`,
      origin,
    );
    if (change.threadId) url.searchParams.set("threadId", change.threadId);
    return url;
  }
  const compare = fileCompareAddressOf(location);
  if (compare) {
    const path = compare.path.split("/").map(encodeURIComponent).join("/");
    const url = new URL(
      `/projects/${encodeURIComponent(identifier)}/compare/${path}`,
      origin,
    );
    url.searchParams.set("base", compare.base);
    url.searchParams.set("head", compare.head);
    if (compare.basePath) url.searchParams.set("basePath", compare.basePath);
    if (compare.pullId) url.searchParams.set("pullId", compare.pullId);
    return url;
  }
  const address = fileAddressOf(location);
  if (!address) return;
  const comments = location.kind === "fileComments";
  const path = address.path.split("/").map(encodeURIComponent).join("/");
  const url = new URL(
    `/projects/${encodeURIComponent(identifier)}/${comments ? "comments" : "files"}/${path}`,
    origin,
  );
  if (comments) return url;
  if (address.ref) {
    // Preserve the legacy PR-only interpretation until the server identifies its pull.
    if (!address.refOrigin) return;
    url.searchParams.set("ref", address.ref);
    if (address.refOrigin.kind === "pull")
      url.searchParams.set("pullId", address.refOrigin.pullId);
  }
  if (address.page) url.hash = `page=${address.page}`;
  else if (address.line) {
    url.hash =
      `L${address.line}` +
      (address.endLine && address.endLine > address.line
        ? `-L${address.endLine}`
        : "");
  }
  return url;
}

function parseProjectFileLink(url: URL) {
  const match =
    /^\/projects\/([^/]+)\/(files|comments|local-changes|compare)\/(.*)$/.exec(
      url.pathname,
    );
  if (!match) return;
  const [, key = "", section, encoded = ""] = match;
  const identifier = projectIdentifier.parse(decodeURIComponent(key));
  const parts = encoded.split("/").map(decodeURIComponent);
  if (parts.some((part) => part.includes("/")))
    throw new Error("Invalid file path.");
  if (section === "local-changes") {
    const keys = [...url.searchParams.keys()];
    if (url.hash || keys.length > 1 || keys.some((key) => key !== "threadId"))
      throw Error("Invalid local change address.");
    const threadId = url.searchParams.has("threadId")
      ? z.uuid().parse(url.searchParams.get("threadId"))
      : undefined;
    return {
      identifier,
      change: { path: relativeFilePath.parse(parts.join("/")), threadId },
    };
  }
  if (section === "compare") {
    const keys = [...url.searchParams.keys()];
    if (
      url.hash ||
      new Set(keys).size !== keys.length ||
      keys.some((key) => !["base", "head", "basePath", "pullId"].includes(key))
    )
      throw Error("Invalid compare address.");
    const query = (key: string) => url.searchParams.get(key) ?? undefined;
    return {
      identifier,
      compare: {
        path: parts.join("/"),
        base: query("base"),
        head: query("head"),
        basePath: query("basePath"),
        pullId: query("pullId"),
      },
    };
  }
  const comments = section === "comments";
  const line = /^#L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(url.hash);
  const page = /^#page=([1-9]\d*)$/.exec(url.hash);
  if (url.hash && !line && !page) throw new Error("Invalid file position.");
  const ref = url.searchParams.get("ref");
  const pullId = url.searchParams.get("pullId");
  if (pullId !== null && (!ref || comments))
    throw Error("Invalid file origin.");
  const address = fileAddress.parse({
    projectId: identifier,
    path: parts.join("/"),
    line: line?.[1] && Number(line[1]),
    endLine: line?.[2] && Number(line[2]),
    page: page?.[1] && Number(page[1]),
    ref: ref ?? undefined,
    refOrigin: ref
      ? pullId === null
        ? { kind: "project" }
        : { kind: "pull", pullId }
      : undefined,
  });
  if (address.line && address.endLine && address.endLine < address.line)
    throw new Error("Invalid line range.");
  return { identifier, comments, address };
}

// File mentions accept document URLs. A local change and a compare tab are separate screens.
export function parseFileLink(url: URL) {
  const parsed = parseProjectFileLink(url);
  if (parsed && !parsed.change && !parsed.compare) return parsed;
}

export async function resolveFileLink(url: URL, signal: AbortSignal) {
  const parsed = parseProjectFileLink(url);
  if (!parsed) return;
  const { identifier } = parsed;
  for (const archived of [false, true]) {
    const { projects } = await callCommand(
      projectCommands.browse,
      { archived },
      signal,
    );
    const project = projects.find((p) => p.identifier === identifier);
    if (project) {
      if (parsed.change) {
        const { path, threadId } = parsed.change;
        return {
          location: {
            kind: "project-change-diff",
            id: JSON.stringify({ projectId: project.id, threadId, path }),
          },
          projectId: project.id,
          identifier,
        };
      }
      if (parsed.compare)
        return {
          location: fileCompareLocation(
            compareAddress.parse({ ...parsed.compare, projectId: project.id }),
          ),
          projectId: project.id,
          identifier,
        };
      const { comments, address } = parsed;
      const location = comments
        ? {
            kind: "fileComments",
            id: JSON.stringify({ projectId: project.id, path: address.path }),
            title: "Comments",
          }
        : fileLoc(project.id, address.path, address);
      return {
        location:
          address.ref && address.refOrigin
            ? withFileOrigin(location, {
                projectId: project.id,
                path: address.path,
                ref: address.ref,
                refOrigin: address.refOrigin,
              })
            : location,
        projectId: project.id,
        identifier,
      };
    }
  }
  throw new Error("This project is unavailable.");
}
export type FileEntry = NonNullable<
  Awaited<ReturnType<typeof resolveFileLink>>
>;
