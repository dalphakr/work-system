import {
  pluginCommitSha,
  pluginRefOrigin,
} from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import type { ScreenLocation } from "./feature";

export type RefOrigin = z.output<typeof pluginRefOrigin>;
export type PinnedFile = {
  projectId: string;
  path: string;
  ref: string;
  refOrigin: RefOrigin;
};

export function sameRefOrigin(a?: RefOrigin, b?: RefOrigin) {
  return (
    a?.kind === b?.kind &&
    (a?.kind !== "pull" || (b?.kind === "pull" && a.pullId === b.pullId))
  );
}

const address = z
  .object({
    projectId: z.string(),
    path: z.string().optional(),
    filePath: relativeFilePath.optional(),
    ref: pluginCommitSha,
    refOrigin: pluginRefOrigin.optional(),
  })
  .passthrough();

/** Narrow only the file that issued the grant, preserving its position and viewer. */
export function withFileOrigin(
  location: ScreenLocation,
  bound: PinnedFile,
): ScreenLocation {
  if (!location.id || (location.kind !== "file" && location.kind !== "plugin"))
    return location;
  let raw: unknown;
  try {
    raw = JSON.parse(location.id);
  } catch {
    return location;
  }
  const parsed = address.safeParse(raw);
  if (!parsed.success) return location;
  const value = parsed.data;
  const path = location.kind === "file" ? value.path : value.filePath;
  if (
    value.projectId !== bound.projectId ||
    value.ref !== bound.ref ||
    path !== bound.path ||
    sameRefOrigin(value.refOrigin, bound.refOrigin) ||
    value.refOrigin?.kind === "pull"
  )
    return location;
  // Preserve key order: frame identity and the location URL both encode this object.
  return {
    ...location,
    id: JSON.stringify({
      ...z.record(z.string(), z.unknown()).parse(raw),
      refOrigin: bound.refOrigin,
    }),
  };
}

const parentFiles = new Map<string, PinnedFile>();

export function registerPinnedParent(viewId: string, file: PinnedFile) {
  parentFiles.set(viewId, file);
  return () => {
    if (parentFiles.get(viewId) === file) parentFiles.delete(viewId);
  };
}

export function fromPinnedParent<
  T extends {
    projectId?: string;
    attachmentId?: string;
    ref?: string;
    refOrigin?: RefOrigin;
  },
>(target: T, viewId?: string): T {
  const parent = viewId && parentFiles.get(viewId);
  if (
    !parent ||
    target.attachmentId ||
    target.projectId !== parent.projectId ||
    (target.ref && target.ref !== parent.ref) ||
    (target.refOrigin && !sameRefOrigin(target.refOrigin, parent.refOrigin))
  )
    return target;
  return {
    ...target,
    fileSource: "remote",
    ref: parent.ref,
    refOrigin: parent.refOrigin,
  };
}

/**
 * 06 FS-03, 07 CF-26: a device with a linked folder reads a pinned commit from
 * its own Git, also when the target was saved as a remote file, such as a tab
 * from an earlier version or a file opened under a pinned parent.
 */
export function withLinkedFolder<
  T extends { ref?: string; fileSource?: "local" | "remote" },
>(target: T, linked: boolean): T {
  return linked && target.ref && target.fileSource === "remote"
    ? { ...target, fileSource: "local" }
    : target;
}
