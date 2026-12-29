import { useQuery } from "@tanstack/react-query";
import type { Issue } from "@work-system/protocol/projects";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { hasProjectRuntime, localCommand } from "../local/client";
import { useFileTypes } from "../local/file-view-choice";
import { groupWorkingChanges } from "./change-selection";
import { projectKey } from "./data";

const status = z.object({
  branch: z.string(),
  changes: z.array(
    z.object({
      path: z.string(),
      status: z.enum(["modified", "added", "deleted", "renamed"]),
      originalPath: z.string().optional(),
    }),
  ),
  aheadOfBase: z.number().nullable(),
  unpushed: z.number().nullable(),
  conflicted: z.boolean().optional(),
});
export function usePullFiles(p: ScreenProps, issue: Issue) {
  const projectId = issue.projectId,
    desktop = hasProjectRuntime();
  const local = useQuery({
    queryKey: [...projectKey(p), "local-status", projectId],
    enabled: desktop,
    refetchInterval: 15000,
    retry: false,
    queryFn: async () =>
      status.parse(await localCommand("local.getStatus", { projectId })),
  });
  const comparison = useQuery({
    queryKey: [
      ...projectKey(p),
      "pull-base-comparison",
      projectId,
      issue.branch,
    ],
    enabled: desktop && !!issue.branch && local.data?.branch === issue.branch,
    retry: false,
    refetchInterval: (q) =>
      q.state.status === "error" || q.state.data?.aheadCommitMessages === null
        ? false
        : 15000,
    queryFn: async () =>
      z
        .object({
          aheadCommitMessages: z.array(z.string()).nullable(),
          comparisonError: z.string().optional(),
        })
        .parse(
          await localCommand("local.getStatus", {
            projectId,
            branch: issue.branch,
            expectedMemberId: p.session.member.id,
          }),
        ),
  });
  const types = useFileTypes(p.session, desktop ? projectId : "");
  const changes = local.data?.changes ?? [];
  const folders = (types.data?.types ?? []).filter((f) => f.kind === "folder");
  const needsTree = changes.some((f) =>
    [f.path, f.originalPath ?? ""].some((path) =>
      path
        .split("/")
        .slice(0, -1)
        .some((part) =>
          folders.some((t) => part.toLowerCase().endsWith(`.${t.extension}`)),
        ),
    ),
  );
  const tree = useQuery({
    queryKey: [
      ...projectKey(p),
      "pr-tree",
      projectId,
      local.data?.branch,
      changes,
    ],
    enabled: desktop && needsTree,
    retry: false,
    queryFn: async () =>
      z
        .object({ paths: z.array(z.string()) })
        .parse(await localCommand("local.files.listTree", { projectId })),
  });
  const paths = tree.data?.paths ?? [];
  return {
    local,
    comparison,
    groups: groupWorkingChanges(changes, folders, paths),
    listing: { paths, changes },
    pending:
      desktop &&
      (local.isPending || types.isPending || (needsTree && tree.isPending)),
    error: local.error ?? types.error ?? tree.error,
  };
}

export async function pullSnapshot(
  p: ScreenProps,
  issue: Issue,
  paths: string[],
) {
  if (!issue.branch)
    throw new Error("Set this issue as current before reading its changes.");
  const ref = {
    projectId: issue.projectId,
    branch: issue.branch,
    expectedMemberId: p.session.member.id,
  };
  const diffs = [];
  for (const path of paths) {
    const { diff } = z
      .object({ diff: z.string() })
      .parse(await localCommand("local.getFileDiff", { ...ref, path }));
    const lines = diff.split("\n");
    let hunk = false,
      additions = 0,
      deletions = 0;
    for (const line of lines) {
      if (line.startsWith("@@ ")) hunk = true;
      else if (hunk && line.startsWith("+")) additions++;
      else if (hunk && line.startsWith("-")) deletions++;
    }
    if (!hunk && diff.startsWith("+") && !diff.startsWith("+++"))
      additions =
        lines.filter((line) => line.startsWith("+")).length -
        (lines.at(-1) === "+" ? 1 : 0);
    diffs.push({ path, diff, additions, deletions });
  }
  return { diffs };
}
