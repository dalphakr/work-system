import { createHash } from "node:crypto";
import { projectFilePaths } from "@work-system/db/schema/projects";
import { and, eq, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { requireProject } from "./access.ts";
import { treeReader } from "./file-tree.ts";
import {
  githubApp,
  installationToken,
  readLinkedRepository,
  request,
} from "./github.ts";
import { resolveCommitTree } from "./plugin-source.ts";

type Changes = { added: Iterable<string>; removed: Iterable<string> };
const pathHash = (path: string) =>
  createHash("sha256").update(path).digest("hex");

// The project row is locked by syncDefaultFiles. Fold all moves first so a
// rename within a folder leaves its count unchanged, including on rewinds.
export async function recordDefaultPaths(
  ctx: CommandContext,
  projectId: string,
  changes: Changes,
  initialPaths?: string[],
) {
  const counts = new Map<string, number>();
  const add = (path: string, count: number) => {
    for (
      let end = path.indexOf("/");
      end !== -1;
      end = path.indexOf("/", end + 1)
    ) {
      const parent = path.slice(0, end);
      counts.set(parent, (counts.get(parent) ?? 0) + count);
    }
    counts.set(path, (counts.get(path) ?? 0) + count);
  };
  if (initialPaths) {
    // A legacy project may already have a watermark. Its first verified diff
    // proves removals, while the full destination tree supplies all survivors.
    for (const path of changes.removed) add(path, 0);
    for (const path of initialPaths) add(path, 1);
  } else {
    for (const path of changes.added) add(path, 1);
    for (const path of changes.removed) add(path, -1);
  }
  const rows = Array.from(counts, ([path, leaves]) => ({
    projectId,
    pathHash: pathHash(path),
    leaves,
  }));
  for (let i = 0; i < rows.length; i += 1000) {
    await ctx.db
      .insert(projectFilePaths)
      .values(rows.slice(i, i + 1000))
      .onConflictDoUpdate({
        target: [projectFilePaths.projectId, projectFilePaths.pathHash],
        set: { leaves: sql`${projectFilePaths.leaves} + excluded.leaves` },
      });
  }
}

export async function readDefaultPathState(
  ctx: CommandContext,
  { projectId, path }: { projectId: string; path: string },
): Promise<"present" | "deleted" | "unknown"> {
  const project = await requireProject(ctx, projectId);
  if (!project.filePathsIndexed) {
    // New and upgraded projects may have a watermark before their first index.
    // A missing entry in this one tree cannot establish a prior deletion.
    if (!project.filesCommitSha || project.repositoryInstalled === false)
      return "unknown";
    try {
      const token = await installationToken(
        await githubApp(ctx, project.repository),
      );
      await readLinkedRepository(project, token);
      const get = (suffix: string) =>
        request(`/repos/${project.repository}/git/${suffix}`, token);
      const read = treeReader(get);
      let next = await resolveCommitTree(get, project.filesCommitSha);
      const parts = path.split("/");
      for (const [i, part] of parts.entries()) {
        const tree = await read(next);
        const item = tree.tree.find((entry) => entry.path === part);
        if (!item) return "unknown";
        if (i === parts.length - 1) return "present";
        if (item.type !== "tree") return "unknown";
        next = item.sha;
      }
    } catch {
      // A failed Git read must not hide previously readable discussions.
    }
    return "unknown";
  }
  const [row] = await ctx.db
    .select({ leaves: projectFilePaths.leaves })
    .from(projectFilePaths)
    .where(
      and(
        eq(projectFilePaths.projectId, projectId),
        eq(projectFilePaths.pathHash, pathHash(path)),
      ),
    );
  if (!row) return "unknown";
  return row.leaves > 0 ? "present" : "deleted";
}
