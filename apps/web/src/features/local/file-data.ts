import { pluginOpenInput } from "@work-system/protocol/plugins";
import type { ProjectFileType } from "@work-system/protocol/projects";
import {
  type FileFormat,
  fileFormatOf,
} from "@work-system/ui/patterns/files/index";
import { z } from "zod";
import { requestCommandOutput } from "../../api";
import type { ScreenLocation, Session } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { account } from "../../ipad/repository/identity.ts";
import { decodePlugin } from "../plugins/location.ts";
import {
  customFileChange,
  groupWorkingChanges,
} from "../projects/change-selection";
import {
  file,
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
  projectInfo,
  tree,
} from "./client";

export { fileLoc } from "./file-navigation";

const urlLocation = z.object({
  projectId: z.string(),
  path: z.string().default(""),
  jump: z.string().optional(),
  folder: z.string().optional(),
  line: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  ref: pluginOpenInput.shape.ref,
  refOrigin: pluginOpenInput.shape.refOrigin,
  page: z.number().int().positive().optional(),
  heading: pluginOpenInput.shape.heading,
  block: pluginOpenInput.shape.block,
});
export function locationOf(loc: ScreenLocation) {
  if (loc.kind === "plugin") {
    const target = decodePlugin(loc);
    return urlLocation.parse(
      target?.entrypoint === "file" && target.projectId && target.filePath
        ? {
            projectId: target.projectId,
            path: target.filePath,
            ref: target.ref,
            refOrigin: target.refOrigin,
            line: target.lines?.start,
            endLine: target.lines?.end,
            page: target.page,
            heading: target.heading,
            block: target.block,
          }
        : { projectId: "" },
    );
  }
  try {
    return urlLocation.parse(JSON.parse(loc.id ?? "{}"));
  } catch {
    return urlLocation.parse({ projectId: "" });
  }
}
// iPad's authenticated loopback can still serve these queries after the
// system has announced an offline transition.
const localReads = () => (isIPad() ? { networkMode: "always" as const } : {});

export const fileProjectQuery = (session: Session, projectId: string) => ({
  queryKey: [
    "file-project",
    session.workspace.id,
    session.member.id,
    projectId,
  ],
  enabled: !!projectId,
  ...localReads(),
  queryFn: async ({ signal }: { signal: AbortSignal }) =>
    requestCommandOutput(
      projectInfo.extend({ archived: z.boolean() }),
      "projects.get",
      { projectId },
      signal,
    ),
});
export const listKey = (s: Session, id: string) => [
  "file-tree",
  s.workspace.id,
  s.member.id,
  id,
];
export const readKey = (
  s: Session,
  local: boolean,
  id: string,
  path: string,
) => ["file-contents", s.workspace.id, s.member.id, local, id, path];
const completeTree = tree.extend({
  revision: z.string().optional(),
  truncated: z.literal(false).optional(),
});
export async function readRemoteTree(projectId: string, signal?: AbortSignal) {
  return requestCommandOutput(
    completeTree,
    "projects.files.listTree",
    { projectId },
    signal,
  );
}
export async function listing(
  id: string,
  session?: Session,
  signal?: AbortSignal,
) {
  if (hasProjectRuntime())
    try {
      return {
        ...tree.parse(
          await localCommand(
            "local.files.listTree",
            { projectId: id, ...(isIPad() && session && account(session)) },
            signal,
          ),
        ),
        local: true,
      };
    } catch (e) {
      if (!(e instanceof LocalCommandError) || e.code !== "not_connected")
        throw e;
    }
  return {
    ...(await readRemoteTree(id, signal)),
    local: false,
  };
}
export const fileTreeQuery = (session: Session, projectId: string) => ({
  queryKey: listKey(session, projectId),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    listing(projectId, session, signal),
  enabled: !!projectId,
  ...localReads(),
});
export function fileTreeChanges(
  data: Awaited<ReturnType<typeof listing>> | undefined,
  types: readonly ProjectFileType[],
) {
  const changes = data?.changes ?? [];
  const paths = data?.paths ?? [];
  return groupWorkingChanges(changes, types, paths)
    .map((group) =>
      group.type
        ? customFileChange(group.path, group.files, { paths, changes })
        : group.files[0],
    )
    .filter((change) => change !== undefined);
}

