import {
  groupProjectChanges,
  issueCommands,
  type ProjectChangeGroup,
  type ProjectFileType,
  projectCommands,
  relativeFilePath,
} from "@work-system/protocol/projects";
import type { LocalChange } from "@work-system/ui/patterns/files/files-types";
import { z } from "zod";
import type { ScreenProps } from "../../feature";

const issueChange = z
  .object({
    threadId: z.uuid(),
    projectId: z.uuid().optional(),
    path: relativeFilePath.optional(),
    paths: z.array(relativeFilePath).min(1).optional(),
  })
  .refine((value) => !!value.path || !!value.paths);

export const fileChangeLocation = z.union([
  issueChange,
  // An invalid Issue link must not fall through to an unscoped project diff.
  z.object({
    projectId: z.uuid(),
    path: relativeFilePath,
    threadId: z.never().optional(),
  }),
]);
export type FileChangeLocation = z.infer<typeof fileChangeLocation>;

export async function resolveChangeProject(
  command: ScreenProps["command"],
  ref: FileChangeLocation,
  signal: AbortSignal,
) {
  const issue = ref.threadId
    ? await command(issueCommands.get, { threadId: ref.threadId }, signal)
    : undefined;
  const projectId = ref.projectId ?? issue?.projectId;
  if (
    !projectId ||
    (issue &&
      (issue.threadId !== ref.threadId || issue.projectId !== projectId))
  )
    throw new Error("This issue is not in this project.");
  if (issue && !issue.branch)
    throw new Error("Set this issue as current before reading its changes.");
  const project = await command(projectCommands.get, { projectId }, signal);
  return { project, branch: issue?.branch };
}

export function groupWorkingChanges<
  T extends { path: string; originalPath?: string; status: string },
>(
  files: readonly T[],
  types: readonly ProjectFileType[],
  paths: readonly string[],
) {
  const after = new Set(paths),
    before = new Set(after);
  const changes = files.map((f) => ({ ...f, previousPath: f.originalPath }));
  for (const f of changes) {
    if (f.status === "added" || f.status === "renamed") before.delete(f.path);
    if (f.status === "deleted") before.add(f.path);
    if (f.originalPath) before.add(f.originalPath);
    if (f.status !== "deleted") after.add(f.path);
  }
  return groupProjectChanges(changes, types, before, after);
}

type WorkingFile = { path: string; status: string; originalPath?: string };

/**
 * Status of a custom file folder (07 CF-15). Member file statuses do not tell a
 * new folder from an edited one, so compare the folder before and after.
 */
export function customFileChange(
  path: string,
  files: readonly WorkingFile[],
  listing: { paths: readonly string[]; changes: readonly WorkingFile[] },
): LocalChange {
  const before = new Set(listing.paths);
  const after = new Set(listing.paths);
  for (const file of listing.changes) {
    if (file.status === "added" || file.status === "renamed")
      before.delete(file.path);
    if (file.status === "deleted") {
      before.add(file.path);
      after.delete(file.path);
    }
    if (file.originalPath) {
      before.add(file.originalPath);
      after.delete(file.originalPath);
    }
  }
  const contains = (paths: Set<string>, dir: string) =>
    [...paths].some((name) => name.startsWith(`${dir}/`));
  if (!contains(after, path)) return { path, status: "deleted" };
  if (contains(before, path)) return { path, status: "modified" };

  const extension = path.split("/").at(-1)?.split(".").at(-1);
  const sources = files.map(({ originalPath }) => {
    const parts = originalPath?.split("/").slice(0, -1) ?? [];
    const index = parts.findIndex((part) =>
      part.toLowerCase().endsWith(`.${extension?.toLowerCase()}`),
    );
    return index < 0 ? undefined : parts.slice(0, index + 1).join("/");
  });
  const source = sources[0];
  if (
    source &&
    sources.every((dir) => dir === source) &&
    !contains(after, source)
  )
    return { path, status: "renamed", originalPath: source };
  return { path, status: "added" };
}

export function selectedIssueGroup<T extends { path: string }>(
  groups: readonly ProjectChangeGroup<T>[],
  path?: string,
  legacyPaths?: readonly string[],
) {
  if (path) return groups.find((group) => group.path === path);
  // Early Composer locations stored only member paths. Recover one current group.
  if (!legacyPaths?.length) return;
  return groups.find((group) => {
    const members = new Set(group.files.map((f) => f.path));
    return legacyPaths.every((p) => members.has(p));
  });
}
