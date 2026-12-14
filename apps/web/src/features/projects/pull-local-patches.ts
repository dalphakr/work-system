import { useQueries } from "@tanstack/react-query";
import type { pullCommands } from "@work-system/protocol/projects";
import { z } from "zod";
import { localCommand } from "../local/client";
import { type Connection, projectKey } from "./data";

type ReviewFiles = z.output<typeof pullCommands.files.output>;
type ReviewFile = ReviewFiles["files"][number];
const localPullDiff = z.object({ diff: z.string(), isBinary: z.boolean() });

// 03 PT-07, D-44: GitHub sends no patch for a very large text change. A device
// with the project's linked folder computes it with local Git between the PR's
// merge base and head. A new head starts new reads, so an older result never
// stands in for the current commits.
export function useLocalPullPatches(
  connection: Connection,
  projectId: string | undefined,
  version: ReviewFiles | undefined,
  linkedFolder: boolean,
) {
  const base = version?.mergeBaseSha;
  const head = version?.headSha;
  const missing =
    linkedFolder && projectId && base && head
      ? version.files.filter((file) => !file.patch && !file.isBinary)
      : [];
  const results = useQueries({
    queries: missing.map((file) => ({
      queryKey: [
        ...projectKey(connection),
        "pull-local-diff",
        projectId,
        base,
        head,
        file.filename,
        file.previous_filename,
      ],
      // The diff between two commits never changes.
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
      queryFn: async () =>
        localPullDiff.parse(
          await localCommand("local.getPullDiff", {
            projectId,
            base,
            head,
            path: file.filename,
            previousPath: file.previous_filename,
          }),
        ),
    })),
  });
  const patches = new Map<string, z.output<typeof localPullDiff>>();
  missing.forEach((file, index) => {
    const data = results[index]?.data;
    if (data) patches.set(file.filename, data);
  });
  return patches;
}

/** Adds the local diffs in GitHub's patch form: the hunks without file headers. */
export function withLocalPatches(
  files: ReviewFile[],
  patches: ReadonlyMap<string, z.output<typeof localPullDiff>>,
): ReviewFile[] {
  return files.map((file) => {
    const local = patches.get(file.filename);
    if (!local) return file;
    if (local.isBinary) return { ...file, isBinary: true };
    const start = local.diff.search(/^@@ /m);
    return start < 0
      ? file
      : { ...file, patch: local.diff.slice(start).replace(/\n$/, "") };
  });
}