const limits: Record<FileFormat, number> = {
  markdown: 2,
  other: 2,
  image: 20,
  pdf: 50,
  audio: 100,
  video: 100,
};
const mimes: Record<string, string> = {
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  mp4: "video/mp4",
  webm: "video/webm",
  m4v: "video/mp4",
  mov: "video/quicktime",
};
export const fileLimit = (format: FileFormat) => limits[format] * 1024 ** 2;
export const fileMime = (path: string) =>
  mimes[path.split(".").at(-1)?.toLowerCase() ?? ""] ??
  "application/octet-stream";
const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export type Preview =
  | {
      kind: "text";
      content: string;
      revision: string;
      source?: string;
      size: number;
    }
  | { kind: "binary"; blob: Blob; size: number }
  | { kind: "too-large" | "no-preview"; size: number };
export async function readPreview(
  local: boolean,
  projectId: string,
  path: string,
  signal: AbortSignal,
  // A pinned commit (06 FS-03) is read from this device's Git clone.
  commit?: string,
): Promise<Preview> {
  const ref = { projectId, path, ...(commit && { ref: commit }) },
    mime = fileMime(path);
  if (local) {
    const info = z
      .object({
        size: z.number(),
        regular: z.boolean(),
        stamp: z.string(),
        tooLarge: z.boolean(),
      })
      .parse(await localCommand("local.files.info", ref));
    if (!info.regular) return { kind: "no-preview", size: info.size };
    if (info.tooLarge) return { kind: "too-large", size: info.size };
    if (mime !== "application/octet-stream") {
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for (let offset = 0; offset < info.size; ) {
        signal.throwIfAborted();
        const length = Math.min(512 * 1024, info.size - offset);
        const { data } = z.object({ data: z.string() }).parse(
          await localCommand("local.files.chunk", {
            ...ref,
            offset,
            length,
            stamp: info.stamp,
          }),
        );
        const bytes = decode(data);
        if (bytes.length !== length) throw new Error("Incomplete file read.");
        parts.push(bytes);
        offset += length;
      }
      return {
        kind: "binary",
        blob: new Blob(parts, { type: mime }),
        size: info.size,
      };
    }
  }
  const f = local
    ? file.parse(await localCommand("local.files.read", ref))
    : await requestCommandOutput(file, "projects.files.read", ref, signal);
  return previewOf(path, f);
}

export function previewOf(path: string, f: z.infer<typeof file>): Preview {
  const format = fileFormatOf(path);
  const mime = fileMime(path);
  const size =
    f.encoding === "base64"
      ? Math.floor((f.content.length * 3) / 4) -
        (f.content.endsWith("==") ? 2 : f.content.endsWith("=") ? 1 : 0)
      : new TextEncoder().encode(f.content).length;
  if (size > limits[format] * 1024 ** 2) return { kind: "too-large", size };
  if (mime !== "application/octet-stream") {
    const bytes =
      f.encoding === "base64"
        ? decode(f.content)
        : new TextEncoder().encode(f.content);
    return { kind: "binary", blob: new Blob([bytes], { type: mime }), size };
  }
  if (f.encoding === "utf8" && !f.content.slice(0, 8192).includes("\0"))
    return {
      kind: "text",
      content: f.content,
      revision: f.revision,
      source: f.source,
      size,
    };
  if (f.encoding === "base64") {
    const bytes = decode(f.content);
    if (!bytes.subarray(0, 8192).includes(0)) {
      try {
        return {
          kind: "text",
          content: new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(bytes),
          revision: f.revision,
          source: f.source,
          size,
        };
      } catch {}
    }
  }
  return { kind: "no-preview", size };
}
